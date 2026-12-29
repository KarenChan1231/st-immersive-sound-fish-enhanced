import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { planLazyFishVoice } from '../utils/lazy-fish-dialogue.js';
import {
    buildDialogueSnapshot,
    createDialogueSnapshotStore,
    getDialogueSnapshotStorageKey,
    reviveDialogueSnapshot,
} from '../utils/dialogue-snapshot.js';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const EXT = 'st-immersive-sound';
const TAGGED = '[sad][whispering]别走……<soft>求你</soft>';

function fishRequest(overrides = {}) {
    return {
        cacheKey: 'fish:planned-key', text: '别走……求你', context_texts: ['轻声说话'], speaker: '凯尔', speechText: TAGGED,
        ir_description: 'small_room', special_effects: 'soft_reverb', spatial: 'front',
        metadata: { type: 'VOICE', regex: 12, regex_start: 12, regex_end: 18, context: '别走……求你', speaker: '凯尔', voiceTier: 'brother' },
        ...overrides,
    };
}

function soundscape() {
    return [
        { type: 'Music', src: 'BGM-rain', url: 'https://cdn.example.test/rain.mp3', loop: true, volume: 37, regex: 0, regex_start: 0 },
        { type: 'Ambiance', src: 'AMB-fire', url: '/user/files/fire.mp3', loop: true, volume: 21, regex: 1 },
        { type: 'SFX', src: 'SFX-glass', url: '/user/files/glass.mp3', volume: 65, regex: 13, regex_start: 13 },
        { type: 'SFX_WAIT', src: 'SFX-beat', url: './sounds/heartbeat.mp3', volume: 50, regex: 16 },
        planLazyFishVoice(fishRequest()),
    ];
}

function existingIdentity(ctx, mesId) {
    return {
        chatId: String(ctx.chatId), participantId: String(ctx.characterId),
        mesId, rawMesText: ctx.chat[mesId].mes,
    };
}

function fakeContainer(mesId) {
    return {
        mesId, hasButton: false, domText: '',
        closest(selector) {
            if (selector !== '.mes') return null;
            return { getAttribute: name => name === 'mesid' ? String(mesId) : null };
        },
        querySelector() { return this.hasButton ? { native: true } : null; },
    };
}

function memoryStore() {
    const records = new Map();
    const removed = [];
    const store = {
        records, removed, saveCalls: [], loadCalls: 0, listCalls: 0, rejectSave: false, beforeSave: null,
        async save(snapshot) {
            store.saveCalls.push(snapshot);
            if (store.beforeSave) await store.beforeSave(snapshot);
            if (store.rejectSave) return false;
            records.set(snapshot.storageKey, structuredClone(snapshot));
            return true;
        },
        async load(identity) {
            store.loadCalls++;
            return structuredClone(records.get(getDialogueSnapshotStorageKey(identity)) || null);
        },
        async listForChat(chatId, participantId) {
            store.listCalls++;
            return [...records.values()].filter(item => item.identity.chatId === chatId && item.identity.participantId === participantId).map(item => structuredClone(item));
        },
        async removeIdentity(identity) {
            const key = getDialogueSnapshotStorageKey(identity);
            removed.push(key);
            records.delete(key);
        },
    };
    return store;
}

