import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createVoiceCacheStore, DEFAULT_SETTINGS, parseSettings } from '../store.mjs';

const key = label => createHash('sha256').update(label).digest('hex');
const item = text => ({ status: 'success', text, speechText: text, speaker_name: '苏遥', metadata: { engine: 'fish', originalText: text } });

async function fixture(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'st-voice-cache-test-'));
    let clock = 1_800_000_000_000;
    const store = createVoiceCacheStore(dir, { now: () => clock, logger: { warn() {} } });
    await store.init();
    t.after(async () => { try { await store.dispose(); } catch {} await fs.rm(dir, { recursive: true, force: true }); });
    return { dir, store, tick: milliseconds => { clock += milliseconds; } };
}

async function save(store, cacheKey, text, data = Buffer.from(`fake-audio:${text}`)) {
    const { id } = await store.beginAudioUpload({ key: cacheKey, item: item(text), mime: 'audio/mpeg' });
    return store.commitAudioUpload(id, data);
}

test('settings validate, persist, and survive a store restart', async t => {
    const { dir, store } = await fixture(t);
    assert.deepEqual(await store.getSettings(), DEFAULT_SETTINGS);
    await assert.rejects(() => store.updateSettings({ ...DEFAULT_SETTINGS, maxItems: -1 }), /最多保留/);
    await assert.rejects(() => store.updateSettings({ ...DEFAULT_SETTINGS, maxAgeDays: 1.5 }), /保留天数/);
    await assert.rejects(() => store.updateSettings({ ...DEFAULT_SETTINGS, autoCleanup: 'yes' }), /自动清理/);
    const changed = await store.updateSettings({ autoCleanup: false, maxItems: 7, maxAgeDays: 3, cleanupIntervalHours: 2 });
    await store.dispose();
    const reopened = createVoiceCacheStore(dir);
    await reopened.init();
    assert.deepEqual(await reopened.getSettings(), changed);
    await reopened.dispose();
    assert.throws(() => parseSettings({ maxItems: 5001 }), /最多保留/);
});

test('audio upload validates key, writes atomically, restores identical bytes and metadata', async t => {
    const { dir, store } = await fixture(t);
    const cacheKey = key('olivia');
    const { id } = await store.beginAudioUpload({ key: cacheKey, item: { ...item('第一句'), audioBlob: 'discard me' }, mime: 'audio/mpeg; codecs=mp3' });
    assert.equal(id, createHash('sha256').update(cacheKey).digest('hex'));
    await assert.rejects(() => fs.stat(path.join(dir, 'audio', 'data', `${id}.audio`)), /ENOENT/);
    const bytes = Buffer.from([0x49, 0x44, 0x33, 0, 1, 2, 3, 255]);
    const saved = await store.commitAudioUpload(id, bytes);
    assert.equal(saved.bytes, bytes.length);
    const meta = await store.getAudioMeta(cacheKey);
    assert.equal(meta.id, id);
    assert.equal(meta.mime, 'audio/mpeg');
    assert.equal(meta.item.text, '第一句');
    const bundle = await store.getAudioBundle(id);
    assert.deepEqual(bundle.data, bytes);
    assert.equal(bundle.key, cacheKey);
    assert.equal((await store.listAudio({ search: '苏遥' })).total, 1);
    assert.equal((await store.listAudio({ search: '不存在' })).total, 0);
    await assert.rejects(() => store.commitAudioUpload(id, Buffer.alloc(0)), /为空/);
    await assert.rejects(() => store.getAudioMeta('../../escape'), /缓存键无效/);
    await assert.rejects(() => store.getAudioBundle('../escape'), /缓存编号无效/);
    await assert.rejects(() => store.beginAudioUpload({ key: cacheKey, item: item('x'), mime: 'text/html' }), /只支持音频/);
});

test('provider-native Fish and standard TTS cache keys persist and rehydrate after restart', async t => {
    const { dir, store } = await fixture(t);
    const providerKeys = [
        'fish-tts-1k2j3l4m5n-27',
        'tts-id-3857432199106744019',
    ];
    for (const cacheKey of providerKeys) {
        const saved = await save(store, cacheKey, `spoken:${cacheKey}`);
        assert.equal(saved.id, createHash('sha256').update(cacheKey).digest('hex'));
        assert.equal((await store.getAudioMeta(cacheKey)).item.text, `spoken:${cacheKey}`);
    }
    await store.dispose();
    const reopened = createVoiceCacheStore(dir);
    try {
        await reopened.init();
        const listed = await reopened.listAudio();
        assert.equal(listed.total, 2);
        for (const cacheKey of providerKeys) {
            const meta = await reopened.getAudioMeta(cacheKey);
            assert.equal(meta.key, cacheKey);
            assert.equal((await reopened.getAudioBundle(meta.id)).data.toString(), `fake-audio:spoken:${cacheKey}`);
        }
        assert.equal(await reopened.deleteAudio(createHash('sha256').update(providerKeys[0]).digest('hex')), true);
        assert.equal(await reopened.getAudioMeta(providerKeys[0]), null);
        assert.equal((await reopened.getAudioMeta(providerKeys[1])).item.text, `spoken:${providerKeys[1]}`);
    } finally {
        await reopened.dispose();
    }
});

