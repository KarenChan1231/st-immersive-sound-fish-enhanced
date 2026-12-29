import assert from 'node:assert/strict';
import test from 'node:test';

import { planLazyFishVoice } from '../utils/lazy-fish-dialogue.js';
import {
    DIALOGUE_SNAPSHOT_DB,
    DIALOGUE_SNAPSHOT_MAX_DIRECTIVE_CHARS,
    DIALOGUE_SNAPSHOT_SCHEMA,
    DIALOGUE_SNAPSHOT_STORE,
    DIALOGUE_SNAPSHOT_VERSION,
    buildDialogueSnapshot,
    createDialogueSnapshotStore,
    getDialogueSnapshotStorageKey,
    reviveDialogueSnapshot,
} from '../utils/dialogue-snapshot.js';

const identity = { chatId: 'chat-A', participantId: 'seraphina', mesId: 7, rawMesText: '<p>原文正文</p>' };
const tagged = '[sad][whispering]别走……<soft>求你</soft>';

function fishRequest(overrides = {}) {
    return {
        cacheKey: 'fish:raw-plan-key',
        text: '别走……求你',
        context_texts: ['轻声说话'],
        speaker: '凯尔',
        speechText: tagged,
        ir_description: 'small_room',
        special_effects: 'soft_reverb',
        spatial: 'front',
        metadata: {
            type: 'VOICE', regex: 12, regex_start: 12, regex_end: 18, context: '别走……求你',
            speaker: '凯尔', voiceSource: 'bound', voiceTier: 'brother', context_texts: ['轻声说话'],
            audioBuffer: new ArrayBuffer(8), audioBlob: new Blob(['secret audio']), signal: new AbortController().signal,
        },
        ...overrides,
    };
}

function mediaFixture() {
    const fish = planLazyFishVoice(fishRequest());
    fish.lazyFishDialogue.request.transientBuffer = new ArrayBuffer(16);
    fish.lazyFishDialogue.request.onProgress = () => {};
    return [
        { type: 'Music', src: 'BGM-rain', url: 'https://cdn.example.test/bgm.mp3?x=1', loop: true, volume: 37, regex: 0, regex_start: 0, regex_end: 2, audioBuffer: new ArrayBuffer(4) },
        { type: 'Ambiance', src: 'AMB-fire', url: '/user/files/ambiance.mp3', loop: true, volume: 21, regex: 1 },
        { type: 'SFX', src: 'SFX-glass', url: 'data:audio/mpeg;base64,AAAA', volume: 65, regex: 13 },
        { type: 'SFX_WAIT', src: 'SFX-beat', url: './sounds/heartbeat.mp3', volume: 50, regex: 16 },
        { type: 'Music', src: 'BGM-temp', url: 'blob:https://example.test/not-persistent', regex: 0 },
        { type: 'SFX', src: 'SFX-evil', url: 'javascript:alert(1)', regex: 2 },
        { type: 'SFX', src: 'SFX-tts', url: 'tts-preview-3', regex: 2 },
        fish,
        { type: 'VOICE', src: 'VOICE-cached-url', url: 'https://cdn.example.test/voice.mp3', speaker: '艾尔莎', regex_start: 19, regex_end: 24 },
        { type: 'VOICE', src: 'VOICE-transient', url: 'blob:https://example.test/voice', speaker: '艾尔莎', regex_start: 25, regex_end: 28 },
        { type: 'VOICE', src: 'VOICE-narration', isNarration: true, url: '/user/files/narration.mp3', regex_start: 0, regex_end: 4 },
    ];
}

function cleanSnapshot() {
    const snapshot = buildDialogueSnapshot({ identity, musicList: mediaFixture(), directiveText: '<MUSIC_rain/>[sad]别走', now: 123456 });
    assert.ok(snapshot);
    return snapshot;
}

test('snapshot keys are deterministic and scoped to chat, participant, message and exact raw text', () => {
    const first = getDialogueSnapshotStorageKey(identity);
    assert.match(first, /^dialogue:v1:[a-f0-9]{64}$/);
    assert.equal(getDialogueSnapshotStorageKey({ ...identity }), first);
    assert.equal(first.includes('原文'), false);
    assert.notEqual(getDialogueSnapshotStorageKey({ ...identity, rawMesText: `${identity.rawMesText}!` }), first);
    assert.notEqual(getDialogueSnapshotStorageKey({ ...identity, mesId: 8 }), first);
    assert.notEqual(getDialogueSnapshotStorageKey({ ...identity, chatId: 'chat-B' }), first);
    assert.notEqual(getDialogueSnapshotStorageKey({ ...identity, participantId: 'kyle' }), first);
    assert.equal(getDialogueSnapshotStorageKey({ ...identity, rawMesText: undefined }), null);
    assert.equal(getDialogueSnapshotStorageKey({ ...identity, mesId: -1 }), null);
    assert.equal(getDialogueSnapshotStorageKey({ ...identity, rawLength: 1 }), null);
});

