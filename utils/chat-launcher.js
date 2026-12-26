/*
 * Explicit, touch-friendly per-message voice entry for the v4 fork.
 *
 * Ported from fork v3.11.1 utils/chat-launcher.js (v1.0.0). The older composer
 * button is deliberately omitted; only the compact "配音" trigger beside each
 * eligible character message is restored. It opens the existing audio action
 * menu (play / generate / download), while legacy dblclick and double-tap
 * entries are disabled in the bundle. No synthesis runs until a menu action is
 * chosen, so a button click is only an explicit menu entry.
 *
 * ESM side-effect module; index.js imports it once. No imports/exports needed.
 */
(function installImmersiveMessageLauncher() {
    'use strict';
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.stImmersiveSoundLauncher?.version === '1.0.1') return;

    const MESSAGE_BUTTON_CLASS = 'st-is-message-trigger';
    const MIN_MESSAGE_LENGTH = 100;
    const SETTINGS_KEY = 'st-immersive-sound';
    let syncTimer = null;

    function getContext() {
        try {
            return window.SillyTavern?.getContext?.() || {};
        } catch (error) {
            return {};
        }
    }

    function isPluginEnabled() {
        const settings = getContext().extensionSettings?.[SETTINGS_KEY];
        // The bundled switch may be a boolean or its serialized string form.
        return settings?.enable_plugin !== false && settings?.enable_plugin !== 'false';
    }

    function notify(message, level = 'info') {
        try {
            const fn = window.toastr?.[level];
            if (typeof fn === 'function') fn.call(window.toastr, message);
        } catch (error) {
            // A notification is optional; it must never break the launcher.
        }
    }

    /**
     * A message is eligible only when it is a real, rendered, assistant-side
     * story message with enough source text for the existing plugin pipeline.
     */
    function inspectMessage(mes) {
        if (!mes || !mes.isConnected) return null;
        if (mes.classList.contains('smallSysMes')) return null;
        if (mes.getAttribute('is_user') === 'true' || mes.getAttribute('is_system') === 'true') return null;
        const id = Number.parseInt(mes.getAttribute('mesid') ?? '', 10);
        // mesid is zero-based: a fresh chat's first assistant greeting is #0.
        if (!Number.isInteger(id) || id < 0) return null;
        const textElement = mes.querySelector('.mes_text');
        if (!textElement) return null;
        const raw = getContext().chat?.[id]?.mes;
        if (typeof raw !== 'string' || raw.length < MIN_MESSAGE_LENGTH) return null;
        const rect = textElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return { id, mes, textElement, raw };
    }

    function listEligibleMessages() {
        if (!isPluginEnabled()) return [];
        const records = [];
        for (const mes of document.querySelectorAll('#chat .mes')) {
            const record = inspectMessage(mes);
            if (record) records.push(record);
        }
        return records;
    }

    /**
     * Find a real text caret inside the rendered message. The existing menu's
     * "play from here" uses caretRangeFromPoint, so targeting the text itself
     * keeps that option functional without depending on where the new button
     * sits in the viewport.
     */
    function findTextPoint(textElement) {
        const doc = textElement.ownerDocument;
        const viewportWidth = Math.max(1, window.innerWidth || doc.documentElement.clientWidth || 1);
        const viewportHeight = Math.max(1, window.innerHeight || doc.documentElement.clientHeight || 1);
        const walker = doc.createTreeWalker(textElement, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            if (!node.nodeValue || !node.nodeValue.trim()) continue;
            const parent = node.parentElement;
            if (!parent) continue;
            const range = doc.createRange();
            range.selectNodeContents(node);
            const rects = Array.from(range.getClientRects());
            if (typeof range.detach === 'function') range.detach();
            for (const rect of rects) {
                if (rect.width < 1 || rect.height < 1) continue;
                if (rect.right <= 1 || rect.bottom <= 1 || rect.left >= viewportWidth || rect.top >= viewportHeight) continue;
                // Aim at the first visible glyph, not at an empty right margin.
                const left = Math.max(rect.left, 1);
                const right = Math.min(rect.right, viewportWidth - 1);
                const top = Math.max(rect.top, 1);
                const bottom = Math.min(rect.bottom, viewportHeight - 1);
                if (right <= left || bottom <= top) continue;
                return { x: left + Math.min(4, (right - left) / 2), y: (top + bottom) / 2 };
            }
        }
        return null;
    }

    /**
     * Open the plugin's existing action menu for one concrete message. v4's
     * exported hook is bound to the pre-existing handleDoubleClick routine in
     * index.js; the small anchor override lets the bubble open next to the
     * trigger while caret detection still uses coordinates inside the message.
     */
    function openMessageMenu(record, trigger) {
        if (typeof window.stImmersiveSoundOpenMenu !== 'function') {
            notify('声临其境仍在加载，请稍后再试。', 'warning');
            return false;
        }
        const point = findTextPoint(record.textElement);
        if (!point) {
            notify('请先将这条消息滚动到可见区域，再打开声临其境菜单。', 'warning');
            return false;
        }
        const triggerRect = trigger?.getBoundingClientRect?.();
        const hasTriggerAnchor = triggerRect && triggerRect.width > 0 && triggerRect.height > 0;
        const anchor = hasTriggerAnchor
            ? { x: triggerRect.left, y: triggerRect.bottom + 6 }
            : { x: point.x, y: point.y };
        const syntheticEvent = {
            type: 'click',
            target: record.textElement,
            clientX: point.x,
            clientY: point.y,
            changedTouches: [{ clientX: point.x, clientY: point.y }],
            preventDefault() {},
            stopPropagation() {},
        };
        window.__stImmersiveSoundMenuAnchor = anchor;
        try {
            const result = window.stImmersiveSoundOpenMenu(syntheticEvent);
            if (result && typeof result.catch === 'function') {
                result.catch(error => console.error('[st-immersive-sound] 打开音频菜单失败:', error));
            }
        } catch (error) {
            console.error('[st-immersive-sound] 打开音频菜单失败:', error);
            notify('打开声临其境音频菜单失败，请查看控制台。', 'error');
            return false;
        } finally {
            delete window.__stImmersiveSoundMenuAnchor;
        }
        return true;
    }

    function handleMessageClick(event) {
        event.preventDefault();
        event.stopPropagation();
        if (!isPluginEnabled()) return;
        const record = inspectMessage(event.currentTarget.closest('.mes'));
        if (!record) {
            notify('这条消息当前不参与声临其境配音。', 'info');
            return;
        }
        openMessageMenu(record, event.currentTarget);
    }

    function createMessageButton() {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `${MESSAGE_BUTTON_CLASS} interactable`;
        button.title = '声临其境：打开这条消息的音频菜单（配音 / 播放）';
        button.setAttribute('aria-label', '声临其境：打开这条消息的音频菜单');
        const icon = document.createElement('i');
        icon.className = 'fa-solid fa-headphones';
        icon.setAttribute('aria-hidden', 'true');
        const label = document.createElement('span');
        label.textContent = '配音';
        button.append(icon, label);
        button.addEventListener('click', handleMessageClick);
        return button;
    }

    function syncMessageButtons() {
        const enabled = isPluginEnabled();
        for (const mes of document.querySelectorAll('#chat .mes')) {
            const header = mes.querySelector('.mes_buttons');
            if (!header) continue;
            const existing = header.querySelector(`.${MESSAGE_BUTTON_CLASS}`);
            const record = enabled ? inspectMessage(mes) : null;
            if (!record) {
                if (existing) existing.remove();
                continue;
            }
            const button = existing || createMessageButton();
            if (button.parentElement !== header) header.insertBefore(button, header.firstChild);
            button.dataset.mesid = String(record.id);
        }
    }

    function sync() {
        syncMessageButtons();
    }

    function start() {
        sync();
        if (!syncTimer) syncTimer = window.setInterval(sync, 1000);
    }

    window.stImmersiveSoundLauncher = Object.freeze({
        version: '1.0.1',
        messagesOnly: true,
        sync,
        listEligibleMessages,
        openMessageMenu,
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
