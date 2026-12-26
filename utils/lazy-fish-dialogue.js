/**
 * Dialogue-mode Fish voices are prepared as local playback entries only.
 * Nothing in the planner touches Fish, the DOM, or the voice disk cache.
 */

export function shouldDeferFishDialogue({ useDialogueMode = false, download = false, suppressPlayback = false } = {}) {
    return useDialogueMode === true && download !== true && suppressPlayback !== true;
}

/** Build the same playable VOICE shape used by the eager branch, without an audio URL. */
export function planLazyFishVoice(requestData) {
    if (!requestData || typeof requestData !== 'object') throw new TypeError('Fish 对白计划缺少请求数据');
    const metadata = requestData.metadata && typeof requestData.metadata === 'object' ? requestData.metadata : {};
    const entry = {
        ...metadata,
        url: null,
        src: `VOICE-${metadata.speaker ?? requestData.speaker ?? ''}`,
        cacheKey: requestData.cacheKey,
        text: requestData.text,
        speedTextLen: String(metadata.context ?? requestData.text ?? '').length,
        volume: metadata.volume || 100,
        ir_description: requestData.ir_description,
        special_effects: requestData.special_effects,
        spatial: requestData.spatial,
        lazyFishDialogue: { request: requestData },
    };
    return entry;
}

export function isLazyFishVoiceItem(item) {
    return !!(item && typeof item === 'object' && item.lazyFishDialogue?.request);
}

function abortedError() {
    if (typeof DOMException === 'function') return new DOMException('Fish 按需配音已取消', 'AbortError');
    const error = new Error('Fish 按需配音已取消');
    error.name = 'AbortError';
    return error;
}

/**
 * The only function that invokes Fish for a planned item. A successful result
 * is cached on the original playback entry so later clicks never resubmit it.
 * abortAll() is hooked into the extension's stop-all path.
 */
export function createLazyFishVoiceLoader({ requestFish } = {}) {
    if (typeof requestFish !== 'function') throw new TypeError('按需 Fish 配音缺少请求函数');
    const active = new Set();

    async function load(item, { signal } = {}) {
        if (!isLazyFishVoiceItem(item)) return item;
        if (typeof item.url === 'string' && item.url) return item;
        if (signal?.aborted) throw abortedError();
        const descriptor = item.lazyFishDialogue;
        const controller = new AbortController();
        const forwardAbort = () => controller.abort(signal?.reason);
        if (signal) signal.addEventListener('abort', forwardAbort, { once: true });
        active.add(controller);
        descriptor.state = 'loading';
        try {
            const result = await requestFish({ ...descriptor.request, signal: controller.signal });
            if (controller.signal.aborted || signal?.aborted) throw abortedError();
            if (!result || typeof result.audioUrl !== 'string' || !result.audioUrl) {
                throw new Error('Fish 没有返回可播放的音频');
            }
            // Mutate the original entry: DialoguePlaybackController and playingList share this reference.
            item.url = result.audioUrl;
            item.audioUrl = result.audioUrl;
            if (result.cacheKey) item.cacheKey = result.cacheKey;
            if (typeof result.speechText === 'string') item.speechText = result.speechText;
            descriptor.state = 'ready';
            return item;
        } catch (error) {
            descriptor.state = 'idle';
            throw error;
        } finally {
            active.delete(controller);
            if (signal) signal.removeEventListener('abort', forwardAbort);
        }
    }

    function abortAll() {
        for (const controller of [...active]) controller.abort();
    }

    return { load, abortAll };
}
