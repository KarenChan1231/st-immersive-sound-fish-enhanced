import test from 'node:test';
import assert from 'node:assert/strict';
import {
    findDirectSpeechSpans,
    normalizeDialogueForMatch,
    planFishDialogueCoverage,
    scanDialogueSpans,
    subtractDialogues,
} from '../utils/fish-dialogue-guard.js';

const texts = (text, names = []) => findDirectSpeechSpans(text, names).map(s => s.innerText);

test('finds standalone Chinese dialogue, including inside a Fish emotion tag wrapper', () => {
    assert.deepEqual(texts('<Talk-Emo>“程雪，盾阵向西侧塌墙偏转三十度，别替那老头挡箭！”</Talk-Emo>'), [
        '程雪，盾阵向西侧塌墙偏转三十度，别替那老头挡箭！',
    ]);
    assert.deepEqual(texts('“先别叫了，想活命就闭上嘴。”'), ['先别叫了，想活命就闭上嘴。']);
});

test('accepts corner quotes, ASCII dialogue, nested single quotes, and balanced inline tags', () => {
    assert.deepEqual(texts('「站住！」少女从树后走了出来。'), ['站住！']);
    assert.deepEqual(texts('『你们先走。』'), ['你们先走。']);
    assert.deepEqual(texts('"Hold the east gate!"'), ['Hold the east gate!']);
    assert.deepEqual(texts('“她低声说：‘别怕。’随后转身。”'), ['她低声说：‘别怕。’随后转身。']);
    assert.deepEqual(texts('<span title="提示">正文没有对白。</span>'), []);
    assert.deepEqual(texts('<span title="提示">“真的有对白！”</span>'), ['真的有对白！']);
});

test('quoted terminology, UI labels, written sounds, and thoughts never become Fish speech', () => {
    for (const narration of [
        '“大撕裂”造成的伤口也传来了越来越清晰的剧痛。',
        '这种“穿着王都精良护甲的掠夺小队”成了战场上的常识。',
        '屏幕上出现了“确认”按钮，旁边写着“取消”。',
        '他心想：“她居然会来？”',
        '“她居然会来？”这个念头一闪而过。',
        '“该死！”他心中暗道。',
        '规则：“出发”是斥候的短距步法。',
        '他画了一个“危”字。',
        '她用“微弱但坚定”的声音回答完，便瘫倒在地。',
        '他说的“规矩”在这里没有人在意。',
        '她指了指木牌，上面写着“禁止入内”。',
        '他写道：“等风暴过去再出发。”',
        '系统提示：“任务已经完成。”',
        '她心里想着“不要回头”，脚步却慢了下来。',
        '<game>“大撕裂”造成全场持续伤害。</game>',
    ]) {
        assert.deepEqual(texts(narration), [], `should stay narration: ${narration}`);
    }
});

test('recognises real speech via a speech cue, quote-final punctuation, and after-quote attribution', () => {
    assert.deepEqual(texts('林舟看着夏岚，低声说：“别怕。”'), ['别怕。']);
    assert.deepEqual(texts('林舟低着头，沉声道：“别怕。”', ['林舟']), ['别怕。']);
    assert.deepEqual(texts('“别怕。”林舟低着头，沉声道。', ['林舟']), ['别怕。']);
    assert.deepEqual(texts('她只回了两个字“滚”，便转身离开。'), ['滚']);
    assert.deepEqual(texts('“滚。”林舟冷冷道。', ['林舟']), ['滚。']);
    assert.deepEqual(texts('“你好”林舟笑着说。', ['林舟']), ['你好']);
        assert.deepEqual(texts('守卫长：“封锁东门！”'), ['封锁东门！']);
        assert.deepEqual(texts('她压低声音：“别出声。”'), ['别出声。']);
        assert.deepEqual(texts('他指了指侧门：“从那边走。”'), ['从那边走。']);
        assert.deepEqual(texts('“别动。”他苦笑道。'), ['别动。']);
        assert.deepEqual(texts('“别动。”守卫苦笑道。'), ['别动。']);
});

