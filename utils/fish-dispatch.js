import {
    FISH_DEFAULT_BASE_URL,
    FISH_DEFAULT_MODEL,
    getFishSettings,
    resolveFishVoice,
    synthesizeFishAudio,
} from './fish-core.js';
import { normalizeFishSpeechText } from './fish-emotion.js';
import { restoreVoiceCacheItem } from './voice-cache-client.js';
import { createFishRequestQueue, FISH_DEFAULT_CONCURRENCY } from './fish-request-queue.js';
import { hasTimedSpeechTags, synthesizeTimedSpeechAudio } from './author-v4/timed-tts.js';

let runtime = null;
const fishQueue = createFishRequestQueue(FISH_DEFAULT_CONCURRENCY);

/**
 * Called once by the immersive-sound bundle. Keeps cache/notification behavior
 * identical to the built-in providers without importing the bundled module.
 */
export function configureFishDispatch(hooks) {
    if (!hooks || typeof hooks.addOrUpdateTtsItem !== 'function' || typeof hooks.getExtensionSettings !== 'function') {
        throw new Error('Fish Dispatch: 运行时挂钩无效');
    }
    runtime = hooks;
}

/**
 * Fish path for timed/director-tagged speech. The ordinary request path below
 * stays byte-for-byte the same when the text has no timing tags. Every segment
 * goes through the same Fish queue and credentials; only the audio is assembled
 * locally (minimum sentence duration and explicit silences). No provider
 * switch, voice change, cache key change or endpoint change is involved.
 */
async function synthesizeFishWithTiming(speechText, options) {
    if (!hasTimedSpeechTags(speechText)) return synthesizeFishAudio({ ...options, text: speechText });
    const timed = await synthesizeTimedSpeechAudio(speechText, async segmentText => {
        // Keep the same queue, retry, model, voice and cancellation path as a
        // normal Fish request. Empty/silence-only segments never reach Fish.
        const part = await fishQueue.run(() => synthesizeFishAudio({ ...options, text: segmentText }), { signal: options.signal });
        return { blob: part.blob };
    }, { signal: options.signal, createObjectUrl: false });
    return { ...timed, mime: 'audio/wav', bytes: timed.blob.size, chunks: [] };
}

function errorMessage(error) {
    return error?.message || String(error || 'Fish 语音合成失败');
}

/** Remove a cached Fish item so the next request really calls the API. */
export function invalidateFishCacheItem(cacheKey) {
    if (!runtime || !cacheKey) return;
    runtime.addOrUpdateTtsItem(cacheKey, { status: 'stale', audioDirty: true });
}

/**
 * Generate one immersive-sound dialogue item using Fish Audio.
 * Request shape: { cacheKey, text, speechText, speechTextOverride?, allowSpeechRewrite?,
 *                  context_texts, speaker, voiceId, ir_description, special_effects,
 *                  spatial, metadata, force? }
 * `speechTextOverride` + `allowSpeechRewrite` are an explicit human edit from
 * audio preview, never a planner-controlled escape hatch.
 */
