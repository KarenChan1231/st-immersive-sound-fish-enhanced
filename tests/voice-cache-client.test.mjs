import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const API = '/api/plugins/st-immersive-sound-cache';
let moduleSerial = 0;
const freshClient = () => import(`../utils/voice-cache-client.js?test=${Date.now()}-${++moduleSerial}`);
const keyOf = label => createHash('sha256').update(label).digest('hex');
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const waitFor = async condition => {
    for (let i = 0; i < 100; i += 1) {
        if (condition()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('timed out waiting for the cache write');
};

class MemoryCacheServer {
    constructor() {
        this.audio = new Map();
        this.directives = new Map();
        this.calls = [];
        this.fetch = this.fetch.bind(this);
    }

    async fetch(url, options = {}) {
        const parsed = new URL(url, 'http://localhost');
        const method = options.method || 'GET';
        this.calls.push({ method, path: parsed.pathname, csrf: new Headers(options.headers || {}).get('X-CSRF-Token') });
        if (url === '/csrf-token') return json({ token: 'csrf-refreshed' });
        assert.ok(parsed.pathname.startsWith(`${API}/`));
        const route = parsed.pathname.slice(API.length);
        if (method === 'POST' && route === '/audio/begin') {
            const { key, item, mime } = JSON.parse(options.body);
            const id = createHash('sha256').update(key).digest('hex');
            this.audio.set(id, { id, key, item, mime, bytes: 0, createdAt: 1_800_000_000_000 });
            return json({ id }, 201);
        }
        let match = route.match(/^\/audio\/([a-f0-9]{64})\/data$/);
        if (method === 'PUT' && match) {
            const record = [...this.audio.values()].find(entry => entry.id === match[1]);
            assert.ok(record);
            record.bytesData = Buffer.from(await options.body.arrayBuffer());
            record.bytes = record.bytesData.byteLength;
            return json({ id: record.id, bytes: record.bytes });
        }
        if (method === 'GET' && route === '/audio/meta') {
            const record = [...this.audio.values()].find(entry => entry.key === parsed.searchParams.get('key'));
            return record ? json(record) : json({ error: '未找到缓存' }, 404);
        }
        match = route.match(/^\/audio\/([a-f0-9]{64})\/blob$/);
        if (method === 'GET' && match) {
            const record = [...this.audio.values()].find(entry => entry.id === match[1]);
            return record ? new Response(record.bytesData, { headers: { 'Content-Type': record.mime } }) : json({ error: '未找到缓存文件' }, 404);
        }
        if (method === 'PUT' && route === '/audio/begin') return json({ error: 'unexpected' }, 500);
        match = route.match(/^\/directives\/([a-f0-9]{64})$/);
        if (match && method === 'PUT') {
            const id = createHash('sha256').update(`directive:${match[1]}`).digest('hex');
            this.directives.set(id, { id, key: match[1], text: JSON.parse(options.body).text });
            return json({ id });
        }
        if (match && method === 'GET') {
            const record = [...this.directives.values()].find(entry => entry.key === match[1]);
            return record ? json(record) : json({ error: '未找到缓存' }, 404);
        }
        if (route === '/audio' && method === 'DELETE') {
            const deleted = this.audio.size;
            this.audio.clear();
            return json({ deleted });
        }
        if (route === '/directives' && method === 'DELETE') {
            const deleted = this.directives.size;
            this.directives.clear();
            return json({ deleted });
        }
        return json({ error: `unexpected request ${method} ${route}` }, 404);
    }
}

function withFetch(t, server) {
    const previousFetch = globalThis.fetch;
    const previousWindow = globalThis.window;
    const previousWarn = console.warn;
    globalThis.fetch = server.fetch;
    globalThis.window = { token: 'csrf-initial' };
    console.warn = () => {};
    t.after(() => {
        globalThis.fetch = previousFetch;
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
        console.warn = previousWarn;
    });
}

function successfulItem(key, text = '你好，这是磁盘缓存测试。') {
    return {
        status: 'success',
        text,
        speechText: text,
        cacheKey: key,
        audioUrl: 'blob:memory-only',
        audioBlob: new Blob([Buffer.from('ID3-fake-audio')], { type: 'audio/mpeg' }),
        restoredFromDisk: true,
        __temporaryFlag: true,
        metadata: { engine: 'fish', originalText: '原始对白文本', speaker_name: '苏遥', mime: 'audio/mpeg' },
    };
}

test('cache snapshots contain only serializable display metadata, never audio or transient URLs', () => {
    // This assertion uses the shipped pure serializer directly; no browser globals are needed.
    return freshClient().then(({ serializeVoiceCacheItem }) => {
        const item = successfulItem('a'.repeat(64));
        item.metadata.self = item.metadata;
        item.metadata.nonFinite = Infinity;
        const snapshot = serializeVoiceCacheItem(item);
        assert.equal(snapshot.text, item.text);
        assert.equal(snapshot.metadata.originalText, item.metadata.originalText);
        assert.equal('audioBlob' in snapshot, false);
        assert.equal('audioUrl' in snapshot, false);
        assert.equal('cacheKey' in snapshot, false);
        assert.equal('restoredFromDisk' in snapshot, false);
        assert.equal('__temporaryFlag' in snapshot, false);
        assert.equal('self' in snapshot.metadata, false);
        assert.equal('nonFinite' in snapshot.metadata, false);
        assert.equal(serializeVoiceCacheItem({ status: 'pending' }), null);
        assert.equal(serializeVoiceCacheItem(null), null);
    });
});

test('successful synthesis is written to disk and can be hydrated after page memory is lost', async t => {
    const server = new MemoryCacheServer();
    withFetch(t, server);
    const key = keyOf('fish-persist');
    const original = successfulItem(key);
    const writer = await freshClient();
    const saved = await writer.persistVoiceCacheItem(key, original);
    assert.equal(saved.bytes, 14);
    assert.ok(server.calls.every(call => call.csrf === 'csrf-initial'));
    const stored = [...server.audio.values()][0].item;
    assert.equal(stored.metadata.originalText, '原始对白文本');
    assert.equal('audioBlob' in stored, false);
    assert.equal('audioUrl' in stored, false);

    // A separate module instance models a freshly loaded page with empty memory.
    const reader = await freshClient();
    let applied;
    const restored = await reader.restoreVoiceCacheItem(key, (cacheKey, value) => {
        applied = { cacheKey, value };
        return value;
    });
    assert.equal(applied.cacheKey, key);
    assert.equal(restored.status, 'success');
    assert.equal(restored.restoredFromDisk, true);
    assert.equal(restored.__voiceCacheHydrated, true);
    assert.equal(restored.audioBuffer.byteLength, 14);
    assert.equal(restored.metadata.speaker_name, '苏遥');
    assert.equal(Buffer.from(restored.audioBuffer).toString(), 'ID3-fake-audio');
    assert.equal(await reader.restoreVoiceCacheItem(keyOf('missing')), null);
});

test('tracking ignores pending and hydrated entries and archives real synthesis successes', async t => {
    const server = new MemoryCacheServer();
    withFetch(t, server);
    const client = await freshClient();
    const key = keyOf('tracked');
    client.trackVoiceCacheItem(key, successfulItem(key), { status: 'pending' });
    client.trackVoiceCacheItem(key, successfulItem(key), { status: 'success', __voiceCacheHydrated: true });
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(server.calls.length, 0);
    client.trackVoiceCacheItem(key, successfulItem(key), { status: 'success' });
    await waitFor(() => server.audio.size === 1);
    assert.equal([...server.audio.values()][0].key, key);
});

test('directives are written through in order, restored, and global clear also clears memory', async t => {
    const server = new MemoryCacheServer();
    withFetch(t, server);
    const client = await freshClient();
    // The shipped bundle keys its in-memory directive cache by raw message text.
    // The disk API accepts only a 64-char hex key, so the client must hash it.
    const key = '《示例故事》\n林舟：“所有人靠墙，准备迎战！”\n旁白：火光照亮了地牢。🌙';
    const expectedId = createHash('sha256').update(key, 'utf8').digest('hex');
    assert.equal(client.directiveCacheId(key), expectedId);
    client.rememberVoiceDirective(key, '原始 LLM 音频指令');
    await waitFor(() => server.directives.size === 1);
    assert.equal(server.calls.some(call => call.path === `/api/plugins/st-immersive-sound-cache/directives/${expectedId}`), true);
    assert.equal([...server.directives.values()][0].key, expectedId);
    assert.equal(await client.restoreVoiceDirective(key), '原始 LLM 音频指令');
    // A page reload starts with an empty in-memory cache but the same raw key.
    const reloadedClient = await freshClient();
    assert.equal(await reloadedClient.restoreVoiceDirective(key), '原始 LLM 音频指令');
    let clearedAudio = 0;
    let clearedDirectives = 0;
    client.configureVoiceCacheRuntime({ clearAudio: () => { clearedAudio += 1; }, clearDirectives: () => { clearedDirectives += 1; } });
    assert.equal(await client.clearAllVoiceCache(), true);
    assert.equal(clearedAudio, 1);
    assert.equal(clearedDirectives, 1);
    assert.equal(server.directives.size, 0);
    assert.equal(await client.restoreVoiceDirective(key), null);
});

test('an unavailable disk plugin is transparent and a rejected CSRF token is refreshed once', async t => {
    const offline = { fetch: async () => { throw new Error('offline'); } };
    withFetch(t, offline);
    const offlineClient = await freshClient();
    assert.equal(await offlineClient.restoreVoiceDirective('一段没有磁盘记录的原始消息'), null);
    assert.equal(await offlineClient.restoreVoiceCacheItem('a'.repeat(64)), null);
    assert.equal(await offlineClient.clearAllVoiceCache(), false);

    const server = new MemoryCacheServer();
    const normalFetch = server.fetch;
    let first = true;
    globalThis.fetch = async (url, options) => {
        if (first && url.startsWith(API)) {
            first = false;
            return json({ error: 'invalid csrf token' }, 403);
        }
        return normalFetch(url, options);
    };
    const retryClient = await freshClient();
    const manifest = await retryClient.getVoiceCacheManifest().catch(error => error);
    assert.equal(first, false);
    assert.equal(globalThis.window.token, 'csrf-refreshed');
    assert.ok(server.calls.some(call => call.path === '/csrf-token'));
    // The stub has no /manifest route, so validate the retry via a supported 404 path.
    assert.equal(manifest.status, 404);
});
