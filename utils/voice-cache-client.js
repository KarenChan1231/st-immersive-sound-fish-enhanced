/**
 * Client for the optional st-immersive-sound-cache server plugin.
 * Disk is an augmentation: every export here fails soft so the original
 * in-memory fish / TTS / LLM behavior remains usable without the plugin.
 */
export const VOICE_CACHE_PLUGIN_ID = 'st-immersive-sound-cache';
export const VOICE_CACHE_API = `/api/plugins/${VOICE_CACHE_PLUGIN_ID}`;
export const VOICE_CACHE_CHANGED_EVENT = 'st-is-voice-cache-changed';

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Persisted directives are addressed by the SHA-256 of their in-memory cache
 * key (which is usually the raw message text). The backend only accepts hex
 * keys and never uses caller input as a filesystem path.
 */
export function directiveCacheId(key) {
    const bytes = new TextEncoder().encode(String(key));
    const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLength);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    const bits = bytes.length * 8;
    view.setUint32(paddedLength - 8, Math.floor(bits / 0x100000000));
    view.setUint32(paddedLength - 4, bits >>> 0);
    const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rotr = (value, count) => (value >>> count) | (value << (32 - count));
    for (let offset = 0; offset < paddedLength; offset += 64) {
        for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
        for (let i = 16; i < 64; i += 1) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, hh] = h;
        for (let i = 0; i < 64; i += 1) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const choice = (e & f) ^ (~e & g);
            const temp1 = (hh + S1 + choice + SHA256_K[i] + w[i]) >>> 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const majority = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + majority) >>> 0;
            hh = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
        h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
        h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
        h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    return Array.from(h, word => word.toString(16).padStart(8, '0')).join('');
}

let writeChain = Promise.resolve();
let warnedUnavailable = false;
let runtimeControls = {};
const directiveJobs = new Map();

function enqueue(task) {
    const result = writeChain.then(task, task);
    writeChain = result.catch(() => {});
    return result;
}

function reportFallback(error, quiet = false) {
    if (quiet && error?.status === 404 && warnedUnavailable) return;
    if (error?.status === 404) warnedUnavailable = true;
    console.warn('[Voice Cache] 磁盘缓存暂不可用，继续使用内存缓存：', error?.message || error);
}