export async function initiateFishRequest(request = {}) {
    if (!runtime) throw new Error('Fish Dispatch 尚未初始化');
    const {
        cacheKey, text, speechTextOverride, allowSpeechRewrite = false,
        context_texts: contextTexts, speaker = '', voiceId: requestedVoice = '', voiceTier = '',
        ir_description: irDescription = '', special_effects: specialEffects = '', spatial = '',
        metadata: requestMetadata = {}, force = false,
    } = request;

    if (!cacheKey) throw new Error('Fish: 缺少缓存键');
    if (typeof text !== 'string' || !text.trim()) {
        const error = new Error('Fish: 文本为空');
        runtime.addOrUpdateTtsItem(cacheKey, { status: 'error', error: error.message });
        throw error;
    }
    if (!/[\p{L}\p{N}]/u.test(text)) {
        const error = new Error('Fish: 跳过无可朗读字符的文本');
        runtime.addOrUpdateTtsItem(cacheKey, { status: 'error', error: error.message });
        throw error;
    }

    let shared;
    let voiceId;
    let resolution;
    try {
        shared = getFishSettings(runtime.getExtensionSettings());
        resolution = resolveFishVoice(runtime.getExtensionSettings(), {
            speaker,
            explicitVoiceId: requestedVoice || '',
            voiceTier: voiceTier || requestMetadata.voiceTier || '',
        });
        voiceId = resolution.voiceId;
    } catch (error) {
        runtime.addOrUpdateTtsItem(cacheKey, { status: 'error', error: errorMessage(error) });
        throw error;
    }
    const baseUrl = shared.baseUrl || FISH_DEFAULT_BASE_URL;
    const model = shared.model || FISH_DEFAULT_MODEL;
    // Use the same normalized shared settings that produced the in-page cache
    // key. Reading a different nested setting here used to yield 'normal' while
    // the UI/cache key used 'balanced', splitting otherwise identical requests.
    const latency = shared.latency || 'balanced';
    const speakerName = speaker || voiceId || 'Fish';
    // `text` stays the original dialogue for UI, lyrics, alignment and caches.
    // Only this Fish request uses the annotated speech. Regeneration reuses the
    // saved annotation only while the underlying dialogue is unchanged.
    const savedMetadataMatches = requestMetadata.originalText === text;
    const manuallyEditedSpeech = allowSpeechRewrite === true && typeof speechTextOverride === 'string';
    const candidateSpeech = manuallyEditedSpeech
        ? speechTextOverride
        : typeof request.speechText === 'string'
        ? request.speechText
        : savedMetadataMatches && typeof requestMetadata.speechText === 'string'
            ? requestMetadata.speechText
            : text;
    const speech = normalizeFishSpeechText(candidateSpeech, text, { model, allowRewrite: manuallyEditedSpeech });
    const speechText = speech.text;
    // The main bundle resolves the voice before dispatch so it can skip an
    // unbound speaker without even creating a request. Preserve that decision
    // (bound / tier / default) instead of relabelling it as an explicit voice.
    const preResolved = Boolean(requestedVoice && requestMetadata.voiceSource && requestedVoice === voiceId);
    const voiceSource = preResolved ? requestMetadata.voiceSource : resolution.source;
    const tierId = resolution.tierId || (preResolved ? requestMetadata.voiceTier || '' : '');
    const tierLabel = resolution.tierLabel || (preResolved ? requestMetadata.voiceTierLabel || '' : '');
    const metadata = {
        ...requestMetadata,
        engine: 'fish',
        voiceId,
        voiceSource,
        voiceTier: tierId,
        voiceTierLabel: tierLabel,
        boundSpeaker: speaker,
        model,
        baseUrl,
        latency,
        speaker: speakerName,
        text,
        originalText: text,
        speechText,
        expressionTags: speech.tags,
        expressionTagged: speech.tagged,
        context_texts: contextTexts,
    };

    const existing = runtime.getTtsItem?.(cacheKey);
    if (!force && existing?.status === 'success' && existing.audioUrl) {
        return { ...existing, metadata: { ...existing.metadata, ...metadata } };
    }
    if (!force && !existing) {
        const restored = await restoreVoiceCacheItem(cacheKey, runtime.addOrUpdateTtsItem);
        if (restored?.status === 'success' && restored.audioUrl) {
            return { ...restored, metadata: { ...restored.metadata, ...metadata } };
        }
    }
    if (!voiceId) {
        const error = new Error(resolution.source === 'skipped'
            ? `Fish 已按「仅绑定角色」策略跳过未绑定说话人「${speakerName}」，不请求声音合成。`
            : resolution.source === 'unconfigured' && resolution.tierId
            ? `Fish 档位「${resolution.tierLabel || resolution.tierId}」未配置音色 ID，且没有可用的默认音色。`
            : 'Fish 音色未配置：请在「Fish 音声 / 角色绑定」中为当前角色绑定音色 ID、配置档位/默认音色，或将未绑定策略设为跳过。');
        error.code = resolution.source === 'skipped' ? 'fish_voice_skipped' : (resolution.source === 'unconfigured' ? 'fish_voice_unconfigured' : 'fish_voice_missing');
        runtime.addOrUpdateTtsItem(cacheKey, { status: 'error', error: error.message, metadata });
        throw error;
    }

    runtime.addOrUpdateTtsItem(cacheKey, {
        cacheKey,
        text,
        speechText,
        context_texts: contextTexts,
        speaker: `fish:${voiceId}`,
        speaker_name: speakerName,
        voiceSource,
        voiceTier: tierId,
        ir_description: irDescription,
        special_effects: specialEffects,
        spatial,
        status: 'pending',
        audioDirty: false,
        error: '',
        metadata,
    });
    runtime.ttsNotifyStart?.('fish', 'Fish Audio');
    runtime.floatBallStateManager?.startLoading?.();
    try {
        const result = await synthesizeFishWithTiming(speechText, {
            apiKey: shared.savedApiKey,
            baseUrl,
            model,
            voiceId,
            latency,
            signal: request.signal,
            timeoutMs: runtime.getFishTimeoutMs?.(),
            onProgress: progress => runtime.onFishProgress?.(cacheKey, progress),
        });
        const audioBuffer = await result.blob.arrayBuffer();
        const audioUrl = URL.createObjectURL(result.blob);
        const item = {
            status: 'success',
            audioBuffer,
            audioBlob: result.blob,
            audioUrl,
            text,
            speechText,
            context_texts: contextTexts,
            speaker: `fish:${voiceId}`,
            speaker_name: speakerName,
            voiceSource,
            voiceTier: tierId,
            ir_description: irDescription,
            special_effects: specialEffects,
            spatial,
            timestamp: Date.now(),
            audioDirty: false,
            error: '',
            fishChunks: result.chunks.length,
            metadata: { ...metadata, mime: result.mime, bytes: result.bytes, chunks: result.chunks.length },
        };
        return runtime.addOrUpdateTtsItem(cacheKey, item);
    } catch (error) {
        const message = errorMessage(error);
        try { runtime.addOrUpdateTtsItem(cacheKey, { status: 'error', error: message }); } catch { /* preserve original failure */ }
        throw error;
    } finally {
        runtime.floatBallStateManager?.stopLoading?.();
        runtime.ttsNotifyEnd?.('fish');
    }
}
