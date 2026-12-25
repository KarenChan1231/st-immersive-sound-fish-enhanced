import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// 真实引擎源码 + 假播放器：只模拟 playback.js 的可观察行为（占位、内部预暂停、
// 异步构建后放行、自然结束时删除条目），不运行 WebAudio。
const playingList = {};
const callLog = [];
const started = [];
let frames = new Map();
let nextFrameId = 0;
let hold = null;
let stopAllCount = 0;
const clock = { value: 1000 };
const realNow = performance.now.bind(performance);
performance.now = () => clock.value;
globalThis.requestAnimationFrame = callback => {
    const id = ++nextFrameId;
    frames.set(id, callback);
    return id;
};
globalThis.cancelAnimationFrame = id => frames.delete(id);

globalThis.__engineTestPlayback = {
    playingList,
    isSfxWaitPlaying: () => false,
    async playList(currentGlobalCharIndex, musicList, marker, playbackSessionId, playbackToken = null) {
        callLog.push({ index: currentGlobalCharIndex, token: playbackToken });
        for (const music of musicList) {
            if (!music || (music.type !== 'VOICE' && music.type !== 'SFX_WAIT')) continue;
            const matches = (Number.isFinite(music.regex_start) && Number.isFinite(music.regex_end) &&
                    music.regex_start <= currentGlobalCharIndex && music.regex_end > currentGlobalCharIndex) ||
                music.regex == currentGlobalCharIndex;
            if (!matches || Object.prototype.hasOwnProperty.call(playingList, music.src)) continue;

            const pendingItem = {};
            playingList[music.src] = pendingItem;
            const needPauseMarker = !!(marker && (marker.__pausedForVoiceEntry || marker.isPlaying));
            if (marker && marker.isPlaying) {
                marker.pause(true);
                marker.__pausedForVoiceEntry = true;
            }
            if (hold) {
                const gate = hold;
                hold = null;
                await gate.promise;
            } else {
                await Promise.resolve();
            }
            // playback.js 的每个 await 后都必须确认占位仍属于本次起播。
            if (playingList[music.src] !== pendingItem) continue;
            if (needPauseMarker && playbackToken != null) {
                if (!marker.resumePendingStart(playbackToken)) {
                    delete playingList[music.src];
                    continue;
                }
            }
            playingList[music.src] = {
                startedAtMs: performance.now(),
                token: playbackToken,
                source: { music },
            };
            started.push({ src: music.src, index: currentGlobalCharIndex, token: playbackToken });
        }
        return null;
    },
    stopAllAudio(marker) {
        stopAllCount++;
        if (marker) marker.stop();
        for (const key of Object.keys(playingList)) delete playingList[key];
    },
};

const raw = await readFile(new URL('../utils/sequential-audio-engine.js', import.meta.url), 'utf8');
const runnable = raw
    .replace("import { playList, stopAllAudio, playingList, isSfxWaitPlaying } from './playback.js';", 'const { playList, stopAllAudio, playingList, isSfxWaitPlaying } = globalThis.__engineTestPlayback;')
    .replace("import { buildPlaybackTimeline, locatePlaybackSegment } from './playback-timeline.js';", 'const { buildPlaybackTimeline, locatePlaybackSegment } = globalThis.__engineTestTimeline;');
globalThis.__engineTestTimeline = await import('../utils/playback-timeline.js');
const { SequentialAudioEngine } = await import(`data:text/javascript;base64,${Buffer.from(runnable).toString('base64')}`);

const musicList = [
    { type: 'VOICE', src: 'voice-a', text: '一二三四五六七八九十', regex_start: 10, regex_end: 20 },
    { type: 'VOICE', src: 'voice-b', text: '一二三四五六', regex_start: 30, regex_end: 36 },
    { type: 'VOICE', src: 'voice-b', text: '五六七八九十', regex_start: 37, regex_end: 42 },
];

async function flush() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
}

function reset() {
    for (const key of Object.keys(playingList)) delete playingList[key];
    callLog.length = 0;
    started.length = 0;
    frames = new Map();
    nextFrameId = 0;
    hold = null;
    stopAllCount = 0;
    clock.value = 1000;
}

function runNextFrame() {
    const entry = frames.entries().next().value;
    assert.ok(entry, 'expected a scheduled animation frame');
    frames.delete(entry[0]);
    entry[1]();
}

function makeEngine(options = {}) {
    let completeCount = 0;
    let finishedCount = 0;
    const lyricsPlayer = {
        show() {}, setDuration() {}, resetPlaybackTime() {},
        setPlayingState() {}, updateActiveSegment() {}, updatePlaybackTime() {},
        setPlaybackFinished() { finishedCount++; }, destroy() {},
    };
    const engine = new SequentialAudioEngine('', {
        musicList,
        lyricsPlayer,
        onComplete: () => { completeCount++; },
        ...options,
    });
    return {
        engine,
        get completeCount() { return completeCount; },
        get finishedCount() { return finishedCount; },
    };
}

