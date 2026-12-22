import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '..');
const extensionCandidates = [
    // This repository: server-plugin/st-immersive-sound-cache/test -> repository root.
    path.resolve(pluginRoot, '../../utils/voice-cache-client.js'),
    // Installed ST: plugins/st-immersive-sound-cache/test -> ST/public/scripts/extensions.
    path.resolve(pluginRoot, '../../public/scripts/extensions/third-party/st-immersive-sound/utils/voice-cache-client.js'),
];
const clientSource = (await Promise.all(extensionCandidates.map(async file => {
    try { await fs.access(file); return file; } catch { return null; }
}))).find(Boolean);
if (!clientSource) throw new Error('无法定位声临其境前端的 utils/voice-cache-client.js');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'st-voice-cache-http-'));
process.env.ST_VOICE_CACHE_DATA_DIR = temp;

const express = (await import('express')).default;
const plugin = await import(pathToFileURL(path.join(pluginRoot, 'index.mjs')).href);
const app = express();
const router = express.Router();
await plugin.init(router);
app.get('/csrf-token', (req, res) => res.json({ token: 'refreshed-test-token' }));
app.use('/api/plugins/st-immersive-sound-cache', (req, res, next) => {
    if (req.get('x-csrf-token') !== 'refreshed-test-token') return res.status(403).json({ error: 'bad csrf' });
    next();
}, router);
const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
const base = `http://127.0.0.1:${server.address().port}`;

// The browser helper is an ES module loaded by ST. Copy only for Node's extension resolution.
const copiedClient = path.join(temp, 'voice-cache-client.mjs');
await fs.copyFile(clientSource, copiedClient);
globalThis.window = { token: 'expired-test-token' };
globalThis.document = new EventTarget();
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (input, init) => nativeFetch(new URL(String(input), base), init);
const client = await import(pathToFileURL(copiedClient).href);
after(async () => {
    await new Promise(resolve => server.close(resolve));
    await plugin.exit();
    await fs.rm(temp, { recursive: true, force: true });
});

const raw = (route, method = 'GET', body, headers = {}) => fetch(route, {
    method, headers, body: body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body),
});

test('HTTP API rejects bad input and serves health and persisted bytes', async () => {
    assert.equal((await raw('/api/plugins/st-immersive-sound-cache/health')).status, 403);
    const health = await raw('/api/plugins/st-immersive-sound-cache/health', 'GET', undefined, { 'X-CSRF-Token': 'refreshed-test-token' });
    assert.equal(health.status, 200);
    assert.equal((await health.json()).id, 'st-immersive-sound-cache');
    const headers = { 'X-CSRF-Token': 'refreshed-test-token', 'Content-Type': 'application/json' };
    // Real Fish cache keys have the provider-native fish-tts-… form, not a hex digest.
    const key = 'fish-tts-1k2j3l4m5n-27';
    const begin = await raw('/api/plugins/st-immersive-sound-cache/audio/begin', 'POST', { key, mime: 'audio/mpeg', item: { status: 'success', text: 'hi' } }, headers);
    assert.equal(begin.status, 200);
    const { id } = await begin.json();
    const bytes = new Uint8Array([0x49, 0x44, 0x33, 7, 8, 9, 10]);
    const put = await raw(`/api/plugins/st-immersive-sound-cache/audio/${id}/data`, 'PUT', bytes, { 'X-CSRF-Token': 'refreshed-test-token', 'Content-Type': 'audio/mpeg' });
    assert.equal(put.status, 201);
    const meta = await raw(`/api/plugins/st-immersive-sound-cache/audio/meta?key=${encodeURIComponent(key)}`, 'GET', undefined, { 'X-CSRF-Token': 'refreshed-test-token' });
    assert.equal(meta.status, 200);
    assert.equal((await meta.json()).key, key);
    assert.deepEqual(new Uint8Array(await (await raw(`/api/plugins/st-immersive-sound-cache/audio/${id}/blob`, 'GET', undefined, { 'X-CSRF-Token': 'refreshed-test-token' })).arrayBuffer()), bytes);
    assert.equal((await raw(`/api/plugins/st-immersive-sound-cache/audio/${id}`, 'DELETE', undefined, { 'X-CSRF-Token': 'refreshed-test-token' })).status, 200);
    const bad = await raw('/api/plugins/st-immersive-sound-cache/settings', 'PUT', { maxItems: -3 }, headers);
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /最多保留/);
    const malformed = await raw('/api/plugins/st-immersive-sound-cache/settings', 'PUT', '{', headers);
    assert.equal(malformed.status, 400);
});

