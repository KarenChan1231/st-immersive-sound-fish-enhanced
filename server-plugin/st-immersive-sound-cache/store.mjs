import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

export const DEFAULT_SETTINGS = Object.freeze({
    autoCleanup: true,
    maxItems: 200,
    maxAgeDays: 30,
    cleanupIntervalHours: 6,
});
export const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
export const MAX_DIRECTIVE_CHARS = 4 * 1024 * 1024;
export const MAX_DIRECTIVE_CONTEXT_BYTES = 4 * 1024 * 1024;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const MAX_AUDIO_ITEMS = 5000;
const MAX_DIRECTIVES = 10000;
const HEX_KEY = /^[a-f0-9]{40,128}$/;
const HEX_ID = /^[a-f0-9]{64}$/;
const AUDIO_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,1023}$/;

export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.name = 'HttpError';
        this.status = status;
    }
}

function integerInRange(value, label, min, max) {
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number) || !Number.isInteger(number) || number < min || number > max) {
        throw new HttpError(400, `${label} 应为 ${min}–${max} 的整数`);
    }
    return number;
}

export function parseSettings(input, base = DEFAULT_SETTINGS) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '无效的缓存设置');
    const next = { ...base };
    if ('autoCleanup' in input) {
        if (typeof input.autoCleanup !== 'boolean') throw new HttpError(400, '自动清理开关无效');
        next.autoCleanup = input.autoCleanup;
    }
    if ('maxItems' in input) next.maxItems = integerInRange(input.maxItems, '最多保留音声数', 0, MAX_AUDIO_ITEMS);
    if ('maxAgeDays' in input) next.maxAgeDays = integerInRange(input.maxAgeDays, '保留天数', 0, 3650);
    if ('cleanupIntervalHours' in input) next.cleanupIntervalHours = integerInRange(input.cleanupIntervalHours, '清理间隔', 1, 168);
    return next;
}

