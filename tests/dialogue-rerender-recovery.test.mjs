import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { createLazyFishVoiceLoader, isLazyFishVoiceItem, planLazyFishVoice } from '../utils/lazy-fish-dialogue.js';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const BUTTON_CLASS = 'st-is-dialogue-btn';

class FakeText {
    constructor(doc, data) {
        this.nodeType = 3;
        this.ownerDocument = doc;
        this.parentNode = null;
        this.data = String(data);
    }
    get textContent() { return this.data; }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
}

class FakeElement {
    constructor(doc, tagName) {
        this.nodeType = 1;
        this.ownerDocument = doc;
        this.tagName = tagName.toUpperCase();
        this.parentNode = null;
        this.childNodes = [];
        this.children = this.childNodes;
        this.attributes = new Map();
        this.dataset = {};
        this.id = '';
        this.title = '';
        this.type = '';
        this._innerHTML = '';
        this._listeners = new Map();
        const classes = new Set();
        this.classList = {
            add: (...names) => names.forEach(name => classes.add(name)),
            remove: (...names) => names.forEach(name => classes.delete(name)),
            contains: name => classes.has(name),
        };
    }
    get className() { return this._className?.join(' ') || ''; }
    set className(value) {
        if (this._className) this._className.forEach(name => this.classList.remove(name));
        this._className = String(value).split(/\s+/).filter(Boolean);
        this._className.forEach(name => this.classList.add(name));
    }
    get isConnected() {
        let node = this;
        while (node.parentNode) node = node.parentNode;
        return node === this.ownerDocument.body;
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(value) {
        this._innerHTML = String(value);
        if (value === '' && this.childNodes.length > 0) this.replaceChildren();
    }
    get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === 'id') this.id = String(value);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(fn);
    }
    click() {
        const event = { preventDefault() {}, stopPropagation() {} };
        for (const fn of this._listeners.get('click') || []) fn(event);
    }
    _adopt(node) {
        node.ownerDocument = this.ownerDocument;
        if (node.nodeType === 1) node.childNodes.forEach(child => node._adopt(child));
    }
    _notify(removedNodes, addedNodes = []) {
        this.ownerDocument._notify({ type: 'childList', target: this, removedNodes, addedNodes });
    }
    appendChild(node) {
        if (node.parentNode) node.parentNode._detach(node);
        node.parentNode = this;
        this._adopt(node);
        this.childNodes.push(node);
        this._notify([], [node]);
        return node;
    }
    _detach(node) {
        const at = this.childNodes.indexOf(node);
        if (at >= 0) this.childNodes.splice(at, 1);
        node.parentNode = null;
    }
    removeChild(node) {
        if (node.parentNode !== this) throw new Error('not a child');
        this._detach(node);
        this._notify([node]);
        return node;
    }
    remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
    }
    replaceChildren() {
        const removed = this.childNodes.slice();
        this.childNodes.length = 0;
        removed.forEach(node => { node.parentNode = null; });
        if (removed.length) this._notify(removed);
    }
    after(node) {
        const parent = this.parentNode;
        if (!parent) return;
        if (node.parentNode) node.parentNode._detach(node);
        node.parentNode = parent;
        parent._adopt(node);
        parent.childNodes.splice(parent.childNodes.indexOf(this) + 1, 0, node);
        parent._notify([], [node]);
    }
    normalize() {
        for (let i = 0; i < this.childNodes.length; i++) {
            const child = this.childNodes[i];
            if (child.nodeType !== 1 && child.nodeType !== 3) continue;
            if (child.nodeType === 1) child.normalize();
            if (child.nodeType === 3 && this.childNodes[i + 1]?.nodeType === 3) {
                child.data += this.childNodes[i + 1].data;
                this.childNodes.splice(i + 1, 1);
                i--;
            }
        }
    }
    _matchesSimple(selector) {
        const withId = selector.match(/^\.([\w-]+)\[mesid="([^"]+)"\]$/);
        if (withId) return this.classList.contains(withId[1]) && this.getAttribute('mesid') === withId[2];
        if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
        if (selector.startsWith('#')) return this.id === selector.slice(1);
        return this.tagName === selector.toUpperCase();
    }
    _matches(selector) {
        const parts = selector.trim().split(/\s+/);
        if (!this._matchesSimple(parts.at(-1))) return false;
        let node = this.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
            while (node && !node._matchesSimple(parts[i])) node = node.parentElement;
            if (!node) return false;
            node = node.parentElement;
        }
        return true;
    }
    closest(selector) {
        let node = this;
        while (node?.nodeType === 1) {
            if (node._matches(selector)) return node;
            node = node.parentNode;
        }
        return null;
    }
    _descendants(out = []) {
        for (const child of this.childNodes) {
            if (child.nodeType !== 1) continue;
            out.push(child);
            child._descendants(out);
        }
        return out;
    }
    querySelectorAll(selector) {
        return this._descendants().filter(node => node._matches(selector));
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

class FakeDocument {
    constructor() {
        this.observers = new Set();
        const doc = this;
        class BoundMutationObserver {
            constructor(callback) { this.callback = callback; this.active = false; this.target = null; }
            observe(target) { this.target = target; this.active = true; doc.observers.add(this); }
            disconnect() { this.active = false; doc.observers.delete(this); }
        }
        this.defaultView = { MutationObserver: BoundMutationObserver };
        this.body = this.createElement('body');
        this.head = this.createElement('head');
    }
    createElement(tagName) { return new FakeElement(this, tagName); }
    _notify(mutation) {
        for (const observer of [...this.observers]) {
            if (!observer.active) continue;
            let node = mutation.target;
            while (node && node !== observer.target) node = node.parentNode;
            if (node === observer.target) observer.callback([mutation]);
        }
    }
    querySelectorAll(selector) { return this.body.querySelectorAll(selector); }
    querySelector(selector) { return this.body.querySelector(selector); }
}

function appendText(doc, parent, text) {
    const node = new FakeText(doc, text);
    parent.appendChild(node);
    return node;
}

function addParagraph(doc, container, id, text) {
    const p = doc.createElement('p');
    p.id = id;
    p.dataset.anchorId = id;
    appendText(doc, p, text);
    container.appendChild(p);
    return p;
}

function makeConversation(rawText) {
    const doc = new FakeDocument();
    const chat = doc.createElement('div');
    chat.id = 'chat';
    chat.dataset.chatId = 'chat-A';
    doc.body.appendChild(chat);
    const mes = doc.createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '0');
    chat.appendChild(mes);
    const block = doc.createElement('div');
    block.className = 'mes_block';
    mes.appendChild(block);
    const container = doc.createElement('div');
    container.className = 'mes_text';
    block.appendChild(container);
    const draw = () => {
        container.replaceChildren();
        addParagraph(doc, container, 'line-one', '第一句。');
        addParagraph(doc, container, 'line-two', '第二句。');
    };
    draw();
    const ctx = { chatId: 'chat-A', characterId: 'char-A', chat: [{ mes: rawText }] };
    return { doc, chat, mes, block, container, ctx, draw };
}

