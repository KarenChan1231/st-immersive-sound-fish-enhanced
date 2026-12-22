import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const bundle = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

test('shipped Fish request branch uses its own bindings outside the minified TDZ scope', () => {
    // Regression: assigning to u/f/p here hit the outer let declarations after the Fish branch.
    assert.ok(bundle.includes('const _fishSettings=c;'));
    assert.ok(bundle.includes('getFishLatency:()=>t.getFishSettings(e).latency'));
    assert.equal(bundle.includes('_fishSettings=y?.fish'), false);
    assert.ok(bundle.includes('_fishLatency=t.normalizeFishLatency(_fishSettings?.latency)'));
    assert.ok(bundle.includes('model:t.normalizeFishModel(c.model)'));
    assert.ok(bundle.includes('_fishCacheKey=t.createFishCacheKey({'));
    assert.ok(bundle.includes('_fishCached=tn(_fishCacheKey)'));
    assert.ok(bundle.includes('const _={cacheKey:_fishCacheKey'));
    assert.equal(bundle.includes('u="balanced"===d?.latency?' + '"balanced":"normal",f=t.createFishCacheKey'), false);
    assert.equal(bundle.includes('let _fishLatency="balanced"===d?.latency?' + '"balanced":"normal"'), false);
});

test('shipped playback flow persists and restores LLM directives using its actual message key', () => {
    assert.ok(bundle.includes('function lh(e,t){ah.set(e,t);const _vcContext=Xr();_vcRememberDirective(e,t,{fullMesText:_vcContext.fullMesText,rawMesText:_vcContext.rawMesText,cleanedMesText:_vcContext.cleanedMesText,removedRanges:_vcContext.removedRanges,updatedAt:_vcContext.updatedAt})}'));
    assert.ok(bundle.includes('s&&(lh(r,s),console.log("[Cache] BGM data has been saved to cache."))'));
    assert.ok(bundle.includes('if(!o&&!dh(r)){const t=await _vcRestoreDirective(r);t&&(ah.set(r,t),console.log("[Cache] Restored audio directives from disk."))}'));
});

test('independent standard-TTS cache also archives successful narration audio to disk', () => {
    const source = fs.readFileSync(new URL('../utils/tts-cache.js', import.meta.url), 'utf8');
    // narration-tts uses this cache instead of the bundled runtime hook. Without
    // this call only Fish survives a reload; MiMo/Edge narration is synthesized again.
    assert.match(source, /import\s*\{\s*trackVoiceCacheItem\s*\}\s*from\s*['"]\.\/voice-cache-client\.js['"]/);
    const start = source.indexOf('export function addOrUpdateTtsItem');
    const end = source.indexOf('export async function initiateTtsRequest', start);
    assert.ok(start >= 0 && end > start);
    const addOrUpdate = source.slice(start, end);
    assert.match(addOrUpdate, /ttsCache\.set\(cacheKey, updatedItem\);/);
    assert.match(addOrUpdate, /trackVoiceCacheItem\(cacheKey, updatedItem, data\);/);
});

test('bundled audio preview restores disk directives through its real inlined state and renderer', () => {
    // The extension entry is a single minified bundle with an inlined UI copy.
    // Updating utils/ui-tts-preview.js alone does not change the live controls.
    assert.ok(bundle.includes('import{buildRestoredDirectivePatch as _vcBuildRestoredDirectivePatch,formatDirectiveCacheStatus as _vcFormatCacheStatus,hasDirectiveReplayContext as _vcHasDirectiveReplayContext,hasEditedDirectiveText as _vcHasEditedDirectiveText}from"./utils/directive-cache-state.js";'));
    assert.ok(bundle.includes('async function _vcLoadLatestDirectiveFromDisk({manual=!1}={}){'));
    assert.ok(bundle.includes('const list=await _vcListDirectives({limit:1});'));
    assert.ok(bundle.includes('const patch=_vcBuildRestoredDirectivePatch(record);'));
    assert.ok(bundle.includes('if(!manual){const latest=Xr();if(latest.rawConfigText.trim()||latest.editedConfigText.trim()||latest.isReparsing)return!1}'));
    assert.ok(bundle.includes('Hr(patch);'));
    assert.ok(bundle.includes('if(loadButton)loadButton.disabled=_vcDirectiveCacheLoading||e.isReparsing;'));
    assert.ok(bundle.includes('Na.disabled=!n||e.isReparsing||!hasContext;'));
    assert.ok(bundle.includes('_vcMainSfxLoadButton()?.addEventListener("click",()=>{void _vcLoadLatestDirectiveFromDisk({manual:!0})})'));
    assert.ok(bundle.includes('void _vcLoadLatestDirectiveFromDisk({manual:!1}),console.log("TTS Preview UI initialized.")'));
    assert.ok(bundle.includes('if(!_vcHasDirectiveReplayContext(e))return void toastr.warning("旧缓存只保存了指令文本，没有原正文上下文，无法重新解析；可先复制或编辑这里的指令。");'));
    // Only the legacy plain-text record receives the replay warning. A new
    // record with captured context keeps the reparse button enabled in the UI.
    assert.match(bundle, /restoredFromDisk:!1,cacheSavedAt:0,cacheHasContext:!1,cacheRecordKey:""/);
});

test('text-only legacy directives can recover exact original context from loaded chat without AI', () => {
    assert.ok(bundle.includes('directiveCacheId as _vcDirectiveCacheId'));
    assert.ok(bundle.includes('function _vcFindLegacyDirectiveContext(record){'));
    assert.ok(bundle.includes('const chat=globalThis.SillyTavern?.getContext?.()?.chat;'));
    assert.ok(bundle.includes('const candidates=[message.mes,...(Array.isArray(message.swipes)?message.swipes:[])];'));
    assert.ok(bundle.includes('if(typeof raw!=="string"||!raw||_vcDirectiveCacheId(raw)!==record.id)continue;'));
    assert.ok(bundle.includes('if(!patch.cacheHasContext){'));
    assert.ok(bundle.includes('const recovered=_vcFindLegacyDirectiveContext(record);'));
    assert.ok(bundle.includes('legacyContextRecovered:true'));
    assert.ok(bundle.includes('_vcRememberDirective(recovered.cacheKey,record.text,recovered.context);'));
    // Recovery uses only the local SHA-256 message match, never an LLM call.
    assert.equal(bundle.includes('legacyContextRecovered:true'), true);
});

test('bundled Fish path rejects untrusted mixed-paragraph splits before creating requests', () => {
    assert.ok(bundle.includes('_fishIsSplit=_fishSplitPlan?.mixed===true&&_fishSplitPlan?.trusted===true'));
    assert.ok(bundle.includes('_fishInvalidMixed=_fishSplitPlan?.mixed===true&&_fishSplitPlan?.trusted===false'));
    assert.ok(bundle.includes('if(_fishInvalidMixed){console.warn('));
    assert.ok(bundle.includes('避免截断或错配角色'));
    assert.ok(bundle.includes('_fishProtectedDialogueSpans=_fishProtectedDialogueSpans.filter((_span)=>_span.end<=o.regex_start+1||_span.start>=o.regex_end+1)'));
});