function makeRuntimeHarness({ ctx, settings = { enable_plugin: true, playback_mode: 'dialogue' }, store = memoryStore() } = {}) {
    const identityStart = bundle.indexOf('function getDialogueMessageIdentity(mesTextElement) {');
    const identityEnd = bundle.indexOf('function dropDialogueMountRecord', identityStart);
    const runtimeStart = bundle.indexOf('var __dialogueSnapshotRecovery =');
    const runtimeEnd = bundle.indexOf('try {\n  await ensureToneLoaded();', runtimeStart);
    assert.ok(identityStart > 0 && identityEnd > identityStart && runtimeStart > identityEnd && runtimeEnd > runtimeStart);
    const build = new Function(
        'getContext4', 'extension_settings45', 'resolvePlaybackMode', 'dialogueRecordByContainer', 'containerControllers',
        '__createDialogueSnapshotStore', '__buildDialogueSnapshot', '__reviveDialogueSnapshot', '__getDialogueSnapshotStorageKey',
        '_vcRememberDirective', 'mountDialogueButtons', 'activeImmersiveSoundSessionId', 'renewActiveImmersiveSoundSession',
        'isImmersiveSoundSessionActive', 'document', 'console', 'setTimeout', 'clearTimeout', 'eventSource11', 'event_types2', 'MutationObserver',
        `const extensionName = "st-immersive-sound";
         const BTN_CLASS = "st-is-dialogue-play-btn";
         ${bundle.slice(identityStart, identityEnd)}
         var __dialogueSnapshotStore = __createDialogueSnapshotStore();
         ${bundle.slice(runtimeStart, runtimeEnd)}
         return { getDialogueMessageIdentity, __dialogueSnapshotsEnabled, __isDialogueMessageStable, __persistDialogueSoundscape,
           __restoreDialogueDirectiveFromSnapshot, hydrateDialogueSoundscapes, scheduleDialogueSoundscapeHydration,
           startDialogueSoundscapeRecovery, recovery: __dialogueSnapshotRecovery };`,
    );
    const timers = new Map();
    let nextTimer = 1;
    const events = new Map();
    const observers = [];
    const mounted = [];
    const remember = [];
    const logs = [];
    let containers = [];
    const runtime = build(
        () => ctx,
        { [EXT]: settings },
        value => value.playback_mode === 'lyrics' ? 'lyrics' : value.playback_mode === 'dialogue' ? 'dialogue' : 'karaoke',
        new WeakMap(), new WeakMap(),
        () => store,
        buildDialogueSnapshot, reviveDialogueSnapshot, getDialogueSnapshotStorageKey,
        (key, directive, context) => remember.push({ key, directive, context }),
        (container, musicList, options) => {
            mounted.push({ container, musicList, options });
            container.hasButton = true;
            return { mountedCount: musicList.filter(item => item.type === 'VOICE').length, totalVoices: musicList.filter(item => item.type === 'VOICE').length };
        },
        'session-restored', () => 'session-renewed', () => true,
        {
            querySelectorAll: selector => selector === '#chat .mes_text' ? containers : [],
            querySelector: selector => selector === '#chat' ? { chatRoot: true } : null,
            body: { bodyRoot: true },
        },
        { log(...args) { logs.push(args.join(' ')); }, warn(...args) { logs.push(args.join(' ')); }, info(...args) { logs.push(args.join(' ')); }, error(...args) { logs.push(args.join(' ')); } },
        (fn, delay) => { const id = nextTimer++; timers.set(id, { fn, delay }); return id; },
        id => timers.delete(id),
        { on(name, fn) { events.set(name, fn); } },
        {
            CHAT_CHANGED: 'chat-changed', MESSAGE_RECEIVED: 'message-received', MESSAGE_EDITED: 'message-edited', MESSAGE_DELETED: 'message-deleted',
            MESSAGE_SWIPED: 'message-swiped', CHARACTER_MESSAGE_RENDERED: 'character-rendered', USER_MESSAGE_RENDERED: 'user-rendered',
            MESSAGE_UPDATED: 'message-updated', GENERATION_ENDED: 'generation-ended', GENERATION_STOPPED: 'generation-stopped',
        },
        class { constructor(callback) { this.callback = callback; observers.push(this); } observe() {} disconnect() {} },
    );
    return { runtime, store, ctx, settings, timers, events, observers, mounted, remember, logs, setContainers: list => { containers = list; } };
}

test('bundle wiring persists only complete dialogue soundscapes and restores from snapshot before the LLM', () => {
    assert.match(bundle, /import \{ createDialogueSnapshotStore as __createDialogueSnapshotStore, buildDialogueSnapshot as __buildDialogueSnapshot, reviveDialogueSnapshot as __reviveDialogueSnapshot, getDialogueSnapshotStorageKey as __getDialogueSnapshotStorageKey \} from "\.\/utils\/dialogue-snapshot\.js";/);
    assert.match(bundle, /const __dialogueSnapshotStore = __createDialogueSnapshotStore\(\);/);
    const forced = bundle.slice(bundle.indexOf('if (forceLlm) {'), bundle.indexOf('let matchedCacheKey = null;'));
    assert.match(forced, /await __dialogueSnapshotStore\.removeIdentity\(snapshotIdentity\)/);
    assert.match(bundle, /const savedDirective = await __restoreDialogueDirectiveFromSnapshot\(info\.container, preciseText\);/);
    assert.match(bundle, /const eventNamesToWatch = \[\s*"CHAT_CHANGED", "MESSAGE_RECEIVED", "MESSAGE_EDITED", "MESSAGE_DELETED", "MESSAGE_SWIPED",\s*"CHARACTER_MESSAGE_RENDERED", "USER_MESSAGE_RENDERED", "MESSAGE_UPDATED", "GENERATION_ENDED", "GENERATION_STOPPED"\s*\];/);
    assert.match(bundle, /void __persistDialogueSoundscape\(mesTextElement, musicList, mestxt\);/);
    assert.ok(bundle.indexOf('startDialogueSoundscapeRecovery();') > bundle.indexOf('await __persistDialogueSoundscape') - 20000);
});