function readSlices() {
    const stateStart = bundle.indexOf('var dialogueMountRecords =');
    const stateEnd = bundle.indexOf('function ensureDialogueButtonStyles', stateStart);
    const classStart = bundle.indexOf('var DialoguePlaybackController = class {', stateEnd);
    const helperStart = bundle.indexOf('function getDialogueMessageIdentity', classStart);
    const helperEnd = bundle.indexOf('\n// index.js\ninit_helpers();', helperStart);
    assert.ok(stateStart > 0 && stateEnd > stateStart && classStart > stateEnd && helperStart > classStart && helperEnd > helperStart);
    return {
        state: bundle.slice(stateStart, stateEnd),
        controller: bundle.slice(classStart, helperStart),
        helpers: bundle.slice(helperStart, helperEnd),
    };
}

// Run the shipped mount/restore controller and DOM helpers. Only the browser
// and a small DOM implementation are substituted; no SillyTavern or TTS calls run.
function makeRecoveryHarness({ rawText, requestFish = async () => { throw new Error('must not synthesize while mounting or restoring'); } }) {
    const { doc, chat, container, ctx, draw } = makeConversation(rawText);
    const stopped = [];
    const warnings = [];
    const timers = new Map();
    let nextTimer = 1;
    const settings = { 'st-immersive-sound': { enable_plugin: true, dialogue_keep_bgm: true } };
    const slices = readSlices();
    const fakeSetTimeout = (fn, delay) => {
        const id = nextTimer++;
        timers.set(id, { fn, delay });
        return id;
    };
    const fakeClearTimeout = id => timers.delete(id);
    const fakeConsole = {
        log() {},
        info() {},
        warn(...args) { warnings.push(args.map(String).join(' ')); },
        error(...args) { warnings.push(args.map(String).join(' ')); },
    };
    const build = new Function(
        'document', 'getContext4', 'extension_settings43', 'window',
        'BTN_CLASS', 'ICON_PLAY', 'ICON_STOP', 'ICON_LOADING', 'ICON_ERROR',
        '__isLazyFishVoiceItem', '__createLazyFishVoiceLoader', '_requestFish',
        'setTimeout', 'clearTimeout', 'console', 'requestAnimationFrame', 'cancelAnimationFrame',
        'stopAllAudio', 'CharacterReadingMarker', 'getItemRange', 'findInsertionAnchor',
        'playingList', 'getAudioContext', 'stopAudioForSeek', 'playList', 'stopAudioByKey', 'isRetainedBgTrack',
        `
        const extensionName = 'st-immersive-sound';
        const containerControllers = new WeakMap();
        const __lazyFishVoiceLoader = __createLazyFishVoiceLoader({ requestFish: (request) => _requestFish(request) });
        function buildPlaybackSliceForVoice(voiceItem) { return [voiceItem]; }
        function ensureDialogueButtonStyles() {}
        let playbackEpoch = 0;
        ${slices.state}
        ${slices.controller}
        ${slices.helpers}
        return {
            DialoguePlaybackController, mountDialogueButtons, restoreDialogueButtons, clearDialogueButtons,
            getCurrentDialogueMountContainer,
            getWindow: () => window,
            getLazyLoader: () => __lazyFishVoiceLoader,
            recordForKey: key => dialogueMountRecords.get(key),
            recordForContainer: el => dialogueRecordByContainer.get(el),
            recordCount: () => dialogueMountRecords.size,
        };
        `,
    );
    const makeCharacters = containerEl => new (class {
        constructor(el) { this.el = el; this.charPositions = []; }
        collectCharacterPositions() {
            let index = 0;
            const visit = node => {
                for (const child of node.childNodes) {
                    if (child.nodeType === 3) {
                        for (let i = 0; i < child.data.length; i++) this.charPositions.push({ char: child.data[i], globalIndex: index++, node: child });
                    } else if (child.nodeType === 1) visit(child);
                }
            };
            visit(this.el);
        }
        destroy() {}
    })(containerEl);
    const playingList = {};
    const played = [];
    const CharacterMarker = class { constructor(el) { return makeCharacters(el); } };
    const runtime = build(
        doc,
        () => ctx,
        settings,
        { marker: null },
        BUTTON_CLASS,
        'icon-play', 'icon-stop', 'icon-loading', 'icon-error',
        isLazyFishVoiceItem,
        createLazyFishVoiceLoader,
        requestFish,
        fakeSetTimeout,
        fakeClearTimeout,
        fakeConsole,
        () => 1,
        () => {},
        controller => { stopped.push(controller); controller?.stop?.(); },
        CharacterMarker,
        item => {
            const start = Number(item.regex_start ?? item.regex ?? 0);
            return { start, end: Number(item.regex_end ?? item.start ?? start) };
        },
        (positions, start, end) => {
            const found = positions.find(pos => pos.globalIndex >= start && pos.globalIndex <= end) || positions.at(-1);
            const el = found?.node.parentElement;
            return el ? { mode: 'after-element', key: `after:${el.id}`, el } : null;
        },
        playingList,
        () => ({ state: 'running', resume: async () => {} }),
        () => {},
        (targetIndex, slice, marker, sessionId) => {
            played.push({ targetIndex, slice, marker, sessionId });
            for (const item of slice) playingList[item.src] = { token: 7, isPending: false, type: item.type, url: item.url };
            return Promise.resolve();
        },
        () => {},
        () => false,
    );
    const flushTimers = () => {
        let guard = 0;
        while (timers.size && guard++ < 20) {
            const [id, task] = timers.entries().next().value;
            timers.delete(id);
            task.fn();
        }
        assert.ok(guard < 20, 'recovery scheduling must settle');
    };
    return { ...runtime, doc, chat, container, ctx, draw, stopped, warnings, flushTimers, played, settings, getTimers: () => timers };
}

