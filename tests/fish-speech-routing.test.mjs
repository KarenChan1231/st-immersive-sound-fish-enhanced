import assert from 'node:assert/strict';
import test from 'node:test';
import {
    normalizeFishSpeechParts, normalizeFishSpeechText, stripFishExpressionTags,
} from '../utils/fish-emotion.js';
import {
    isNarrationMixedContextRange, splitFishSpeechContext,
} from '../utils/fish-speech-routing.js';

const MIXED = '“周远在南门惹出大麻烦了。”苏遥抬起手，把刚才强行压制那口破裂玻璃柱槽的引力薄膜彻底收紧成一层透明晶体壳，将里面不断溢出的暗紫雾气死死封在原地。她走回铁门缝边向外望了一眼，原本沉静美丽的脸庞此刻神色凝重，“听外头这动静，守卫绝对不是像昨晚阿泽说的那样只是在警戒......他们这是动了真怒，有组织地从地底绕过来反包抄整座广场了。”';
const FIRST = '“周远在南门惹出大麻烦了。”';
const SECOND = '“听外头这动静，守卫绝对不是像昨晚阿泽说的那样只是在警戒......他们这是动了真怒，有组织地从地底绕过来反包抄整座广场了。”';

test('mixed paragraph yields only its two quoted utterances, never the action beats', () => {
    const result = splitFishSpeechContext(MIXED, '', ['苏遥']);
    assert.equal(result.mixed, true);
    assert.equal(result.trusted, true);
    assert.equal(result.parts.length, 2);
    assert.deepEqual(result.parts.map(part => part.text), [FIRST, SECOND]);
    assert.equal(MIXED.slice(result.parts[0].start, result.parts[0].end), FIRST);
    assert.equal(MIXED.slice(result.parts[1].start, result.parts[1].end), SECOND);
    for (const part of result.parts) {
        assert.equal(part.speech.accepted, false);
        assert.equal(part.speech.tagged, false);
        assert.equal(part.speech.text, part.text);
    }
    assert.equal(result.parts.map(part => part.text).join('').includes('苏遥抬起手'), false);
});

test('sequential Fish annotations are attached to their own speech and can be cached separately', () => {
    const annotated = `[angry]${FIRST.slice(1, -1)}[a restrained and hurt tone]${SECOND.slice(1, -1)}`;
    const result = splitFishSpeechContext(MIXED, annotated, ['苏遥']);
    assert.equal(result.mixed, true);
    assert.equal(result.trusted, true);
    assert.equal(result.parts.length, 2);
    assert.equal(result.parts[0].speech.accepted, true);
    assert.equal(result.parts[1].speech.accepted, true);
    assert.deepEqual(result.parts[0].speech.tags, ['angry']);
    assert.deepEqual(result.parts[1].speech.tags, ['a restrained and hurt tone']);
    assert.match(result.parts[0].speech.text, /^\[angry\]周远/);
    assert.match(result.parts[1].speech.text, /^\[a restrained and hurt tone\]听外头/);
    assert.notEqual(result.parts[0].speech.text, result.parts[1].speech.text);
    assert.equal(stripFishExpressionTags(result.parts[0].speech.text), FIRST.slice(1, -1));
    assert.equal(stripFishExpressionTags(result.parts[1].speech.text), SECOND.slice(1, -1));
    assert.equal(result.parts[0].speech.displayText, FIRST);
});

test('unverifiable annotations never mark a mixed split as trusted', () => {
    const result = splitFishSpeechContext(MIXED, '[very sad]只有一句被改写的话。', ['苏遥']);
    assert.equal(result.mixed, true);
    assert.equal(result.trusted, false);
    assert.ok(result.parts.every(part => part.speech.accepted === false));
    // Unannotated plain speech is a valid explicit fallback.
    assert.equal(splitFishSpeechContext(MIXED, '', ['苏遥']).trusted, true);
});

test('rewritten, missing or borrowed annotations fall back to untouched speech in every part', () => {
    for (const annotated of [
        '[angry]周远在南门惹出了大麻烦。[crying]听外头这动静。',
        '[angry]周远在南门惹出大麻烦了。',
        '[angry]周远在南门惹出大麻烦了。[crying]苏遥抬起手。[sad]听外头这动静……。',
        '[angry]周远在南门惹出大麻烦了。[crying]完全不同的第二句。',
    ]) {
        const result = splitFishSpeechContext(MIXED, annotated, ['苏遥']);
        assert.equal(result.mixed, true);
        assert.deepEqual(result.parts.map(part => part.text), [FIRST, SECOND]);
        for (const part of result.parts) {
            assert.equal(part.speech.accepted, false);
            assert.equal(part.speech.tagged, false);
            assert.equal(part.speech.text, part.text);
            assert.deepEqual(part.speech.tags, []);
        }
    }
});