test('snapshot keeps Fish request text and expressive tags, static sound layers, and reusable voice URLs only', () => {
    const original = mediaFixture();
    const built = buildDialogueSnapshot({ identity, musicList: original, directiveText: '<MUSIC_rain/>[sad]别走', now: 123456 });
    assert.equal(built.schema, DIALOGUE_SNAPSHOT_SCHEMA);
    assert.equal(built.version, DIALOGUE_SNAPSHOT_VERSION);
    assert.equal(built.savedAt, 123456);
    assert.equal(built.identity.rawMesText, undefined, 'raw prose is represented by its digest, not duplicated in identity');
    assert.equal(built.identity.rawDigest.length, 64);
    assert.deepEqual(built.musicList.map(item => item.src), ['BGM-rain', 'AMB-fire', 'SFX-glass', 'SFX-beat', 'VOICE-凯尔', 'VOICE-cached-url']);
    assert.deepEqual(built.musicList.slice(0, 4).map(item => [item.type, item.volume]), [['Music', 37], ['Ambiance', 21], ['SFX', 65], ['SFX_WAIT', 50]]);
    const fish = built.musicList.find(item => item.type === 'VOICE' && item.lazyFishDialogue);
    assert.ok(fish);
    assert.equal(fish.url, null);
    assert.equal(fish.lazyFishDialogue.request.speechText, tagged);
    assert.equal(fish.lazyFishDialogue.request.context_texts[0], '轻声说话');
    assert.equal(fish.lazyFishDialogue.request.ir_description, 'small_room');
    assert.equal(fish.lazyFishDialogue.request.special_effects, 'soft_reverb');
    assert.equal(fish.lazyFishDialogue.request.spatial, 'front');
    assert.equal(fish.lazyFishDialogue.request.transientBuffer, undefined);
    assert.equal(fish.lazyFishDialogue.request.onProgress, undefined);
    assert.equal(fish.lazyFishDialogue.request.metadata.audioBuffer, undefined);
    assert.equal(fish.lazyFishDialogue.request.metadata.audioBlob, undefined);
    assert.equal(fish.lazyFishDialogue.request.metadata.signal, undefined);
    assert.doesNotMatch(JSON.stringify(built), /blob:|tts-preview|javascript:|secret audio/);
    assert.deepEqual(original.find(item => item.type === 'Music').audioBuffer.byteLength, 4, 'saving never mutates the live objects');
    assert.equal(buildDialogueSnapshot({ identity, musicList: [{ type: 'Music', url: '/bed.mp3' }] }), null, 'static-only data without a voice is not useful');
    assert.equal(buildDialogueSnapshot({ identity, musicList: [{ type: 'VOICE', url: 'blob:gone' }] }), null);
});

test('reviving returns fresh playable structures and rejects malformed or unsafe records', () => {
    const snapshot = cleanSnapshot();
    const revived = reviveDialogueSnapshot(snapshot);
    assert.ok(revived);
    assert.notEqual(revived.musicList, snapshot.musicList);
    assert.notEqual(revived.musicList[0], snapshot.musicList[0]);
    assert.equal(revived.directiveText, snapshot.directiveText);
    assert.equal(revived.directiveText.includes('[sad]'), true);
    const revivedFish = revived.musicList.find(item => item.lazyFishDialogue);
    assert.equal(revivedFish.url, null);
    assert.equal(revivedFish.lazyFishDialogue.request.speechText, tagged);
    assert.equal(revivedFish.lazyFishDialogue.request.context_texts[0], '轻声说话');
    revivedFish.lazyFishDialogue.request.context_texts.push('only in this restored item');
    assert.deepEqual(snapshot.musicList.find(item => item.lazyFishDialogue).lazyFishDialogue.request.context_texts, ['轻声说话']);

    for (const bad of [
        { ...snapshot, schema: 'other' }, { ...snapshot, version: 2 }, { ...snapshot, storageKey: `dialogue:v1:${'0'.repeat(64)}` },
        { ...snapshot, musicList: [{ type: 'VOICE', url: 'blob:not-allowed' }] },
        { ...snapshot, musicList: [{ type: 'VOICE', url: 'file:///etc/passwd' }] },
        { ...snapshot, musicList: [{ type: 'VOICE', lazyFishDialogue: { request: fishRequest({ speechText: 42 }) } }] },
        { ...snapshot, identity: { ...snapshot.identity, rawDigest: 'not-a-digest' } },
    ]) assert.equal(reviveDialogueSnapshot(bad), null);
    assert.equal(reviveDialogueSnapshot(null), null);
    assert.equal(reviveDialogueSnapshot('{not object}'), null);
});

