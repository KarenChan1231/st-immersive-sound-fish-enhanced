/*
 * Fork integration for the author v4.0.1 UI ports.
 * The playback primitives stay on the fork's SequentialAudioEngine; only the
 * sentence-button presentation and mount fragments come from upstream.
 */
const bridge = () => window.__stIsRuntimeBridge;
const BTN_CLASS = 'st-is-dialogue-play-btn';
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const ICON_STOP = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>';
const ICON_LOADING = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9h-2.5a6.5 6.5 0 1 1-6.5-6.5z"/></svg>';
const ICON_ERROR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2l1 12h-4zm1 14a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"/></svg>';

function rangeOf(item) {
    const start = Number.isFinite(item?.regex_start) ? item.regex_start : Number.isFinite(item?.regex) ? item.regex : -1;
    const end = Number.isFinite(item?.regex_end) ? item.regex_end : start;
    return { start, end };
}

// Upstream reading-marker walker: skip hidden reasoning, scripts and image-only paragraphs.
function collectCharacterPositions(root) {
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    const SKIP = 'details, summary, style, script, button, .st-chatu8-image-span, .st-chatu8-image-button';
    const walker = doc.createTreeWalker(root, win.NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const parent = node.parentElement;
            if (!parent || typeof parent.closest !== 'function') return win.NodeFilter.FILTER_ACCEPT;
            if (parent.closest(SKIP)) return win.NodeFilter.FILTER_REJECT;
            let p = parent;
            while (p && p !== root) {
                if (['P', 'DIV', 'LI'].includes(p.tagName)) {
                    if (p.querySelector('img, .st-chatu8-image-span, .st-chatu8-image-button')) return win.NodeFilter.FILTER_REJECT;
                    break;
                }
                p = p.parentElement;
            }
            return win.NodeFilter.FILTER_ACCEPT;
        },
    });
    const out = [];
    let node, nodeIndex = 0, globalIndex = 0;
    while ((node = walker.nextNode())) {
        const text = node.textContent;
        for (let offset = 0; offset < text.length; offset++) {
            out.push({ char: text[offset], node, offset, globalIndex: globalIndex++, nodeIndex, parentTag: node.parentNode.tagName });
        }
        nodeIndex++;
    }
    return out;
}

// Adapted from upstream findInsertionAnchor; q elements keep the button outside the quote.
function findInsertionAnchor(positions, start, end) {
    let hit = null;
    for (let i = positions.length - 1; i >= 0; i--) {
        const p = positions[i];
        if (!p.node.isConnected) continue;
        if (p.globalIndex === end) { hit = p; break; }
        if (p.globalIndex <= end && p.globalIndex >= start) { hit = p; break; }
    }
    if (!hit) return null;
    const q = hit.node.parentElement?.closest?.('q');
    if (q && hit.offset >= (hit.node.textContent?.length || 1) - 1) {
        let tail = true;
        for (let n = hit.node.nextSibling; n; n = n.nextSibling) {
            if (n.nodeType === 3 && (n.textContent || '').length) { tail = false; break; }
            if (n.nodeType === 1 && n.tagName !== 'BR' && !n.classList?.contains?.(BTN_CLASS)) { tail = false; break; }
        }
        if (tail) return { mode: 'after-element', el: q, key: q };
    }
    return { mode: 'after-char', node: hit.node, offset: hit.offset, key: `${hit.nodeIndex}:${hit.offset}` };
}

// Upstream buildPlaybackSliceForVoice: one voice, its local one-shots, and looping beds.
export function buildPlaybackSliceForVoice(voiceItem, allMusicList, targetIdx) {
    const { start: vStart, end: vEnd } = rangeOf(voiceItem);
    const slice = [];
    for (const m of allMusicList || []) {
        if (!m || !m.src) continue;
        if (m === voiceItem) {
            slice.push(m.regex === 0 || m.regex_start === 0
                ? { ...m, regex: targetIdx, regex_start: Math.max(1, m.regex_start ?? 1) } : m);
            continue;
        }
        if (m.type === 'VOICE' || m.type === 'SFX_WAIT') continue;
        if (m.type === 'SFX' && !m.loop) {
            const pos = Number.isFinite(m.regex_start) ? m.regex_start : m.regex;
            if (Number.isFinite(pos) && pos >= vStart && pos <= vEnd) slice.push({ ...m, regex: targetIdx, regex_start: targetIdx });
            continue;
        }
        slice.push(m);
    }
    return slice;
}

