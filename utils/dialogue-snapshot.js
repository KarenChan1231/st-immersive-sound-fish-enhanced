/**
 * Replayable soundscapes for dialogue mode, scoped to one local chat message.
 *
 * A snapshot stores only deterministic playback plans and reusable static audio
 * URLs. Generated Fish audio is deliberately rediscovered through the normal
 * Fish/voice disk caches on the first click after a reload. This keeps browser
 * storage small and prevents in-flight, blob: or partially generated audio
 * from becoming a replay source.
 */
import { directiveCacheId } from './voice-cache-client.js';
import { isLazyFishVoiceItem, planLazyFishVoice } from './lazy-fish-dialogue.js';

export const DIALOGUE_SNAPSHOT_DB = 'st-immersive-sound-dialogue-snapshots';
export const DIALOGUE_SNAPSHOT_STORE = 'snapshots';
export const DIALOGUE_SNAPSHOT_SCHEMA = 'st-immersive-sound.dialogue-snapshot';
export const DIALOGUE_SNAPSHOT_VERSION = 1;
export const DIALOGUE_SNAPSHOT_MAX_CHARS = 4 * 1024 * 1024;
export const DIALOGUE_SNAPSHOT_MAX_DIRECTIVE_CHARS = 1024 * 1024;
const MAX_DEPTH = 14;
const STATIC_TYPES = new Set(['Music', 'Ambiance', 'SFX', 'SFX_WAIT']);
const DROP_KEYS = new Set([
    '__proto__', 'prototype', 'constructor', 'audioBuffer', 'audioBlob',
    'decodedBuffer', 'buffer', 'blob', 'file', 'signal', 'abortController',
    'onProgress', 'onDelta', 'onComplete', 'onEnded', 'onError',
]);

function cloneStored(value, depth = 0, seen = new Set()) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol') return undefined;
    if (typeof value === 'bigint' || depth > MAX_DEPTH) return undefined;
    if (seen.has(value)) return undefined;
    if (!Array.isArray(value) && Object.prototype.toString.call(value) !== '[object Object]') {
        return undefined;
    }
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            const out = [];
            for (const entry of value) {
                const clean = cloneStored(entry, depth + 1, seen);
                out.push(clean === undefined ? null : clean);
            }
            return out;
        }
        const out = {};
        for (const key of Object.keys(value)) {
            if (DROP_KEYS.has(key)) continue;
            const clean = cloneStored(value[key], depth + 1, seen);
            if (clean !== undefined) out[key] = clean;
        }
        return out;
    } finally {
        seen.delete(value);
    }
}

function normalizeIdentity(input) {
    if (!input || typeof input !== 'object') return null;
    let { chatId, participantId } = input;
    if ((chatId === undefined || participantId === undefined) && typeof input.key === 'string') {
        try {
            const legacy = JSON.parse(input.key);
            if (Array.isArray(legacy)) {
                chatId ??= legacy[0];
                participantId ??= legacy[1];
            }
        } catch (_) {
            return null;
        }
    }
    if (chatId === undefined || chatId === null || participantId === undefined || participantId === null) return null;
    const mesId = Number(input.mesId);
    if (!Number.isInteger(mesId) || mesId < 0) return null;
    const raw = typeof input.rawMesText === 'string' ? input.rawMesText : null;
    const digest = raw !== null ? directiveCacheId(raw) : String(input.rawDigest || '');
    if (!/^[a-f0-9]{64}$/i.test(digest)) return null;
    if (input.rawLength !== undefined && (!Number.isInteger(input.rawLength) || input.rawLength < 0)) return null;
    if (raw !== null && input.rawLength !== undefined && input.rawLength !== raw.length) return null;
    return {
        chatId: String(chatId),
        participantId: String(participantId),
        mesId,
        swipeId: Number.isInteger(input.swipeId) ? input.swipeId : null,
        rawDigest: digest.toLowerCase(),
        rawLength: raw !== null ? raw.length : input.rawLength,
    };
}

