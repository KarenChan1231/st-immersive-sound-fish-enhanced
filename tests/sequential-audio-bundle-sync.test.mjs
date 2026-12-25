import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// index.js 是浏览器真正加载的 ESM；utils 下的源码不会被它自动引用。
// 这里锁定“可读内联引擎与维护源码一致”，并确认混淆播放器仍包含关键的取消/推进逻辑。
const bundle = await readFile(new URL('../index.js', import.meta.url), 'utf8');
const engineSource = await readFile(new URL('../utils/sequential-audio-engine.js', import.meta.url), 'utf8');
const playbackSource = await readFile(new URL('../utils/playback.js', import.meta.url), 'utf8');

function expectedInlineEngine() {
    let text = engineSource.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const start = text.indexOf('export class SequentialAudioEngine');
    assert.ok(start >= 0, 'source must export SequentialAudioEngine');
    return text.slice(start)
        .replace('export class SequentialAudioEngine {', 'wd=class{')
        .replace(/\bplayList\(/g, 'vs(')
        .replace(/\bplayingList\b/g, 'Ss')
        .replace(/\bstopAllAudio\b/g, 'bs')
        .replace(/\bisSfxWaitPlaying\b/g, 'ws')
        .replace(/\bbuildPlaybackTimeline\b/g, '_timelineBuild')
        .replace(/\blocatePlaybackSegment\b/g, '_timelineLocate')
        .trimEnd() + '\n}';
}

function count(haystack, needle) {
    return haystack.split(needle).length - 1;
}

test('浏览器包的内联 SequentialAudioEngine 与维护源码同步', () => {
    const inline = expectedInlineEngine();
    assert.ok(bundle.includes(inline), 'index.js 的内联引擎已过期：请用当前 utils 源码重新生成内联类');
    assert.equal(count(bundle, 'wd=class{'), 1);
    assert.ok(inline.includes('_playCurrentToken'));
    assert.ok(inline.includes('handleSegmentEnded'));
    assert.ok(inline.includes('resumePendingStart'));
    assert.ok(inline.includes('stalePending'));
});

test('浏览器包保留暂停吊销、异步取消、token 推进与 src 归属保护', () => {
    // 四个 await 后的完成检查：shouldUse / load / chain / ctx.resume。
    assert.equal(count(bundle, 'Ss[v.src]!==__stPending||!us(s)'), 4);
    assert.equal(count(bundle, 'function __stAbortPending'), 1);
    assert.equal(count(bundle, ',__stAbortPending(v,null,t,n,__stPending,__stToken);continue'), 3);
    assert.ok(bundle.includes('if(Ss[v.src]!==__stPending||!us(s))return fs(v,S,__stPending),a;if(t){n.__pausedForVoiceEntry=!1,(n.resumePendingStart?n.resumePendingStart(__stToken):n.resume());'));
    assert.ok(bundle.includes('playbackToken:__stToken}}'));
    assert.ok(bundle.includes('if(e&&e.source===C&&!e.source.loop){const t=e.regex_end??e.regex;ms("END"'));
    assert.ok(bundle.includes('n.handleSegmentEnded(V,v,e.playbackToken)'));
    // 源码侧同样保留关键实现，避免只改其一。
    assert.ok(playbackSource.includes('marker.handleSegmentEnded(cursrc, music, item.playbackToken)'));
    assert.ok(playbackSource.includes('if (item && item.source === player && !item.source.loop)'));
    assert.ok(playbackSource.includes('playbackToken,'));
});