test('pure quoted dialogue, markup-wrapped speech and unquoted dialogue keep the old single request', () => {
    for (const raw of [
        '“你好。”', '  “你好。”  ', '<font size="4">“你好。”</font>',
        '“你好。”', '你好。', '「你好，」他说，“再见。”',
    ]) {
        if (raw === '「你好，」他说，“再见。”') {
            // Two utterances separated by a reporting clause are mixed; this
            // input is covered below instead of asserting it remains pure.
            const split = splitFishSpeechContext(raw, '[happy]你好，[sad]再见。', []);
            assert.equal(split.mixed, true);
            assert.deepEqual(split.parts.map(part => part.text), ['「你好，」', '“再见。”']);
        } else {
            assert.equal(splitFishSpeechContext(raw, '[happy]你好。', []).mixed, false, raw);
        }
    }
    assert.equal(splitFishSpeechContext('', '[happy]你好。', []).mixed, false);
    assert.equal(splitFishSpeechContext('“没有闭合。', '[happy]你好。', []).mixed, false);
});

test('inline styling inside a mixed context is excluded from Fish text but positions stay on raw DOM text', () => {
    const raw = '<font color="red">“别动！”</font>她低声警告，手指扣紧扳机，“再过来我就开枪了。”';
    const result = splitFishSpeechContext(raw, '[shouting]别动！[cold and calm tone]再过来我就开枪了。', ['她']);
    assert.equal(result.mixed, true);
    assert.deepEqual(result.parts.map(part => part.text), ['“别动！”', '“再过来我就开枪了。”']);
    assert.equal(raw.slice(result.parts[0].start, result.parts[0].end), '<font color="red">“别动！”</font>'.replace(/^<font[^>]*>|<\/font>$/g, ''));
    assert.equal(result.parts[0].speech.text.includes('<font'), false);
    assert.equal(result.parts[0].speech.tagged, true);
    assert.equal(result.parts[1].speech.tagged, true);
    assert.equal(result.parts[1].speech.text.includes('她低声警告'), false);
});

test('normalizeFishSpeechParts preserves single-line normalization and caps tags per utterance', () => {
    const orig = '别走……等一下。';
    const raw = '[sad][trembling voice]别走……[slight pause]等一下。';
    assert.deepEqual(normalizeFishSpeechParts(raw, [orig]), [normalizeFishSpeechText(raw, orig)]);
    const parts = normalizeFishSpeechParts('[angry]'.repeat(11) + '够了！[sad]快走！', ['够了！', '快走！']);
    assert.equal(parts.length, 2);
    assert.equal(parts[0].tags.length, 10);
    assert.equal(parts[0].accepted, true);
    assert.deepEqual(parts[1].tags, ['sad']);
    assert.equal(parts[1].accepted, true);
    assert.deepEqual(normalizeFishSpeechParts('', [orig]), [normalizeFishSpeechText('', orig)]);
    assert.deepEqual(normalizeFishSpeechParts('[angry]你好。', ['', null]), []);
});

test('narration releases only raw ranges that cover protected speech; ordinary raw VOICE ranges still block narration', () => {
    const first = { start: 0, end: 14 };
    const second = { start: 104, end: 170 };
    assert.equal(isNarrationMixedContextRange({ start: 0, end: 170 }, [first, second]), true);
    assert.equal(isNarrationMixedContextRange({ start: 0, end: 170 }, [second]), true);
    assert.equal(isNarrationMixedContextRange({ start: 0, end: 14 }, [first, second]), false, 'single utterance stays fully blocked');
    assert.equal(isNarrationMixedContextRange({ start: 5, end: 14 }, [first]), false, 'partial coverage is not a mixed context');
    assert.equal(isNarrationMixedContextRange({ start: 0, end: 120 }, [first, second]), true, 'a raw range containing speech and prose is released even if it clips the next utterance');
    assert.equal(isNarrationMixedContextRange({ start: 10, end: 40 }, [first, second]), false, 'ordinary prose is not inside protected speech');
    assert.equal(isNarrationMixedContextRange({ start: 0, end: 170 }, []), false);
    assert.equal(isNarrationMixedContextRange(null, [first]), false);
});