test('repeated save/revive strips nested lazy descriptors and keeps directive limits/circular data safe', () => {
    const request = fishRequest();
    request.metadata.lazyFishDialogue = { request: { cacheKey: 'stale', text: 'stale', nested: { nested: { nested: {} } } } };
    request.lazyFishDialogue = { request: { cacheKey: 'self', text: 'self' } };
    const snapshot = buildDialogueSnapshot({ identity, musicList: [planLazyFishVoice(request)], directiveText: '   ', now: -5 });
    assert.equal(snapshot.savedAt, 0);
    assert.equal(snapshot.directiveText, null);
    let current = snapshot;
    for (let i = 0; i < 8; i++) {
        current = reviveDialogueSnapshot(current);
        assert.ok(current);
        assert.equal(current.musicList[0].lazyFishDialogue.request.speechText, tagged);
        assert.equal(current.musicList[0].lazyFishDialogue.request.metadata.lazyFishDialogue, undefined);
    }
    const longDirective = buildDialogueSnapshot({ identity, musicList: [planLazyFishVoice(fishRequest())], directiveText: 'x'.repeat(DIALOGUE_SNAPSHOT_MAX_DIRECTIVE_CHARS + 1) });
    assert.equal(longDirective.directiveText, null);
    const cyclic = fishRequest();
    cyclic.metadata.self = cyclic.metadata;
    const sanitized = buildDialogueSnapshot({ identity, musicList: [planLazyFishVoice(cyclic)] });
    assert.ok(sanitized, 'a cyclic or binary side field is omitted instead of discarding the whole dialogue');
    assert.equal('self' in sanitized.musicList[0].lazyFishDialogue.request.metadata, false);
    assert.equal(sanitized.musicList[0].lazyFishDialogue.request.speechText, tagged);
});

class FakeRequest {
    constructor(result) {
        this.result = result;
        this.onupgradeneeded = null;
        this.onsuccess = null;
        this.onerror = null;
        this.onblocked = null;
    }
}

class MemoryIndexedDB {
    constructor({ failOpen = false, failWrites = false } = {}) {
        this.failOpen = failOpen;
        this.failWrites = failWrites;
        this.databases = new Map();
    }
    open(name) {
        const request = new FakeRequest();
        queueMicrotask(() => {
            if (this.failOpen) {
                request.onerror?.();
                return;
            }
            if (!this.databases.has(name)) {
                const state = { records: new Map(), indexes: new Set() };
                const db = this.makeDatabase(name, state);
                this.databases.set(name, state);
                request.result = db;
                request.transaction = { objectStore: () => db.objectStoreNames.__store };
                request.onupgradeneeded?.();
            } else {
                request.result = this.makeDatabase(name, this.databases.get(name));
            }
            request.onsuccess?.();
        });
        return request;
    }
    makeDatabase(name, state) {
        const outer = this;
        const store = {
            indexNames: { contains: id => state.indexes.has(id) },
            createIndex(idx) { state.indexes.add(idx); },
        };
        const db = {
            objectStoreNames: { contains: n => n === DIALOGUE_SNAPSHOT_STORE, __store: store },
            createObjectStore(n) { assert.equal(n, DIALOGUE_SNAPSHOT_STORE); return store; },
            transaction() {
                const tx = { oncomplete: null, onerror: null, onabort: null };
                tx.objectStore = () => ({
                    put(record) {
                        if (outer.failWrites) {
                            queueMicrotask(() => tx.onerror?.());
                        } else {
                            state.records.set(record.storageKey, structuredClone(record));
                            queueMicrotask(() => tx.oncomplete?.());
                        }
                        return new FakeRequest();
                    },
                    delete(key) {
                        state.records.delete(key);
                        queueMicrotask(() => tx.oncomplete?.());
                        return new FakeRequest();
                    },
                    getAll() {
                        const request = new FakeRequest([...state.records.values()].map(record => structuredClone(record)));
                        queueMicrotask(() => request.onsuccess?.());
                        return request;
                    },
                });
                if (state.mode === undefined) state.mode = 'read';
                return tx;
            },
        };
        return db;
    }
}

