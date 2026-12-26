/** Shared FIFO admission queue for Fish Audio synthesis jobs. */
export const FISH_DEFAULT_CONCURRENCY = 4;

export function createFishRequestQueue(limit = FISH_DEFAULT_CONCURRENCY) {
    let max = Math.max(1, Math.trunc(Number(limit) || FISH_DEFAULT_CONCURRENCY));
    let active = 0;
    const waiting = [];
    const pump = () => {
        while (active < max && waiting.length) {
            const entry = waiting.shift();
            if (entry.signal?.aborted) { entry.reject(entry.abortError()); continue; }
            active += 1;
            Promise.resolve().then(entry.task).then(entry.resolve, entry.reject).finally(() => {
                active -= 1;
                entry.cleanup?.();
                pump();
            });
        }
    };
    return {
        run(task, options = {}) {
            return new Promise((resolve, reject) => {
                const abortError = () => options.signal?.reason instanceof Error ? options.signal.reason : Object.assign(new Error('已取消 Fish 合成请求'), { name: 'AbortError' });
                if (options.signal?.aborted) { reject(abortError()); return; }
                const entry = { task, resolve, reject, signal: options.signal, abortError };
                const onAbort = () => {
                    const index = waiting.indexOf(entry);
                    if (index >= 0) { waiting.splice(index, 1); entry.cleanup?.(); reject(abortError()); }
                };
                entry.cleanup = () => options.signal?.removeEventListener('abort', onAbort);
                options.signal?.addEventListener('abort', onAbort, { once: true });
                waiting.push(entry);
                pump();
            });
        },
        setLimit(value) { max = Math.max(1, Math.trunc(Number(value) || FISH_DEFAULT_CONCURRENCY)); pump(); },
        stats() { return { active, waiting: waiting.length, limit: max }; },
    };
}