/** Stable local storage key; no message text or generated directive is in the key. */
export function getDialogueSnapshotStorageKey(identity) {
    const id = normalizeIdentity(identity);
    if (!id) return null;
    const hash = directiveCacheId(JSON.stringify([
        DIALOGUE_SNAPSHOT_SCHEMA, DIALOGUE_SNAPSHOT_VERSION,
        id.chatId, id.participantId, id.mesId, id.rawDigest,
    ]));
    return `dialogue:v${DIALOGUE_SNAPSHOT_VERSION}:${hash}`;
}

function isReusableUrl(url) {
    if (typeof url !== 'string' || !url || url.length > DIALOGUE_SNAPSHOT_MAX_CHARS) return false;
    if (/^(blob:|tts-|javascript:|vbscript:)/i.test(url)) return false;
    return /^(https?:\/\/|data:audio\/|\/(?!\/)|\.\.?\/)/i.test(url);
}

function validLazyRequest(request) {
    return !!(request && typeof request === 'object'
        && typeof request.cacheKey === 'string' && request.cacheKey.length > 0
        && typeof request.text === 'string' && request.text.trim().length > 0
        && (request.speechText === undefined || request.speechText === null || typeof request.speechText === 'string')
        && (request.context_texts === undefined || request.context_texts === null || Array.isArray(request.context_texts)));
}

/** Keep only replayable Fish fields; never carry a previous lazy descriptor into a new plan. */
function cloneLazyRequest(value) {
    const request = cloneStored(value);
    if (!validLazyRequest(request)) return null;
    if (request.metadata && typeof request.metadata === 'object') {
        delete request.metadata.lazyFishDialogue;
    }
    const clean = {
        cacheKey: request.cacheKey,
        text: request.text,
        speaker: typeof request.speaker === 'string' ? request.speaker : '',
        voiceId: '',
        speechText: typeof request.speechText === 'string' ? request.speechText : request.text,
        ir_description: request.ir_description,
        special_effects: request.special_effects,
        spatial: request.spatial,
        metadata: request.metadata && typeof request.metadata === 'object' ? request.metadata : {},
    };
    if (Array.isArray(request.context_texts)) clean.context_texts = request.context_texts;
    return clean;
}

function restorePlannedLazy(request) {
    if (!validLazyRequest(request)) return null;
    const planned = planLazyFishVoice(request);
    return planned.type === 'VOICE' ? planned : null;
}

/**
 * Capture a mounted dialogue soundscape. Returns null for incomplete input or
 * anything too large; storage errors are handled separately by the store.
 */
export function buildDialogueSnapshot({ identity, musicList, directiveText = null, now = Date.now() } = {}) {
    try {
        const id = normalizeIdentity(identity);
        if (!id) return null;
        const storageKey = getDialogueSnapshotStorageKey(id);
        if (!storageKey || !Array.isArray(musicList)) return null;
        const items = [];
        let hasVoice = false;
        for (const item of musicList) {
            if (!item || typeof item !== 'object') continue;
            if (item.type === 'VOICE' && !item.isNarration) {
                if (isLazyFishVoiceItem(item)) {
                    const request = cloneLazyRequest(item.lazyFishDialogue.request);
                    const planned = restorePlannedLazy(request);
                    if (!planned || !__isLazy(planned)) continue;
                    items.push(planned);
                    hasVoice = true;
                } else if (isReusableUrl(item.url)) {
                    const saved = cloneStored(item);
                    if (!saved || saved.type !== 'VOICE' || !isReusableUrl(saved.url)) continue;
                    delete saved.lazyFishDialogue;
                    items.push(saved);
                    hasVoice = true;
                }
            } else if (STATIC_TYPES.has(item.type) && isReusableUrl(item.url)) {
                const saved = cloneStored(item);
                if (!saved || saved.type !== item.type || !isReusableUrl(saved.url)) continue;
                items.push(saved);
            }
        }
        if (!hasVoice) return null;
        const directive = typeof directiveText === 'string' && directiveText.trim()
            && directiveText.length <= DIALOGUE_SNAPSHOT_MAX_DIRECTIVE_CHARS ? directiveText : null;
        const savedAt = Number.isFinite(now) ? Math.max(0, Math.floor(now)) : Date.now();
        const snapshot = {
            schema: DIALOGUE_SNAPSHOT_SCHEMA,
            version: DIALOGUE_SNAPSHOT_VERSION,
            storageKey,
            identity: id,
            savedAt,
            directiveText: directive,
            musicList: items,
        };
        return JSON.stringify(snapshot).length <= DIALOGUE_SNAPSHOT_MAX_CHARS ? snapshot : null;
    } catch (_) {
        return null;
    }
}

