/* Ported from upstream st-immersive-sound-fish-enhanced v4.0.1 (22ec303)
 * Original bundled module: utils/collapsible-section.js. Adapted only for standalone ESM imports/exports.
 */
var STORAGE_PREFIX = "st_is_section_collapsed_";
export function isSectionCollapsed(sectionId, defaultCollapsed = true) {
  if (!sectionId) return defaultCollapsed;
  try {
    const saved = localStorage.getItem(STORAGE_PREFIX + sectionId);
    if (saved !== null) {
      return saved === "true";
    }
  } catch (e) {
    console.warn("[ST-IS] \u8BFB\u53D6\u6A21\u5757\u6298\u53E0\u72B6\u6001\u5931\u8D25:", e);
  }
  return defaultCollapsed;
}
export function setSectionCollapsed(sectionId, collapsed) {
  if (!sectionId) return;
  try {
    localStorage.setItem(STORAGE_PREFIX + sectionId, collapsed ? "true" : "false");
  } catch (e) {
    console.warn("[ST-IS] \u4FDD\u5B58\u6A21\u5757\u6298\u53E0\u72B6\u6001\u5931\u8D25:", e);
  }
}
export function initCollapsibleSections(container3) {
  const $root = container3 ? $(container3) : $(document);
  $root.find(".st-is-collapsible-section").each(function() {
    const $section = $(this);
    const sectionId = $section.data("section-id");
    const initialHasCollapsed = $section.hasClass("is-collapsed");
    const shouldBeCollapsed = sectionId ? isSectionCollapsed(sectionId, initialHasCollapsed) : initialHasCollapsed;
    $section.toggleClass("is-collapsed", shouldBeCollapsed);
  });
  $(document).off("click.stIsCollapsible", ".st-is-collapsible-section > .st-is-section-header").on("click.stIsCollapsible", ".st-is-collapsible-section > .st-is-section-header", function(e) {
    if ($(e.target).closest(
      "button, select, input, textarea, a, label.st-is-toggle, label.toggle-switch, label.toggle-switch-small, .st-is-preset-box-wrapper"
    ).length > 0) {
      return;
    }
    e.stopPropagation();
    const $section = $(this).parent(".st-is-collapsible-section");
    if (!$section.length) return;
    const nextCollapsed = !$section.hasClass("is-collapsed");
    $section.toggleClass("is-collapsed", nextCollapsed);
    const sectionId = $section.data("section-id");
    if (sectionId) {
      setSectionCollapsed(sectionId, nextCollapsed);
    }
  });
}
