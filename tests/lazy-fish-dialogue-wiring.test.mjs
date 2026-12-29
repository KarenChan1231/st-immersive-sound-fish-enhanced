import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { createLazyFishVoiceLoader, isLazyFishVoiceItem, planLazyFishVoice } from '../utils/lazy-fish-dialogue.js';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

function makeButton() {
    const classes = new Set(['st-is-dialogue-btn']);
    return {
        dataset: { defaultTitle: '播放该句对白（联动 BGM/环境音/音效）' },
        title: '',
        innerHTML: '',
        classList: {
            add(...names) { for (const name of names) classes.add(name); },
            remove(...names) { for (const name of names) classes.delete(name); },
            contains(name) { return classes.has(name); },
        },
    };
}

// Execute the shipped DialoguePlaybackController and local slice builder, with
// only audio/network boundaries replaced by synchronous local fixtures.
function makeHarness({ musicList, requestFish }) {
    const helpersStart = bundle.indexOf('function getItemRange(item) {');
    const classStart = bundle.indexOf('var DialoguePlaybackController = class {');
    const classEnd = bundle.indexOf('\nfunction clearDialogueButtons', classStart);
    assert.ok(helpersStart >= 0 && classStart > helpersStart && classEnd > classStart, 'controller source is present');
    const helpers = bundle.slice(helpersStart, classStart);
    const controllerClass = bundle.slice(classStart, classEnd);
    const errors = [];
    const timers = new Map();
    let timerId = 0;
    const fakeConsole = { error: (...args) => errors.push(args), warn() {}, log() {} };
    const fakeSetTimeout = fn => {
        const id = ++timerId;
        timers.set(id, fn);
        return id;
    };
    const fakeClearTimeout = id => timers.delete(id);
    const make = new Function(
        '__createLazyFishVoiceLoader', '__isLazyFishVoiceItem', '_requestFish', 'setTimeout', 'clearTimeout', 'console', '_musicList',
        `
        const __lazyFishVoiceLoader = __createLazyFishVoiceLoader({ requestFish: (request) => _requestFish(request) });
        let playbackEpoch = 0;
        const window = { marker: null };
        const playingList = {};
        const played = [];
        const seekCuts = [];
        const extensionName = 'st-immersive-sound';
        const extension_settings43 = { [extensionName]: { dialogue_keep_bgm: true } };
        const ICON_PLAY = 'play';
        const ICON_STOP = 'stop';
        const ICON_LOADING = 'loading';
        const ICON_ERROR = 'error';
        const requestAnimationFrame = () => 1;
        const cancelAnimationFrame = () => {};
        function stopAllAudio(marker2) {
            __lazyFishVoiceLoader.abortAll();
            playbackEpoch++;
            if (marker2) marker2.stop();
            for (const key of Object.keys(playingList)) delete playingList[key];
        }
        function stopAudioForSeek(targetGlobalIndex, musicList = []) {
            seekCuts.push({ targetGlobalIndex, playingBefore: Object.keys(playingList) });
            for (const key of Object.keys(playingList)) {
                const item = playingList[key];
                if (item.type === 'Music' || item.type === 'Ambiance') continue;
                delete playingList[key];
            }
        }
        function stopAudioByKey() {}
        function isRetainedBgTrack() { return false; }
        const audioContext = { state: 'running', resume: async () => {} };
        function getAudioContext() { return audioContext; }
        function playList(targetIdx, sliceList, marker2, sessionId) {
            played.push({ targetIdx, slice: sliceList, marker: marker2, sessionId });
            const voice = sliceList.find(item => item.src === marker2._activeVoiceSrc);
            for (const item of sliceList) {
                playingList[item.src] = {
                    token: item === voice ? 7 : 8,
                    isPending: false,
                    type: item.type,
                    url: item.url,
                    regex: item.regex,
                    regex_start: item.regex_start,
                    regex_end: item.regex_end,
                };
            }
            return Promise.resolve();
        }
        ${helpers}
        ${controllerClass}
        return {
            DialoguePlaybackController,
            stopAllAudio,
            played,
            seekCuts,
            getTimerCount: () => timers.size,
            getWindow: () => window,
            getPlayingList: () => playingList,
        };
        `,
    );
    const built = make(
        createLazyFishVoiceLoader,
        isLazyFishVoiceItem,
        requestFish,
        fakeSetTimeout,
        fakeClearTimeout,
        fakeConsole,
        musicList,
    );
    function createController() {
        return new built.DialoguePlaybackController({
            mesTextElement: null,
            musicList,
            playbackSessionId: 'test-session',
            ensureActiveSession: () => 'renewed-session',
            isSessionActive: () => true,
        });
    }
    return { ...built, timers, errors, createController };
}