class DialogueController {
    constructor(root, musicList) {
        this.root = root;
        this.musicList = musicList;
        this.buttons = new Map();
        this.engine = null;
        this.activeId = null;
        this.mounted = 0;
    }
    state(id, kind, title) {
        const btn = this.buttons.get(id);
        if (!btn) return;
        btn.classList.remove('is-loading', 'is-playing', 'is-bgm-holding', 'is-error');
        btn.innerHTML = kind === 'idle' ? ICON_PLAY : kind === 'loading' ? ICON_LOADING : kind === 'error' ? ICON_ERROR : ICON_STOP;
        if (kind !== 'idle') btn.classList.add(`is-${kind}`);
        btn.title = title || btn.dataset.defaultTitle;
    }
    stopSnippet() {
        if (!this.engine) return;
        const engine = this.engine;
        this.engine = null;
        bridge().stopAllAudio(engine);
    }
    toggle(id, voiceItem) {
        const wasMine = this.engine && this.activeId === id;
        this.stopSnippet();
        if (this.activeId) this.state(this.activeId, 'idle');
        this.activeId = null;
        if (wasMine) return;
        const rt = bridge();
        if (!rt) return;
        const old = window.marker;
        if (old?.isPlaying || Object.keys(rt.playingList).length) {
            rt.stopAllAudio(old?.isSequentialEngine ? old : null);
            // The karaoke marker has its own rAF stop/destroy path.
            try { old?.stop?.(); } catch (_) {}
            try { old?.destroy?.(); } catch (_) {}
        }
        window.marker = null;
        const settings = window.extension_settings?.['st-immersive-sound'] || {};
        const keep = () => settings.dialogue_keep_bgm === true;
        const targetIdx = voiceItem.regex_start ?? voiceItem.regex;
        const slice = buildPlaybackSliceForVoice(voiceItem, this.musicList, targetIdx);
        this.activeId = id;
        this.state(id, 'loading');
        let engine;
        try {
            engine = rt.createSequentialEngine(this.root.textContent || '', {
                musicList: slice,
                playbackSessionId: '',
                startGlobalIndex: targetIdx,
                lyricsPlayer: null,
                keepBackgroundOnComplete: keep,
                onComplete: () => this.finish(id, engine),
            });
        } catch (err) {
            console.warn('[ST-IS DialogueButtons] 创建单句播放失败:', err);
            this.engine = null;
            this.state(id, 'error');
            return;
        }
        this.engine = engine;
        engine.__isDialogueSnippet = true;
        window.marker = engine;
        try {
            engine.start();
            this.state(id, 'playing');
        } catch (err) {
            console.warn('[ST-IS DialogueButtons] 启动单句播放失败:', err);
            rt.stopAllAudio(engine);
            this.engine = null;
            this.state(id, 'error');
        }
    }
    finish(id, engine) {
        if (this.engine !== engine) return;
        const rt = bridge();
        this.engine = null;
        if (id) this.state(id, 'playing');
        // The engine has already stopped itself. Remove voice/one-shots, retaining
        // only real looping beds if the user opted into background continuation.
        const keep = (window.extension_settings?.['st-immersive-sound']?.dialogue_keep_bgm === true);
        let holding = false;
        if (keep && rt) {
            for (const [key, item] of Object.entries(rt.playingList)) {
                const bed = item?.source && (item.type === 'Music' || item.type === 'Ambiance');
                if (!bed) rt.stopAudioByKey(key, 0.15);
                else holding = true;
            }
        }
        this.state(id, holding ? 'holding' : 'idle', holding ? 'BGM/环境音保持播放中，再次点击停止全部音频' : undefined);
    }
    destroy() {
        this.stopSnippet();
        for (const btn of this.root.querySelectorAll(`.${BTN_CLASS}`)) btn.remove();
        this.buttons.clear();
        if (this.root.isConnected) this.root.normalize?.();
    }
}

let controller = null;

function mount(root, musicList) {
    if (!root || !Array.isArray(musicList)) return;
    if (controller?.root === root) controller.destroy();
    const voices = musicList.filter(m => m?.type === 'VOICE' && !m.isNarration && m.url).sort((a, b) => rangeOf(a).end - rangeOf(b).end);
    if (!voices.length) return;
    const positions = collectCharacterPositions(root);
    const ctrl = new DialogueController(root, musicList);
    const used = new Set();
    const tasks = [];
    voices.forEach((voiceItem, index) => {
        const { start, end } = rangeOf(voiceItem);
        const anchor = findInsertionAnchor(positions, start, end);
        if (!anchor || used.has(anchor.key)) return;
        used.add(anchor.key);
        tasks.push({ voiceItem, anchor, index, end });
    });
    for (const { voiceItem, anchor, index, end } of tasks.sort((a, b) => b.end - a.end)) {
        const doc = root.ownerDocument;
        const btn = doc.createElement('button');
        const id = `v4-${index}-${anchor.key}`;
        btn.type = 'button';
        btn.className = BTN_CLASS;
        btn.dataset.stIsDialogueIdx = String(index);
        const label = `播放该句对白${voiceItem.speaker ? `（${voiceItem.speaker}）` : ''}（联动 BGM/环境音/音效）`;
        btn.dataset.defaultTitle = label;
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.innerHTML = ICON_PLAY;
        btn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); ctrl.toggle(id, voiceItem); });
        btn.addEventListener('dblclick', e => { e.preventDefault(); e.stopPropagation(); });
        btn.addEventListener('touchend', e => e.stopPropagation());
        try {
            if (anchor.mode === 'after-element') anchor.el.after(btn);
            else {
                const range = doc.createRange();
                range.setStart(anchor.node, Math.min(anchor.offset + 1, anchor.node.textContent?.length || 0));
                range.collapse(true);
                range.insertNode(btn);
            }
            ctrl.buttons.set(id, btn);
            ctrl.mounted++;
        } catch (err) { console.warn('[ST-IS DialogueButtons] 插入按钮失败:', err); }
    }
    controller = ctrl;
    document.documentElement.dataset.stV4Dialogue = String(ctrl.mounted);
    console.log(`[ST-IS DialogueButtons] 已挂载 ${ctrl.mounted}/${voices.length} 个对白播放按钮`);
}

