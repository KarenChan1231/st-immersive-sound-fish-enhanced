import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { resetAudioMirrorForTests, resolveMirroredAudioUrl, fetchAudioAsset, extractProfileAudioUrls, migrateLegacyCanonicalRecord } from '../utils/local-audio-mirror.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quietLogger = { warn() {} };
const raw = 'https://raw.githubusercontent.com/example/audio-assets/refs/heads/main/music/Example 音乐.mp3';
const canonical = new URL(raw).href;
const hash = createHash('sha256').update(canonical).digest('hex');

function mirrorManifestResponse() {
    return new Response(JSON.stringify({ version: 1, count: 1, entries: [{ hash, ext: 'mp3', bytes: 512, sha256: 'x' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('mirrored resources resolve by canonical URL hash to a same-origin path', async () => {
    resetAudioMirrorForTests();
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(url);
        if (url === '/assets/st-immersive-sound-mirror/index.json') return mirrorManifestResponse();
        assert.equal(url, `/assets/st-immersive-sound-mirror/${hash}.txt`);
        return new Response('LOCAL', { status: 200 });
    };
    assert.equal(await resolveMirroredAudioUrl(raw, { fetchImpl }), `/assets/st-immersive-sound-mirror/${hash}.txt`);
    const response = await fetchAudioAsset(raw, { fetchImpl, logger: quietLogger });
    assert.equal(await response.text(), 'LOCAL');
    assert.equal(calls.length, 2, 'the public mirror index is fetched once per page');
    assert.ok(!calls.includes(raw), 'a mirrored URL does not hit raw.githubusercontent.com');
});

test('missing local file falls back to the original URL', async () => {
    resetAudioMirrorForTests();
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(url);
        if (url.endsWith('/index.json')) return mirrorManifestResponse();
        if (url.startsWith('/assets/')) return new Response('missing', { status: 404 });
        if (url === raw) return new Response('REMOTE', { status: 200 });
        throw new Error('unexpected URL ' + url);
    };
    const response = await fetchAudioAsset(raw, { fetchImpl, logger: quietLogger });
    assert.equal(await response.text(), 'REMOTE');
    assert.deepEqual(calls, ['/assets/st-immersive-sound-mirror/index.json', `/assets/st-immersive-sound-mirror/${hash}.txt`, raw]);
});

test('absence of a mirror leaves normal resource fetches unchanged', async () => {
    resetAudioMirrorForTests();
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(url);
        if (url.endsWith('/index.json')) return new Response('not found', { status: 404 });
        if (url === raw) return new Response('REMOTE', { status: 200 });
        throw new Error('unexpected URL ' + url);
    };
    assert.equal(await resolveMirroredAudioUrl(raw, { fetchImpl }), null);
    const response = await fetchAudioAsset(raw, { fetchImpl, logger: quietLogger });
    assert.equal(await response.text(), 'REMOTE');
    assert.deepEqual(calls, ['/assets/st-immersive-sound-mirror/index.json', raw]);
});

test('unlisted raw resources and non-GitHub URLs are never redirected', async () => {
    resetAudioMirrorForTests();
    const fetchImpl = async (url) => url.endsWith('/index.json') ? mirrorManifestResponse() : new Response('REMOTE', { status: 200 });
    const otherRaw = 'https://raw.githubusercontent.com/example/audio-assets/refs/heads/main/music/Other.mp3';
    assert.equal(await resolveMirroredAudioUrl(otherRaw, { fetchImpl }), null);
    assert.equal(await fetchAudioAsset('https://example.com/a.wav', { fetchImpl, logger: quietLogger }).then(r => r.text()), 'REMOTE');
});

test('bundle routes static-audio loading and automatic seeding through the mirror, preserving original cache keys', () => {
    const bundle = readFileSync(path.join(root, 'index.js'), 'utf8');
    assert.ok(bundle.includes('import { fetchAudioAsset as __forkFetchAudioAsset, seedMirroredAudioCache as __forkSeedMirroredAudioCache } from "./utils/local-audio-mirror.js";'));
    assert.ok(bundle.includes('console.log(`Fetching from network: ${url}`);\n      const response = await __forkFetchAudioAsset(url);'));
    assert.ok(bundle.includes('await saveToDB(url, arrayBuffer.slice(0));'), 'IndexedDB still uses the original resource URL as its key');
    assert.ok(bundle.includes('const response = await __forkFetchAudioAsset(music.url);'));
    assert.ok(bundle.includes('await saveToDB(music.url, arrayBuffer);'));
    const init = bundle.indexOf('async function initUI(callbacks = {}) {');
    const end = bundle.indexOf('// index.js\ninit_playback();', init);
    const tail = bundle.slice(init, end);
    assert.ok(tail.includes('__forkSeedMirroredAudioCache({'));
    // initUI scope has no `settings4` variable (it is local to one handler);
    // resolve settings from the extension-settings binding actually in scope.
    assert.ok(tail.includes('const __forkAudioSettings = extension_settings42[extensionName] || {};'));
    assert.ok(tail.includes('profiles: __forkAudioSettings.audio_asset_profiles,'));
    assert.ok(tail.includes('currentProfileName: __forkAudioSettings.current_audio_asset_profile'));
    assert.ok(tail.indexOf('__forkSeedMirroredAudioCache({') > tail.indexOf('_vcConfigureRuntime({'));
    assert.ok(tail.includes('__forkSeedMirroredAudioCache({') && tail.includes('_vcInitUi();\n}'));
    assert.ok(bundle.includes('const profileAudioByCanonicalUrl = /* @__PURE__ */ new Map();'), 'cache UI has a metadata fallback for legacy normalized keys');
    assert.ok(bundle.includes('const profileData = profileAudioMap.get(cachedItem.url) || profileAudioByCanonicalUrl.get(cachedItem.url);'));
    assert.ok(tail.includes('if ((result.added > 0 || result.migrated > 0) && typeof $ === "function")'), 'a migrated cache refreshes the list without new downloads');
});

test('mirror transport uses a download-manager-neutral text label without changing audio cache keys', () => {
    const moduleSource = readFileSync(path.join(root, 'utils/local-audio-mirror.js'), 'utf8');
    assert.ok(moduleSource.includes('const TRANSPORT_EXT = "txt";'));
    assert.ok(moduleSource.includes('`${MIRROR_BASE}${hash}.${TRANSPORT_EXT}`'));
    assert.ok(moduleSource.includes('putIfStillMissing(db, url, arrayBuffer)'), 'IndexedDB records keep the original raw URL as key');
});

test('seeded audio cache keys preserve the raw preset URL spelling used by stock playback and UI', () => {
    const moduleSource = readFileSync(path.join(root, 'utils/local-audio-mirror.js'), 'utf8');
    assert.notEqual(raw, canonical, 'the fixture actually exercises CJK/space URL normalization');
    const content = [`Music=${raw}=uploader=80=N/A`, '# ignored comment', 'Ambiance=https://example.com/not-mirrored.wav=u=100=N/A'].join('\n');
    assert.deepEqual(extractProfileAudioUrls(content), [raw]);
    assert.ok(moduleSource.includes('urls.add(raw);'));
    assert.ok(!moduleSource.includes('urls.add(new URL(raw).href)'));
});

test('legacy normalized cache records migrate to raw keys in place, preserving bytes and valid raw records', async () => {
    const canonical = new URL(raw).href;
    function fakeDb(records) {
        const map = new Map(records);
        return {
            map,
            transaction() {
                const tx = { oncomplete: null, onerror: null, onabort: null };
                let pending = 0;
                const maybeComplete = () => {
                    if (pending !== 0) return;
                    queueMicrotask(() => { if (pending === 0) tx.oncomplete?.(); });
                };
                tx.objectStore = () => ({
                    get(key) {
                        const request = {};
                        pending += 1;
                        queueMicrotask(() => {
                            request.result = map.get(key);
                            try { request.onsuccess?.(); } finally { pending -= 1; maybeComplete(); }
                        });
                        return request;
                    },
                    put(value) { map.set(value.url, value); return {}; },
                    delete(key) { map.delete(key); return {}; },
                });
                return tx;
            },
        };
    }
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
    const legacy = { url: canonical, arrayBuffer: bytes, timestamp: 123 };
    const migratedDb = fakeDb([[canonical, legacy]]);
    assert.equal(await migrateLegacyCanonicalRecord(migratedDb, raw), 'migrated');
    assert.equal(migratedDb.map.has(canonical), false);
    assert.equal(migratedDb.map.get(raw).url, raw);
    assert.strictEqual(migratedDb.map.get(raw).arrayBuffer, bytes, 'no refetch or byte copy during key repair');
    assert.equal(migratedDb.map.get(raw).timestamp, 123);

    const rawRecord = { url: raw, arrayBuffer: bytes, timestamp: 456 };
    const existingDb = fakeDb([[raw, rawRecord], [canonical, legacy]]);
    assert.equal(await migrateLegacyCanonicalRecord(existingDb, raw), 'present');
    assert.strictEqual(existingDb.map.get(raw), rawRecord);
    assert.strictEqual(existingDb.map.get(canonical), legacy);
    assert.equal(await migrateLegacyCanonicalRecord(fakeDb([]), raw), 'none');
});