test('后台没有 rAF：onstop token 推进下一段，且不会把已完成的同角色长音频重播', async () => {
    reset();
    const { engine } = makeEngine();
    engine.start();
    await flush();
    const tokenA = engine._playCurrentToken;
    assert.equal(tokenA, 1);
    assert.equal(engine.currentSegmentIndex, 0);
    assert.equal(engine.isPlaying, true);
    assert.equal(playingList['voice-a'].token, tokenA);
    assert.equal(frames.size, 1);

    // 不调用任何 rAF：只模拟 A 的自然结束（onstop 先清理条目，再向引擎报告）。
    delete playingList['voice-a'];
    assert.equal(engine.handleSegmentEnded('voice-a', musicList[0], tokenA), true);
    assert.equal(engine.currentSegmentIndex, 0, '推进延后到 onstop 尾部之后，不能同步重入');
    await flush();

    const tokenB = engine._playCurrentToken;
    assert.ok(tokenB > tokenA);
    assert.equal(engine.currentSegmentIndex, 1);
    assert.equal(engine.isPlaying, true);
    assert.equal(playingList['voice-b'].token, tokenB);
    assert.equal(started.filter(x => x.src === 'voice-a').length, 1, 'A 只能真正起播一次');
    assert.equal(started.filter(x => x.token === tokenB).length, 1);
    assert.equal(callLog.filter(c => c.index >= 11 && c.index <= 19).length, 0,
        '完成后游标先到本段结尾，快进区间不能再次命中 A');
    assert.ok(callLog.some(c => c.token === null && c.index >= 21 && c.index <= 29),
        '仍会扫描 A 与 B 之间的位置以触发尾部音效');

    const callsBeforeStale = callLog.length;
    assert.equal(engine.handleSegmentEnded('voice-a', musicList[0], tokenA), false, '旧 token 拒绝');
    assert.equal(engine.handleSegmentEnded('voice-a', musicList[0], tokenB), false, 'src 不匹配拒绝');
    assert.equal(engine.handleSegmentEnded('voice-b', musicList[0], tokenB), false, '段落身份不匹配拒绝');
    assert.equal(engine.handleSegmentEnded('voice-b', musicList[1], tokenA), false, '错配 token 拒绝');
    await flush();
    runNextFrame();
    assert.equal(engine.currentSegmentIndex, 1);
    assert.equal(callLog.length, callsBeforeStale);
    assert.equal(started.length, 2);
    assert.equal(tokenB, engine._playCurrentToken);
    engine.destroy();
});

test('同 src 的相邻句用 token 区分；B→C 推进一次，C 播完只完成一次', async () => {
    reset();
    const session = makeEngine();
    const { engine } = session;
    engine.start();
    await flush();
    const tokenA = engine._playCurrentToken;
    delete playingList['voice-a'];
    assert.equal(engine.handleSegmentEnded('voice-a', musicList[0], tokenA), true);
    await flush();
    const tokenB = engine._playCurrentToken;
    assert.equal(engine.currentSegmentIndex, 1);
    assert.equal(playingList['voice-b'].token, tokenB);

    delete playingList['voice-b'];
    assert.equal(engine.handleSegmentEnded('voice-b', musicList[1], tokenB), true);
    await flush();
    const tokenC = engine._playCurrentToken;
    assert.ok(tokenC > tokenB);
    assert.equal(engine.currentSegmentIndex, 2);
    assert.equal(engine.isPlaying, true);
    assert.equal(playingList['voice-b'].token, tokenC, '新句覆盖同 src 条目后应携带新 token');
    assert.equal(started.filter(x => x.src === 'voice-b').length, 2);
    const callsAtC = callLog.length;

    // B 的迟到事件、旧 rAF 都不能清理或推进同 src 的 C。
    assert.equal(engine.handleSegmentEnded('voice-b', musicList[1], tokenB), false);
    assert.equal(engine.handleSegmentEnded('voice-b', musicList[1], tokenC), false, 'C 的 token 不能配 B 对象');
    await flush();
    runNextFrame();
    assert.equal(engine.currentSegmentIndex, 2);
    assert.equal(callLog.length, callsAtC);
    assert.equal(playingList['voice-b'].token, tokenC);
    assert.equal(session.completeCount, 0);

    delete playingList['voice-b'];
    assert.equal(engine.handleSegmentEnded('voice-b', musicList[2], tokenC), true);
    await flush();
    assert.equal(engine.currentSegmentIndex, 3);
    assert.equal(engine.isPlaying, false);
    assert.equal(engine._playCurrentToken, null);
    assert.equal(session.completeCount, 1);
    assert.equal(session.finishedCount, 1);
    assert.equal(stopAllCount, 1);
    assert.equal(frames.size, 0);
    assert.equal(Object.keys(playingList).length, 0);
    assert.equal(engine.handleSegmentEnded('voice-b', musicList[2], tokenC), false);
    await flush();
    assert.equal(session.completeCount, 1);
    engine.destroy();
});