function readyVoice(id, start, end, speaker) {
    return {
        type: 'VOICE', src: `VOICE-${id}`, url: `blob:${id}`, regex: start, regex_start: start, regex_end: end,
        speaker, context: `${speaker}的对白`,
    };
}

const LONG_RAW = '正文样本。'.repeat(30);

test('a new reply repaint restores every dialogue button on the same live controller and playing state', () => {
    const rt = makeRecoveryHarness({ rawText: LONG_RAW });
    const voices = [readyVoice('first', 0, 3, '凯尔'), readyVoice('second', 6, 9, '艾尔莎')];
    const mounted = rt.mountDialogueButtons(rt.container, voices, { playbackSessionId: 'session-1' });
    assert.equal(mounted.mountedCount, 2);
    assert.equal(rt.recordCount(), 1);
    const record = rt.recordForContainer(rt.container);
    assert.ok(record?.identity.key);
    assert.deepEqual(record.entries.map(entry => entry.voiceItem).sort((a, b) => a.regex_start - b.regex_start), voices, 'the original voice objects stay attached');
    const controller = mounted.controller;
    const firstEntry = record.entries[0];
    const oldButton = controller._buttons.get(firstEntry.btnId);
    assert.equal(oldButton.isConnected, true);
    rt.getWindow().marker = controller;
    controller._activeBtnId = firstEntry.btnId;
    controller._activeVoiceSrc = voices[0].src;
    controller.isPlaying = true;
    controller._setButtonState(firstEntry.btnId, 'playing');
    assert.equal(oldButton.classList.contains('is-playing'), true);

    // ST commonly replaces mes_text.innerHTML while painting a later reply.
    rt.draw();
    assert.equal(oldButton.isConnected, false);
    assert.equal(rt.getTimers().size, 1, 'the DOM removal schedules one coalesced redraw recovery');
    rt.flushTimers();

    assert.equal(rt.recordCount(), 1);
    assert.equal(rt.recordForContainer(rt.container), record);
    assert.equal(record.controller, controller, 'recovery reuses the live controller');
    assert.equal(rt.getWindow().marker, controller);
    assert.equal(rt.stopped.length, 0, 'visual restoration never stops an active voice or its BGM/SFX');
    assert.equal(controller._buttons.size, 2);
    for (const entry of record.entries) {
        const button = controller._buttons.get(entry.btnId);
        assert.ok(button);
        assert.notEqual(button, oldButton);
        assert.equal(button.isConnected, true);
        assert.ok(button.parentElement?.classList.contains('mes_text'));
    }
    const restoredFirst = controller._buttons.get(firstEntry.btnId);
    assert.equal(restoredFirst.classList.contains('is-playing'), true, 'the replacement button shows stop instead of reverting to play');
    assert.equal(restoredFirst.innerHTML, 'icon-stop');
    assert.equal(restoredFirst.dataset.defaultTitle, firstEntry.defaultTitle);
    const restoredSecond = controller._buttons.get(record.entries[1].btnId);
    assert.equal(restoredSecond.classList.contains('is-playing'), false);
    assert.equal(restoredSecond.innerHTML, 'icon-play');
    assert.equal(restoredSecond.dataset.generatedTitle, undefined);

    // Removing just one button is also repaired without stopping anything.
    restoredFirst.remove();
    assert.equal(rt.getTimers().size, 1);
    rt.flushTimers();
    assert.equal(controller._buttons.size, 2);
    assert.equal(controller._buttons.get(firstEntry.btnId).isConnected, true);
    assert.equal(controller._buttons.get(firstEntry.btnId).classList.contains('is-playing'), true);
    assert.equal(rt.stopped.length, 0);
});