test('audio cache keys reject path-like, control-character, and oversized values', async t => {
    const { store } = await fixture(t);
    for (const badKey of ['', '../../escape', '..\\escape', 'fish tts', 'fish\nkey', '.fish', 'a'.repeat(1025)]) {
        await assert.rejects(() => store.beginAudioUpload({ key: badKey, item: item('x'), mime: 'audio/mpeg' }), /缓存键无效/);
        await assert.rejects(() => store.getAudioMeta(badKey), /缓存键无效/);
    }
    // Directives keep their stricter digest-key contract.
    await assert.rejects(async () => store.putDirective('fish-tts-1k2j3l4m5n-27', 'x'), /缓存键无效/);
});

test('auto cleanup keeps the most recently used audio and removes entries past retention age', async t => {
    const { store, tick } = await fixture(t);
    await store.updateSettings({ ...DEFAULT_SETTINGS, maxItems: 2, maxAgeDays: 2, cleanupIntervalHours: 6 });
    const a = await save(store, key('A'), 'A');
    tick(1000);
    const b = await save(store, key('B'), 'B');
    tick(1000);
    await store.getAudioBundle(a.id);
    tick(1000);
    const c = await save(store, key('C'), 'C');
    const result = await store.cleanupNow();
    assert.deepEqual(result, { audio: 1, directives: 0 });
    assert.equal(await store.getAudioMeta(key('B')), null);
    assert.equal((await store.getAudioMeta(key('A'))).id, a.id);
    assert.equal((await store.getAudioBundle(c.id)).bytes, c.bytes);
    tick(3 * 86400000);
    const aged = await store.cleanupNow();
    assert.deepEqual(aged, { audio: 2, directives: 0 });
    assert.equal((await store.getManifest()).stats.audio.count, 0);
});

test('zero limits mean unlimited; disabled auto cleanup keeps old entries until manual action', async t => {
    const { store, tick } = await fixture(t);
    await store.updateSettings({ autoCleanup: false, maxItems: 1, maxAgeDays: 1, cleanupIntervalHours: 6 });
    await save(store, key('A'), 'A');
    await save(store, key('B'), 'B');
    tick(10 * 86400000);
    assert.deepEqual(await store.cleanupNow(), { audio: 2, directives: 0 });
    assert.equal((await store.listAudio()).total, 0);
    await save(store, key('A'), 'A');
    await save(store, key('B'), 'B');
    await store.updateSettings({ autoCleanup: true, maxItems: 0, maxAgeDays: 0, cleanupIntervalHours: 6 });
    assert.deepEqual(await store.cleanupNow(), { audio: 0, directives: 0 });
    assert.equal((await store.listAudio()).total, 2);
});

test('directives persist, overwrite in place, expire with retention settings, and clear independently', async t => {
    const { dir, store, tick } = await fixture(t);
    const k = key('directives');
    const first = await store.putDirective(k, '原始 LLM 指令');
    const second = await store.putDirective(k, '修订后的原始指令');
    assert.equal(first.id, second.id);
    assert.equal((await store.getDirective(k)).text, '修订后的原始指令');
    const audio = await save(store, key('audio'), '音声');
    assert.equal(await store.deleteDirective(k), true);
    assert.equal((await store.getAudioBundle(audio.id)).bytes, audio.bytes);
    await store.updateSettings({ ...DEFAULT_SETTINGS, maxItems: 0, maxAgeDays: 2 });
    await store.putDirective(k, '临时指令');
    tick(3 * 86400000);
    await store.cleanupNow();
    assert.equal(await store.getDirective(k), null);
    await store.dispose();
    const reopened = createVoiceCacheStore(dir);
    await reopened.init();
    assert.equal(await reopened.getDirective(k), null);
    await reopened.dispose();
});