test('外部暂停吊销 token；异步起播在暂停后放行也不会再启动音频或调度 rAF', async () => {
    reset();
    const singleList = [musicList[0]];
    const { engine } = makeEngine({ musicList: singleList });
    engine.start();
    await flush();
    const token1 = engine._playCurrentToken;
    assert.equal(started.length, 1);
    assert.equal(frames.size, 1);

    engine.pause();
    for (const key of Object.keys(playingList)) delete playingList[key];
    assert.equal(engine.isPlaying, false);
    assert.equal(engine._playCurrentToken, null);
    assert.equal(frames.size, 0);
    assert.equal(engine.resumePendingStart(token1), false);
    assert.equal(engine.isPlaying, false);
    assert.equal(started.length, 1);

    // 用户恢复：这是真正重播当前段，必须产生新 token 且重新调用 playList。
    engine.resume();
    await flush();
    const token2 = engine._playCurrentToken;
    assert.ok(token2 > token1);
    assert.equal(started.length, 2);
    assert.equal(started.at(-1).token, token2);
    assert.equal(playingList['voice-a'].token, token2);
    assert.equal(frames.size, 1);

    // 模拟加载中途暂停：下一次起播停在 await，占位仍在。
    engine.pause();
    delete playingList['voice-a'];
    let release;
    hold = { promise: new Promise(resolve => { release = resolve; }) };
    engine.resume();
    const token3 = engine._playCurrentToken;
    assert.ok(token3 > token2);
    assert.equal(engine.isPlaying, false, '内部预暂停等待加载');
    assert.ok(Object.prototype.hasOwnProperty.call(playingList, 'voice-a'));
    assert.equal(frames.size, 0);

    // 用户暂停会 c.pause() 清 token，并且 stopAllAudio(null) 清空 playback 的占位。
    engine.pause();
    const startedBeforePause = started.length;
    for (const key of Object.keys(playingList)) delete playingList[key];
    release();
    await flush();
    assert.equal(engine.isPlaying, false);
    assert.equal(engine._playCurrentToken, null);
    assert.equal(started.length, startedBeforePause, '迟到的加载完成不能起播');
    assert.equal(Object.keys(playingList).length, 0);
    assert.equal(frames.size, 0);
    assert.equal(engine.resumePendingStart(token3), false);
    engine.destroy();
});

test('加载预暂停期间界面再次点“恢复”：旧协程失效，新 token 独占同名占位且只起播一次', async () => {
    reset();
    const singleList = [musicList[0]];
    const { engine } = makeEngine({ musicList: singleList });
    let release;
    hold = { promise: new Promise(resolve => { release = resolve; }) };

    engine.start();
    const token1 = engine._playCurrentToken;
    const pending1 = playingList['voice-a'];
    assert.equal(engine.isPlaying, false, '内部预暂停等待首次加载');
    assert.ok(pending1 && !pending1.source);
    assert.equal(frames.size, 0);
    assert.equal(started.length, 0);

    // 此时引擎 isPlaying=false，界面的播放按钮会把它当作“恢复”调用 resume()。
    engine.resume();
    const token2 = engine._playCurrentToken;
    assert.ok(token2 > token1, '新一轮尝试必须拥有新 token');
    const pending2 = playingList['voice-a'];
    assert.ok(pending2 && pending2 !== pending1, '旧空占位被新尝试替换');
    assert.equal(engine.isPlaying, false, '新一轮同样在等待加载，保持内部预暂停');
    assert.equal(frames.size, 0);
    assert.equal(started.length, 0);

    release();
    await flush();
    assert.equal(started.length, 1, '两个协程只允许新的一轮真正起播');
    assert.equal(started[0].token, token2);
    assert.equal(playingList['voice-a'].token, token2);
    assert.equal(engine.isPlaying, true);
    assert.equal(engine._playCurrentToken, token2);
    assert.equal(frames.size, 1);
    assert.equal(engine.resumePendingStart(token1), false, '旧 token 永远失去恢复资格');
    assert.equal(engine._playCurrentToken, token2);
    engine.destroy();
});

test('当前音频已起播时的内部预暂停：恢复只续接墙钟，不重播也不把加载等待算成已播放', async () => {
    reset();
    const { engine } = makeEngine({ musicList: [musicList[0]] });
    engine.start();
    await flush();
    runNextFrame();
    const token = engine._playCurrentToken;
    engine.setSpeedByDuration(10, 5);
    clock.value = 1500;
    assert.equal(engine._getCurrentElapsedSeconds(), 0.5);

    engine.pause(true);
    assert.equal(engine.isPlaying, false);
    assert.equal(engine._playCurrentToken, token, '内部预暂停保留当前 token');
    clock.value = 9000;
    assert.equal(engine.resumePendingStart(token), true);
    assert.equal(engine.isPlaying, true);
    assert.equal(engine.currentSegmentIndex, 0);
    assert.equal(started.length, 1, '恢复不能重新起播当前段');
    assert.equal(engine._getCurrentElapsedSeconds(), 0.5, '等待加载的 7.5 秒不能计入已播放');
    clock.value = 10000;
    assert.equal(engine._getCurrentElapsedSeconds(), 1.5);
    assert.equal(frames.size, 1, '恢复后只保留一个前台兜底循环');
    engine.destroy();
});

test.after(() => {
    performance.now = realNow;
});
