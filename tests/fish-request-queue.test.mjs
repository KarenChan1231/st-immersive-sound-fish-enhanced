import assert from 'node:assert/strict';
import test from 'node:test';
import { createFishRequestQueue } from '../utils/fish-request-queue.js';
import { synthesizeFishAudio, fishRetryAfterMs } from '../utils/fish-core.js';

test('shared queue caps concurrent Fish jobs and preserves FIFO admission', async () => {
    const queue = createFishRequestQueue(4);
    let active = 0, peak = 0;
    const order = [];
    const jobs = Array.from({ length: 24 }, (_, id) => queue.run(async () => {
        order.push(id);
        active += 1; peak = Math.max(peak, active);
        await new Promise(resolve => setTimeout(resolve, id < 4 ? 12 : 2));
        active -= 1;
        return id;
    }));
    assert.deepEqual(await Promise.all(jobs), Array.from({ length: 24 }, (_, id) => id));
    assert.equal(peak, 4);
    assert.deepEqual(order.slice(0, 4), [0, 1, 2, 3]);
    assert.deepEqual(queue.stats(), { active: 0, waiting: 0, limit: 4 });
});

test('queued Fish job can be aborted without consuming a slot', async () => {
    const queue = createFishRequestQueue(1);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const first = queue.run(async () => { await gate; return 'first'; });
    const controller = new AbortController();
    const second = queue.run(async () => 'never', { signal: controller.signal });
    controller.abort();
    await assert.rejects(second, { name: 'AbortError' });
    release();
    assert.equal(await first, 'first');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(queue.stats(), { active: 0, waiting: 0, limit: 1 });
});

test('only HTTP 429 is retried, bounded, for the same unstarted chunk', async () => {
    let calls = 0;
    const request = { text: '你好。', apiKey: 'fixture', voiceId: 'voice-1', baseUrl: 'https://api.fish.audio', model: 's3-pro' };
    const fetcher = async () => {
        calls += 1;
        if (calls <= 2) return new Response(JSON.stringify({ message: 'Too many requests. concurrency limit' }), { status: 429 });
        return new Response(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    };
    const phases = [];
    const result = await synthesizeFishAudio({ ...request, retryBaseDelayMs: 0, onProgress: p => phases.push(p.phase) }, fetcher);
    assert.equal(calls, 3);
    assert.equal(result.bytes, 10);
    assert.equal(phases.filter(p => p === 'rate-limited').length, 2);
    let failures = 0;
    await assert.rejects(synthesizeFishAudio({ ...request, rateLimitRetries: 0 }, async () => { failures += 1; return new Response('busy', { status: 429 }); }), e => e.status === 429);
    assert.equal(failures, 1);
    let badRequests = 0;
    await assert.rejects(synthesizeFishAudio({ ...request, retryBaseDelayMs: 0 }, async () => { badRequests += 1; return new Response('bad input', { status: 400 }); }), e => e.status === 400);
    assert.equal(badRequests, 1);
});

test('429 retry delay honors Retry-After and stays bounded', () => {
    const response = headers => ({ headers: new Headers(headers) });
    assert.equal(fishRetryAfterMs(response({ 'Retry-After': '3' }), 0, 500), 3000);
    assert.equal(fishRetryAfterMs(response({ 'Retry-After': '120' }), 0, 1000), 30000);
    assert.equal(fishRetryAfterMs(response({}), 1, 500), 1000);
});