function __isLazy(item) {
    return isLazyFishVoiceItem(item) && item.url === null;
}

/** Validate and rebuild fresh mutable playback entries from an untrusted record. */
export function reviveDialogueSnapshot(snapshot) {
    try {
        if (!snapshot || typeof snapshot !== 'object'
            || snapshot.schema !== DIALOGUE_SNAPSHOT_SCHEMA
            || snapshot.version !== DIALOGUE_SNAPSHOT_VERSION
            || !Array.isArray(snapshot.musicList)) return null;
        const id = normalizeIdentity(snapshot.identity);
        if (!id) return null;
        const storageKey = getDialogueSnapshotStorageKey(id);
        if (!storageKey || snapshot.storageKey !== storageKey) return null;
        const items = [];
        let hasVoice = false;
        for (const rawItem of snapshot.musicList.slice(0, 4096)) {
            if (!rawItem || typeof rawItem !== 'object') continue;
            if (rawItem.type === 'VOICE' && !rawItem.isNarration && rawItem.lazyFishDialogue) {
                const request = cloneLazyRequest(rawItem.lazyFishDialogue.request);
                const planned = restorePlannedLazy(request);
                if (!planned || !__isLazy(planned)) continue;
                items.push(planned);
                hasVoice = true;
            } else if ((rawItem.type === 'VOICE' && !rawItem.isNarration && isReusableUrl(rawItem.url))
                || (STATIC_TYPES.has(rawItem.type) && isReusableUrl(rawItem.url))) {
                const saved = cloneStored(rawItem);
                if (!saved || !isReusableUrl(saved.url)) continue;
                if (saved.type === 'VOICE') {
                    delete saved.lazyFishDialogue;
                    hasVoice = true;
                }
                items.push(saved);
            }
        }
        if (!hasVoice) return null;
        const directive = typeof snapshot.directiveText === 'string' && snapshot.directiveText.trim()
            && snapshot.directiveText.length <= DIALOGUE_SNAPSHOT_MAX_DIRECTIVE_CHARS ? snapshot.directiveText : null;
        return {
            schema: DIALOGUE_SNAPSHOT_SCHEMA,
            version: DIALOGUE_SNAPSHOT_VERSION,
            storageKey,
            identity: id,
            savedAt: Number.isFinite(snapshot.savedAt) ? snapshot.savedAt : 0,
            directiveText: directive,
            musicList: items,
        };
    } catch (_) {
        return null;
    }
}

/**
 * Browser IndexedDB adapter. All failures degrade to cache misses: private
 * browsing quotas or unavailable storage must never stop buttons/playback.
 */