test('restoring a pending Fish button only rebinds its click handler and sends no synthesis request', async () => {
    const requests = [];
    const rt = makeRecoveryHarness({
        rawText: LONG_RAW,
        requestFish(request) {
            requests.push(request);
            return Promise.resolve({ audioUrl: 'blob:generated', cacheKey: request.cacheKey, speechText: request.speechText });
        },
    });
    const tagged = '[sad][whispering]别走……<soft>求你</soft>';
    const lazy = planLazyFishVoice({
        cacheKey: 'fish-lazy-key', text: '别走……求你', context_texts: ['轻声'], speaker: '凯尔', speechText: tagged,
        metadata: { type: 'VOICE', regex: 0, regex_start: 0, regex_end: 3, context: '别走……求你', speaker: '凯尔' },
    });
    const mounted = rt.mountDialogueButtons(rt.container, [lazy], { playbackSessionId: 'session-fish' });
    assert.equal(mounted.mountedCount, 1);
    assert.equal(requests.length, 0);
    const record = rt.recordForContainer(rt.container);
    const controller = mounted.controller;
    const entry = record.entries[0];
    const original = controller._buttons.get(entry.btnId);
    assert.match(original.title, /点击生成并播放/);
    assert.match(original.dataset.generatedTitle, /播放该句对白/);
    assert.equal(original.innerHTML, 'icon-play', 'a pending lazy button does not pretend to be loading');

    rt.draw();
    rt.flushTimers();
    assert.equal(requests.length, 0, 'redraw must not spend Fish credits');
    assert.equal(rt.getWindow().marker, null);
    const button = controller._buttons.get(entry.btnId);
    assert.ok(button && button !== original && button.isConnected);
    assert.match(button.title, /点击生成并播放/);
    assert.match(button.dataset.defaultTitle, /Fish 按需合成/);
    assert.match(button.dataset.generatedTitle, /播放该句对白/);
    assert.equal(button.innerHTML, 'icon-play');
    assert.equal(lazy.lazyFishDialogue.request.speechText, tagged);

    button.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 1, 'the restored button keeps its original click-to-synthesize contract');
    assert.equal(requests[0].speechText, tagged);
    assert.equal(requests[0].cacheKey, 'fish-lazy-key');
    assert.equal(lazy.url, 'blob:generated');
    assert.equal(rt.played.length, 1);
});

