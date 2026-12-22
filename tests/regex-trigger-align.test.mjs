import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSoftCanonical, locateRegexTrigger } from '../utils/regex-trigger-align.js';

test('canonical view folds width/case and removes presentation punctuation only', () => {
    const raw = 'ＡＬＥＲＴ：“林舟……快走——别回头！”';
    const view = buildSoftCanonical(raw);
    assert.equal(view.text, 'alert林舟快走别回头');
    assert.equal(view.raw, raw);
    for (let i = 0; i < view.text.length; i++) {
        assert.equal(view.raw.slice(view.starts[i], view.ends[i]).normalize('NFKC').toLowerCase(), view.text[i]);
    }
});

test('aligns model trigger that omits/alters quotes and punctuation', () => {
    const search = '他说：“林舟——快走……别回头！”（然后转身）';
    const trigger = '"林舟，快走...别回头!"';
    const hit = locateRegexTrigger({ searchText: search, triggerText: trigger });
    assert.ok(hit);
    assert.equal(hit.method, 'canonical');
    assert.equal(hit.distance, 0);
    assert.equal(search.slice(hit.start, hit.end), '林舟——快走……别回头！');
});

test('existing exact text still wins with original punctuation and matching text', () => {
    const search = '他说：“快过来了……别出声！”';
    const hit = locateRegexTrigger({ searchText: search, triggerText: '快过来了……别出声！' });
    assert.ok(hit);
    assert.equal(search.slice(hit.start, hit.end), '快过来了……别出声！');
});

test('canonical fallback skips an occupied occurrence', () => {
    const search = '“来了！”然后又说：“来了！”';
    const first = search.indexOf('来了！');
    const second = search.indexOf('来了！', first + 1);
    const hit = locateRegexTrigger({
        searchText: search,
        triggerText: '来了!',
        occupiedRanges: [{ start: first, end: first + 3 }],
    });
    assert.ok(hit);
    assert.equal(hit.start, second);
    assert.equal(search.slice(hit.start, hit.end), '来了！');
});

test('bounded approximate match repairs a small wording drift inside a long trigger', () => {
    const search = '他压低声音说道：“外面的守军已经全部调走了，我们趁现在从西侧撤出去，别惊动院子里的猎犬。”说完便转身。';
    const trigger = '外面的守军已经全部撤离了，我们趁现在从西侧撤出去，别惊动院子里的猎犬。';
    const hit = locateRegexTrigger({ searchText: search, triggerText: trigger });
    assert.ok(hit);
    assert.equal(hit.method, 'canonical-fuzzy');
    assert.equal(hit.distance, 2);
    assert.equal(search.slice(hit.start, hit.end), '外面的守军已经全部调走了，我们趁现在从西侧撤出去，别惊动院子里的猎犬。');
});

test('approximate fallback refuses unrelated or very short text', () => {
    const unrelated = locateRegexTrigger({
        searchText: '春夏秋冬四季轮转草木荣枯山河湖海日月星辰皆入画卷。',
        triggerText: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥。',
    });
    assert.equal(unrelated, null);
    const short = locateRegexTrigger({ searchText: '他低声说：“走啊！”', triggerText: '跑吧' });
    assert.equal(short, null);
    const single = locateRegexTrigger({ searchText: '他连忙回答：“不！”', triggerText: '不，' });
    assert.equal(single, null);
});

test('karaoke mode maps a trigger found in regex-cleaned text back to original coordinates', () => {
    const raw = '他低声说：“林[系统校验通过]舟，立刻带人从西边撤，别管那些箱子。”随后关上门。';
    const cleaned = '他低声说:"林舟，立刻带人从西边撤，别管那些箱子。"随后关上门。';
    const trigger = '林舟,立刻带人从西边撤,别管那些箱子!';
    const hit = locateRegexTrigger({ searchText: raw, triggerText: trigger, alternateText: cleaned });
    assert.ok(hit, 'expected a mapped hit');
    assert.equal(hit.method, 'alternate-canonical');
    assert.ok(raw.slice(hit.start, hit.end).startsWith('林['));
    assert.ok(raw.slice(hit.start, hit.end).endsWith('箱子。'));
    assert.ok(hit.start >= raw.indexOf('林'));
    assert.ok(hit.end <= raw.indexOf('”随后'));
});
