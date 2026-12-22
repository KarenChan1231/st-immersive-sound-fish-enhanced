import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const runtime = read('utils/chat-launcher.js');
const bundle = read('index.js');
const style = read('style.css');
const manifest = JSON.parse(read('manifest.json'));
const readme = read('README.md');

test('shipped bundle appends the explicit launcher without installing legacy monitors', () => {
    assert.ok(bundle.includes('/* st-immersive-sound explicit launcher v1.0.0 */'));
    assert.ok(bundle.endsWith(runtime.trim() + '\n'));
    assert.equal(bundle.includes('addEventListener("DOMContentLoaded",yh):yh()'), false);
    assert.equal(bundle.includes(',await yh(),J.on("st-immersive-sound:double-click"'), false);
    // The dead legacy functions may stay for source compatibility, but must
    // have no remaining call sites.
    const withoutDefinition = bundle.replace('function yh(){', '');
    assert.equal(withoutDefinition.includes('yh('), false);
    assert.equal(bundle.includes('window.stImmersiveSoundOpenMenu=gh'), true);
});

test('launcher runtime owns only explicit click listeners', () => {
    assert.equal(runtime.includes("addEventListener('dblclick'"), false);
    assert.equal(runtime.includes('addEventListener("dblclick"'), false);
    assert.equal(runtime.includes("addEventListener('touchend'"), false);
    assert.equal(runtime.includes('addEventListener("touchend"'), false);
    assert.equal(runtime.includes("addEventListener('click'"), true);
    assert.equal(runtime.includes('setInterval(sync, 1000)'), true);
    assert.equal(runtime.includes("window.stImmersiveSoundOpenMenu(syntheticEvent)"), true);
    assert.equal(runtime.includes('id < 0'), true);
});

test('launcher uses explicit composer and per-message controls with responsive labels', () => {
    assert.ok(runtime.includes("COMPOSER_BUTTON_ID = 'st-is-composer-trigger'"));
    assert.ok(runtime.includes("MESSAGE_BUTTON_CLASS = 'st-is-message-trigger'"));
    assert.ok(runtime.includes("label.textContent = '声临其境'"));
    assert.ok(runtime.includes("label.textContent = '配音'"));
    assert.ok(style.includes('#leftSendForm > button.st-is-composer-trigger'));
    assert.ok(style.includes('.mes_buttons button.st-is-message-trigger'));
    assert.ok(style.includes('@media screen and (max-width: 768px)'));
    assert.ok(style.includes('.st-is-composer-label'));
});

test('release notes describe v3.5.0 explicit controls rather than double-click entry', () => {
    assert.match(manifest.version, /^3\.\d+\.\d+$/);
    assert.ok(!manifest.update_notes.startsWith('v3.5.0 显式配音按钮') || manifest.version === '3.5.0');
    assert.ok(manifest.update_notes.includes('v3.5.1 旧消息配音入口适配'));
    assert.ok(manifest.update_notes.includes('v3.5.0 显式配音按钮'));
    assert.ok(manifest.update_notes.split(/\r?\n/, 1)[0].startsWith(`v${manifest.version} `));
    assert.ok(manifest.update_notes.includes('v3.5.2 Fish 对白归属保护'));
    assert.ok(readme.includes('点击输入框左侧的 **🎧 声临其境**'));
    assert.ok(readme.includes('不再监听正文的 `dblclick` 或 `touchend`'));
    assert.equal(readme.includes('**第二步：双击消息**'), false);
});