async function refreshCsrfToken() {
    const response = await fetch('/csrf-token', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('无法刷新 CSRF 令牌');
    const data = await response.json();
    if (typeof data?.token === 'string' && data.token && globalThis.window) globalThis.window.token = data.token;
    return data?.token || '';
}

async function rawRequest(path, options = {}, retry = true) {
    const headers = new Headers(options.headers || {});
    const token = globalThis.window?.token || '';
    if (token) headers.set('X-CSRF-Token', token);
    const response = await fetch(`${VOICE_CACHE_API}${path}`, { ...options, headers, credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 403 && retry) {
        await refreshCsrfToken().catch(() => {});
        return rawRequest(path, options, false);
    }
    if (!response.ok) {
        let message = `缓存服务返回 HTTP ${response.status}`;
        try {
            const data = await response.json();
            if (typeof data?.error === 'string') message = data.error;
        } catch { /* non-JSON error page */ }
        const error = new Error(message);
        error.status = response.status;
        throw error;
    }
    return response;
}

async function jsonRequest(path, { method = 'GET', body, ...options } = {}) {
    const response = await rawRequest(path, {
        ...options, method,
        headers: body === undefined ? options.headers : { ...(options.headers || {}), 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 204) return null;
    return response.json();
}

function emitChanged(detail = {}) {
    if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent(VOICE_CACHE_CHANGED_EVENT, { detail }));
}

/** Make a JSON-safe snapshot of the display/synthesis metadata; never retain binary or blob URLs. */
export function serializeVoiceCacheItem(item) {
    if (!item || typeof item !== 'object') return null;
    const skip = new Set(['audioBuffer', 'audioBlob', 'audioUrl', 'cacheKey', 'objectUrl', '__voiceCacheHydrated', 'restoredFromDisk']);
    const seen = new WeakSet();
    const copy = (value, depth) => {
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
        if (typeof value !== 'object' || depth > 6) return undefined;
        if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer || (typeof Blob !== 'undefined' && value instanceof Blob) || typeof URL !== 'undefined' && value instanceof URL) return undefined;
        if (seen.has(value)) return undefined;
        seen.add(value);
        if (Array.isArray(value)) return value.slice(0, 500).map(entry => copy(entry, depth + 1)).filter(entry => entry !== undefined);
        const result = {};
        for (const [key, entry] of Object.entries(value).slice(0, 300)) {
            if (skip.has(key) || key.startsWith('__')) continue;
            const safe = copy(entry, depth + 1);
            if (safe !== undefined) result[key] = safe;
        }
        return result;
    };
    const snapshot = copy(item, 0);
    if (!snapshot || snapshot.status !== 'success') return null;
    try {
        if (new TextEncoder().encode(JSON.stringify(snapshot)).length > 2 * 1024 * 1024) return null;
    } catch { return null; }
    return snapshot;
}

/**
 * Keep only the JSON context required to replay/reparse an edited directive.
 * Runtime DOM nodes, parsed audio, settings and credentials are never copied.
 */
export function sanitizeVoiceDirectiveContext(context) {
    if (!context || typeof context !== 'object' || Array.isArray(context)) return null;
    const safe = {};
    let hasText = false;
    for (const field of ['fullMesText', 'rawMesText', 'cleanedMesText']) {
        if (typeof context[field] === 'string') {
            safe[field] = context[field];
            if (context[field]) hasText = true;
        }
    }
    if (!hasText) return null;
    safe.removedRanges = Array.isArray(context.removedRanges)
        ? context.removedRanges.filter(range => range && Number.isInteger(range.start) && Number.isInteger(range.end) && range.start >= 0 && range.end >= range.start)
            .slice(0, 10000).map(range => ({ start: range.start, end: range.end }))
        : [];
    const updatedAt = Number(context.updatedAt);
    if (Number.isFinite(updatedAt) && updatedAt > 0) safe.updatedAt = Math.floor(updatedAt);
    return safe;
}

function itemBlob(item, mime) {
    if (item.audioBlob && typeof item.audioBlob.size === 'number' && item.audioBlob.size > 0) {
        return item.audioBlob.type ? item.audioBlob : new Blob([item.audioBlob], { type: mime });
    }
    if (item.audioBuffer && item.audioBuffer.byteLength > 0) return new Blob([item.audioBuffer], { type: mime });
    return null;
}

async function writeAudio(cacheKey, item) {
    const snapshot = serializeVoiceCacheItem(item);
    if (!snapshot || typeof cacheKey !== 'string' || !cacheKey) return null;
    const mime = String(item.metadata?.mime || item.mime || item.audioBlob?.type || 'audio/mpeg').split(';')[0].trim();
    if (!mime.startsWith('audio/')) return null;
    const blob = itemBlob(item, mime);
    if (!blob) return null;
    snapshot.metadata = { ...(snapshot.metadata || {}), mime };
    const { id } = await jsonRequest('/audio/begin', { method: 'POST', body: { key: cacheKey, item: snapshot, mime } });
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('缓存服务返回了无效的保存编号');
    const response = await rawRequest(`/audio/${id}/data`, { method: 'PUT', headers: { 'Content-Type': mime }, body: blob }, false);
    const saved = await response.json();
    emitChanged({ type: 'saved', key: cacheKey });
    return saved;
}

/** Persist a newly synthesized successful item. Calls for the same key are ordered. */
export function persistVoiceCacheItem(cacheKey, item) {
    return enqueue(() => writeAudio(cacheKey, item));
}

/**
 * Hook called by the in-memory TTS cache whenever addOrUpdateTtsItem runs.
 * Only a newly synthesized success is archived, not hydration or pending/error states.
 */
export function trackVoiceCacheItem(cacheKey, mergedItem, update) {
    if (!update || update.status !== 'success' || update.__voiceCacheHydrated) return;
    enqueue(() => writeAudio(cacheKey, mergedItem)).catch(error => reportFallback(error));
}

/** Rehydrate a successful item (Fish or any standard TTS provider) into the existing in-memory cache. */
export async function restoreVoiceCacheItem(cacheKey, apply) {
    if (typeof cacheKey !== 'string' || !cacheKey || typeof apply !== 'function') return null;
    try {
        await writeChain.catch(() => {});
        const meta = await jsonRequest(`/audio/meta?key=${encodeURIComponent(cacheKey)}`);
        if (!meta?.id || !meta.item || typeof meta.item !== 'object') return null;
        let response;
        try {
            response = await rawRequest(`/audio/${encodeURIComponent(meta.id)}/blob`);
        } catch (error) {
            if (error?.status === 404) return null;
            throw error;
        }
        const audioBuffer = await response.arrayBuffer();
        if (!audioBuffer.byteLength) return null;
        const mime = (response.headers.get('content-type') || meta.mime || meta.item.metadata?.mime || 'audio/mpeg').split(';')[0].trim();
        const audioBlob = new Blob([audioBuffer], { type: mime });
        const audioUrl = URL.createObjectURL(audioBlob);
        const hydrated = {
            ...meta.item, status: 'success', cacheKey, audioBuffer, audioBlob, audioUrl,
            metadata: { ...(meta.item.metadata || {}), mime }, timestamp: meta.item.timestamp || meta.createdAt || Date.now(),
            __voiceCacheHydrated: true, restoredFromDisk: true,
        };
        let applied;
        try { applied = apply(cacheKey, hydrated) || hydrated; } catch (error) { URL.revokeObjectURL(audioUrl); throw error; }
        emitChanged({ type: 'restored', key: cacheKey });
        return applied;
    } catch (error) {
        reportFallback(error, true);
        return null;
    }
}

/**
 * Save the latest audio directive produced by the LLM keyed by the same raw-message hash as the memory cache.
 * New records also save the story context so an edited directive can be reparsed after a refresh.
 */
export function rememberVoiceDirective(cacheKey, directive, context = null) {
    if (typeof cacheKey !== 'string' || !cacheKey || !directive) return;
    const previous = directiveJobs.get(cacheKey) || Promise.resolve();
    const storageKey = directiveCacheId(cacheKey);
    const safeContext = sanitizeVoiceDirectiveContext(context);
    const job = previous.catch(() => {}).then(() => enqueue(() =>
        jsonRequest(`/directives/${storageKey}`, { method: 'PUT', body: safeContext ? { text: directive, context: safeContext } : { text: directive } })
    )).then(() => emitChanged({ type: 'directive-saved', key: cacheKey })).catch(error => reportFallback(error));
    directiveJobs.set(cacheKey, job);
    job.finally(() => { if (directiveJobs.get(cacheKey) === job) directiveJobs.delete(cacheKey); });
}

/** Load a persisted directive before asking the LLM to regenerate one. */
export async function restoreVoiceDirective(cacheKey) {
    if (typeof cacheKey !== 'string' || !cacheKey) return null;
    try {
        const pendingJob = directiveJobs.get(cacheKey);
        if (pendingJob) await pendingJob.catch(() => {});
        await writeChain.catch(() => {});
        const record = await jsonRequest(`/directives/${directiveCacheId(cacheKey)}`);
        return typeof record?.text === 'string' && record.text ? record.text : null;
    } catch (error) {
        reportFallback(error, true);
        return null;
    }
}

/** List recently saved LLM directives, newest save first. Does not touch lastAccessedAt. */
export async function listVoiceCacheDirectives({ limit = 20, offset = 0 } = {}) {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return jsonRequest(`/directives?${params.toString()}`);
}

/** Fetch one persisted directive (and replay context when present) by its storage key. */
export async function getVoiceCacheDirective(storageKey) {
    if (typeof storageKey !== 'string' || !/^[a-f0-9]{40,128}$/.test(storageKey)) throw new Error('音频指令缓存编号无效');
    return jsonRequest(`/directives/${storageKey}`);
}

/** Runtime glue lets manual deletion also evict the current page's memory cache. */
export function configureVoiceCacheRuntime(controls) {
    runtimeControls = typeof controls === 'object' && controls ? { ...runtimeControls, ...controls } : {};
}

export async function clearAllVoiceCache() {
    try {
        await enqueue(async () => {
            await jsonRequest('/audio', { method: 'DELETE' });
            await jsonRequest('/directives', { method: 'DELETE' });
        });
        runtimeControls.clearAudio?.();
        runtimeControls.clearDirectives?.();
        emitChanged({ type: 'cleared' });
        return true;
    } catch (error) {
        reportFallback(error, true);
        return false;
    }
}

export async function getVoiceCacheManifest() { return jsonRequest('/manifest'); }
export async function listVoiceCache(query = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
    return jsonRequest(`/audio?${params.toString()}`);
}
export async function saveVoiceCacheSettings(settings) { return jsonRequest('/settings', { method: 'PUT', body: settings }); }
export async function cleanupVoiceCache() { return jsonRequest('/cleanup', { method: 'POST', body: {} }); }
export async function deleteVoiceCacheItem(id, cacheKey) {
    const result = await jsonRequest(`/audio/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (cacheKey) runtimeControls.evictAudio?.(cacheKey);
    emitChanged({ type: 'deleted', id });
    return result;
}
export async function touchVoiceCacheItem(id) { return jsonRequest(`/audio/${encodeURIComponent(id)}/touch`, { method: 'POST' }); }
export async function clearVoiceCacheAudio() {
    const result = await jsonRequest('/audio', { method: 'DELETE' });
    runtimeControls.clearAudio?.();
    emitChanged({ type: 'cleared-audio' });
    return result;
}
export async function clearVoiceCacheDirectives() {
    const result = await jsonRequest('/directives', { method: 'DELETE' });
    runtimeControls.clearDirectives?.();
    emitChanged({ type: 'cleared-directives' });
    return result;
}

/** Fetch a stored item for preview/download. Any successful playback also refreshes its LRU timestamp. */
export async function fetchVoiceAudio(id) {
    const record = await touchVoiceCacheItem(id).catch(() => null);
    const response = await rawRequest(`/audio/${encodeURIComponent(id)}/blob`);
    return { blob: await response.blob(), record };
}

export function evictVoiceCacheAudioMemory(keys) {
    try { runtimeControls.evictAudio?.(keys); } catch { /* optional UI sync */ }
}