function voiceRequest(speaker, cacheKey, speechText) {
    return {
        cacheKey,
        text: `这是${speaker}的台词`,
        context_texts: ['轻声说话'],
        speaker,
        voiceId: '',
        speechText,
        ir_description: 'small_room',
        special_effects: 'soft_reverb',
        spatial: 'front',
        metadata: {
            type: 'VOICE',
            regex: 10,
            regex_start: speaker === '凯尔' ? 10 : 30,
            regex_end: speaker === '凯尔' ? 20 : 40,
            context: `这是${speaker}的台词`,
            speaker,
            voiceTier: speaker === '凯尔' ? 'brother' : 'sister',
        },
    };
}

function backgroundFixture() {
    const bgm = { type: 'Music', src: 'BGM-main', loop: true, regex: 0, url: 'blob:music' };
    const ambiance = { type: 'Ambiance', src: 'AMB-rain', loop: true, regex: 1, url: 'blob:rain' };
    const insideSfx = { type: 'SFX', src: 'SFX-glass', loop: false, regex: 15, regex_start: 15, url: 'blob:glass' };
    const outsideSfx = { type: 'SFX', src: 'SFX-distant', loop: false, regex: 28, regex_start: 28, url: 'blob:distant' };
    const loopingSfx = { type: 'SFX', src: 'SFX-heartbeat', loop: true, regex: 5, url: 'blob:heartbeat' };
    const waitingSfx = { type: 'SFX_WAIT', src: 'SFX-wait', regex: 18, url: 'blob:wait' };
    return { bgm, ambiance, insideSfx, outsideSfx, loopingSfx, waitingSfx };
}