test('stability gate rejects streaming, edited, deleted and mismatched messages', () => {
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: null, chat: [{ mes: '原始正文' }, { mes: '旧消息' }] };
    const rt = makeRuntimeHarness({ ctx });
    const [first, last] = [fakeContainer(0), fakeContainer(1)];
    assert.equal(rt.runtime.__isDialogueMessageStable(first, '原始正文'), true);
    assert.equal(rt.runtime.__isDialogueMessageStable(first, '原始正文 '), false);
    ctx.streamingProcessor = {};
    assert.equal(rt.runtime.__isDialogueMessageStable(last, '旧消息'), false, 'the streaming last message is incomplete');
    assert.equal(rt.runtime.__isDialogueMessageStable(first, '原始正文'), true, 'earlier complete messages remain eligible');
    ctx.streamingProcessor = null;
    ctx.chat[0].mes = '原文已编辑';
    assert.equal(rt.runtime.__isDialogueMessageStable(first, '原始正文'), false);
    ctx.chat.splice(0, 1);
    assert.equal(rt.runtime.__isDialogueMessageStable(first, '原文已编辑'), false);
});

test('completed dialogue saves pending Fish tags plus BGM/ambience/SFX and a later fresh runtime restores buttons offline', async () => {
    const raw = '<p>原文含 Fish 标签的正文</p>';
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: null, chat: [{ mes: raw, swipe_id: 0 }] };
    const first = makeRuntimeHarness({ ctx });
    const container = fakeContainer(0);
    const source = soundscape();
    assert.equal(await first.runtime.__persistDialogueSoundscape(container, source, '<MUSIC_rain/>[sad]别走'), true);
    assert.equal(first.store.records.size, 1);
    assert.equal(first.remember.length, 1);
    assert.equal(first.remember[0].key, raw);
    assert.match(first.remember[0].directive, /<MUSIC_rain\/>/);
    const saved = [...first.store.records.values()][0];
    assert.equal(saved.directiveText.includes('[sad]'), true);
    assert.deepEqual(saved.musicList.map(item => item.src), ['BGM-rain', 'AMB-fire', 'SFX-glass', 'SFX-beat', 'VOICE-凯尔']);
    assert.equal(saved.musicList.find(item => item.lazyFishDialogue).lazyFishDialogue.request.speechText, TAGGED);

    // Page reload: fresh runtime, fresh DOM/controller maps, same IndexedDB contents.
    const second = makeRuntimeHarness({ ctx, store: first.store });
    const rebuiltContainer = fakeContainer(0);
    second.setContainers([rebuiltContainer]);
    const restoredCount = await second.runtime.hydrateDialogueSoundscapes();
    assert.equal(restoredCount, 1, second.logs.join('\n'));
    assert.equal(second.mounted.length, 1);
    const restored = second.mounted[0];
    assert.equal(restored.container, rebuiltContainer);
    assert.equal(restored.options.playbackSessionId, 'session-restored');
    assert.deepEqual(restored.musicList.map(item => item.src), ['BGM-rain', 'AMB-fire', 'SFX-glass', 'SFX-beat', 'VOICE-凯尔']);
    assert.deepEqual(restored.musicList.slice(0, 4).map(item => [item.type, item.url, item.volume]), [
        ['Music', 'https://cdn.example.test/rain.mp3', 37], ['Ambiance', '/user/files/fire.mp3', 21],
        ['SFX', '/user/files/glass.mp3', 65], ['SFX_WAIT', './sounds/heartbeat.mp3', 50],
    ]);
    const pending = restored.musicList[4];
    assert.equal(pending.url, null, 'hydration revives a button plan, not generated audio');
    assert.equal(pending.lazyFishDialogue.request.speechText, TAGGED);
    assert.equal(pending.lazyFishDialogue.request.context_texts[0], '轻声说话');
    assert.equal(second.remember.length, 0, 'hydrating does not rewrite or synthesize anything');
    assert.equal(await second.runtime.hydrateDialogueSoundscapes(), 0, 'healthy buttons are not mounted twice');
    assert.equal(second.mounted.length, 1);
});