test('named, generic, and omitted subjects are attributed without using the object of 对', () => {
    assert.equal(findDirectSpeechSpans('林舟看着夏岚，低声说：“别怕。”', ['林舟', '夏岚'])[0].speaker, '林舟');
    assert.equal(findDirectSpeechSpans('他对夏岚说：“把伤口按住。”', ['林舟', '夏岚'])[0].speaker, '');
    assert.equal(findDirectSpeechSpans('“出发！”林舟沉声道。', ['林舟'])[0].speaker, '林舟');
    assert.equal(findDirectSpeechSpans('“别怕。”夏岚轻声说。', ['林舟', '夏岚'])[0].speaker, '夏岚');
    assert.equal(findDirectSpeechSpans('年轻守卫低声说：“有人靠近。”')[0].speaker, '年轻守卫');
    assert.equal(findDirectSpeechSpans('“有人靠近。”年轻守卫低声说。')[0].speaker, '年轻守卫');
    assert.equal(findDirectSpeechSpans('“有人靠近！”另一人跟着喊。')[0].speaker, '另一人');
    assert.equal(findDirectSpeechSpans('“出发！”林舟留下的伤口隐隐作痛。', ['林舟'])[0].speaker, '');
});

test('scanner keeps Unicode code-point positions and nested delimiters intact', () => {
    const text = '前缀😀“外层「内层」结束”后缀';
    const [span] = scanDialogueSpans(text);
    assert.equal(text.slice(span.start, span.end), '“外层「内层」结束”');
    assert.equal(span.innerText, '外层「内层」结束');
    assert.equal(text.slice(span.innerStart, span.innerEnd), span.innerText);
});

test('existing planner entries cover only their own occurrences; missed lines are recovered in order', () => {
    const text = [
        '“程雪，盾阵向西侧塌墙偏转三十度！”',
        '',
        '林舟沉声道：“出发！”',
        '',
        '夏岚问：“能撑住吗？”',
        '',
        '“出发！”林舟又喊道。',
        '',
        '“大撕裂”造成的伤口还在痛。',
    ].join('\n');
    const rawEntries = [
        { regex: '“程雪，盾阵向西侧塌墙偏转三十度！”', speaker: '林舟', voice_tier: 'young_male' },
        { regex: '“大撕裂”造成的伤口还在痛。', speaker: '旁白', voice_tier: 'older_male' },
        { regex: '别处的一句台词', speaker: '夏岚', voice_tier: 'young_female' },
    ];
    const plan = planFishDialogueCoverage(text, rawEntries, { knownSpeakers: [{ name: '林舟' }, { name: '夏岚' }] });
    assert.deepEqual(plan.spans.map(s => s.innerText), ['程雪，盾阵向西侧塌墙偏转三十度！', '出发！', '能撑住吗？', '出发！']);
    assert.deepEqual(plan.spans.map(s => s.covered), [true, false, false, false]);
    assert.equal(plan.recovered.length, 3);
    assert.equal(plan.recovered[0].speaker, '林舟');
    assert.equal(plan.recovered[0].voice_tier, 'young_male');
    assert.equal(plan.recovered[1].speaker, '夏岚');
    assert.equal(plan.recovered[1].voice_tier, 'young_female');
    assert.equal(plan.recovered[2].speaker, '林舟');
    assert.equal(plan.recovered[2].__fishDirectSpeech, '出发！');
    assert.equal(plan.recovered[0].__fishRecovered, true);
    assert.equal(plan.coveredCount, 1);
    assert.deepEqual(plan.orderedEntries, [
        rawEntries[0], ...plan.recovered, rawEntries[1], rawEntries[2],
    ]);
});

test('one planner entry cannot swallow two identical lines; the uncovered duplicate is recovered', () => {
    const text = '“出发！”林舟喊道。\n\n“出发！”林舟又喊道。';
    const plan = planFishDialogueCoverage(text, [{ regex: '/出发！/', speaker: '林舟', voice_tier: 'young_male' }], { knownSpeakers: ['林舟'] });
    assert.deepEqual(plan.spans.map(s => s.covered), [true, false]);
    assert.equal(plan.coveredCount, 1);
    assert.equal(plan.recovered.length, 1);
    assert.equal(plan.recovered[0].speaker, '林舟');
    assert.equal(plan.recovered[0].regex, '出发！');
});