function pickMessageRoot() {
    const selected = document.querySelector('#chat .mes.selected .mes_text, #chat .mes[is_user="false"]:last-of-type .mes_text');
    if (selected) return selected;
    const all = [...document.querySelectorAll('#chat .mes_text')];
    return all[all.length - 1] || null;
}

if (typeof window !== 'undefined') window.__stV4OnKaraokeCreated = (marker, root, musicList) => {
    if (!root || !Array.isArray(musicList) || !musicList.some(m => m?.type === 'VOICE' && !m.isNarration && m.url)) return;
    setTimeout(() => { try { mount(root, musicList); } catch (err) { console.warn('[ST-IS DialogueButtons] 卡拉OK挂载失败:', err); } }, 0);
};

if (typeof window !== 'undefined') window.__stV4OnEngineCreated = engine => {
    // Snippets construct their own engine; never recurse into remounting.
    if (engine.__isDialogueSnippet || engine.options?.lyricsPlayer === null) return;
    const list = engine.options?.musicList;
    if (!Array.isArray(list) || !list.some(m => m?.type === 'VOICE' && !m.isNarration && m.url)) return;
    const root = pickMessageRoot();
    if (root) setTimeout(() => { try { mount(root, list); } catch (err) { console.warn('[ST-IS DialogueButtons] 挂载失败:', err); } }, 0);
};

// Author collapsible sections: adapt the fork's native h3 cards without replacing settings markup.
function enhanceSettings(root = document) {
    root.querySelectorAll('.st-is-settings-section:not([data-st-v4-collapsible])').forEach((section, i) => {
        const h = [...section.children].find(el => /^H[3-4]$/.test(el.tagName));
        if (!h) return;
        const id = `fork_${section.id || i}_${h.textContent.trim().slice(0, 24)}`;
        section.dataset.stV4Collapsible = '1';
        section.dataset.sectionId = id;
        section.classList.add('st-is-collapsible-section');
        const header = document.createElement('div');
        header.className = 'st-is-section-header';
        const main = document.createElement('div');
        main.className = 'st-is-section-header-main';
        h.replaceWith(header);
        main.appendChild(h);
        header.appendChild(main);
        const toggle = document.createElement('span');
        toggle.className = 'st-is-section-toggle';
        toggle.innerHTML = '<i class="fa-solid fa-chevron-down st-is-section-toggle-icon"></i>';
        header.appendChild(toggle);
        const body = document.createElement('div');
        body.className = 'st-is-section-body';
        while (section.firstChild) body.appendChild(section.firstChild);
        section.append(header, body);
    });
}

let timer = 0;
function scheduleEnhance() {
    clearTimeout(timer);
    timer = setTimeout(() => {
        const modal = document.querySelector('#st-immersive-sound-settings-modal');
        if (!modal || modal.style.display === 'none') return;
        enhanceSettings(modal);
        const keepInput = modal.querySelector('#dialogue_keep_bgm');
        const keepSettings = window.extension_settings?.['st-immersive-sound'];
        if (keepInput && keepSettings) {
            if (typeof keepSettings.dialogue_keep_bgm !== 'boolean') keepSettings.dialogue_keep_bgm = false;
            if (!keepInput.dataset.stV4Bound) {
                keepInput.dataset.stV4Bound = '1';
                keepInput.checked = keepSettings.dialogue_keep_bgm;
                keepInput.addEventListener('change', () => { keepSettings.dialogue_keep_bgm = keepInput.checked; });
            }
        }
        if (!document.documentElement.dataset.stV4UiReady) {
            document.documentElement.dataset.stV4UiReady = '1';
            // The author helper uses the page jQuery; ST always provides it.
            const jq = window.jQuery || window.$;
            if (jq) {
                import('./author-v4/collapsible-section.js').then(({ initCollapsibleSections }) => initCollapsibleSections(modal)).catch(console.warn);
            } else {
                modal.querySelectorAll('.st-is-section-header').forEach(h => h.addEventListener('click', e => {
                    if (e.target.closest('button,select,input,textarea,a,label')) return;
                    h.parentElement.classList.toggle('is-collapsed');
                }));
            }
        }
    }, 80);
}
if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    new MutationObserver(scheduleEnhance).observe(document.documentElement, { childList: true, subtree: true });
    if (document.readyState !== 'loading') scheduleEnhance();
}

export const __test = { collectCharacterPositions, findInsertionAnchor };
