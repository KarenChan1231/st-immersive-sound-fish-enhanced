import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { stripDirectorComments, parseTimedSpeechSegments, formatTimedSpeechBadge } from '../utils/author-v4/timed-tts.js';
import { createSeededRandom, seededRandomString, processRollPlaceholders, processRollInContent } from '../utils/author-v4/roll-processor.js';
import { buildAnchoredSegments, formatSegmentsForPrompt, parseSegmentId, parseSegmentRangePair } from '../utils/author-v4/segment-anchor.js';
import { convertOpenAIToVertexGemini, convertVertexToOpenAIResponse, buildVertexEndpoint } from '../utils/author-v4/vertex-service.js';
import { buildPlaybackSliceForVoice } from '../utils/v4-enhancements.js';

test('author v4 timed speech: strip director notes, keep timing and silence from source', () => {
    const raw = '<！别读这句！>开场。{"慢一点说",3}后面。{0.5}再见。';
    assert.equal(stripDirectorComments(raw), '开场。{"慢一点说",3}后面。{0.5}再见。');
    const parsed = parseTimedSpeechSegments(raw);
    const segs = parsed.segments;
    assert.deepEqual(segs.map(s => [s.type, s.text, s.minDuration ?? s.duration]), [
        ['text', '开场。', undefined],
        ['timed_text', '慢一点说', 3],
        ['text', '后面。', undefined],
        ['silence', undefined, 0.5],
        ['text', '再见。', undefined],
    ]);
    assert.equal(formatTimedSpeechBadge(raw), '⏱️2处/≥3.5s');
});

test('author v4 roll: seeded stream is deterministic and placeholders resolve', () => {
    const a = createSeededRandom(20261226), b = createSeededRandom(20261226);
    for (let i = 0; i < 8; i++) assert.equal(a(), b());
    assert.equal(seededRandomString(1234, 8), seededRandomString(1234, 8));
    assert.match(seededRandomString(1234, 8), /^[A-Za-z0-9]{8}$/);
    assert.doesNotMatch(processRollInContent('{{random::甲::乙}} {{roll 20}}'), /\{\{(?:random|roll)/);
});

test('author v4 segment anchors: stable clauses, quoted speech stays protected', () => {
    const text = '他抬头看向远处。『你好，世界！』她笑了，转过身去。';
    const segs = buildAnchoredSegments(text);
    assert.deepEqual(segs.map(s => s.text), ['他抬头看向远处。', '『你好，世界！』', '她笑了，', '转过身去。']);
    assert.match(formatSegmentsForPrompt(segs), /^\[S01\] 他抬头看向远处。/);
    assert.equal(parseSegmentId('S2'), 2);
    assert.deepEqual(parseSegmentRangePair('2-3'), [2, 3]);
});

test('author v4 Vertex adapter: OpenAI request and response shapes are converted', () => {
    const req = convertOpenAIToVertexGemini({
        model: 'gemini-2.5-pro',
        messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'hi' }],
        temperature: 0.5,
        max_tokens: 1024,
    });
    assert.deepEqual(req.contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
    assert.deepEqual(req.systemInstruction, { parts: [{ text: 's' }] });
    assert.equal(req.generationConfig.maxOutputTokens, 1024);
    assert.equal(buildVertexEndpoint('us-central1', 'p', 'gemini-2.5-pro', true),
        'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse');
    const out = convertVertexToOpenAIResponse({ candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1 } });
    assert.equal(out.choices[0].message.content, 'hello');
    assert.equal(out.usage.prompt_tokens, 2);
    assert.equal(out.usage.completion_tokens, 1);
    assert.equal(out.usage.total_tokens, 0);
});

test('sentence playback keeps one selected voice, local one-shots and looping beds', () => {
    const list = [
        { type: 'VOICE', src: 'v1', regex_start: 5, regex_end: 10 },
        { type: 'VOICE', src: 'ignored', regex: 6 },
        { type: 'SFX', src: 's-in', regex_start: 6, regex_end: 7 },
        { type: 'SFX', src: 's-out', regex_start: 11, regex_end: 12 },
        { type: 'SFX', src: 'loop', loop: true, regex: 1 },
        { type: 'Music', src: 'bgm', loop: true, regex: 1 },
        { type: 'Ambiance', src: 'rain', loop: true, regex: 1 },
    ];
    const slice = buildPlaybackSliceForVoice(list[0], list, 5);
    assert.deepEqual(slice.map(m => m.src), ['v1', 's-in', 'loop', 'bgm', 'rain']);
    assert.equal(slice[1].regex_start, 5);
});

test('fork bundle exposes the bridge and retains the full-reading teardown path', async () => {
    const bundle = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    assert.ok(bundle.includes('window.__stIsRuntimeBridge=Object.freeze({createSequentialEngine:'));
    assert.ok(bundle.includes("if (keepBackground) this.stop(); else bs(this);"));
    assert.ok(bundle.includes('if (this.options.onComplete) {'));
    assert.ok(bundle.includes("import './utils/v4-enhancements.js';"));
    assert.ok(bundle.includes('globalThis.__stV4OnEngineCreated?.(this);'));
});

test('default karaoke mode mounts dialogue buttons without replacing its marker', async () => {
    const bundle = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    assert.ok(bundle.includes('window.__stV4OnKaraokeCreated?.(Rv,e,t)}if(window.marker=Rv'));
    const src = await readFile(new URL('../utils/v4-enhancements.js', import.meta.url), 'utf8');
    assert.ok(src.includes("window.__stV4OnKaraokeCreated = (marker, root, musicList)"));
    assert.ok(src.includes('old?.stop?.()'), 'default karaoke rAF marker is stopped before dialogue playback');
});