test('one multi-utterance Fish entry covers every dialogue it contains without a duplicate recovery', () => {
    const text = '“周远在南门惹出大麻烦了。”苏遥抬起手，把身后的铁门彻底封死。“听外头这动静，他们这是动了真怒，正从地底绕过整座广场。”';
    const entry = { regex: text, speaker: '苏遥', fish_text: '[angry]周远在南门惹出大麻烦了。[restrained]听外头这动静，他们这是动了真怒，正从地底绕过整座广场。' };
    const plan = planFishDialogueCoverage(text, [entry], { knownSpeakers: ['苏遥'] });
    assert.deepEqual(plan.spans.map(s => [s.innerText, s.covered]), [
        ['周远在南门惹出大麻烦了。', true],
        ['听外头这动静，他们这是动了真怒，正从地底绕过整座广场。', true],
    ]);
    assert.equal(plan.coveredCount, 2);
    assert.deepEqual(plan.recovered, []);
    assert.deepEqual(plan.orderedEntries, [entry]);
});

test('a long entry accounts for repeated lines only as often as they occur inside it', () => {
    const inside = '“出发！”林舟喊道。“出发！”夏岚也喊道。';
    const text = inside + '\n\n“出发！”第三个人又喊道。';
    const entry = { regex: inside, speaker: '林舟', voice_tier: 'young_male' };
    const plan = planFishDialogueCoverage(text, [entry], { knownSpeakers: ['林舟', '夏岚'] });
    assert.deepEqual(plan.spans.map(s => s.covered), [true, true, false]);
    assert.equal(plan.coveredCount, 2);
    assert.equal(plan.recovered.length, 1);
    assert.equal(plan.recovered[0].regex, '出发！');
    assert.equal(plan.orderedEntries[0], entry);
});

test('the same words from two characters keep their own order, speaker, and voice', () => {
    const text = '林舟沉声道：“出发！”\n\n夏岚轻声道：“出发！”';
    const first = { regex: '出发！', speaker: '林舟', voice_tier: 'young_male' };
    const plan = planFishDialogueCoverage(text, [first], { knownSpeakers: ['林舟', '夏岚'] });
    assert.deepEqual(plan.spans.map(s => s.covered), [true, false]);
    assert.deepEqual(plan.recovered.map(s => [s.speaker, s.voice_tier]), [['夏岚', '']]);
    assert.equal(plan.orderedEntries.length, 2);
    assert.equal(plan.orderedEntries[0], first);
    assert.equal(plan.orderedEntries[1], plan.recovered[0]);
});

test('reconciliation mirrors the literal matching done by the main VOICE loop', () => {
    const norm = normalizeDialogueForMatch('“你……真的要走？”');
    assert.equal(norm, '"你...真的要走?"');
    for (const regex of ['你……真的要走？', '你...真的要走？', '“你...真的要走？”']) {
        const plan = planFishDialogueCoverage('“你……真的要走？”', [{ regex, speaker: '林舟' }]);
        assert.equal(plan.spans[0].covered, true, `entry should cover the utterance: ${regex}`);
        assert.equal(plan.recovered.length, 0);
    }
    // These strings are not decoded by the real main loop; promising coverage
    // for them would suppress both Fish and narration without any playback.
    for (const regex of ['/你\\.{3}真的要走\\?/', '真的要走']) {
        const plan = planFishDialogueCoverage('“你……真的要走？”', [{ regex, speaker: '林舟' }]);
        assert.equal(plan.spans[0].covered, false, `the main loop cannot deliver this as the whole line: ${regex}`);
        assert.equal(plan.recovered.length, 1);
    }
    const plan = planFishDialogueCoverage('“你……真的要走？”', [{ regex: '你……真的要走？', speaker: '林舟' }]);
    assert.equal(plan.recovered.length, 0);
});

test('a repeated explicit name never makes the speaker the object of a preposition', () => {
    for (const line of ['年轻守卫看着夏岚低声说：“别动。”', '年轻守卫对夏岚说：“别动。”', '年轻守卫朝夏岚喊道：“别动。”']) {
        const [span] = findDirectSpeechSpans(line, ['夏岚']);
        assert.equal(span.innerText, '别动。');
        assert.equal(span.speaker, '年轻守卫');
    }
});

test('an entry already consumed by the main VOICE loop does not suppress recovery', () => {
    const text = '“先别叫了，想活命就闭上嘴。”';
    const plan = planFishDialogueCoverage(text, [{ regex: '先别叫了', speaker: '林舟' }], { usedIndices: [0] });
    assert.equal(plan.spans[0].covered, false);
    assert.equal(plan.recovered.length, 1);
});