export function createDialogueSnapshotStore({
    indexedDB: idb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined,
    logger = console,
    maxSnapshots = 200,
} = {}) {
    let databasePromise = null;
    const limit = Math.max(1, Number(maxSnapshots) || 200);
    function openDatabase() {
        if (databasePromise) return databasePromise;
        if (!idb || typeof idb.open !== 'function') {
            databasePromise = Promise.resolve(null);
            return databasePromise;
        }
        databasePromise = new Promise((resolve) => {
            try {
                const request = idb.open(DIALOGUE_SNAPSHOT_DB, DIALOGUE_SNAPSHOT_VERSION);
                request.onupgradeneeded = () => {
                    const db = request.result;
                    const store = db.objectStoreNames.contains(DIALOGUE_SNAPSHOT_STORE)
                        ? request.transaction.objectStore(DIALOGUE_SNAPSHOT_STORE)
                        : db.createObjectStore(DIALOGUE_SNAPSHOT_STORE, { keyPath: 'storageKey' });
                    if (!store.indexNames.contains('savedAt')) store.createIndex('savedAt', 'savedAt');
                };
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => { logger?.warn?.('[Dialogue Snapshot] 本地快照库不可用，继续无快照运行。'); resolve(null); };
                request.onblocked = () => { logger?.warn?.('[Dialogue Snapshot] 本地快照库被占用。'); resolve(null); };
            } catch (_) {
                resolve(null);
            }
        });
        return databasePromise;
    }
    async function rawRecords() {
        const db = await openDatabase();
        if (!db) return [];
        return new Promise((resolve) => {
            try {
                const request = db.transaction(DIALOGUE_SNAPSHOT_STORE, 'readonly').objectStore(DIALOGUE_SNAPSHOT_STORE).getAll();
                request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
                request.onerror = () => resolve([]);
            } catch (_) {
                resolve([]);
            }
        });
    }
    async function deleteKeys(keys) {
        const db = await openDatabase();
        if (!db || !keys?.length) return;
        await new Promise((resolve) => {
            try {
                const tx = db.transaction(DIALOGUE_SNAPSHOT_STORE, 'readwrite');
                const store = tx.objectStore(DIALOGUE_SNAPSHOT_STORE);
                for (const key of keys) store.delete(key);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
                tx.onabort = () => resolve();
            } catch (_) {
                resolve();
            }
        });
    }
    async function save(snapshot) {
        const db = await openDatabase();
        if (!db) return false;
        const revived = reviveDialogueSnapshot(snapshot);
        if (!revived) return false;
        const record = { storageKey: revived.storageKey, savedAt: revived.savedAt, payload: JSON.stringify(revived) };
        const written = await new Promise((resolve) => {
            try {
                const tx = db.transaction(DIALOGUE_SNAPSHOT_STORE, 'readwrite');
                tx.objectStore(DIALOGUE_SNAPSHOT_STORE).put(record);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => resolve(false);
                tx.onabort = () => resolve(false);
            } catch (_) {
                resolve(false);
            }
        });
        if (!written) {
            logger?.warn?.('[Dialogue Snapshot] 保存失败，继续正常播放。');
            return false;
        }
        try {
            const records = await rawRecords();
            if (records.length > limit) {
                const oldest = records.slice().sort((a, b) => (Number(a.savedAt) || 0) - (Number(b.savedAt) || 0));
                await deleteKeys(oldest.slice(0, records.length - limit).map(item => item.storageKey));
            }
        } catch (_) {
        }
        return true;
    }
    async function listForChat(chatId, participantId) {
        const chat = String(chatId ?? '');
        const participant = String(participantId ?? '');
        const records = await rawRecords();
        const out = [];
        for (const record of records) {
            try {
                const snapshot = reviveDialogueSnapshot(typeof record?.payload === 'string' ? JSON.parse(record.payload) : null);
                if (snapshot && snapshot.identity.chatId === chat && snapshot.identity.participantId === participant) out.push(snapshot);
            } catch (_) {
            }
        }
        return out.sort((a, b) => b.savedAt - a.savedAt);
    }
    async function load(identity) {
        const key = getDialogueSnapshotStorageKey(identity);
        if (!key) return null;
        return (await listForChat(identity.chatId ?? '', identity.participantId ?? '')).find(item => item.storageKey === key) || null;
    }
    async function removeIdentity(identity) {
        const key = getDialogueSnapshotStorageKey(identity);
        if (key) await deleteKeys([key]);
    }
    async function clear() {
        const records = await rawRecords();
        await deleteKeys(records.map(item => item.storageKey));
    }
    return { save, load, listForChat, removeIdentity, clear };
}
