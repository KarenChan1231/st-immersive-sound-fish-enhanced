import assert from 'node:assert/strict';
import test from 'node:test';
import { FISH_DEFAULT_MODEL, buildFishRequest, normalizeFishBaseUrl } from '../utils/fish-core.js';

test('Fish Base URL permits HTTP only on explicit local loopback hosts', () => {
    for (const [input, expected] of [
        ['http://127.0.0.1:7860', 'http://127.0.0.1:7860/'],
        ['http://localhost:7860', 'http://localhost:7860/'],
        ['http://[::1]:7860', 'http://[::1]:7860/'],
        ['http://127.0.0.1:18080/v1', 'http://127.0.0.1:18080/'],
        [' http://LOCALHOST:9000/v1/ ', 'http://localhost:9000/'],
    ]) assert.equal(normalizeFishBaseUrl(input), expected);
});

test('Fish Base URL keeps rejecting non-loopback or ambiguous HTTP origins', () => {
    for (const input of [
        'http://api.fish.audio',
        'http://192.168.1.20:7860',
        'http://10.0.0.2:7860',
        'http://127.0.0.2:7860',
        'http://localhost.example.com:7860',
        'http://[::2]:7860',
        'http://127.0.0.1@evil.example:7860',
        'ftp://127.0.0.1:7860',
    ]) assert.throws(() => normalizeFishBaseUrl(input), /HTTPS/, input);
});

test('Fish Base URL HTTPS behavior and path normalization stay unchanged', () => {
    assert.equal(normalizeFishBaseUrl('https://api.fish.audio'), 'https://api.fish.audio/');
    assert.equal(normalizeFishBaseUrl('https://gateway.example.com/fish/v1'), 'https://gateway.example.com/fish/');
    assert.equal(normalizeFishBaseUrl('https://localhost:8443/custom/'), 'https://localhost:8443/custom/');
});

test('local proxy uses the existing Fish /v1/tts request format', () => {
    const request = buildFishRequest({ baseUrl: 'http://127.0.0.1:7860', apiKey: 'local-proxy-key', voiceId: 'voice-1', text: '你好。', model: FISH_DEFAULT_MODEL, latency: 'low' });
    assert.equal(request.url, '/proxy/http://127.0.0.1:7860/v1/tts');
    assert.equal(request.model, FISH_DEFAULT_MODEL);
    assert.equal(request.latency, 'low');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers.Authorization, 'Bearer local-proxy-key');
    assert.deepEqual(JSON.parse(request.options.body), { text: '你好。', reference_id: 'voice-1', format: 'mp3', latency: 'low' });
});