test('unattributed recovered speech is assigned to default Fish speech; subtraction removes only its span', () => {
    const text = '寒风穿过树林。“先别叫了，想活命就闭上嘴。”远处传来脚步声。';
    const plan = planFishDialogueCoverage(text, []);
    assert.equal(plan.recovered.length, 1);
    assert.equal(plan.recovered[0].speaker, '画外音');
    assert.equal(plan.recovered[0].voice_tier, '');
    assert.deepEqual(subtractDialogues(text, plan.spans).map(r => text.slice(r.start, r.end)), ['寒风穿过树林。', '远处传来脚步声。']);
});

test('no spans on pure narration or empty input; malformed entries are ignored', () => {
    assert.deepEqual(planFishDialogueCoverage('', []), { spans: [], recovered: [], coveredCount: 0, orderedEntries: [] });
    assert.deepEqual(planFishDialogueCoverage('风雪越来越大，队伍向北撤离。', [{ regex: null }, null]).recovered, []);
    assert.deepEqual(texts('他说完就离开了。'), []);
});

test('inline styling stays in the indexOf-safe literal but never reaches Fish', () => {
    const text = '林舟低声道：“<font size="4">别动。</font>”';
    const raw = planFishDialogueCoverage(text, [{ regex: '别动。', speaker: '林舟' }], { knownSpeakers: ['林舟'] });
    assert.equal(raw.recovered.length, 1);
    assert.equal(raw.recovered[0].regex, '<font size="4">别动。</font>');
    assert.equal(raw.recovered[0].__fishDirectSpeech, '别动。');
    assert.ok(normalizeDialogueForMatch(text).includes(normalizeDialogueForMatch(raw.recovered[0].regex)));
    const alreadyMarked = planFishDialogueCoverage(text, [raw.recovered[0]], { knownSpeakers: ['林舟'] });
    assert.equal(alreadyMarked.spans[0].covered, true);
    assert.equal(alreadyMarked.recovered.length, 0);
    assert.deepEqual(findDirectSpeechSpans('她低声道：“<font size="4">别动。<br>退后！</font>”').map(s => s.visibleText), ['别动。\n退后！']);
});

test('model scratchpads and environment sound effects stay out of Fish speech', () => {
    const text = '<analysis>示例：“这是一段分析。” 应该回答：“这不是对白。”</analysis><StatusBlock>“时间：黄昏”</StatusBlock>\n寒风里传来“嗡——”，接着“轰——！！！”的一声巨响。\n“我们走吧！”她转身说道。';
    assert.deepEqual(texts(text), ['我们走吧！']);
    assert.deepEqual(texts('“砰！”门被撞开了。'), []);
});

test('quoted pure onomatopoeia is sound design, not an utterance', () => {
    const soundOnly = [
        '碎！滋啦——',
        '咕……咚！！',
        '咔嚓！',
        '噼里啪啦！',
        '噼里啪啦噼里啪啦！',
        '咕噜咕噜……',
        '稀里哗啦！',
        '轰隆隆～',
        '叮叮当当——',
        '噼啪噼啪，砰！',
    ];
    for (const sound of soundOnly) {
        assert.deepEqual(texts(`“${sound}”`), [], `quoted sound should not be spoken: ${sound}`);
    }
    // A genuine exclamation is not rejected just because it opens with a sound
    // syllable. At least one ordinary word must prevent classification as pure sfx.
    for (const speech of [
        '啊——！！我的眼睛！水里……泥水里有东西钻出来了！',
        '快退！退回广场上去！',
        '答！',
        '碎玻璃！',
        '好，听你的。',
    ]) {
        assert.deepEqual(texts(`“${speech}”`), [speech], `real speech must survive: ${speech}`);
    }
    const mixed = '“碎！滋啦——”\n玻璃碎裂，酸液飞溅。\n“快退！”林舟大喊道。\n“咕……咚！！”';
    assert.deepEqual(texts(mixed), ['快退！']);
    const plan = planFishDialogueCoverage(mixed, [], { knownSpeakers: ['林舟'] });
    assert.deepEqual(plan.recovered.map(item => item.context ?? item.text ?? item.regex).filter(Boolean).map(s => String(s).replace(/^“|”$/gu, '')), ['快退！']);
});

