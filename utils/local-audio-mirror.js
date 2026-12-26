/*
 * Local static-audio mirror support (fork additive).
 *
 * Some networks cannot reach raw.githubusercontent.com reliably. When ST serves
 * the fork's optional same-origin mirror at /assets/st-immersive-sound-mirror/,
 * resource fetches use those bytes. IndexedDB keys remain the original URLs, so
 * the stock cache UI, playback, and invalidation logic keep their existing keys.
 * Without a mirror (or if one file is absent), the original URL is used.
 */
const MIRROR_BASE = "/assets/st-immersive-sound-mirror/";
const RAW_PREFIX = "https://raw.githubusercontent.com/";
// Objects are real audio bytes, but are deliberately transported under a .txt
// label so download-manager browser extensions do not intercept background
// fetch() calls for .mp3/.aac/.wav URLs. ST serves these files as text/plain;
// fetch().arrayBuffer() still yields the exact original bytes.
const TRANSPORT_EXT = "txt";
const DB_NAME = "AudioCacheDB";
const DB_VERSION = 5;
const STORE_NAME = "audioCache";

let indexPromise = null;

function defaultLogger() {
  return globalThis.console || { info() {}, warn() {} };
}

/** @internal Kept for deterministic unit tests. */
export function resetAudioMirrorForTests() {
  indexPromise = null;
}

function loadMirrorIndex(fetchImpl) {
  if (!indexPromise) {
    indexPromise = (async () => {
      try {
        const response = await fetchImpl(`${MIRROR_BASE}index.json`, { cache: "no-store" });
        if (!response.ok) return null;
        const data = await response.json();
        if (data?.version !== 1 || !Array.isArray(data.entries)) return null;
        return new Map(data.entries.filter(entry => entry && /^[a-f0-9]{64}$/.test(entry.hash) && /^(mp3|aac|wav)$/.test(entry.ext)).map(entry => [entry.hash, entry]));
      } catch (_) {
        return null;
      }
    })();
  }
  return indexPromise;
}

async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Return a same-origin mirror URL for a listed raw-GitHub resource, or null. */
export async function resolveMirroredAudioUrl(url, { fetchImpl = globalThis.fetch } = {}) {
  if (typeof url !== "string" || !url.startsWith(RAW_PREFIX)) return null;
  let canonical;
  try {
    canonical = new URL(url).href;
  } catch (_) {
    return null;
  }
  const entries = await loadMirrorIndex(fetchImpl);
  if (!entries) return null;
  const hash = await sha256Hex(canonical);
  if (!hash) return null;
  const entry = entries.get(hash);
  return entry ? `${MIRROR_BASE}${hash}.${TRANSPORT_EXT}` : null;
}

/**
 * Fetch static audio from the local mirror when available, otherwise from the
 * original URL. Returns a normal Fetch Response either way.
 */
export async function fetchAudioAsset(url, { fetchImpl = globalThis.fetch, logger = defaultLogger() } = {}) {
  const localUrl = await resolveMirroredAudioUrl(url, { fetchImpl });
  if (localUrl) {
    try {
      const localResponse = await fetchImpl(localUrl);
      if (localResponse.ok) return localResponse;
      logger.warn(`[audio-mirror] 本地镜像返回 ${localResponse.status}，回退源地址`);
    } catch (error) {
      logger.warn("[audio-mirror] 本地镜像读取失败，回退源地址", error);
    }
  }
  return fetchImpl(url);
}

function openAudioCacheDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error("IndexedDB is unavailable"));
    const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = event => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "url" });
        store.createIndex("timestamp", "timestamp", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
}