test('unrelated DOM insertions do not rescan or replace healthy dialogue buttons', () => {
    const rt = makeRecoveryHarness({ rawText: LONG_RAW });
    const voices = [readyVoice('only', 0, 3, '凯尔')];
    const mounted = rt.mountDialogueButtons(rt.container, voices, {});
    const record = rt.recordForContainer(rt.container);
    const original = mounted.controller._buttons.get(record.entries[0].btnId);
    const later = rt.doc.createElement('div');
    later.className = 'mes';
    addParagraph(rt.doc, later, 'unrelated-line', '后面的新回复。');
    rt.chat.appendChild(later);
    assert.equal(rt.getTimers().size, 0);
    rt.flushTimers();
    assert.equal(mounted.controller._buttons.get(record.entries[0].btnId), original);
    assert.equal(original.isConnected, true);
    assert.equal(rt.stopped.length, 0);
});

test('edited, deleted, or different-chat messages never resurrect buttons or keep the old playback alive', () => {
    for (const change of ['edited', 'deleted', 'other-chat']) {
        const rt = makeRecoveryHarness({ rawText: LONG_RAW });
        const mounted = rt.mountDialogueButtons(rt.container, [readyVoice('only', 0, 3, '凯尔')], {});
        const controller = mounted.controller;
        rt.getWindow().marker = controller;
        if (change === 'edited') rt.ctx.chat[0].mes = `${LONG_RAW}已编辑`;
        if (change === 'deleted') rt.ctx.chat.splice(0, 1);
        if (change === 'other-chat') rt.ctx.chatId = 'chat-B';
        rt.draw();
        rt.flushTimers();
        assert.equal(rt.recordCount(), 0, change);
        assert.equal(rt.container.querySelectorAll(`.${BUTTON_CLASS}`).length, 0, change);
        assert.equal(rt.getWindow().marker, null, change);
        assert.ok(rt.stopped.includes(controller), `${change} stops stale playback`);
        // Re-exposing the old DOM must still not bring back an invalidated record.
        rt.flushTimers();
        assert.equal(rt.container.querySelectorAll(`.${BUTTON_CLASS}`).length, 0, change);
    }
});

