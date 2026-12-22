/** Helpers for explicitly retrying failed audio-preview entries. */
export function getFailedTtsCacheKeys(items) {
    const values = items instanceof Map ? items.values() : (items || []);
    const keys = [];
    const seen = new Set();
    for (const item of values) {
        if (item?.status !== 'error' || typeof item.cacheKey !== 'string' || !item.cacheKey) continue;
        if (seen.has(item.cacheKey)) continue;
        seen.add(item.cacheKey);
        keys.push(item.cacheKey);
    }
    return keys;
}

/**
 * Retry one snapshot of failed entries, in order. A successful retry or a
 * failure does not stop the queue; entries that already recovered are skipped
 * so a double click or a concurrent single-card refresh cannot invoice twice.
 */
export async function retryFailedTtsItems({ keys, getItem, regenerate, onProgress = () => {} }) {
    const snapshot = [...new Set((keys || []).filter(key => typeof key === 'string' && key))];
    const summary = { total: snapshot.length, completed: 0, succeeded: 0, failed: 0, skipped: 0, failures: [] };
    const report = (phase, key = '', error = null) => {
        try { onProgress({ phase, key, error, ...summary }); } catch { /* UI progress must not interrupt paid requests. */ }
    };

    for (const key of snapshot) {
        if (getItem(key)?.status !== 'error') {
            summary.skipped += 1;
            summary.completed += 1;
            report('skipped', key);
            continue;
        }
        report('start', key);
        try {
            await regenerate(key);
            const latest = getItem(key);
            if (latest?.status === 'error') {
                const error = new Error(latest.error || '重新生成后仍为失败状态');
                summary.failed += 1;
                summary.failures.push({ key, error: error.message });
                report('failed', key, error);
            } else {
                summary.succeeded += 1;
                report('success', key);
            }
        } catch (error) {
            summary.failed += 1;
            summary.failures.push({ key, error: error?.message || String(error) });
            report('failed', key, error);
        }
        summary.completed += 1;
        report('progress', key);
    }
    report('done');
    return summary;
}
