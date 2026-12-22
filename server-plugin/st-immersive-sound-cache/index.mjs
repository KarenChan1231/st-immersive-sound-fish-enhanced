import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVoiceCacheStore, HttpError, MAX_AUDIO_BYTES } from './store.mjs';

const PLUGIN_ID = 'st-immersive-sound-cache';
const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIRECTORY = process.env.ST_VOICE_CACHE_DATA_DIR || path.join(PLUGIN_ROOT, 'data');

export const info = {
    id: PLUGIN_ID,
    name: 'st-immersive-sound-cache',
    version: '1.1.0',
    description: 'Persistent, manageable Fish/standard TTS audio and audio-directive cache for st-immersive-sound.',
};

let store;

export async function init(router) {
    store = createVoiceCacheStore(DATA_DIRECTORY);
    await store.init();
    router.use(express.json({ limit: '12mb' }));
    const route = handler => async (req, res) => {
        try {
            const result = await handler(req, res);
            if (!res.headersSent && result !== undefined) res.json(result);
        } catch (error) {
            const status = Number.isInteger(error?.status) ? error.status : error?.type === 'entity.too.large' ? 413 : error instanceof SyntaxError ? 400 : 500;
            if (status >= 500) console.warn(`[${PLUGIN_ID}] 请求失败`, error);
            if (!res.headersSent) res.status(status).json({ error: status >= 500 ? '缓存服务处理失败' : error.message });
        }
    };

    router.get('/health', route(async () => ({ ok: true, id: PLUGIN_ID, version: info.version })));
    router.get('/manifest', route(async () => ({ id: PLUGIN_ID, version: info.version, ...(await store.getManifest()) })));
    router.get('/settings', route(async () => store.getSettings()));
    router.put('/settings', route(async req => store.updateSettings(req.body)));
    router.post('/cleanup', route(async () => ({ removed: await store.cleanupNow() })));

    router.get('/audio', route(async req => store.listAudio(req.query)));
    router.post('/audio/begin', route(async req => store.beginAudioUpload(req.body)));
    router.put('/audio/:id/data', express.raw({ type: () => true, limit: MAX_AUDIO_BYTES }), route(async (req, res) => {
        const record = await store.commitAudioUpload(req.params.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
        res.status(201).json(record);
    }));
    router.get('/audio/meta', route(async (req, res) => {
        const record = await store.getAudioMeta(String(req.query.key || ''));
        if (!record) return res.status(404).json({ error: '音声缓存不存在' });
        return record;
    }));
    router.get('/audio/:id/blob', route(async (req, res) => {
        const bundle = await store.getAudioBundle(req.params.id);
        res.set('Content-Type', bundle.mime);
        res.set('Content-Length', String(bundle.bytes));
        res.set('Cache-Control', 'no-store');
        res.set('X-Content-Type-Options', 'nosniff');
        res.end(bundle.data);
        return undefined;
    }));
    router.put('/audio/:id', route(async req => {
        if (!req.body || typeof req.body !== 'object' || !('item' in req.body)) throw new HttpError(400, '缺少音声缓存条目');
        return store.setAudioMeta(req.params.id, req.body.item, req.body.expectedBytes);
    }));
    router.post('/audio/:id/touch', route(async req => store.touchAudio(req.params.id)));
    router.delete('/audio/:id', route(async req => ({ deleted: await store.deleteAudio(req.params.id) })));
    router.delete('/audio', route(async () => ({ deleted: await store.clearAudio() })));

    router.get('/directives', route(async req => store.listDirectives(req.query)));
    router.get('/directives/:key', route(async (req, res) => {
        const record = await store.getDirective(req.params.key);
        if (!record) return res.status(404).json({ error: '音频指令缓存不存在' });
        return record;
    }));
    router.put('/directives/:key', route(async req => store.putDirective(req.params.key, req.body?.text, req.body?.context)));
    router.delete('/directives/:key', route(async req => ({ deleted: await store.deleteDirective(req.params.key) })));
    router.delete('/directives', route(async () => ({ deleted: await store.clearDirectives() })));
    console.log(`[${PLUGIN_ID}] 持久化音声缓存已就绪：${DATA_DIRECTORY}`);
}

export async function exit() {
    if (store) await store.dispose();
}