test('persistence skips inactive modes, incomplete saves, changed raw text and stale hydration', async () => {
    const raw = '原文正文';
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: null, chat: [{ mes: raw }] };
    const lyrics = makeRuntimeHarness({ ctx, settings: { enable_plugin: true, playback_mode: 'lyrics' } });
    assert.equal(await lyrics.runtime.__persistDialogueSoundscape(fakeContainer(0), soundscape(), 'directive'), false);
    assert.equal(await lyrics.runtime.hydrateDialogueSoundscapes(), 0);
    assert.equal(lyrics.runtime.__isDialogueMessageStable, lyrics.runtime.__isDialogueMessageStable);

    ctx.streamingProcessor = { busy: true };
    const streaming = makeRuntimeHarness({ ctx });
    assert.equal(await streaming.runtime.__persistDialogueSoundscape(fakeContainer(0), soundscape(), 'directive'), false);
    assert.equal(streaming.store.saveCalls.length, 0);
    ctx.streamingProcessor = null;

    const changedMidSave = makeRuntimeHarness({ ctx });
    changedMidSave.store.beforeSave = async () => { ctx.chat[0].mes = `${raw}，在保存期间被编辑`; };
    assert.equal(await changedMidSave.runtime.__persistDialogueSoundscape(fakeContainer(0), soundscape(), 'directive'), false);
    assert.equal(changedMidSave.store.removed.length, 1);
    assert.equal(changedMidSave.remember.length, 0, 'stale raw text is never posted as a directive');
    changedMidSave.store.beforeSave = null;
    ctx.chat[0].mes = raw;

    const rejected = makeRuntimeHarness({ ctx });
    rejected.store.rejectSave = true;
    assert.equal(await rejected.runtime.__persistDialogueSoundscape(fakeContainer(0), soundscape(), 'directive'), false);
    assert.equal(rejected.remember.length, 0);

    const hydrated = makeRuntimeHarness({ ctx });
    const saved = buildDialogueSnapshot({ identity: existingIdentity(ctx, 0), musicList: soundscape(), directiveText: 'old directive' });
    await hydrated.store.save(saved);
    ctx.chat[0].mes = `${raw} changed after reload`;
    hydrated.setContainers([fakeContainer(0)]);
    assert.equal(await hydrated.runtime.hydrateDialogueSoundscapes(), 0, 'a changed message must not resurrect its old buttons');
    assert.equal(hydrated.mounted.length, 0);
});

test('recovery startup subscribes to chat lifecycle and coalesces redraws without polling', async () => {
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: null, chat: [{ mes: '完整正文' }] };
    const rt = makeRuntimeHarness({ ctx });
    rt.runtime.startDialogueSoundscapeRecovery();
    assert.equal(rt.events.size, 10);
    assert.equal(rt.observers.length, 1);
    assert.deepEqual([...rt.timers.values()].map(item => item.delay), [0, 650, 1800, 4000]);
    const before = rt.timers.size;
    rt.events.get('message-received')();
    assert.equal(rt.timers.size, before + 1);
    rt.events.get('message-received')();
    assert.equal(rt.timers.size, before + 1, 'multiple mutations within the debounce window schedule only one scan');
    rt.runtime.startDialogueSoundscapeRecovery();
    assert.equal(rt.events.size, 10, 'startup is idempotent');
});

