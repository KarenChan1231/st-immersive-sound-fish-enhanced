import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// 在 Node 中测试真实的 SequentialAudioEngine 源码：只替换播放器 I/O 与 rAF。
const playingList = {};
const played = [];
let stopCount = 0;
let frames = new Map();
let nextFrameId = 0;
const previousRAF = globalThis.requestAnimationFrame;
const previousCAF = globalThis.cancelAnimationFrame;
globalThis.requestAnimationFrame = callback => {
    const id = ++nextFrameId;
    frames.set(id, callback);
    return id;
};
globalThis.cancelAnimationFrame = id => frames.delete(id);

function nextFrame() {
    const entry = frames.entries().next().value;
    assert.ok(entry, 'expected a scheduled animation frame');
    frames.delete(entry[0]);
    entry[1]();
}

globalThis.__engineTestPlayback = {
    playingList,
    isSfxWaitPlaying: () => false,
    playList(globalIndex, musicList) {
        played.push(globalIndex);
        const seg = musicList.find(m => m.type === 'VOICE' && (m.regex_start ?? m.regex) === globalIndex);
        if (seg) playingList[seg.src] = { startedAtMs: performance.now() };
    },
    stopAllAudio(marker) {
        if (!marker) stopCount++;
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
    { type: 'VOICE', src: 'voice-b', text: '一二三四五', regex_start: 30, regex_end: 35 },
    { type: 'VOICE', src: 'voice-b', text: '一二三四五六七八九十', regex_start: 50, regex_end: 60 },
];
const updates = [];
const active = [];
const lyricsPlayer = {
    show() {},
    setDuration() {},
    resetPlaybackTime() {},
    setPlayingState() {},
    updateActiveSegment(i) { active.push(i); },
    updatePlaybackTime(current, total) { updates.push({ current, total }); },
    setPlaybackFinished() {},
    destroy() {},
};
const clock = { value: 1000 };
const realNow = performance.now.bind(performance);
performance.now = () => clock.value;

const engine = new SequentialAudioEngine('', { musicList, lyricsPlayer });
engine.start();
assert.equal(engine.currentSegmentIndex, 0);
assert.equal(played.at(-1), 10);
assert.equal(engine.getPlaybackTimeline().totalSeconds, 0);

// 收到第一段的真实时长：立即出现已知总时长，当前从 0 开始。
engine.setSpeedByDuration(10, 4);
assert.equal(updates.at(-1).current, 0);
assert.equal(updates.at(-1).total, 10);
assert.equal(engine._timelineDurations.get(0), 4);

// 墙钟过去 1.5 秒：显示的是真实经过秒数，不是字符序号或百分比。
clock.value += 1500;
nextFrame();
assert.ok(Math.abs(updates.at(-1).current - 1.5) < 0.001);
assert.ok(Math.abs(updates.at(-1).total - 10) < 0.001);

// 第一段自然结束：自动进入第二段，之前的实测时长仍计入时间线。
clock.value = 12000;
delete playingList['voice-a'];
nextFrame();
assert.equal(engine.currentSegmentIndex, 0, 'rAF alone must never advance or replay a segment');
assert.equal(played.filter(x => x === 30).length, 0);
assert.equal(engine.handleSegmentEnded('voice-a', musicList[0]), true);
assert.equal(engine.currentSegmentIndex, 1);
assert.equal(played.at(-1), 30);
assert.equal(engine._audioDuration, 0);
engine.setSpeedByDuration(5, 3);
const atSecondStart = engine.getPlaybackTimeline();
assert.equal(atSecondStart.currentSeconds, 4);
assert.ok(Math.abs(atSecondStart.totalSeconds - (7 + 10 * (7 / 15))) < 0.001);
assert.ok(Math.abs(updates.at(-1).current - 4) < 0.001);

// 播放中拖动/点击 seek：绕过自然结束保护，清旧时长，从目标段重新开始。
engine.seekToSegment(2);
assert.equal(engine.currentSegmentIndex, 2);
assert.equal(played.at(-1), 50);
assert.equal(engine._audioDuration, 0);
assert.equal(engine._audioStarted, false);
assert.ok(stopCount >= 1);
assert.ok(Math.abs(engine.getPlaybackTimeline().currentSeconds - 7) < 0.001);
nextFrame(); // 新段进入 playingList，开始用新的 startedAtMs 锚定
assert.equal(engine._audioStarted, true);
assert.equal(engine._startTime, 12000);
engine.setSpeedByDuration(10, 5);
assert.ok(Math.abs(engine.getPlaybackTimeline().totalSeconds - 12) < 0.001);
clock.value = 12500;
nextFrame();
assert.ok(Math.abs(updates.at(-1).current - 7.5) < 0.001);
assert.ok(Math.abs(updates.at(-1).total - 12) < 0.001);

// 非法时长不覆盖正常状态。
engine.setSpeedByDuration(10, Infinity);
engine.setSpeedByDuration(10, 0);
assert.equal(engine._audioDuration, 5);

// 时间拖动用秒数定位到正确段（边界归下一段），并消除旧段残留。
assert.equal(engine.seekToTimelineSeconds(0), true);
assert.equal(engine.currentSegmentIndex, 0);
assert.equal(played.at(-1), 10);
assert.equal(engine.seekToTimelineSeconds(4), true);
assert.equal(engine.currentSegmentIndex, 1);
assert.equal(played.at(-1), 30);
assert.equal(engine.seekToTimelineSeconds(999), true);
assert.equal(engine.currentSegmentIndex, 2);
assert.equal(played.at(-1), 50);

// 通过旧的行点击接口跳到第一段也必须重新起播；当前段内自然结束信号仍忽略。
assert.equal(engine.syncToGlobalIndex(10), true);
assert.equal(engine.currentSegmentIndex, 0);
assert.equal(played.at(-1), 10);
assert.equal(engine.syncToGlobalIndex(15), true);
assert.equal(played.at(-1), 10);

// 暂停后真实播放器会停掉 WebAudio；恢复从当前段开头起播，不能沿用旧墙钟/旧时长。
engine.pause();
assert.equal(engine.isPlaying, false);
for (const key of Object.keys(playingList)) delete playingList[key];
engine.resume();
assert.equal(engine.isPlaying, true);
assert.equal(played.at(-1), 10);
assert.equal(engine._audioDuration, 0);
assert.equal(engine._audioStarted, true); // 同步桩在 resume 的首次动画帧已加入播放表
assert.ok(Math.abs(engine._getCurrentElapsedSeconds()) < 0.001);
engine.setSpeedByDuration(10, 6);
clock.value += 250;
nextFrame();
assert.ok(Math.abs(updates.at(-1).current - 0.25) < 0.001);

// 后台不依赖 rAF：真实音频结束事件直接续播下一句，重复/过期的结束通知不能跳句。
const framesBeforeBackground = frames.size;
assert.equal(engine.handleSegmentEnded('voice-a', musicList[0]), false, 'audio still registered: not ended yet');
assert.equal(engine.currentSegmentIndex, 0);
delete playingList['voice-a'];
assert.equal(engine.handleSegmentEnded('voice-a', musicList[0]), true);
assert.equal(engine.currentSegmentIndex, 1);
assert.equal(played.at(-1), 30);
assert.equal(frames.size, framesBeforeBackground, 'advance must not wait for an animation frame');
assert.equal(engine.handleSegmentEnded('voice-a', musicList[0]), false, 'duplicate old ended event must be ignored');
assert.equal(engine.currentSegmentIndex, 1);
assert.equal(engine.handleSegmentEnded('not-current', musicList[1]), false);
assert.equal(engine.currentSegmentIndex, 1);

// Consecutive lines from the same speaker share src='voice-b'. A stale ended
// callback from line 2 must not advance line 3 or leave both lines playing.
delete playingList['voice-b'];
assert.equal(engine.handleSegmentEnded('voice-b', musicList[1]), true);
assert.equal(engine.currentSegmentIndex, 2);
assert.equal(played.at(-1), 50);
assert.equal(engine.handleSegmentEnded('voice-b', musicList[1]), false, 'stale same-src event must be rejected by segment identity');
assert.equal(engine.currentSegmentIndex, 2);
assert.equal(played.at(-1), 50);
assert.equal(Object.keys(playingList).length, 1, 'only the newest line may be playing');
const framesBeforeNextSameSrc = frames.size;
nextFrame();
assert.equal(engine.currentSegmentIndex, 2, 'rAF must not advance a newly started line from the same speaker');
assert.ok(frames.size >= framesBeforeNextSameSrc);
delete playingList['voice-b'];
assert.equal(engine.handleSegmentEnded('voice-b', musicList[1]), false, 'late old onstop after rAF fallback must not advance the next same-src line');
nextFrame();
assert.equal(engine.currentSegmentIndex, 2, 'rAF must not start the last line in parallel');
assert.equal(engine.handleSegmentEnded('voice-b', musicList[2]), true);
assert.equal(engine.currentSegmentIndex, 3);
assert.equal(played.at(-1), 50);
const playbackSource = await readFile(new URL('../utils/playback.js', import.meta.url), 'utf8');
assert.ok(playbackSource.includes('marker.handleSegmentEnded(cursrc, music)'));
assert.equal(playbackSource.includes('marker.handleSegmentEnded(cursrc)'), false);
const bundledSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
assert.ok(bundledSource.includes('_isCurrentPlayback(src, segment = null)'));
assert.ok(bundledSource.includes('this.segments[this.currentSegmentIndex] !== segment'));
assert.ok(bundledSource.includes('n.handleSegmentEnded(V,v)'));
assert.ok(bundledSource.includes('a=v;const __stIsPendingPlaybackToken={};Ss[v.src]=__stIsPendingPlaybackToken;'));
assert.equal(bundledSource.includes('a=v,const __stIsPendingPlaybackToken'), false, 'pending token must be a separate statement, not part of a comma expression');
assert.equal(/if \(this\._audioStarted && !playingList\.hasOwnProperty\(this\._currentSrc\)\)/.test(runnable), false);

engine.stop();
assert.equal(frames.size, 0);
performance.now = realNow;
globalThis.requestAnimationFrame = previousRAF;
globalThis.cancelAnimationFrame = previousCAF;
delete globalThis.__engineTestPlayback;
delete globalThis.__engineTestTimeline;
console.log('sequential audio engine timeline tests passed');