function normalizeLoadedSettings(input) {
    try {
        return parseSettings(input);
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
}

function digest(value) {
    return createHash('sha256').update(value).digest('hex');
}

async function writeAtomic(filePath, data) {
    const directory = path.dirname(filePath);
    const temporary = path.join(directory, `.${path.basename(filePath)}.${randomBytes(8).toString('hex')}.tmp`);
    try {
        await fs.writeFile(temporary, data);
        await fs.rename(temporary, filePath);
    } catch (error) {
        try { await fs.unlink(temporary); } catch { /* temporary may not exist */ }
        throw error;
    }
}

/**
 * Only the parsed story context needed to replay an edited audio directive is
 * persisted. DOM nodes, cached audio and unrelated runtime state never are.
 */
export function normalizeDirectiveContext(input) {
    if (input === undefined || input === null) return null;
    if (typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '音频指令的正文上下文无效');
    const context = { version: 1 };
    let total = 0;
    for (const field of ['fullMesText', 'rawMesText', 'cleanedMesText']) {
        const value = input[field] ?? '';
        if (typeof value !== 'string') throw new HttpError(400, '音频指令的正文上下文无效');
        total += value.length;
        if (total > MAX_DIRECTIVE_CHARS) throw new HttpError(413, '音频指令的正文上下文过长');
        context[field] = value;
    }
    if (!context.fullMesText && !context.rawMesText && !context.cleanedMesText) return null;
    const ranges = input.removedRanges ?? [];
    if (!Array.isArray(ranges) || ranges.length > 10000) throw new HttpError(400, '音频指令的正文区间无效');
    context.removedRanges = ranges.map(range => {
        if (!range || typeof range !== 'object' || !Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.end < range.start) {
            throw new HttpError(400, '音频指令的正文区间无效');
        }
        return { start: range.start, end: range.end };
    });
    const updatedAt = Number(input.updatedAt);
    context.updatedAt = Number.isFinite(updatedAt) && updatedAt > 0 ? Math.floor(updatedAt) : null;
    if (Buffer.byteLength(JSON.stringify(context), 'utf8') > MAX_DIRECTIVE_CONTEXT_BYTES) throw new HttpError(413, '音频指令的正文上下文过长');
    return context;
}

async function readJson(filePath, fallback) {
    try {
        return JSON.parse(await fs.readFile(filePath, 'utf8'));
    } catch (error) {
        if (error?.code === 'ENOENT') return fallback;
        throw error;
    }
}

export function createVoiceCacheStore(dataDirectory, { logger = console, now = () => Date.now() } = {}) {
    const root = path.resolve(dataDirectory);
    const dirs = {
        audioData: path.join(root, 'audio', 'data'),
        audioMeta: path.join(root, 'audio', 'meta'),
        directives: path.join(root, 'directives'),
    };
    const indexFile = path.join(root, 'audio', 'index.json');
    const directivesFile = path.join(root, 'directives', 'index.json');
    const settingsFile = path.join(root, 'settings.json');
    const stats = { audioBytes: 0, audioHits: 0, directiveHits: 0, saves: 0 };
    let settings = { ...DEFAULT_SETTINGS };
    let audio = new Map();
    let directives = new Map();
    let pending = new Map();
    let timer = null;
    let chain = Promise.resolve();
    let lastCleanup = null;

    function serial(task) {
        const next = chain.then(task, task);
        chain = next.catch(() => {});
        return next;
    }
    const clone = value => JSON.parse(JSON.stringify(value));
    const publicAudio = (id, record) => ({
        id, key: record.key, createdAt: record.createdAt, lastAccessedAt: record.lastAccessedAt,
        bytes: record.bytes, mime: record.mime, item: record.item,
    });
    function checkKey(key) {
        if (typeof key !== 'string' || !HEX_KEY.test(key)) throw new HttpError(400, '音声缓存键无效');
        return key;
    }
    // Generated audio uses provider-native cache keys (for example Fish's
    // `fish-tts-…` and the standard TTS `tts-id-…`), not only hex digests.
    // Keys never become paths: every storage lookup/addressing uses digest(key).
    function checkAudioKey(key) {
        if (typeof key !== 'string' || !AUDIO_KEY.test(key)) throw new HttpError(400, '音声缓存键无效');
        return key;
    }
    function checkId(id) {
        if (typeof id !== 'string' || !HEX_ID.test(id)) throw new HttpError(400, '音声缓存编号无效');
        return id;
    }
    async function persistSettings() { await writeAtomic(settingsFile, JSON.stringify(settings, null, 2)); }
    async function persistAudioIndex() { await writeAtomic(indexFile, JSON.stringify({ version: 1, items: Object.fromEntries(audio) })); }
    async function persistDirectiveIndex() { await writeAtomic(directivesFile, JSON.stringify({ version: 1, items: Object.fromEntries(directives) })); }
    function audioFile(id) { return path.join(dirs.audioData, `${checkId(id)}.audio`); }
    function metaFile(id) { return path.join(dirs.audioMeta, `${checkId(id)}.json`); }
    function directiveFile(id) { return path.join(dirs.directives, `${checkId(id)}.txt`); }
    function directiveContextFile(id) { return path.join(dirs.directives, `${checkId(id)}.context.json`); }
    function saveMeta(record) { return writeAtomic(metaFile(record.id), JSON.stringify(record)); }

    async function init() {
        await fs.mkdir(dirs.audioData, { recursive: true });
        await fs.mkdir(dirs.audioMeta, { recursive: true });
        await fs.mkdir(dirs.directives, { recursive: true });
        settings = normalizeLoadedSettings(await readJson(settingsFile, DEFAULT_SETTINGS));
        const audioData = await readJson(indexFile, { items: {} });
        const directiveData = await readJson(directivesFile, { items: {} });
        for (const [id, record] of Object.entries(audioData?.items || {})) {
            if (!HEX_ID.test(id) || !record || typeof record.key !== 'string' || !AUDIO_KEY.test(record.key) || digest(record.key) !== id) continue;
            try {
                const stat = await fs.stat(audioFile(id));
                if (!stat.isFile()) continue;
                const safe = { ...record, id, bytes: stat.size, lastAccessedAt: Number(record.lastAccessedAt) || Number(record.createdAt) || now() };
                audio.set(id, safe);
                stats.audioBytes += safe.bytes;
            } catch { /* index can retain a record whose audio is missing; it is pruned explicitly */ }
        }
        for (const [id, record] of Object.entries(directiveData?.items || {})) {
            if (!HEX_ID.test(id) || !record || typeof record.sha !== 'string') continue;
            let hasContext = record.hasContext === true;
            if (hasContext) {
                try {
                    const stat = await fs.stat(directiveContextFile(id));
                    hasContext = stat.isFile();
                } catch {
                    hasContext = false;
                }
            }
            directives.set(id, { ...record, id, hasContext });
        }
        for (const item of await fs.readdir(dirs.audioData)) {
            if (item.endsWith('.tmp')) await fs.unlink(path.join(dirs.audioData, item)).catch(() => {});
        }
        // Apply count/age retention immediately after loading persisted indexes,
        // rather than waiting a full interval (possibly hours) after a restart.
        await serial(() => pruneLocked('startup'));
        schedule();
    }

    async function deleteAudioLocked(id) {
        const record = audio.get(id);
        audio.delete(id);
        pending.delete(id);
        if (record) stats.audioBytes -= record.bytes;
        await Promise.all([
            fs.unlink(audioFile(id)).catch(error => { if (error?.code !== 'ENOENT') throw error; }),
            fs.unlink(metaFile(id)).catch(error => { if (error?.code !== 'ENOENT') throw error; }),
        ]);
    }
    async function deleteDirectiveLocked(id) {
        directives.delete(id);
        await Promise.all([directiveFile(id), directiveContextFile(id)].map(file => fs.unlink(file).catch(error => { if (error?.code !== 'ENOENT') throw error; })));
    }
    function publicDirective(record) {
        return {
            id: record.id,
            key: record.key,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt || record.createdAt || record.lastAccessedAt,
            lastAccessedAt: record.lastAccessedAt,
            bytes: record.bytes,
            sha: record.sha,
            hasContext: record.hasContext === true,
        };
    }
    async function pruneLocked(reason) {
        const at = now();
        const removed = { audio: 0, directives: 0 };
        // Turning off the scheduler does not disable the explicit “clean up now” action.
        const enforceRetention = settings.autoCleanup || reason === 'manual';
        // Zero explicitly means unlimited in the UI, not "delete everything".
        const limit = enforceRetention && settings.maxItems > 0 ? settings.maxItems : Number.POSITIVE_INFINITY;
        const oldest = [...audio.values()].sort((a, b) => (a.lastAccessedAt || a.createdAt) - (b.lastAccessedAt || b.createdAt));
        while (oldest.length > limit) {
            const record = oldest.shift();
            await deleteAudioLocked(record.id);
            removed.audio += 1;
        }
        const maxAge = enforceRetention ? settings.maxAgeDays * 86400000 : 0;
        if (maxAge > 0) {
            for (const record of [...audio.values()]) {
                if (at - (Number(record.lastAccessedAt) || Number(record.createdAt)) > maxAge) {
                    await deleteAudioLocked(record.id);
                    removed.audio += 1;
                }
            }
            for (const record of [...directives.values()]) {
                if (at - (Number(record.lastAccessedAt) || Number(record.createdAt)) > maxAge) {
                    await deleteDirectiveLocked(record.id);
                    removed.directives += 1;
                }
            }
        }
        if (removed.audio) await persistAudioIndex();
        if (removed.directives) await persistDirectiveIndex();
        lastCleanup = { at, reason, removed };
        return removed;
    }
    function schedule() {
        if (timer) clearInterval(timer);
        timer = null;
        if (!settings.autoCleanup) return;
        timer = setInterval(() => {
            serial(async () => {
                await pruneLocked('scheduled');
            }).catch(error => logger.warn?.('[st-immersive-sound-cache] 自动清理失败', error));
        }, settings.cleanupIntervalHours * 3600000);
        timer.unref?.();
    }
    async function statsLocked() {
        let directiveBytes = 0;
        for (const record of directives.values()) directiveBytes += Number(record.bytes) || 0;
        return {
            audio: { count: audio.size, bytes: Math.max(0, stats.audioBytes) },
            directives: { count: directives.size, bytes: directiveBytes },
            totalBytes: Math.max(0, stats.audioBytes) + directiveBytes,
            saves: stats.saves,
            lastCleanup,
            dataDirectory: root,
        };
    }

    return {
        init,
        getSettings: () => serial(() => clone(settings)),
        async updateSettings(input) {
            const next = parseSettings(input, settings);
            return serial(async () => {
                settings = next;
                await persistSettings();
                schedule();
                return clone(settings);
            });
        },
        getManifest: () => serial(async () => ({ settings: clone(settings), stats: await statsLocked() })),
        listAudio: (query = {}) => serial(() => {
            const limit = Math.min(100, Math.max(1, Number(query.limit) || 30));
            const offset = Math.max(0, Number(query.offset) || 0);
            const search = typeof query.search === 'string' ? query.search.trim().toLocaleLowerCase() : '';
            const sort = ['recent', 'oldest', 'size', 'created'].includes(query.sort) ? query.sort : 'recent';
            let records = [...audio.values()];
            if (search) records = records.filter(record => [record.key, record.item?.text, record.item?.speechText, record.item?.speaker_name, record.item?.metadata?.speaker_name]
                .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(search)));
            const sorters = {
                recent: (a, b) => b.lastAccessedAt - a.lastAccessedAt,
                oldest: (a, b) => a.lastAccessedAt - b.lastAccessedAt,
                created: (a, b) => b.createdAt - a.createdAt,
                size: (a, b) => b.bytes - a.bytes,
            };
            records.sort(sorters[sort]);
            return { total: records.length, offset, limit, items: records.slice(offset, offset + limit).map(record => publicAudio(record.id, record)) };
        }),
        async beginAudioUpload(input) {
            if (!input || typeof input !== 'object') throw new HttpError(400, '无效的音声缓存元数据');
            const key = checkAudioKey(input.key);
            if (!input.item || typeof input.item !== 'object' || Array.isArray(input.item) || typeof input.item.text !== 'string') {
                throw new HttpError(400, '无效的音声缓存条目');
            }
            const serialized = JSON.stringify(input.item);
            if (Buffer.byteLength(serialized) > MAX_METADATA_BYTES) throw new HttpError(413, '音声元数据过大');
            const item = JSON.parse(serialized);
            if (!item.metadata || typeof item.metadata !== 'object') item.metadata = {};
            const requested = String(input.mime || item.metadata.mime || item.mime || 'audio/mpeg').toLowerCase();
            if (!requested.startsWith('audio/')) throw new HttpError(415, '只支持音频缓存');
            const mime = requested.split(';')[0].trim().slice(0, 80);
            return serial(async () => {
                if (!audio.has(digest(key)) && audio.size >= MAX_AUDIO_ITEMS) throw new HttpError(507, '缓存条目达到上限');
                const id = digest(key);
                pending.set(id, { id, key, item, mime, createdAt: now() });
                return { id };
            });
        },
        async commitAudioUpload(id, buffer) {
            checkId(id);
            if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new HttpError(400, '音频数据为空');
            if (buffer.length > MAX_AUDIO_BYTES) throw new HttpError(413, '单个音频缓存不得超过 64 MB');
            return serial(async () => {
                const upload = pending.get(id);
                if (!upload) throw new HttpError(404, '上传会话不存在或已过期');
                const existing = audio.get(id);
                const previous = existing ? await fs.readFile(audioFile(id)).catch(() => null) : null;
                const previousMeta = existing ? await fs.readFile(metaFile(id)).catch(() => null) : null;
                const at = now();
                const record = {
                    id, key: upload.key, createdAt: existing?.createdAt || at, lastAccessedAt: at,
                    bytes: buffer.length, mime: upload.mime, item: upload.item,
                };
                try {
                    await writeAtomic(audioFile(id), buffer);
                    await writeAtomic(metaFile(id), JSON.stringify(record));
                    audio.set(id, record);
                    pending.delete(id);
                    if (existing) stats.audioBytes -= existing.bytes;
                    stats.audioBytes += record.bytes;
                    stats.saves += 1;
                    await persistAudioIndex();
                } catch (error) {
                    if (previous) await fs.writeFile(audioFile(id), previous).catch(() => {});
                    else await fs.unlink(audioFile(id)).catch(() => {});
                    if (previousMeta) await fs.writeFile(metaFile(id), previousMeta).catch(() => {});
                    else await fs.unlink(metaFile(id)).catch(() => {});
                    if (existing) {
                        audio.set(id, existing);
                        stats.audioBytes += existing.bytes - record.bytes;
                    } else {
                        audio.delete(id);
                        stats.audioBytes -= record.bytes;
                    }
                    stats.saves -= 1;
                    throw error;
                }
                return publicAudio(id, record);
            });
        },
        async setAudioMeta(id, updated, expectedBytes) {
            checkId(id);
            if (!updated || typeof updated !== 'object' || Array.isArray(updated)) throw new HttpError(400, '无效的音声缓存元数据');
            if (Buffer.byteLength(JSON.stringify(updated)) > MAX_METADATA_BYTES) throw new HttpError(413, '音声元数据过大');
            return serial(async () => {
                const existing = audio.get(id);
                if (!existing) throw new HttpError(404, '音声缓存不存在');
                if (expectedBytes !== undefined && existing.bytes !== expectedBytes) throw new HttpError(409, '音声缓存已更新，请重试');
                const record = { ...existing, item: JSON.parse(JSON.stringify(updated)), mime: existing.mime, lastAccessedAt: now() };
                await saveMeta(record);
                audio.set(id, record);
                await persistAudioIndex();
                return publicAudio(id, record);
            });
        },
        getAudioMeta: key => serial(() => {
            checkAudioKey(key);
            for (const record of audio.values()) {
                if (record.key === key) { stats.audioHits += 1; return publicAudio(record.id, record); }
            }
            return null;
        }),
        getAudioBundle: id => serial(async () => {
            checkId(id);
            const record = audio.get(id);
            if (!record) throw new HttpError(404, '音声缓存不存在');
            const data = await fs.readFile(audioFile(id));
            if (data.length !== record.bytes) throw new HttpError(409, '音声缓存文件不完整，请重新生成');
            const previousAccess = record.lastAccessedAt;
            record.lastAccessedAt = now();
            await saveMeta(record);
            await persistAudioIndex().catch(() => { /* access time is non-critical */ });
            if (previousAccess) stats.audioHits += 1;
            return { id: record.id, key: record.key, mime: record.mime, bytes: data.length, item: record.item, data };
        }),
        touchAudio: id => serial(() => {
            checkId(id);
            const record = audio.get(id);
            if (!record) throw new HttpError(404, '音声缓存不存在');
            record.lastAccessedAt = now();
            return saveMeta(record)
                .then(() => persistAudioIndex().catch(() => { /* access time is non-critical */ }))
                .then(() => publicAudio(id, record));
        }),
        deleteAudio: id => serial(async () => {
            checkId(id);
            if (!audio.has(id)) return false;
            await deleteAudioLocked(id);
            await persistAudioIndex();
            return true;
        }),
        clearAudio: () => serial(async () => {
            const count = audio.size;
            for (const id of [...audio.keys()]) await deleteAudioLocked(id);
            pending.clear();
            await persistAudioIndex();
            return count;
        }),
        listDirectives: input => serial(async () => {
            const limit = input?.limit === undefined ? 20 : Number(input.limit);
            const offset = input?.offset === undefined ? 0 : Number(input.offset);
            if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HttpError(400, '指令列表条数应为 1–100 的整数');
            if (!Number.isInteger(offset) || offset < 0 || offset > 1_000_000) throw new HttpError(400, '指令列表偏移无效');
            const newestFirst = [...directives.values()].sort((a, b) => (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0));
            const items = [];
            for (const record of newestFirst.slice(offset, offset + limit)) {
                let preview = '';
                try {
                    const text = await fs.readFile(directiveFile(record.id), 'utf8');
                    preview = text.replace(/\s+/g, ' ').trim().slice(0, 160);
                } catch (error) {
                    if (error?.code !== 'ENOENT') logger.warn?.('[st-immersive-sound-cache] 读取指令预览失败', error);
                }
                items.push({ ...publicDirective(record), preview });
            }
            return { total: newestFirst.length, offset, limit, items };
        }),
        getDirective: key => serial(async () => {
            checkKey(key);
            const id = digest(key);
            const record = directives.get(id);
            if (!record) return null;
            const text = await fs.readFile(directiveFile(id), 'utf8');
            record.lastAccessedAt = now();
            stats.directiveHits += 1;
            await persistDirectiveIndex().catch(() => { /* access time is non-critical */ });
            let context = null;
            if (record.hasContext === true) {
                try {
                    context = normalizeDirectiveContext(JSON.parse(await fs.readFile(directiveContextFile(id), 'utf8')));
                } catch (error) {
                    logger.warn?.('[st-immersive-sound-cache] 指令上下文不可用，仅返回指令文本', error);
                }
            }
            return { ...publicDirective(record), text, context };
        }),
        putDirective: (key, text, inputContext = null) => {
            checkKey(key);
            if (typeof text !== 'string' || !text.length) throw new HttpError(400, '音频指令不能为空');
            if (text.length > MAX_DIRECTIVE_CHARS) throw new HttpError(413, '音频指令过长');
            const context = normalizeDirectiveContext(inputContext);
            return serial(async () => {
                const id = digest(key);
                if (!directives.has(id) && directives.size >= MAX_DIRECTIVES) throw new HttpError(507, '指令缓存条目达到上限');
                const nowAt = now();
                const record = {
                    id, key, createdAt: directives.get(id)?.createdAt || nowAt, updatedAt: nowAt,
                    lastAccessedAt: nowAt, bytes: Buffer.byteLength(text), sha: digest(text), hasContext: Boolean(context),
                };
                await writeAtomic(directiveFile(id), text);
                if (context) await writeAtomic(directiveContextFile(id), JSON.stringify(context));
                else await fs.unlink(directiveContextFile(id)).catch(error => { if (error?.code !== 'ENOENT') throw error; });
                directives.set(id, record);
                await persistDirectiveIndex();
                return publicDirective(record);
            });
        },
        deleteDirective: key => {
            checkKey(key);
            return serial(async () => {
                const id = digest(key);
                if (!directives.has(id)) return false;
                await deleteDirectiveLocked(id);
                await persistDirectiveIndex();
                return true;
            });
        },
        clearDirectives: () => serial(async () => {
            const count = directives.size;
            for (const id of [...directives.keys()]) await deleteDirectiveLocked(id);
            await persistDirectiveIndex();
            return count;
        }),
        cleanupNow: () => serial(() => pruneLocked('manual')),
        dispose: () => serial(async () => { if (timer) clearInterval(timer); timer = null; }),
    };
}