function makePlaybackHarness(rt, overrides = {}) {
    const start = bundle.indexOf('async function runPlaybackLogic(info, preciseText, options = {}) {');
    const end = bundle.indexOf('\nfunction showActionBubble(', start);
    assert.ok(start > 0 && end > start, 'runPlaybackLogic source is present');
    const calls = {
        llm: [], generation: [], emitted: [], remembered: [], savedMain: [], clearedMemory: 0, clearedVoice: 0,
        clearedTts: 0, clearedSfx: 0, restorationLookups: 0, toasts: [],
    };
    const memoryCache = new Map();
    const hooks = {
        serverDirective: null,
        nextDirective: '<MUSIC_fresh/>新结果',
        afterLlm: null,
        ...overrides,
    };
    const settings = { regexTestMode: false, llmTestMode: false };
    const build = new Function(
        'getContext4', 'extension_settings45', 'extensionName', 'window', '__dialogueSnapshotsEnabled', '__isDialogueMessageStable',
        '__dialogueSnapshotStore', 'getDialogueMessageIdentity', '__restoreDialogueDirectiveFromSnapshot',
        'CharacterReadingMarker', 'mapRawRangesToDom', 'clear', '_vcClearAll', '_vcRememberDirective', 'has', 'get', 'set',
        'init_tts_cache', 'tts_cache_exports', 'init_recent_sfx_cache', 'recent_sfx_cache_exports', '_vcRestoreDirective',
        'toastr', 'floatBallStateManager', 'logManager', 'saveMainSfxConfigSession', 'eventSource9', 'GENERATION_audio',
        'LLM_EXECUTE', '$', 'saveSettingsDebounced25', 'console',
        `${bundle.slice(start, end)}
         return runPlaybackLogic;`,
    );
    const run = build(
        () => rt.ctx,
        { [EXT]: settings }, EXT, {},
        () => rt.runtime.__dialogueSnapshotsEnabled(), (container, raw) => rt.runtime.__isDialogueMessageStable(container, raw),
        rt.store, rt.runtime.getDialogueMessageIdentity, rt.runtime.__restoreDialogueDirectiveFromSnapshot,
        class { constructor(container) { this.container = container; } getCollectedText() { return this.container.domText; } destroy() {} },
        ranges => ranges,
        () => { calls.clearedMemory++; memoryCache.clear(); },
        () => { calls.clearedVoice++; },
        (key, directive, context) => calls.remembered.push({ key, directive, context }),
        key => memoryCache.has(key), key => memoryCache.get(key), (key, value) => memoryCache.set(key, value),
        () => {}, { clearTtsCache() { calls.clearedTts++; } },
        () => {}, { clearRecentSfxCache() { calls.clearedSfx++; } },
        async key => { calls.restorationLookups++; return hooks.serverDirective; },
        {
            info: message => calls.toasts.push({ type: 'info', message }),
            success: message => calls.toasts.push({ type: 'success', message }),
            error: message => calls.toasts.push({ type: 'error', message }),
        },
        { startLoading() {}, stopLoading() {} },
        { add() {} },
        entry => calls.savedMain.push(entry),
        { emit(name, payload) { calls.emitted.push({ name, payload }); } },
        async raw => {
            calls.generation.push(raw);
            return { promt: '<BASE_REGEX_CLEANED/>', removedRanges: [], cleanedMessage: `cleaned:${raw}` };
        },
        async (mestxt, options) => {
            calls.llm.push({ mestxt, options });
            if (hooks.afterLlm) hooks.afterLlm();
            return hooks.nextDirective;
        },
        () => ({ prop() {} }), () => {},
        { log() {}, warn() {}, error() {} },
    );
    return { run, calls, hooks, memoryCache, settings };
}

test('from-start replays the saved directive and planned soundscape without calling the LLM or Fish again', async () => {
    const raw = '原始正文，对白和音景都已生成。';
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: null, chat: [{ mes: raw }] };
    const rt = makeRuntimeHarness({ ctx });
    const container = fakeContainer(0);
    container.domText = '清洗并映射后的DOM文本';
    const snapshot = buildDialogueSnapshot({ identity: existingIdentity(ctx, 0), musicList: soundscape(), directiveText: '<MUSIC_rain/>[sad]别走' });
    await rt.store.save(snapshot);
    const page = makePlaybackHarness(rt);
    await page.run({ container }, raw, { fromStart: true });
    assert.equal(page.calls.llm.length, 0, 'refresh + from-start must not send the raw message to the LLM');
    assert.equal(page.calls.generation.length, 1, 'local text cleanup still runs');
    assert.equal(page.calls.emitted.length, 1);
    const playback = page.calls.emitted[0].payload;
    assert.equal(page.calls.emitted[0].name, 'st-immersive-sound:double-click');
    assert.equal(playback.rawMesText, raw);
    assert.equal(playback.fullMesText, '清洗并映射后的DOM文本');
    assert.equal(playback.mestxt, '<MUSIC_rain/>[sad]别走');
    assert.equal(playback.mesTextElement, container);
    assert.equal(page.memoryCache.get(raw), '<MUSIC_rain/>[sad]别走');
    assert.equal(page.calls.toasts.some(item => /正在生成音频指令|消息已发送到LLM/.test(item.message)), false);
    assert.equal(rt.store.records.has(snapshot.storageKey), true);

    await page.run({ container }, raw, { fromStart: true });
    assert.equal(page.calls.llm.length, 0);
    assert.equal(page.calls.emitted.length, 2);
    assert.equal(rt.store.loadCalls, 1, 'a warmed in-memory directive avoids even reopening IndexedDB');
});

