/* Ported from upstream st-immersive-sound-fish-enhanced v4.0.1 (22ec303)
 * Original bundled module: utils/preset-box.js. Adapted only for standalone ESM imports/exports.
 */
var isGlobalListenerBound = false;
export function setupPresetBoxes(container3 = document) {
  const $container = $(container3);
  const wrappers = $container.hasClass("st-is-preset-box-wrapper") ? $container : $container.find(".st-is-preset-box-wrapper");
  wrappers.each(function() {
    const wrapper = $(this);
    if (wrapper.data("preset-box-initialized")) return;
    wrapper.data("preset-box-initialized", true);
    const toggleBtn = wrapper.find(".st-is-preset-box-btn");
    const dropdown = wrapper.find(".st-is-preset-box-dropdown");
    const closeBtn = wrapper.find(".st-is-preset-box-close");
    toggleBtn.off("click.stIsPresetBox").on("click.stIsPresetBox", function(e) {
      e.stopPropagation();
      const isOpen = dropdown.hasClass("is-open");
      closeAllPresetBoxes();
      if (!isOpen) {
        openPresetBox(wrapper);
      }
    });
    closeBtn.off("click.stIsPresetBox").on("click.stIsPresetBox", function(e) {
      e.stopPropagation();
      closePresetBox(wrapper);
    });
    dropdown.find(".st-is-preset-box-item").off("click.stIsPresetBoxItem").on("click.stIsPresetBoxItem", function() {
      setTimeout(() => {
        closePresetBox(wrapper);
      }, 120);
    });
  });
  if (!isGlobalListenerBound) {
    $(document).on("click.stIsPresetBoxGlobal", function(e) {
      if (!$(e.target).closest(".st-is-preset-box-wrapper").length) {
        closeAllPresetBoxes();
      }
    });
    let resizeTimer = null;
    $(window).on("resize.stIsPresetBox", function() {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const openWrapper = $(".st-is-preset-box-wrapper").filter(function() {
          return $(this).find(".st-is-preset-box-dropdown.is-open").length > 0;
        });
        if (openWrapper.length) {
          const dropdown = openWrapper.find(".st-is-preset-box-dropdown");
          adjustPresetBoxPosition(openWrapper, dropdown);
        }
      }, 100);
    });
    isGlobalListenerBound = true;
  }
}
export function openPresetBox(wrapper) {
  const toggleBtn = wrapper.find(".st-is-preset-box-btn");
  const dropdown = wrapper.find(".st-is-preset-box-dropdown");
  toggleBtn.addClass("is-active");
  dropdown.removeClass("flip-up");
  if (dropdown[0]) {
    dropdown[0].style.setProperty("--st-preset-box-shift-x", "0px");
  }
  dropdown.addClass("is-open");
  adjustPresetBoxPosition(wrapper, dropdown);
}
export function closePresetBox(wrapper) {
  const toggleBtn = wrapper.find(".st-is-preset-box-btn");
  const dropdown = wrapper.find(".st-is-preset-box-dropdown");
  toggleBtn.removeClass("is-active");
  dropdown.removeClass("is-open flip-up");
  if (dropdown[0]) {
    dropdown[0].style.removeProperty("--st-preset-box-shift-x");
    dropdown[0].style.removeProperty("transform-origin");
  }
}
export function closeAllPresetBoxes() {
  $(".st-is-preset-box-btn.is-active").removeClass("is-active");
  const openDropdowns = $(".st-is-preset-box-dropdown.is-open");
  openDropdowns.each(function() {
    this.style.removeProperty("--st-preset-box-shift-x");
    this.style.removeProperty("transform-origin");
  });
  openDropdowns.removeClass("is-open flip-up");
}
export function adjustPresetBoxPosition(wrapper, dropdown) {
  if (!dropdown.length || !dropdown.hasClass("is-open")) return;
  requestAnimationFrame(() => {
    const el = dropdown[0];
    if (!el) return;
    el.style.setProperty("--st-preset-box-shift-x", "0px");
    dropdown.removeClass("flip-up");
    const rect = el.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const safeMargin = 10;
    let minLeft = safeMargin;
    let maxRight = viewportWidth - safeMargin;
    let minTop = safeMargin;
    let maxBottom = viewportHeight - safeMargin;
    const modal = wrapper.closest(".st-is-modal-content");
    if (modal.length) {
      const modalRect = modal[0].getBoundingClientRect();
      minLeft = Math.max(safeMargin, modalRect.left + safeMargin);
      maxRight = Math.min(viewportWidth - safeMargin, modalRect.right - safeMargin);
      minTop = Math.max(safeMargin, modalRect.top + safeMargin);
      maxBottom = Math.min(viewportHeight - safeMargin, modalRect.bottom - safeMargin);
    }
    let shiftX = 0;
    if (rect.left < minLeft) {
      shiftX = minLeft - rect.left;
    }
    if (rect.right + shiftX > maxRight) {
      shiftX = Math.max(minLeft - rect.left, maxRight - rect.right);
    }
    const roundedShift = Math.round(shiftX);
    el.style.setProperty("--st-preset-box-shift-x", `${roundedShift}px`);
    if (roundedShift > 30) {
      el.style.transformOrigin = "top left";
    } else {
      el.style.removeProperty("transform-origin");
    }
    const wrapperRect = wrapper[0]?.getBoundingClientRect();
    if (wrapperRect && rect.bottom > maxBottom && wrapperRect.top - rect.height - 6 >= minTop) {
      dropdown.addClass("flip-up");
    }
  });
}