test('clear and a fresh parse retire the previous record; one message owns one current controller', () => {
    const rt = makeRecoveryHarness({ rawText: LONG_RAW });
    const first = rt.mountDialogueButtons(rt.container, [readyVoice('one', 0, 3, '凯尔')], {});
    rt.getWindow().marker = first.controller;
    rt.clearDialogueButtons(rt.container);
    assert.equal(rt.recordCount(), 0);
    assert.equal(rt.stopped.includes(first.controller), true);
    rt.draw();
    rt.flushTimers();
    assert.equal(rt.container.querySelectorAll(`.${BUTTON_CLASS}`).length, 0);

    const second = rt.mountDialogueButtons(rt.container, [readyVoice('two', 6, 9, '艾尔莎')], {});
    const recordBefore = rt.recordForContainer(rt.container);
    const third = rt.mountDialogueButtons(rt.container, [readyVoice('fresh', 0, 3, '凯尔')], {});
    assert.notEqual(third.controller, second.controller);
    assert.equal(rt.recordCount(), 1);
    assert.equal(rt.recordForContainer(rt.container).controller, third.controller);
    assert.notEqual(rt.recordForContainer(rt.container), recordBefore);
    assert.equal(rt.container.querySelectorAll(`.${BUTTON_CLASS}`).length, 1);
    assert.equal(third.controller._buttons.size, 1);
});

test('message zero supplies a stable raw key to playback, while negative and missing messages are rejected', () => {
    const start = bundle.indexOf('function findMesTextElement(el) {');
    const end = bundle.indexOf('function getClickedCharInfo(', start);
    assert.ok(start > 0 && end > start);
    const makeReader = (ctx, documentStub) => new Function('getContext4', 'document', 'console', `
        ${bundle.slice(start, end)}
        return getRawMessageTextFromEl;
    `)(() => ctx, documentStub, { warn() {} });
    const rawText = `<details>${LONG_RAW}</details>`;
    const mesEl = { getAttribute: name => name === 'mesid' ? '0' : null };
    const mesTextEl = {
        classList: { contains: name => name === 'mes_text' },
        ownerDocument: null,
        closest: selector => selector === '.mes' ? mesEl : null,
    };
    const child = {
        classList: { contains: () => false }, ownerDocument: null,
        closest: selector => selector === '.mes_text' ? mesTextEl : null,
    };
    const documentStub = { querySelectorAll: () => [] };
    const ctx = { chat: [{ mes: rawText }] };
    const reader = makeReader(ctx, documentStub);
    assert.deepEqual(reader(child), { text: rawText, mesId: 0 });
    assert.deepEqual(reader(mesTextEl), { text: rawText, mesId: 0 });
    mesEl.getAttribute = name => name === 'mesid' ? '-1' : null;
    assert.equal(reader(mesTextEl), null);
    mesEl.getAttribute = name => name === 'mesid' ? '0' : null;
    ctx.chat[0].mes = '太短';
    assert.equal(reader(mesTextEl), null);
    ctx.chat.length = 0;
    assert.equal(reader(mesTextEl), null);
});