test('server directive cache stays first choice and snapshot fallback runs only after a miss', async () => {
    const raw = '原始正文。';
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: null, chat: [{ mes: raw }] };
    const rt = makeRuntimeHarness({ ctx });
    const container = fakeContainer(0);
    container.domText = raw;
    await rt.store.save(buildDialogueSnapshot({ identity: existingIdentity(ctx, 0), musicList: soundscape(), directiveText: 'snapshot-directive' }));
    const page = makePlaybackHarness(rt, { serverDirective: 'server-directive' });
    await page.run({ container }, raw, { fromStart: true });
    assert.equal(page.calls.restorationLookups, 1);
    assert.equal(rt.store.loadCalls, 0);
    assert.equal(page.calls.llm.length, 0);
    assert.equal(page.calls.emitted[0].payload.mestxt, 'server-directive');
});

test('force LLM explicitly evicts only this snapshot, while a raw edit during generation never publishes stale results', async () => {
    const raw = '原始正文。';
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: null, chat: [{ mes: raw }, { mes: '另一条' }] };
    const rt = makeRuntimeHarness({ ctx });
    const container = fakeContainer(0);
    container.domText = raw;
    const other = buildDialogueSnapshot({ identity: existingIdentity(ctx, 1), musicList: soundscape(), directiveText: 'other-directive' });
    const target = buildDialogueSnapshot({ identity: existingIdentity(ctx, 0), musicList: soundscape(), directiveText: 'old-directive' });
    await rt.store.save(other);
    await rt.store.save(target);
    const page = makePlaybackHarness(rt, { serverDirective: 'server-directive', nextDirective: '<MUSIC_new/>new-directive', afterLlm: () => { ctx.chat[0].mes = `${raw} 已编辑`; } });
    await page.run({ container }, raw, { fromStart: true, forceLlm: true });
    assert.equal(page.calls.llm.length, 1, 'forcing a cache rebuild is the only route that calls the LLM here');
    assert.equal(page.calls.clearedMemory, 1);
    assert.equal(page.calls.clearedVoice, 1);
    assert.equal(page.calls.clearedTts, 1);
    assert.equal(page.calls.clearedSfx, 1);
    assert.equal(rt.store.removed.length, 1);
    assert.equal(rt.store.removed[0], target.storageKey);
    assert.equal(rt.store.records.has(other.storageKey), true, 'other messages and their snapshots stay intact');
    assert.equal(page.memoryCache.size, 0, 'results that finish after an edit are not cached');
    assert.equal(page.calls.emitted.length, 0, 'results that finish after an edit never start playback');
    assert.equal(page.calls.toasts.some(item => item.type === 'error'), false);
});

test('streaming source is never handed to the LLM during reload hydration or playback', async () => {
    const raw = '尚在流式生成的正文';
    const ctx = { chatId: 'chat-A', characterId: 'char-A', streamingProcessor: { active: true }, chat: [{ mes: raw }] };
    const rt = makeRuntimeHarness({ ctx });
    const container = fakeContainer(0);
    container.domText = raw;
    rt.setContainers([container]);
    assert.equal(await rt.runtime.hydrateDialogueSoundscapes(), 0);
    const page = makePlaybackHarness(rt);
    await page.run({ container }, raw, { fromStart: true });
    assert.equal(page.calls.llm.length, 0);
    assert.equal(page.calls.generation.length, 0);
    assert.equal(page.calls.emitted.length, 0);
    assert.equal(page.calls.clearedMemory, 0);
    assert.equal(page.memoryCache.size, 0);
});