test('directive history lists newest first and restores optional replay context across restarts', async t => {
    const { dir, store, tick } = await fixture(t);
    const firstKey = key('history-first');
    const secondKey = key('history-second');
    const context = {
        fullMesText: '完整正文「对白」', rawMesText: '原始正文「对白」', cleanedMesText: '清洗正文「对白」',
        removedRanges: [{ start: 2, end: 6 }], updatedAt: 1_800_000_000_123,
    };
    const first = await store.putDirective(firstKey, '第一份指令', context);
    assert.equal(first.hasContext, true);
    assert.equal(first.updatedAt, 1_800_000_000_000);
    tick(1000);
    await store.putDirective(secondKey, '第二份指令  用于预览');
    tick(1000);
    let listed = await store.listDirectives({ limit: 1, offset: 0 });
    assert.equal(listed.total, 2);
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0].key, secondKey);
    assert.equal(listed.items[0].hasContext, false);
    assert.equal(listed.items[0].preview, '第二份指令 用于预览');
    listed = await store.listDirectives({ limit: 1, offset: 1 });
    assert.equal(listed.items[0].key, firstKey);
    assert.equal(listed.items[0].hasContext, true);
    const restored = await store.getDirective(firstKey);
    assert.equal(restored.text, '第一份指令');
    assert.deepEqual(restored.context, { version: 1, ...context });
    await assert.rejects(() => store.listDirectives({ limit: 0 }), /指令列表/);
    await assert.rejects(() => store.listDirectives({ offset: -1 }), /偏移/);
    assert.throws(() => store.putDirective(firstKey, 'x', { rawMesText: 1 }), /上下文无效/);
    assert.throws(() => store.putDirective(firstKey, 'x', { rawMesText: '正文', removedRanges: [{ start: 4, end: 2 }] }), /区间无效/);
    tick(1000);
    const edited = await store.putDirective(firstKey, '修改后的指令', { ...context, fullMesText: '修改后的正文' });
    assert.equal(edited.createdAt, first.createdAt);
    assert.equal(edited.updatedAt, 1_800_000_000_000 + 3000);
    listed = await store.listDirectives();
    assert.equal(listed.items[0].key, firstKey);
    await store.dispose();
    const reopened = createVoiceCacheStore(dir, { now: () => 1_800_000_000_999 });
    try {
        await reopened.init();
        const afterRestart = await reopened.getDirective(firstKey);
        assert.equal(afterRestart.text, '修改后的指令');
        assert.equal(afterRestart.hasContext, true);
        assert.equal(afterRestart.context.fullMesText, '修改后的正文');
        assert.equal((await reopened.getDirective(secondKey)).context, null);
        await reopened.putDirective(firstKey, '仅文本覆盖');
        assert.equal((await reopened.getDirective(firstKey)).context, null);
        assert.equal((await reopened.listDirectives()).items.find(entry => entry.key === firstKey).hasContext, false);
        await reopened.putDirective(firstKey, '再次带上下文', context);
        assert.equal((await fs.stat(path.join(dir, 'directives', `${first.id}.context.json`))).isFile(), true);
        assert.equal(await reopened.deleteDirective(firstKey), true);
        await assert.rejects(() => fs.stat(path.join(dir, 'directives', `${first.id}.context.json`)), /ENOENT/);
    } finally {
        await reopened.dispose();
    }
});

test('a fresh store instance rehydrates committed audio, directives and settings after shutdown', async t => {
    const { dir, store } = await fixture(t);
    const settings = { ...DEFAULT_SETTINGS, maxItems: 21 };
    await store.updateSettings(settings);
    const audio = await save(store, key('persist'), '重启后仍存在');
    const directive = await store.putDirective(key('persist'), '配置正文 $bgm=...');
    await store.dispose();
    const reopened = createVoiceCacheStore(dir);
    await reopened.init();
    assert.deepEqual(await reopened.getSettings(), settings);
    const restored = await reopened.getAudioBundle(audio.id);
    assert.equal(restored.item.text, '重启后仍存在');
    assert.equal(restored.data.toString(), 'fake-audio:重启后仍存在');
    assert.equal((await reopened.getDirective(directive.key)).text, '配置正文 $bgm=...');
    await reopened.dispose();
});

test('clear actions report counts and remove binaries but not unrelated files', async t => {
    const { dir, store } = await fixture(t);
    await save(store, key('one'), '一');
    await save(store, key('two'), '二');
    await store.putDirective(key('one'), '指令一');
    await fs.writeFile(path.join(dir, 'unrelated.txt'), 'keep');
    assert.equal(await store.clearAudio(), 2);
    assert.equal((await store.getManifest()).stats.audio.count, 0);
    assert.equal(await store.clearDirectives(), 1);
    assert.equal(await fs.readFile(path.join(dir, 'unrelated.txt'), 'utf8'), 'keep');
});

test('restart applies count retention immediately instead of waiting for the next interval', async t => {
    const { dir, store, tick } = await fixture(t);
    await store.updateSettings({ ...DEFAULT_SETTINGS, maxItems: 2, maxAgeDays: 30, cleanupIntervalHours: 24 });
    for (const label of ['one', 'two', 'three']) {
        await save(store, key(label), label);
        tick(1000);
    }
    await store.dispose();
    const reopened = createVoiceCacheStore(dir, { now: () => Date.now() + 1000, logger: { warn() {} } });
    try {
        await reopened.init();
        const manifest = await reopened.getManifest();
        assert.equal(manifest.stats.audio.count, 2);
        assert.equal(manifest.stats.lastCleanup.reason, 'startup');
        assert.equal(manifest.stats.lastCleanup.removed.audio, 1);
        assert.equal(await reopened.getAudioMeta(key('one')), null);
        assert.equal((await reopened.getAudioMeta(key('two'))).item.text, 'two');
        assert.equal((await reopened.getAudioMeta(key('three'))).item.text, 'three');
    } finally {
        await reopened.dispose();
    }
});
