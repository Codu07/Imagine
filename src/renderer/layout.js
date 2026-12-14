'use strict';
(function (root) {
  const storageKey = 'imagine.layout.v1';
  const sidebarMin = 180, sidebarMax = 420, panelMin = 320;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  function normalize(value) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return {
      sidebar: finite(input.sidebar) ? clamp(input.sidebar, sidebarMin, sidebarMax) : null,
      chatRatio: finite(input.chatRatio) ? clamp(input.chatRatio, .05, .95) : null,
      previewOpen: input.previewOpen !== false
    };
  }
  function dimensions(value, width) {
    const defaultSidebar = width >= 1600 ? 224 : width <= 1180 ? 184 : 208;
    const sidebarLimit = Math.max(sidebarMin, Math.min(sidebarMax, width - panelMin * 2));
    const sidebar = clamp(value.sidebar ?? defaultSidebar, sidebarMin, sidebarLimit);
    const available = Math.max(panelMin * 2, width - sidebar);
    const chat = clamp(available * (value.chatRatio ?? (width <= 1180 ? .5 : 1.05 / 2.05)), panelMin, available - panelMin);
    return { sidebar, sidebarLimit, chat, available, chatLimit: available - panelMin };
  }
  function createController({ window, document, storage }) {
    let value;
    try { value = normalize(JSON.parse(storage.getItem(storageKey))); } catch { value = normalize(null); }
    let drag = null;
    const current = () => dimensions(value, window.innerWidth);
    const save = () => { try { storage.setItem(storageKey, JSON.stringify(value)); } catch { /* Keep resizing usable without storage. */ } };
    function refresh() {
      const size = current();
      document.querySelector('.workspace')?.classList.toggle('preview-closed', !value.previewOpen);
      document.documentElement.style.setProperty('--sidebar-width', size.sidebar + 'px');
      document.documentElement.style.setProperty('--chat-width', size.chat + 'px');
      for (const handle of document.querySelectorAll('[data-resize]')) {
        const sidebar = handle.dataset.resize === 'sidebar';
        const pixels = Math.round(sidebar ? size.sidebar : size.chat);
        handle.setAttribute('aria-valuemin', sidebar ? sidebarMin : panelMin);
        handle.setAttribute('aria-valuemax', Math.floor(sidebar ? size.sidebarLimit : size.chatLimit));
        handle.setAttribute('aria-valuenow', pixels);
        handle.setAttribute('aria-valuetext', pixels + ' 像素');
      }
    }
    function change(kind, pixels) {
      const size = current();
      if (kind === 'sidebar') value.sidebar = clamp(pixels, sidebarMin, size.sidebarLimit);
      else value.chatRatio = clamp(pixels, panelMin, size.chatLimit) / size.available;
      refresh();
      document.dispatchEvent(new window.Event('imagine:layout-change'));
    }
    const handleFor = event => {
      const handle = event.target.closest?.('[data-resize]');
      return window.innerWidth > 900 && handle?.getClientRects().length ? handle : null;
    };
    function finish(commit) {
      if (!drag) return;
      const ended = drag;
      drag = null;
      if (!commit) value = ended.previous;
      if (ended.handle.hasPointerCapture(ended.pointerId)) ended.handle.releasePointerCapture(ended.pointerId);
      ended.handle.classList.remove('is-resizing');
      if (document.activeElement === ended.handle) ended.handle.blur();
      document.documentElement.classList.remove('layout-resizing');
      refresh();
      if (commit) save();
    }
    document.addEventListener('pointerdown', event => {
      const handle = handleFor(event);
      if (!handle || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      finish(false);
      // Pointer resizing leaves the composer focus alone; keyboard users can still Tab to the divider.
      if (document.activeElement?.matches('[data-resize]')) document.activeElement.blur();
      const size = current(), kind = handle.dataset.resize;
      drag = { handle, kind, pointerId: event.pointerId, startX: event.clientX,
        startWidth: kind === 'sidebar' ? size.sidebar : size.chat, previous: { ...value } };
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('is-resizing');
      document.documentElement.classList.add('layout-resizing');
    });
    document.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.preventDefault();
      change(drag.kind, drag.startWidth + event.clientX - drag.startX);
    });
    document.addEventListener('pointerup', event => { if (drag?.pointerId === event.pointerId) finish(true); });
    document.addEventListener('pointercancel', event => { if (drag?.pointerId === event.pointerId) finish(false); });
    document.addEventListener('lostpointercapture', event => { if (drag?.pointerId === event.pointerId) finish(false); });
    document.addEventListener('dblclick', event => {
      const handle = handleFor(event);
      if (!handle) return;
      event.preventDefault();
      value[handle.dataset.resize === 'sidebar' ? 'sidebar' : 'chatRatio'] = null;
      refresh(); save();
      document.dispatchEvent(new window.Event('imagine:layout-change'));
    });
    document.addEventListener('keydown', event => {
      if (drag && event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation(); finish(false); return;
      }
      const handle = handleFor(event);
      if (!handle || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const sidebar = handle.dataset.resize === 'sidebar', size = current();
      const min = sidebar ? sidebarMin : panelMin, max = sidebar ? size.sidebarLimit : size.chatLimit;
      const step = event.shiftKey ? 40 : 10;
      const pixels = event.key === 'Home' ? min : event.key === 'End' ? max
        : (sidebar ? size.sidebar : size.chat) + (event.key === 'ArrowLeft' ? -step : step);
      change(handle.dataset.resize, pixels); save();
    });
    const books = document.getElementById('books');
    let scrollbarTimer, scrollbarPointer = null;
    const hideScrollbar = () => {
      window.clearTimeout(scrollbarTimer);
      books?.classList.remove('scrollbar-visible');
    };
    const showScrollbar = () => {
      window.clearTimeout(scrollbarTimer);
      books.classList.add('scrollbar-visible');
      scrollbarTimer = window.setTimeout(hideScrollbar, 900);
    };
    const finishScrollbar = () => {
      scrollbarPointer = null;
      books?.classList.remove('scrollbar-dragging');
    };
    if (books) {
      for (const name of ['scroll', 'wheel', 'pointerenter', 'pointermove', 'focusin']) {
        books.addEventListener(name, showScrollbar, { passive: true });
      }
      books.addEventListener('pointerleave', hideScrollbar);
      books.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary || event.target !== books) return;
        const edge = books.getBoundingClientRect().left + books.clientLeft + books.clientWidth;
        if (event.clientX < edge) return;
        scrollbarPointer = event.pointerId;
        books.classList.add('scrollbar-dragging');
        showScrollbar();
      });
      for (const name of ['pointerup', 'pointercancel']) {
        document.addEventListener(name, event => {
          if (scrollbarPointer !== event.pointerId) return;
          finishScrollbar();
          showScrollbar();
        });
      }
    }
    window.addEventListener('blur', () => { finish(false); finishScrollbar(); hideScrollbar(); });
    window.addEventListener('resize', () => { finish(false); refresh(); });
    refresh();
    function setPreviewOpen(open) {
      finish(false);
      value.previewOpen = !!open;
      refresh(); save();
    }
    return { refresh, setPreviewOpen, get: () => ({ ...value }) };
  }
  if (typeof module === 'object' && module.exports) module.exports = { normalize, dimensions, createController, storageKey };
  if (root.document) {
    const storage = { getItem: key => root.localStorage.getItem(key), setItem: (key, value) => root.localStorage.setItem(key, value) };
    root.ImagineLayout = createController({ window: root, document: root.document, storage });
  }
})(typeof window === 'object' ? window : globalThis);