test('bundle wiring defers only the interactive dialogue Fish branch and leaves static preparation intact', () => {
    assert.match(bundle, /import \{ shouldDeferFishDialogue as __shouldDeferFishDialogue, planLazyFishVoice as __planLazyFishVoice, isLazyFishVoiceItem as __isLazyFishVoiceItem, createLazyFishVoiceLoader as __createLazyFishVoiceLoader \} from "\.\/utils\/lazy-fish-dialogue\.js";/);
    assert.match(bundle, /const __lazyFishVoiceLoader = __createLazyFishVoiceLoader\(\{ requestFish: \(request\) => __fishDialogueRequest\(request\) \}\);/);
    assert.match(bundle, /function stopAllAudio\(marker2\) \{\s*__lazyFishVoiceLoader\.abortAll\(\);\s*playbackEpoch\+\+;/);

    const start = bundle.indexOf('if (__shouldDeferFishDialogue({ useDialogueMode, download, suppressPlayback })) {');
    assert.ok(start > 0, 'dialogue defer guard exists');
    const elseAt = bundle.indexOf('            enqueueTtsRequest(Promise.resolve().then(() => __fishDialogueRequest(requestData2)), requestData2.metadata, music.context);', start);
    assert.ok(elseAt > start, 'the original eager Fish submission remains in the guarded else branch');
    const branch = bundle.slice(start, elseAt);
    assert.doesNotMatch(branch, /__fishDialogueRequest|enqueueTtsRequest|restoreVoiceCacheItem|fetch\s*\(/, 'planning never calls Fish or touches the cache');
    assert.match(branch, /const lazyVoice = __planLazyFishVoice\(requestData2\);/);
    assert.match(branch, /lazyFishDialogueVoices\.push\(lazyVoice\);/);
    assert.match(branch, /finalMusicList\.push\(lazyVoice\);/);

    assert.match(bundle, /musicToCache\.push\(music\);/);
    assert.match(bundle, /finalMusicList\.push\(\.\.\.cachedStaticAudios\);/);
    assert.match(bundle, /await ensureAudiosAreCached\(musicToCache\);/);
    assert.match(bundle, /if \(finalMusicList\.length > 0 && lazyFishDialogueVoices\.length === 0\) \{\s*setPreparedMusicListCacheEntry/);
    assert.match(bundle, /musicList\.filter\(\(m\) => m && m\.type === "VOICE" && !m\.isNarration && \(m\.url \|\| __isLazyFishVoiceItem\(m\)\)\)/);
    assert.match(bundle, /if \(entry\.generatedTitle\) btn\.dataset\.generatedTitle = entry\.generatedTitle;/);
});

test('first button click synthesizes the tagged line, then plays it with the original BGM, ambience and local SFX', async () => {
    const requests = [];
    const layers = backgroundFixture();
    const tagged = '[sad][whispering]别走……<soft>求你</soft>';
    const kyle = planLazyFishVoice(voiceRequest('凯尔', 'fish:kyle', tagged));
    const elsa = planLazyFishVoice(voiceRequest('艾尔莎', 'fish:elsa', '[soft]我在这'));
    const regularVoice = { type: 'VOICE', src: 'VOICE-existing', url: 'blob:existing', regex_start: 50, regex_end: 60, speaker: '旁白' };
    const musicList = [layers.bgm, layers.ambiance, layers.loopingSfx, layers.insideSfx, layers.outsideSfx, layers.waitingSfx, kyle, elsa, regularVoice];
    const harness = makeHarness({
        musicList,
        async requestFish(request) {
            requests.push(request);
            return { audioUrl: 'blob:kyle-generated', cacheKey: request.cacheKey, speechText: request.speechText };
        },
    });
    const controller = harness.createController();
    const kyleButton = makeButton();
    kyleButton.dataset.defaultTitle = '点击生成并播放该句对白（凯尔）（Fish 按需合成，联动 BGM/环境音/音效）';
    kyleButton.dataset.generatedTitle = '播放该句对白（凯尔）（联动 BGM/环境音/音效）';
    controller.registerButton('kyle', kyleButton);

    const pressed = controller.togglePlayVoice('kyle', kyle);
    assert.equal(requests.length, 1, 'synthesis starts on the click only');
    assert.equal(requests[0].speechText, tagged);
    assert.equal(kyleButton.classList.contains('is-loading'), true);
    assert.match(kyleButton.title, /正在生成这句 Fish 配音/);
    assert.equal(harness.played.length, 0, 'playback waits for a real audio URL');
    assert.deepEqual(harness.seekCuts, [{ targetGlobalIndex: 10, playingBefore: [] }], 'the old audio is cut before synthesis starts');

    await pressed;
    assert.equal(kyle.url, 'blob:kyle-generated');
    assert.equal(kyleButton.dataset.defaultTitle, '播放该句对白（凯尔）（联动 BGM/环境音/音效）');
    assert.equal(harness.played.length, 1);
    const { targetIdx, slice, sessionId } = harness.played[0];
    assert.equal(targetIdx, 10);
    assert.equal(sessionId, 'test-session');
    assert.ok(slice.includes(kyle), 'the original planned object is played after receiving its URL');
    assert.ok(slice.includes(layers.bgm), 'BGM stays in the clicked line playback slice');
    assert.ok(slice.includes(layers.ambiance), 'ambience stays in the clicked line playback slice');
    assert.ok(slice.includes(layers.loopingSfx), 'looping SFX keeps its existing playback semantics');
    const inside = slice.find(item => item.src === 'SFX-glass');
    assert.ok(inside, 'a local one-shot SFX inside the line is retained');
    assert.equal(inside.regex_start, 10, 'local SFX is rebased to the clicked line just like the existing controller');
    assert.equal(slice.some(item => item.src === 'SFX-distant'), false, 'unrelated later one-shot SFX stays out of this line');
    assert.equal(slice.some(item => item.src === 'SFX-wait'), false, 'SFX_WAIT keeps existing slice exclusion');
    assert.equal(slice.includes(elsa), false, 'other deferred voices are not synthesized or played');
    assert.equal(slice.includes(regularVoice), false);
    assert.equal(kyle.lazyFishDialogue.request.speechText, tagged, 'the request keeps its original expressive directions');

    await controller.togglePlayVoice('kyle', kyle);
    await controller.togglePlayVoice('kyle', kyle);
    assert.equal(requests.length, 1, 'replaying the generated line never resubmits it');
    assert.equal(harness.played.length, 2);
    assert.equal(harness.played[1].slice.includes(kyle), true);
});

test('already prepared regular voices keep direct playback and never enter lazy Fish synthesis', async () => {
    let calls = 0;
    const ordinary = { type: 'VOICE', src: 'VOICE-regular', url: 'blob:already-ready', regex: 10, regex_start: 10, regex_end: 20, speaker: '普通音色' };
    const harness = makeHarness({
        musicList: [ordinary],
        async requestFish() { calls++; throw new Error('must not be called'); },
    });
    const controller = harness.createController();
    controller.registerButton('ordinary', makeButton());
    await controller.togglePlayVoice('ordinary', ordinary);
    assert.equal(calls, 0);
    assert.equal(harness.played.length, 1);
    assert.equal(harness.played[0].slice.includes(ordinary), true);
});

test('switching to another voice cancels the pending Fish request and its late rejection never plays or sticks', async () => {
    const requests = [];
    const kyle = planLazyFishVoice(voiceRequest('凯尔', 'fish:kyle', '[sad]别走'));
    const elsa = planLazyFishVoice(voiceRequest('艾尔莎', 'fish:elsa', '[soft]在这'));
    const harness = makeHarness({
        musicList: [kyle, elsa],
        requestFish(request) {
            requests.push(request);
            if (requests.length === 1) {
                return new Promise((_resolve, reject) => {
                    request.signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true });
                });
            }
            return Promise.resolve({ audioUrl: 'blob:elsa-generated', cacheKey: request.cacheKey, speechText: request.speechText });
        },
    });
    const controller = harness.createController();
    const kyleButton = makeButton();
    const elsaButton = makeButton();
    controller.registerButton('kyle', kyleButton);
    controller.registerButton('elsa', elsaButton);
    const first = controller.togglePlayVoice('kyle', kyle);
    assert.equal(requests.length, 1);
    const second = controller.togglePlayVoice('elsa', elsa);
    assert.equal(requests[0].signal.aborted, true, 'leaving the loading button aborts the old request');
    assert.equal(requests.length, 2);
    await Promise.all([first, second]);
    assert.equal(kyle.url, null);
    assert.equal(kyleButton.classList.contains('is-loading'), false);
    assert.equal(kyleButton.classList.contains('is-error'), false);
    assert.equal(elsa.url, 'blob:elsa-generated');
    assert.equal(harness.played.length, 1);
    assert.equal(harness.played[0].slice.includes(elsa), true);
    assert.equal(harness.played[0].slice.includes(kyle), false);
});

test('stop-all during synthesis aborts the request, clears the loading button, and never starts playback', async () => {
    const requests = [];
    const kyle = planLazyFishVoice(voiceRequest('凯尔', 'fish:kyle', '[sad]别走'));
    const harness = makeHarness({
        musicList: [kyle],
        requestFish(request) {
            requests.push(request);
            return new Promise((_resolve, reject) => {
                request.signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), { once: true });
            });
        },
    });
    const controller = harness.createController();
    const button = makeButton();
    controller.registerButton('kyle', button);
    const pending = controller.togglePlayVoice('kyle', kyle);
    assert.equal(requests.length, 1);
    harness.stopAllAudio();
    assert.equal(requests[0].signal.aborted, true);
    await pending;
    assert.equal(kyle.url, null);
    assert.equal(harness.played.length, 0);
    assert.equal(controller.isPlaying, false);
    assert.equal(controller._activeBtnId, null);
    assert.equal(button.classList.contains('is-loading'), false);
    assert.equal(button.classList.contains('is-error'), false);
    assert.equal(button.innerHTML, 'play');
});