test('browser client refreshes stale CSRF, saves, restores and clears without exposing binary in JSON', async t => {
    assert.equal((await client.getVoiceCacheManifest()).id, 'st-immersive-sound-cache');
    assert.equal(globalThis.window.token, 'refreshed-test-token');
    const changes = [];
    const listener = event => changes.push(event.detail.type);
    document.addEventListener(client.VOICE_CACHE_CHANGED_EVENT, listener);
    t.after(() => document.removeEventListener(client.VOICE_CACHE_CHANGED_EVENT, listener));
    const key = 'b'.repeat(64);
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 250]);
    const synthesized = {
        status: 'success', cacheKey: key, text: '缓存台词', speechText: '缓存台词',
        speaker_name: '苏遥', audioBuffer: bytes.buffer, audioBlob: new Blob([bytes], { type: 'audio/mpeg' }),
        audioUrl: 'blob:old-page-url', metadata: { engine: 'fish', originalText: '原文保留', chunkIndex: [0, 1] },
    };
    const snapshot = client.serializeVoiceCacheItem(synthesized);
    assert.equal(snapshot.audioUrl, undefined);
    assert.equal(snapshot.audioBlob, undefined);
    assert.equal(snapshot.cacheKey, undefined);
    assert.deepEqual(snapshot.metadata.chunkIndex, [0, 1]);
    const saved = await client.persistVoiceCacheItem(key, synthesized);
    assert.equal(saved.id, createHash('sha256').update(key).digest('hex'));
    const manifest = await client.getVoiceCacheManifest();
    assert.equal(manifest.stats.audio.count, 1);
    assert.equal(manifest.stats.audio.bytes, bytes.length);
    const listed = await client.listVoiceCache({ search: '苏遥' });
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].item.audioBlob, undefined);
    let applied = null;
    const restored = await client.restoreVoiceCacheItem(key, (cacheKey, hydrated) => { applied = { cacheKey, hydrated }; return hydrated; });
    assert.ok(restored);
    assert.equal(applied.cacheKey, key);
    assert.equal(restored.status, 'success');
    assert.equal(restored.restoredFromDisk, true);
    assert.equal(restored.__voiceCacheHydrated, true);
    assert.equal(restored.metadata.originalText, '原文保留');
    assert.equal(restored.metadata.mime, 'audio/mpeg');
    assert.deepEqual([...new Uint8Array(await restored.audioBlob.arrayBuffer())], [...bytes]);
    assert.match(restored.audioUrl, /^blob:/);
    URL.revokeObjectURL(restored.audioUrl);
    const preview = await client.fetchVoiceAudio(saved.id);
    assert.equal(preview.blob.type, 'audio/mpeg');
    assert.equal(preview.blob.size, bytes.length);
    assert.ok(preview.record.lastAccessedAt >= saved.lastAccessedAt);
    client.rememberVoiceDirective(key, '第一版指令');
    const replayContext = {
        fullMesText: '完整正文「对白」', rawMesText: '原始正文「对白」', cleanedMesText: '清洗正文「对白」',
        removedRanges: [{ start: 2, end: 6 }], updatedAt: 1_800_000_000_123,
        audioBuffer: new Uint8Array([9, 9]), mesTextElement: { secret: 'DOM must not be serialized' },
    };
    client.rememberVoiceDirective(key, '修订后的指令', replayContext);
    assert.equal(await client.restoreVoiceDirective(key), '修订后的指令');
    const directiveList = await client.listVoiceCacheDirectives({ limit: 5 });
    assert.equal(directiveList.total, 1);
    const listedDirective = directiveList.items[0];
    assert.equal(listedDirective.key, client.directiveCacheId(key));
    assert.equal(listedDirective.hasContext, true);
    assert.equal(listedDirective.preview, '修订后的指令');
    assert.equal(listedDirective.text, undefined);
    const restoredDirective = await client.getVoiceCacheDirective(listedDirective.key);
    assert.equal(restoredDirective.text, '修订后的指令');
    assert.equal(restoredDirective.context.fullMesText, '完整正文「对白」');
    assert.equal(restoredDirective.context.removedRanges[0].end, 6);
    assert.equal(restoredDirective.context.audioBuffer, undefined);
    assert.equal(restoredDirective.context.mesTextElement, undefined);
    const onlyText = client.sanitizeVoiceDirectiveContext({ fullMesText: '正文', audioBuffer: new Uint8Array([1]) });
    assert.deepEqual(onlyText, { fullMesText: '正文', removedRanges: [] });
    assert.equal(client.sanitizeVoiceDirectiveContext({ audioBuffer: new Uint8Array([1]) }), null);
    assert.equal((await client.getVoiceCacheManifest()).stats.directives.count, 1);
    const evicted = [];
    let clearedAudio = 0;
    let clearedDirectives = 0;
    client.configureVoiceCacheRuntime({ evictAudio: cacheKey => evicted.push(cacheKey), clearAudio: () => { clearedAudio += 1; }, clearDirectives: () => { clearedDirectives += 1; } });
    assert.equal((await client.deleteVoiceCacheItem(saved.id, key)).deleted, true);
    assert.deepEqual(evicted, [key]);
    await client.persistVoiceCacheItem(key, synthesized);
    assert.equal(await client.restoreVoiceCacheItem('d'.repeat(64), () => {}), null);
    assert.equal(await client.clearAllVoiceCache(), true);
    assert.equal(clearedAudio, 1);
    assert.equal(clearedDirectives, 1);
    assert.equal((await client.getVoiceCacheManifest()).stats.totalBytes, 0);
    assert.ok(changes.includes('saved'));
    assert.ok(changes.includes('restored'));
    assert.ok(changes.includes('directive-saved'));
    assert.ok(changes.includes('cleared'));
});
