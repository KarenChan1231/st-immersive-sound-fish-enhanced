import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(path.join(root, name), 'utf8');
const runtime = read('utils/chat-launcher.js');
const bundle = read('index.js');
const style = read('style.css');

test('v4 imports the restored launcher but installs no legacy double-click monitor', () => {
    assert.ok(bundle.includes("import './utils/chat-launcher.js';"));
    assert.ok(bundle.includes('// __forkLegacyDoubleClickDisabled'));
    const active = bundle.split(/\r?\n/).filter(line => !/^\s*\/\//.test(line));
    assert.equal(active.some(line => /^\s*startMonitor\(\);\s*$/.test(line)), false, 'startMonitor must not run');
    assert.equal(active.some(line => /^\s*await\s+initIframeDoubleClickMonitor\(\);\s*$/.test(line)), false, 'init monitor must not run');
    assert.ok(bundle.includes('window.stImmersiveSoundOpenMenu = (event) => handleDoubleClick(event, document, document);'));
    assert.ok(bundle.includes('const menuAnchor = window.__stImmersiveSoundMenuAnchor;'));
    assert.ok(bundle.includes('function handleDoubleClick(e, boundContainer, doc = document) {'), 'existing menu pipeline remains available to the explicit button');
});

test('launcher restores only the per-message button and owns no legacy gesture listener', () => {
    assert.equal(runtime.includes('st-is-composer-trigger'), false);
    assert.equal(runtime.includes('syncComposerButton'), false);
    assert.equal(runtime.includes('handleComposerClick'), false);
    assert.ok(runtime.includes("MESSAGE_BUTTON_CLASS = 'st-is-message-trigger'"));
    assert.ok(runtime.includes("label.textContent = '配音'"));
    assert.ok(runtime.includes("icon.className = 'fa-solid fa-headphones'"));
    assert.ok(runtime.includes("button.addEventListener('click', handleMessageClick)"));
    assert.equal(runtime.includes("addEventListener('dblclick'"), false);
    assert.equal(runtime.includes("addEventListener('touchend'"), false);
    assert.equal(runtime.includes("addEventListener('touchstart'"), false);
    assert.ok(runtime.includes("header.insertBefore(button, header.firstChild)"));
    assert.ok(runtime.includes("event.currentTarget.closest('.mes')"));
    assert.ok(runtime.includes('window.stImmersiveSoundOpenMenu(syntheticEvent)'));
    assert.ok(style.includes('.mes_buttons button.st-is-message-trigger'));
    assert.ok(style.includes('body.documentstyle #chat .mes:not(.last_mes)'));
    assert.ok(style.includes('@media screen and (max-width: 768px)'));
    assert.equal(style.includes('#leftSendForm > button.st-is-composer-trigger'), false);
    assert.equal(style.includes('.st-is-composer-label'), false);
});

class FakeElement {
    constructor(tag, classes = []) {
        this.tagName = tag.toUpperCase();
        this.className = classes.join(' ');
        this.children = [];
        this.parentElement = null;
        this.isConnected = true;
        this.attributes = {};
        this.dataset = {};
        this.listeners = {};
        this.textContent = '';
        this.ownerDocument = null;
        this._rect = { left: 30, top: 50, right: 80, bottom: 77, width: 50, height: 27 };
        this.classList = { contains: name => this.className.split(/\s+/).includes(name) };
    }
    get firstChild() { return this.children[0] || null; }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    getAttribute(key) { return this.attributes[key] ?? null; }
    appendChild(child) {
        if (child.parentElement) child.parentElement.removeChild(child);
        child.parentElement = this;
        this.children.push(child);
        return child;
    }
    append(...children) { for (const child of children) this.appendChild(child); }
    insertBefore(child, ref) {
        if (child.parentElement) child.parentElement.removeChild(child);
        const index = this.children.indexOf(ref);
        if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
        child.parentElement = this;
        return child;
    }
    removeChild(child) {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parentElement = null;
        return child;
    }
    remove() { if (this.parentElement) this.parentElement.removeChild(this); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type) {
        const event = { type, currentTarget: this, target: this, preventDefault() {}, stopPropagation() {} };
        for (const fn of this.listeners[type] || []) fn(event);
    }
    closest(selector) {
        if (selector !== '.mes') return null;
        for (let el = this; el; el = el.parentElement) {
            if (el.classList.contains('mes')) return el;
        }
        return null;
    }
    descendants() {
        return this.children.flatMap(child => [child, ...child.descendants()]);
    }
    querySelector(selector) {
        if (!selector.startsWith('.')) return null;
        return this.descendants().find(el => el.classList.contains(selector.slice(1))) || null;
    }
    getBoundingClientRect() { return this._rect; }
}

function makeMessage(id, isUser) {
    const mes = new FakeElement('div', ['mes']);
    mes.setAttribute('mesid', String(id));
    mes.setAttribute('is_user', String(isUser));
    const block = new FakeElement('div', ['mes_block']);
    const header = new FakeElement('div', ['mes_buttons']);
    header.appendChild(new FakeElement('button', ['menu_button']));
    const text = new FakeElement('div', ['mes_text']);
    text._rect = { left: 90, top: 170, right: 430, bottom: 196, width: 340, height: 26 };
    block.append(header, text);
    mes.appendChild(block);
    return { mes, header, text };
}

test('runtime mounts the trigger only on eligible assistant messages and opens the existing menu with a button anchor', async () => {
    const rows = [makeMessage(0, 'false'), makeMessage(1, 'true'), makeMessage(2, 'false'), makeMessage(3, 'false')];
    const chat = [{ mes: '这'.repeat(120) }, { mes: '用户消息'.repeat(40) }, { mes: '太短' }, { mes: '系'.repeat(120) }];
    const doc = {
        readyState: 'complete',
        createElement(tag) { const el = new FakeElement(tag); el.ownerDocument = doc; return el; },
        addEventListener() {},
        querySelectorAll(selector) {
            assert.equal(selector, '#chat .mes');
            return rows.map(row => row.mes);
        },
    };
    for (const row of rows) for (const el of [row.mes, ...row.mes.descendants()]) el.ownerDocument = doc;
    rows[3].mes.setAttribute('is_system', 'true');
    doc.createTreeWalker = () => {
        let done = false;
        return { nextNode: () => done ? null : (done = true, { nodeType: 3, nodeValue: '可见的对白', parentElement: rows[0].text }) };
    };
    doc.createRange = () => ({
        selectNodeContents() {},
        getClientRects: () => [{ left: 96, right: 320, top: 178, bottom: 190, width: 224, height: 12 }],
        detach() {},
    });
    const extensionSettings = { 'st-immersive-sound': { enable_plugin: true } };
    const win = {
        innerWidth: 1200,
        innerHeight: 800,
        setInterval() { return 1; },
        SillyTavern: { getContext: () => ({ extensionSettings, chat }) },
        toastr: { info() {}, warning() {}, error() {} },
    };
    const context = vm.createContext({ window: win, document: doc, NodeFilter: { SHOW_TEXT: 4 } });
    vm.runInContext(runtime, context);

    const launcher = win.stImmersiveSoundLauncher;
    assert.equal(launcher.version, '1.0.1');
    assert.equal(launcher.messagesOnly, true);
    assert.equal(launcher.listEligibleMessages().length, 1);
    const button = rows[0].header.querySelector('.st-is-message-trigger');
    assert.ok(button, 'greeting is assistant message #0 and still gets its trigger');
    assert.equal(rows[0].header.firstChild, button);
    assert.equal(button.dataset.mesid, '0');
    assert.equal(button.children[0].className, 'fa-solid fa-headphones');
    assert.equal(button.children[1].textContent, '配音');
    for (const index of [1, 2, 3]) assert.equal(rows[index].header.querySelector('.st-is-message-trigger'), null);

    let received = null;
    let anchorDuringOpen = null;
    win.stImmersiveSoundOpenMenu = event => {
        received = event;
        anchorDuringOpen = win.__stImmersiveSoundMenuAnchor;
        return Promise.resolve();
    };
    button.dispatch('click');
    assert.ok(received, 'message button must invoke the exported v4 action-menu handler');
    assert.equal(received.target, rows[0].text);
    // The launcher runs in its own VM realm, so compare the two coordinates
    // rather than prototypes of a cross-realm object.
    assert.equal(anchorDuringOpen.x, 30);
    assert.equal(anchorDuringOpen.y, 83);
    assert.equal(win.__stImmersiveSoundMenuAnchor, undefined, 'anchor is removed after synchronous menu construction');

    extensionSettings['st-immersive-sound'].enable_plugin = false;
    launcher.sync();
    assert.equal(rows[0].header.querySelector('.st-is-message-trigger'), null);
    assert.equal(launcher.listEligibleMessages().length, 0);
});