function getCachedRecord(db, url) {
  return new Promise((resolve, reject) => {
    const request = db.transaction([STORE_NAME], "readonly").objectStore(STORE_NAME).get(url);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function putIfStillMissing(db, url, arrayBuffer) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    let outcome = "kept";
    const request = store.get(url);
    request.onsuccess = () => {
      const current = request.result;
      if (!current?.arrayBuffer || current.arrayBuffer.byteLength === 0) {
        store.put({ url, arrayBuffer, timestamp: Date.now() });
        outcome = "added";
      }
    };
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => resolve(outcome);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Collect the raw URL spellings used by the stock audio cache and UI.
 *
 * Do not replace these with `new URL(raw).href`: URL serialization percent-
 * encodes CJK/path characters, while the preset, playback, stock cache and
 * cache-management UI all use the original trimmed spelling as the IndexedDB
 * key. Canonicalization belongs only in the mirror hash lookup.
 *
 * @internal Exported for deterministic regression tests.
 */
export function extractProfileAudioUrls(content) {
  const urls = new Set();
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const firstEquals = line.indexOf("=");
    if (firstEquals < 0) continue;
    const raw = line.slice(firstEquals + 1).split("=")[0].trim();
    if (!raw.startsWith(RAW_PREFIX)) continue;
    urls.add(raw);
  }
  return Array.from(urls);
}

/**
 * fork.5 accidentally stored seeded audio under the URL-normalized key, which
 * the stock UI does not recognize. Move such records back to the raw key
 * without copying/refetching their bytes or touching an already valid raw
 * record. Returns "migrated", "present" (raw record already valid) or "none".
 *
 * @internal Exported for deterministic regression tests.
 */
export function migrateLegacyCanonicalRecord(db, rawUrl) {
  let canonical;
  try {
    canonical = new URL(rawUrl).href;
  } catch (_) {
    return Promise.resolve("none");
  }
  if (canonical === rawUrl) return Promise.resolve("none");
  return new Promise((resolve, reject) => {
    let outcome = "none";
    const transaction = db.transaction([STORE_NAME], "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const rawRequest = store.get(rawUrl);
    rawRequest.onerror = () => reject(rawRequest.error);
    rawRequest.onsuccess = () => {
      const existing = rawRequest.result;
      if (existing?.arrayBuffer && existing.arrayBuffer.byteLength > 0) {
        outcome = "present";
        return;
      }
      const legacyRequest = store.get(canonical);
      legacyRequest.onerror = () => reject(legacyRequest.error);
      legacyRequest.onsuccess = () => {
        const legacy = legacyRequest.result;
        if (!legacy?.arrayBuffer || legacy.arrayBuffer.byteLength === 0) return;
        store.put({ ...legacy, url: rawUrl });
        store.delete(canonical);
        outcome = "migrated";
      };
    };
    transaction.oncomplete = () => resolve(outcome);
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB migration failed"));
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB migration aborted"));
  });
}

/**
 * Fill missing IndexedDB entries for one audio preset from the local mirror.
 * Never overwrites an existing non-empty cache entry and never touches Fish,
 * directives, or the legacy cache clearing buttons. Safe to call again after a
 * reload: already-saved entries are skipped.
 */
export async function seedMirroredAudioCache({ profiles, currentProfileName, fetchImpl = globalThis.fetch, concurrency = 3, logger = defaultLogger() } = {}) {
  const entries = await loadMirrorIndex(fetchImpl);
  if (!entries) return { available: false, total: 0, added: 0, kept: 0, migrated: 0, failed: 0 };
  const profile = profiles?.[currentProfileName];
  if (!profile) return { available: true, total: 0, added: 0, kept: 0, migrated: 0, failed: 0 };
  const urls = extractProfileAudioUrls(profile.content);
  const result = { available: true, total: urls.length, added: 0, kept: 0, migrated: 0, failed: 0 };
  if (!urls.length) return result;
  let db;
  try {
    db = await openAudioCacheDatabase();
  } catch (error) {
    logger.warn("[audio-mirror] 无法打开浏览器缓存数据库", error);
    return { ...result, failed: urls.length };
  }
  try {
    let next = 0;
    const worker = async () => {
      while (true) {
        const index = next++;
        if (index >= urls.length) return;
        const url = urls[index];
        try {
          let wasMigrated = false;
          try {
            wasMigrated = (await migrateLegacyCanonicalRecord(db, url)) === "migrated";
            if (wasMigrated) result.migrated++;
          } catch (error) {
            // A failed repair must not block seeding a correctly keyed record.
            logger.warn("[audio-mirror] 旧缓存键迁移未完成，将检查原始键", error);
          }
          const existing = await getCachedRecord(db, url);
          if (existing?.arrayBuffer && existing.arrayBuffer.byteLength > 0) {
            if (!wasMigrated) result.kept++;
            continue;
          }
          const response = await fetchAudioAsset(url, { fetchImpl, logger });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const arrayBuffer = await response.arrayBuffer();
          if (arrayBuffer.byteLength < 12) throw new Error("empty audio response");
          const outcome = await putIfStillMissing(db, url, arrayBuffer);
          result[outcome]++;
        } catch (error) {
          result.failed++;
          logger.warn(`[audio-mirror] 预缓存失败（${index + 1}/${urls.length}）`, error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(4, concurrency)) }, worker));
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
  return result;
}
