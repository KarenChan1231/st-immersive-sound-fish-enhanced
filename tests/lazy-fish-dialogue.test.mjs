import assert from 'node:assert/strict';
import test from 'node:test';

import {
    createLazyFishVoiceLoader,
    isLazyFishVoiceItem,
    planLazyFishVoice,
    shouldDeferFishDialogue,
} from '../utils/lazy-fish-dialogue.js';

const taggedText = '[sad][whispering]“别走……<soft>求你</soft>”';

function sampleRequest(overrides = {}) {
    return {
        cacheKey: 'fish:planned-key',
        text: '“别走……求你”',
        context_texts: ['压低声音，带着哭腔'],
        speaker: '凯尔',
        voiceId: '',
        speechText: taggedText,
        ir_description: 'small_room',
        special_effects: 'reverb',
        spatial: 'front',
        metadata: {
            type: 'VOICE',
            regex: 3,
            regex_start: 10,
            regex_end: 24,
            context: '“别走……求你”',
            speaker: '凯尔',
            voiceSource: 'bound',
            voiceTier: 'brother',
            fish_text: taggedText,
            volume: 80,
        },
        ...overrides,
    };
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

test('only interactive dialogue defers Fish; player, karaoke, passive and export keep eager planning', () => {
    assert.equal(shouldDeferFishDialogue({ useDialogueMode: true }), true);
    assert.equal(shouldDeferFishDialogue({ useDialogueMode: true, download: false, suppressPlayback: false }), true);
    for (const options of [
        { useDialogueMode: false },
        { useDialogueMode: true, download: true },
        { useDialogueMode: true, suppressPlayback: true },
        {},
    ]) {
        assert.equal(shouldDeferFishDialogue(options), false, JSON.stringify(options));
    }
});

test('planning creates a playable-shaped VOICE entry while keeping the exact Fish request and direction tags', () => {
    const request = sampleRequest();
    const planned = planLazyFishVoice(request);

    assert.equal(isLazyFishVoiceItem(planned), true);
    assert.equal(isLazyFishVoiceItem({ ...planned, lazyFishDialogue: undefined }), false);
    assert.equal(planned.type, 'VOICE');
    assert.equal(planned.url, null);
    assert.equal(planned.src, 'VOICE-凯尔');
    assert.equal(planned.cacheKey, 'fish:planned-key');
    assert.equal(planned.text, '“别走……求你”');
    assert.equal(planned.speedTextLen, '“别走……求你”'.length);
    assert.equal(planned.volume, 80);
    assert.equal(planned.ir_description, 'small_room');
    assert.equal(planned.special_effects, 'reverb');
    assert.equal(planned.spatial, 'front');
    assert.equal(planned.regex_start, 10);
    assert.equal(planned.regex_end, 24);
    assert.strictEqual(planned.lazyFishDialogue.request, request);
    assert.equal(planned.lazyFishDialogue.request.speechText, taggedText);
    assert.equal(planned.lazyFishDialogue.request.metadata.fish_text, taggedText);
    assert.equal(planned.lazyFishDialogue.request.metadata.voiceTier, 'brother');
    assert.equal('lazyFishDialogue' in request, false, 'planning does not mutate the caller request');
    assert.equal(request.metadata.url, undefined);
});

test('planning alone sends nothing; the first explicit load submits once and attaches the result in place', async () => {
    const calls = [];
    const loader = createLazyFishVoiceLoader({
        async requestFish(request) {
            calls.push(request);
            return {
                audioUrl: 'blob:fish-first-click',
                cacheKey: request.cacheKey,
                speechText: taggedText,
            };
        },
    });
    const planned = planLazyFishVoice(sampleRequest());
    assert.equal(calls.length, 0);
    assert.equal(planned.url, null);

    const loaded = await loader.load(planned);
    assert.equal(calls.length, 1);
    assert.strictEqual(loaded, planned);
    assert.equal(loaded.url, 'blob:fish-first-click');
    assert.equal(loaded.audioUrl, 'blob:fish-first-click');
    assert.equal(loaded.cacheKey, 'fish:planned-key');
    assert.equal(loaded.speechText, taggedText);
    assert.equal(loaded.lazyFishDialogue.state, 'ready');
    assert.equal(calls[0].speechText, taggedText);
    assert.equal(calls[0].text, '“别走……求你”');
    assert.equal(calls[0].context_texts[0], '压低声音，带着哭腔');
    assert.equal(calls[0].ir_description, 'small_room');
    assert.equal(calls[0].special_effects, 'reverb');
    assert.equal(calls[0].spatial, 'front');
    assert.equal(calls[0].signal instanceof AbortSignal, true);

    const again = await loader.load(planned);
    assert.strictEqual(again, planned);
    assert.equal(calls.length, 1, 'an already synthesized/restored entry replays without resubmitting');
});

test('a failed synthesis leaves no URL and the next click retries successfully', async () => {
    let attempts = 0;
    const loader = createLazyFishVoiceLoader({
        async requestFish() {
            attempts++;
            if (attempts === 1) throw new Error('synthetic provider failure');
            return { audioUrl: 'blob:retry-ok', speechText: 'normalized response text' };
        },
    });
    const planned = planLazyFishVoice(sampleRequest());
    await assert.rejects(loader.load(planned), /synthetic provider failure/);
    assert.equal(planned.url, null);
    assert.equal(planned.lazyFishDialogue.state, 'idle');
    assert.equal(planned.lazyFishDialogue.request.speechText, taggedText);

    await loader.load(planned);
    assert.equal(attempts, 2);
    assert.equal(planned.url, 'blob:retry-ok');
    assert.equal(planned.speechText, 'normalized response text');
    assert.equal(planned.lazyFishDialogue.request.speechText, taggedText, 'the original tagged request stays available');
});

test('a missing audio URL is an error rather than a fake cached success', async () => {
    let calls = 0;
    const loader = createLazyFishVoiceLoader({
        async requestFish() {
            calls++;
            return calls === 1 ? { audioUrl: '' } : { audioUrl: 'blob:real-audio' };
        },
    });
    const planned = planLazyFishVoice(sampleRequest());
    await assert.rejects(loader.load(planned), /没有返回可播放的音频/);
    assert.equal(planned.url, null);
    assert.equal(planned.lazyFishDialogue.state, 'idle');
    await loader.load(planned);
    assert.equal(planned.url, 'blob:real-audio');
});

test('cancellation reaches Fish and a late result is never attached after abort', async () => {
    const pending = deferred();
    let capturedSignal;
    const loader = createLazyFishVoiceLoader({
        requestFish(request) {
            capturedSignal = request.signal;
            return pending.promise;
        },
    });
    const planned = planLazyFishVoice(sampleRequest());
    const external = new AbortController();
    const loading = loader.load(planned, { signal: external.signal });
    assert.equal(capturedSignal.aborted, false);
    external.abort();
    assert.equal(capturedSignal.aborted, true, 'the controller signal is forwarded to the Fish request');
    pending.resolve({ audioUrl: 'blob:late-result', cacheKey: 'late' });
    await assert.rejects(loading, error => error.name === 'AbortError');
    assert.equal(planned.url, null);
    assert.equal(planned.audioUrl, undefined);
    assert.equal(planned.lazyFishDialogue.state, 'idle');
});

test('stop-all cancels every in-flight lazy voice without touching fresh planned entries', async () => {
    const requests = [];
    const loader = createLazyFishVoiceLoader({
        requestFish(request) {
            const pending = deferred();
            requests.push({ request, pending });
            return pending.promise;
        },
    });
    const first = planLazyFishVoice(sampleRequest({ cacheKey: 'first' }));
    const second = planLazyFishVoice(sampleRequest({ cacheKey: 'second' }));
    const untouched = planLazyFishVoice(sampleRequest({ cacheKey: 'later' }));
    const firstLoad = loader.load(first);
    const secondLoad = loader.load(second);
    assert.equal(requests.length, 2);
    assert.equal(requests.every(entry => entry.request.signal.aborted === false), true);
    loader.abortAll();
    assert.equal(requests.every(entry => entry.request.signal.aborted === true), true);
    for (const { pending } of requests) pending.resolve({ audioUrl: 'blob:should-not-stick' });
    await assert.rejects(firstLoad, error => error.name === 'AbortError');
    await assert.rejects(secondLoad, error => error.name === 'AbortError');
    assert.equal(first.url, null);
    assert.equal(second.url, null);
    assert.equal(untouched.url, null);
    const lateLoad = loader.load(untouched);
    assert.equal(requests.length, 3);
    requests.at(-1).pending.resolve({ audioUrl: 'blob:later-ok' });
    await lateLoad;
    assert.equal(untouched.url, 'blob:later-ok');
});