test('IndexedDB snapshots persist across store instances, filter by identity, prune old entries and clear', async () => {
    const memory = new MemoryIndexedDB();
    const first = createDialogueSnapshotStore({ indexedDB: memory, maxSnapshots: 2 });
    const snapshot = (mesId, savedAt, rawMesText = identity.rawMesText, participantId = identity.participantId) => {
        const id = { ...identity, mesId, rawMesText, participantId };
        return buildDialogueSnapshot({ identity: id, musicList: mediaFixture(), directiveText: `directive-${mesId}`, now: savedAt });
    };
    assert.equal(await first.save(snapshot(7, 100)), true);
    assert.equal(await first.save(snapshot(8, 200)), true);
    assert.equal(await first.save(snapshot(9, 150, identity.rawMesText, 'kyle')), true);
    assert.equal(await first.save(snapshot(10, 300)), true, 'saving a third chat-A snapshot triggers retention pruning');

    const reloaded = createDialogueSnapshotStore({ indexedDB: memory, maxSnapshots: 2 });
    const chatA = await reloaded.listForChat('chat-A', 'seraphina');
    assert.deepEqual(chatA.map(item => item.identity.mesId), [10, 8]);
    assert.equal(await reloaded.load({ ...identity, mesId: 7, rawMesText: identity.rawMesText }), null);
    const one = await reloaded.load({ ...identity, mesId: 8, rawMesText: identity.rawMesText });
    assert.equal(one.directiveText, 'directive-8');
    assert.equal(one.musicList.find(item => item.lazyFishDialogue).lazyFishDialogue.request.speechText, tagged);
    assert.equal(await reloaded.load({ ...identity, mesId: 8, rawMesText: `${identity.rawMesText} changed` }), null);
    assert.equal(await reloaded.load({ ...identity, mesId: 8, chatId: 'chat-B' }), null);

    await reloaded.removeIdentity({ ...identity, mesId: 8, rawMesText: identity.rawMesText });
    assert.equal(await reloaded.load({ ...identity, mesId: 8, rawMesText: identity.rawMesText }), null);
    assert.ok(await reloaded.load({ ...identity, mesId: 10, rawMesText: identity.rawMesText }), 'removal is scoped to one message');
    await reloaded.clear();
    assert.deepEqual(await reloaded.listForChat('chat-A', 'seraphina'), []);
});

test('snapshot storage degrades to cache misses for unavailable, quota-failing or corrupt storage', async () => {
    const warnings = [];
    const logger = { warn: (...args) => warnings.push(args.join(' ')) };
    const missing = createDialogueSnapshotStore({ indexedDB: undefined, logger });
    assert.equal(await missing.save(cleanSnapshot()), false);
    assert.deepEqual(await missing.listForChat('chat-A', 'seraphina'), []);
    assert.equal(await missing.load(identity), null);
    await missing.removeIdentity(identity);
    await missing.clear();
    assert.equal(warnings.length, 0, 'merely unavailable IndexedDB is a silent miss');

    const broken = createDialogueSnapshotStore({ indexedDB: new MemoryIndexedDB({ failOpen: true }), logger });
    assert.equal(await broken.save(cleanSnapshot()), false);
    assert.ok(warnings.some(line => /快照库不可用/.test(line)));

    const restricted = createDialogueSnapshotStore({ indexedDB: new MemoryIndexedDB({ failWrites: true }), logger });
    assert.equal(await restricted.save(cleanSnapshot()), false);
    assert.ok(warnings.some(line => /保存失败/.test(line)));

    const memory = new MemoryIndexedDB();
    const store = createDialogueSnapshotStore({ indexedDB: memory, maxSnapshots: 10 });
    assert.equal(await store.save(cleanSnapshot()), true);
    memory.databases.get(DIALOGUE_SNAPSHOT_DB).records.set('garbage', { storageKey: 'garbage', payload: '{broken json' });
    memory.databases.get(DIALOGUE_SNAPSHOT_DB).records.set('wrong', { storageKey: 'wrong', payload: JSON.stringify({ ...cleanSnapshot(), storageKey: 'wrong' }) });
    assert.equal((await store.listForChat('chat-A', 'seraphina')).length, 1);
    assert.equal(await store.save({ ...cleanSnapshot(), schema: 'bad' }), false, 'store refuses non-snapshot payloads');
});
