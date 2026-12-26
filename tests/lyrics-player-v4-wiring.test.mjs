import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const styles = fs.readFileSync(new URL('../css/lyrics-player.css', import.meta.url), 'utf8');
const playerStart = bundle.indexOf('LyricsPlayer = class {');
assert.ok(playerStart > 0, 'v4 bundled LyricsPlayer class must be present');
const player = bundle.slice(playerStart, bundle.indexOf('    updateVolumeUI(', playerStart));

function method(name, nextName) {
    const start = player.indexOf(`      ${name}(`);
    const end = player.indexOf(`      ${nextName}(`, start + 1);
    assert.ok(start >= 0 && end > start, `${name} must be present before ${nextName}`);
    return player.slice(start, end);
}

test('v4 imports the fork size helpers and persists through SillyTavern settings', () => {
    assert.match(bundle, /import \{ LYRICS_SIZE_PRESETS, readLyricsPlayerSize, findLyricsSizePreset, normalizeLyricsPlayerSize, resizeLyricsRect, fitLyricsRect \} from "\.\/utils\/lyrics-player-state\.js";/);
    assert.match(bundle, /saveSettingsDebounced as __forkSaveLyricsPlayerSize/);
    const save = method('_savePlayerSize', '_setupWindowResize');
    assert.match(save, /settings\.lyrics_player_size = \{ width: Math\.round\(width\), height: Math\.round\(height\) \}/);
    assert.match(save, /__forkSaveLyricsPlayerSize\(\)/);
});

test('v4 expanded titlebar offers size presets and custom dimensions; mini and fullscreen hide them', () => {
    const dom = method('_createDOM', '_toggleMini');
    assert.match(dom, /sizeSelect\.className = "st-is-lyrics-size-select"/);
    assert.match(dom, /for \(const preset of LYRICS_SIZE_PRESETS\)/);
    assert.match(dom, /sizeSelect\.addEventListener\("change", \(\) => \{/);
    assert.match(dom, /this\.setPlayerSize\(preset\.width, preset\.height\)/);
    assert.match(dom, /\.st-is-lyrics-size-select,\.st-is-resize-handle/);
    assert.ok(dom.indexOf('actions.appendChild(btnMiniToggle)') < dom.indexOf('actions.appendChild(sizeSelect)'));
    assert.match(dom, /this\._setupWindowResize\(\);\s*this\._restorePlayerSize\(\);/);
    assert.match(styles, /\.st-is-lyrics-player\.lp-mini:not\(\.fullscreen\) \.st-is-lyrics-size-select,\s*\.st-is-lyrics-player\.lp-mini:not\(\.fullscreen\) \.st-is-resize-handle,\s*\.st-is-lyrics-player\.fullscreen \.st-is-lyrics-size-select,\s*\.st-is-lyrics-player\.fullscreen \.st-is-resize-handle/);
    for (const direction of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
        assert.match(styles, new RegExp(`\\.st-is-resize-${direction}[^{]*\\{[^}]*cursor:`));
    }
});

test('v4 mini/fullscreen/show/hide/destroy lifecycle keeps dimensions in the right state', () => {
    const mini = method('_toggleMini', '_syncMiniCurrentLine');
    assert.match(mini, /this\._cancelActiveResize\(\);/);
    assert.match(mini, /if \(this\.isMini\) \{\s*this\._clearPlayerDimensions\(\);\s*\} else \{\s*this\._restorePlayerSize\(\);\s*\}/);
    const full = method('_toggleFullscreen', '_handleClose');
    assert.match(full, /if \(!this\.isFullscreen\) this\._cancelActiveResize\(\);/);
    assert.match(full, /if \(!this\.isFullscreen\) this\._restorePlayerSize\(\);/);
    const show = method('show', 'hide');
    assert.match(show, /this\._restorePlayerSize\(\);/);
    const hide = method('hide', 'destroy');
    assert.match(hide, /this\._cancelActiveResize\(\);/);
    const destroy = player.slice(player.indexOf('      destroy() {'), player.indexOf('      updateVolumeUI('));
    assert.match(destroy, /this\._cancelActiveResize\(\);\s*this\._resizeCleanup = null;/);
    assert.match(destroy, /window\.removeEventListener\("resize", this\._onWindowResize\)/);
});

test('v4 resize geometry clamps to viewport, runs on window/touch input and persists after drag', () => {
    const setup = method('_setupWindowResize', '_toggleFullscreen');
    assert.match(setup, /for \(const direction of \["n", "s", "e", "w", "ne", "nw", "se", "sw"\]\)/);
    assert.match(setup, /resizeLyricsRect\(state\.rect, point\.clientX - state\.x, point\.clientY - state\.y, state\.direction, this\._viewportSize\(\)\)/);
    assert.match(setup, /window\.addEventListener\("mousemove", onMove\)/);
    assert.match(setup, /window\.addEventListener\("touchmove", onMove, \{ passive: false \}\)/);
    assert.match(setup, /this\._savePlayerSize\(state\.lastRect\.width, state\.lastRect\.height\)/);
    const set = method('setPlayerSize', '_savePlayerSize');
    assert.match(set, /if \(this\.isFullscreen\) this\._toggleFullscreen\(\);/);
    assert.match(set, /if \(this\.isMini\) this\._toggleMini\(\);/);
    assert.match(set, /normalizeLyricsPlayerSize\(\{ width, height \}, bounds\)/);
    assert.match(set, /fitLyricsRect\(normalized/);
    const resize = method('_handleWindowResize', '_clearPlayerDimensions');
    assert.match(resize, /if \(!this\._container \|\| this\.isFullscreen \|\| this\.isMini \|\| this\._resizeCleanup\?\.active\) return;/);
    assert.match(resize, /fitLyricsRect\(\{ width: rect\.width, height: rect\.height \}/);
});

test('v4 resize styles retain theme colors and do not override the mini fixed layout', () => {
    assert.doesNotMatch(styles, /var\(--lp-accent/);
    assert.doesNotMatch(styles, /var\(--lp-button-bg/);
    assert.match(styles, /\.st-is-lyrics-size-select\s*\{[^}]*color-scheme: dark;/);
    assert.match(styles, /\.st-is-lyrics-player\.st-is-narrow:not\(\.fullscreen\):not\(\.lp-mini\) \.lp-seg-badge\s*\{[^}]*display: none;/);
});

test('v4 explicit size is not squeezed again by the legacy max-width/max-height defaults', () => {
    const apply = method('_applyRect', 'setPlayerSize');
    assert.match(apply, /style\.maxWidth = "none";\s*style\.maxHeight = "none";/);
    const clear = method('_clearPlayerDimensions', '_cancelActiveResize');
    assert.match(clear, /style\.removeProperty\("max-width"\);\s*this\._container\.style\.removeProperty\("max-height"\);/);
});
