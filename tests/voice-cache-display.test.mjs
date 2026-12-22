import assert from 'node:assert/strict';
import { filterVoiceCacheByKind, getFishPerformanceDisplay, isVoiceCacheNarration } from '../utils/voice-cache-display.js';

const annotated = '“[sad][whispering]别过来……”他把灯压低。<emphasis>快走。</emphasis>';
const stored = { text: '别过来……他把灯压低。快走。', speechText: annotated, metadata: { engine: 'fish', model: 's3-pro' } };
assert.deepEqual(getFishPerformanceDisplay(stored, stored.metadata), { text: annotated, hasAnnotations: true, sameAsDisplay: false }, '缓存行应保留完整 Fish 表演文本及标签');
assert.deepEqual(getFishPerformanceDisplay({ speechText: '[像是在强忍泪水]对不起。' }, { engine: 'fish' }), { text: '[像是在强忍泪水]对不起。', hasAnnotations: true, sameAsDisplay: true }, '有标签时即便正文相同也显示表演栏');
assert.deepEqual(getFishPerformanceDisplay({ speechText: '普通对白。' }, { engine: 'fish' }), { text: '普通对白。', hasAnnotations: false, sameAsDisplay: true }, '旧缓存没有保存标签时标记为无标签，不重复显示同一句、不伪造标签');
assert.deepEqual(getFishPerformanceDisplay({ engine: 'fish', speechText: '来自顶层的旧格式' }, {}), { text: '来自顶层的旧格式', hasAnnotations: false, sameAsDisplay: true });
assert.deepEqual(getFishPerformanceDisplay({ text: '仅 metadata 有' }, { engine: 'fish', speechText: '[angry]火大。' }), { text: '[angry]火大。', hasAnnotations: true, sameAsDisplay: false });
assert.equal(getFishPerformanceDisplay({ text: '旁白', speechText: '旁白' }, { engine: 'nimo' }), null, '非 Fish 旁白不显示 Fish 表演栏');
assert.equal(getFishPerformanceDisplay({ text: '普通 TTS', metadata: { engine: 'tts' } }, { engine: 'tts' }), null);
assert.equal(getFishPerformanceDisplay({ metadata: { engine: 'fish', speechText: '   ' } }, { engine: 'fish', speechText: '' }), null);
assert.equal(getFishPerformanceDisplay(null, {}), null);
assert.equal(getFishPerformanceDisplay({ metadata: null, engine: 'fish', speechText: '旧条目' }, null).text, '旧条目');
assert.deepEqual(getFishPerformanceDisplay({ originalText: '干净原话。', speechText: '标点更完整，实际发送。' }, { engine: 'fish' }), { text: '标点更完整，实际发送。', hasAnnotations: false, sameAsDisplay: false }, '实际发送文本与卡片不同但仍无标签时也可查看');

const records = [
    { key: 'n1', item: { isNarration: true, text: '旁白一' } },
    { key: 'd1', item: { text: '画外音仍是台词', speaker_name: '画外音', metadata: { engine: 'fish', isNarration: false } } },
    { key: 'n2', item: { text: '旁白二', metadata: { engine: 'nimo', isNarration: true } } },
    { key: 'd2', item: { text: '普通对白', metadata: { engine: 'nimo' } } },
    { key: 'd3', item: { text: '旧数据没有标记' } },
];
assert.equal(isVoiceCacheNarration(records[0]), true, '顶层 isNarration 识别为旁白');
assert.equal(isVoiceCacheNarration(records[2]), true, 'metadata.isNarration 识别为旁白');
assert.equal(isVoiceCacheNarration(records[1]), false, 'Fish 画外音不应仅凭说话人被归为旁白');
assert.equal(isVoiceCacheNarration(null), false);
assert.deepEqual(filterVoiceCacheByKind(records, 'all').map(r => r.key), ['n1', 'd1', 'n2', 'd2', 'd3']);
assert.deepEqual(filterVoiceCacheByKind(records, 'dialogue').map(r => r.key), ['d1', 'd2', 'd3']);
assert.deepEqual(filterVoiceCacheByKind(records, 'narration').map(r => r.key), ['n1', 'n2']);
assert.deepEqual(filterVoiceCacheByKind(records, 'unknown').map(r => r.key), ['n1', 'd1', 'n2', 'd2', 'd3'], '未知筛选项安全回退全部');
assert.deepEqual(filterVoiceCacheByKind(records, 'dialogue'), records.filter(r => !isVoiceCacheNarration(r)), '台词过滤与旁白判定互补');
assert.deepEqual(filterVoiceCacheByKind(null, 'narration'), [], '缺失列表安全返回空');
const original = records.map(r => r.key);
filterVoiceCacheByKind(records, 'dialogue');
assert.deepEqual(records.map(r => r.key), original, '过滤不修改原列表');
console.log('voice cache performance display and narration filtering: 22 assertions passed');
