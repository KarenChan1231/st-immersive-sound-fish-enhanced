import assert from 'node:assert/strict';
import { getFailedTtsCacheKeys, retryFailedTtsItems } from '../utils/tts-preview-retry.js';

const cache = new Map([
    ['ok', { cacheKey: 'ok', status: 'success' }],
    ['bad-b', { cacheKey: 'bad-b', status: 'error' }],
    ['busy', { cacheKey: 'busy', status: 'pending' }],
    ['bad-a', { cacheKey: 'bad-a', status: 'error' }],
    ['bad-c', { cacheKey: 'bad-c', status: 'error' }],
    ['bad-no-key', { status: 'error' }],
]);

assert.deepEqual(getFailedTtsCacheKeys(cache), ['bad-b', 'bad-a', 'bad-c'], '只选择红色感叹号 error，不重试成功或生成中的条目');
assert.deepEqual(getFailedTtsCacheKeys([...cache.values(), { cacheKey: 'bad-a', status: 'error' }]), ['bad-b', 'bad-a', 'bad-c'], '数组输入并去重');
assert.deepEqual(getFailedTtsCacheKeys(null), []);

const events = [];
const calls = [];
const result = await retryFailedTtsItems({
    keys: ['bad-b', 'ok', 'bad-a', 'busy', 'bad-c', 'bad-a'],
    getItem: key => cache.get(key),
    regenerate: async key => {
        calls.push(key);
        events.push(`start:${key}`);
        if (key === 'bad-a') {
            cache.set(key, { cacheKey: key, status: 'error', error: 'still failing' });
            throw new Error('network down');
        }
        if (key === 'bad-c') {
            cache.set(key, { cacheKey: key, status: 'success' });
            return { status: 'success' };
        }
        cache.set(key, { cacheKey: key, status: 'success' });
    },
    onProgress: event => {
        if (event.phase === 'start') events.push(`queue:${event.key}`);
        if (event.phase === 'done') events.push('done');
    },
});
assert.deepEqual(calls, ['bad-b', 'bad-a', 'bad-c'], '按快照顺序执行，跳过已恢复项、成功项和 pending');
assert.deepEqual(events, ['queue:bad-b', 'start:bad-b', 'queue:bad-a', 'start:bad-a', 'queue:bad-c', 'start:bad-c', 'done'], '逐条等待，单条异常不中断后续');
assert.deepEqual({ ...result, failures: result.failures.map(f => f.key) }, { total: 5, completed: 5, succeeded: 2, failed: 1, skipped: 2, failures: ['bad-a'] }, '成功、失败与已恢复/非失败跳过项汇总正确');
assert.equal(cache.get('ok').status, 'success', '成功条目未被请求');
assert.equal(cache.get('busy').status, 'pending', 'pending 条目未被请求');
assert.equal(cache.get('bad-b').status, 'success', '重试成功后 Map 状态更新');

const retryOnce = await retryFailedTtsItems({
    keys: ['bad-a'],
    getItem: key => cache.get(key),
    regenerate: async key => { cache.set(key, { cacheKey: key, status: 'success' }); },
});
assert.equal(retryOnce.succeeded, 1, '失败的条目可在下一次批量刷新时重试');
assert.equal(getFailedTtsCacheKeys(cache).length, 0, '全部恢复后失败数为零');
assert.deepEqual(await retryFailedTtsItems({ keys: [], getItem: key => cache.get(key), regenerate: async () => { throw new Error('should not run'); } }), { total: 0, completed: 0, succeeded: 0, failed: 0, skipped: 0, failures: [] });

const held = { status: 'error' };
const callbackSafe = await retryFailedTtsItems({
    keys: ['bad-a'],
    getItem: () => held,
    regenerate: async () => { held.status = 'success'; },
    onProgress: () => { throw new Error('detached DOM'); },
});
assert.equal(callbackSafe.succeeded, 1, '进度回调异常不能打断已开始的请求或统计');
console.log('audio preview failed-item retry: passed');