test('an explicitly planned VOICE for pure onomatopoeia is filtered out, without touching nearby speech', () => {
    const text = '“碎！滋啦——”\n玻璃碎裂。\n“咕……咚！！”\n“快退！”林舟大喊道。';
    const sfxPlan = { regex: '“碎！滋啦——”', speaker: '林舟', fish_text: '[angry]碎！滋啦——' };
    const sfxInner = { regex: '/咕……咚！！/', speaker: '夏岚' };
    const speech = { regex: '“快退！”', speaker: '林舟' };
    const plan = planFishDialogueCoverage(text, [sfxPlan, sfxInner, speech], { knownSpeakers: ['林舟', '夏岚'] });
    assert.deepEqual(plan.suppressedVoiceRegexes, [sfxPlan.regex, sfxInner.regex]);
    assert.deepEqual(plan.orderedEntries, [speech]);
    assert.equal(plan.recovered.length, 0);
    assert.deepEqual(plan.spans.map(span => span.visibleText), ['快退！']);
    // With no real dialogue in the message, nothing reaches the Fish loop.
    const soundOnly = planFishDialogueCoverage('“咔嚓！”\n“噼里啪啦！”', [
        { regex: '“咔嚓！”', speaker: '林舟' },
        { regex: '噼里啪啦', speaker: '旁白' },
        { regex: '不存在的纯声音', speaker: '林舟' },
    ]);
    assert.deepEqual(soundOnly.recovered, []);
    assert.deepEqual(soundOnly.orderedEntries.map(entry => entry.regex), ['不存在的纯声音']);
    assert.deepEqual(soundOnly.suppressedVoiceRegexes, ['“咔嚓！”', '噼里啪啦']);
    // A VOICE that contains real speech next to a sound remains the planner's
    // entry; the mixed-paragraph splitter later sends only the spoken words.
    const mixedEntry = { regex: '“碎！滋啦——”\n玻璃碎裂。\n“快退！”', speaker: '林舟' };
    const mixed = planFishDialogueCoverage('“碎！滋啦——”\n玻璃碎裂。\n“快退！”', [mixedEntry]);
    assert.equal(mixed.suppressedVoiceRegexes, undefined);
    assert.deepEqual(mixed.orderedEntries, [mixedEntry]);
});

test('state patches, code blocks and scripting tags never become Fish speech', () => {
    const text = [
        '<UpdateVariable><JSONPatch>[{"path":"/状态/提示","value":"冻结时间并恢复所有伤势。"}]</JSONPatch></UpdateVariable>',
        '```json',
        '{"message":"删除整个存档，然后重新开始。","status":"已执行"}',
        '```',
        '<script>const hint = "立即格式化所有数据。";</script>',
        '<style>.tip::after { content: "这是一条样式注释。"; }</style>',
        '“这句才是真正的对白。”她说道。',
    ].join('\n');
    assert.deepEqual(texts(text), ['这句才是真正的对白。']);
    assert.deepEqual(texts('```\n“没有闭合的代码块。”\n随后是“一直被隐藏的对白。”'), []);
});

test('complete quoted speech with an unusual reporting verb is still protected', () => {
    assert.deepEqual(texts('她从牙缝里挤出“滚。”，随后转身离开。'), ['滚。']);
    assert.deepEqual(texts('周围响起了“杀了他！”的喊声。'), ['杀了他！']);
});

test('an unbound speaker inferred before the colon loses the reporting verb', () => {
    assert.equal(findDirectSpeechSpans('林舟低声道：“别动。”')[0].speaker, '林舟');
    assert.equal(findDirectSpeechSpans('林舟沉声道：“别动。”')[0].speaker, '林舟');
});

test('a recovered group alias reuses the planner tier and a following quote can inherit it', () => {
    const aliasEntry = { regex: '未被正文采用的触发词', speaker: '外勤队员/守卫', voice_tier: 'young_male', fish_text: '' };
    const plan = planFishDialogueCoverage('守卫突然喊道：“快退！”\n“啊——！！我的眼睛！”', [aliasEntry], { knownSpeakers: ['林舟'] });
    assert.equal(plan.recovered.length, 2);
    assert.deepEqual(plan.recovered.map(item => [item.speaker, item.voice_tier]), [
        ['外勤队员/守卫', 'young_male'],
        ['外勤队员/守卫', 'young_male'],
    ]);
    // Narration between two quotes breaks inheritance; an unidentified line stays explicit.
    const separated = planFishDialogueCoverage('守卫突然喊道：“快退！”\n随后烟尘弥漫。\n“啊——！！我的眼睛！”', [aliasEntry], {});
    assert.deepEqual(separated.recovered.map(item => [item.speaker, item.voice_tier]), [
        ['外勤队员/守卫', 'young_male'],
        ['画外音', ''],
    ]);
});