test('synthesis failure is shown on the button, leaves it retryable, and a later click can succeed', async () => {
    let attempts = 0;
    const kyle = planLazyFishVoice(voiceRequest('凯尔', 'fish:kyle', '[sad]别走'));
    const harness = makeHarness({
        musicList: [kyle],
        requestFish(request) {
            attempts++;
            if (attempts === 1) return Promise.reject(new Error('synthetic provider failure'));
            return Promise.resolve({ audioUrl: 'blob:retry-success', cacheKey: request.cacheKey, speechText: request.speechText });
        },
    });
    const controller = harness.createController();
    const button = makeButton();
    controller.registerButton('kyle', button);
    await controller.togglePlayVoice('kyle', kyle);
    assert.equal(attempts, 1);
    assert.equal(kyle.url, null);
    assert.equal(harness.played.length, 0);
    assert.equal(button.classList.contains('is-error'), true);
    assert.match(button.title, /生成失败: synthetic provider failure/);
    assert.equal(harness.timers.size, 1, 'the existing error-to-idle timer is scheduled');

    await controller.togglePlayVoice('kyle', kyle);
    assert.equal(attempts, 2);
    assert.equal(kyle.url, 'blob:retry-success');
    assert.equal(harness.played.length, 1);
    assert.equal(button.classList.contains('is-error'), false);
    assert.equal(harness.timers.size, 0, 'entering loading clears the previous error timer');
});

test('switching from a playing line to an uncached line stops the old voice before synthesis, keeping BGM and ambience alive', async () => {
    const requests = [];
    let releaseElsa;
    const layers = backgroundFixture();
    const kyle = planLazyFishVoice(voiceRequest('凯尔', 'fish:kyle', '[sad]别走'));
    const elsa = planLazyFishVoice(voiceRequest('艾尔莎', 'fish:elsa', '[soft]在这'));
    const musicList = [layers.bgm, layers.ambiance, layers.insideSfx, elsa, kyle];
    const harness = makeHarness({
        musicList,
        requestFish(request) {
            requests.push(request);
            if (requests.length === 1) return Promise.resolve({ audioUrl: 'blob:kyle-generated', cacheKey: request.cacheKey, speechText: request.speechText });
            return new Promise(resolve => { releaseElsa = () => resolve({ audioUrl: 'blob:elsa-generated', cacheKey: request.cacheKey, speechText: request.speechText }); });
        },
    });
    const controller = harness.createController();
    const kyleButton = makeButton();
    const elsaButton = makeButton();
    controller.registerButton('kyle', kyleButton);
    controller.registerButton('elsa', elsaButton);
    await controller.togglePlayVoice('kyle', kyle);
    assert.equal(harness.played.length, 1);
    assert.equal(harness.getPlayingList().hasOwnProperty('VOICE-凯尔'), true);
    assert.equal(harness.getPlayingList().hasOwnProperty('BGM-main'), true);
    assert.equal(harness.getPlayingList().hasOwnProperty('AMB-rain'), true);

    const switching = controller.togglePlayVoice('elsa', elsa);
    assert.equal(requests.length, 2, 'the next line waits for its synthesis');
    assert.equal(elsa.url, null);
    assert.equal(harness.played.length, 1, 'the next line has not started playback yet');
    assert.equal(harness.getPlayingList().hasOwnProperty('VOICE-凯尔'), false, 'the old voice is stopped immediately on switching');
    assert.equal(harness.getPlayingList().hasOwnProperty('BGM-main'), true, 'BGM is not cut just because the next voice is still generating');
    assert.equal(harness.getPlayingList().hasOwnProperty('AMB-rain'), true, 'ambience is not cut just because the next voice is still generating');
    assert.deepEqual(harness.seekCuts.at(-1), { targetGlobalIndex: 30, playingBefore: ['BGM-main', 'AMB-rain', 'SFX-glass', 'VOICE-凯尔'] });

    releaseElsa();
    await switching;
    assert.equal(elsa.url, 'blob:elsa-generated');
    assert.equal(harness.played.length, 2);
    assert.equal(harness.played[1].slice.includes(elsa), true);
    assert.ok(harness.played[1].slice.includes(layers.bgm));
    assert.ok(harness.played[1].slice.includes(layers.ambiance));
});
