'use strict';
// Shared select / editable-combobox presentation; existing form values and change handlers remain authoritative.
window.ImagineDropdown = (() => {
  const chevron = '<svg class="select-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M4.5 6.25 8 9.75l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  let active = null, serial = 0;
  const close = () => { if (active) active.close(); };
  function enhance(root = document) {
    root.querySelectorAll('select:not([data-custom-select]), input[list]').forEach(source => {
      const editable = source.tagName === 'INPUT';
      const options = editable ? document.getElementById(source.getAttribute('list'))?.options : source.options;
      if (!options) return;
      const items = () => Array.from(options, option => ({ value: option.value, label: option.label || option.textContent || option.value, disabled: option.disabled }));
      const name = source.getAttribute('aria-label') || source.labels?.[0]?.firstChild?.textContent?.trim() || '选择选项';
      const wrapper = document.createElement('div'); wrapper.className = 'dropdown' + (editable ? ' dropdown-editable' : '');
      source.before(wrapper); wrapper.append(source);
      let trigger = source;
      if (editable) { source.removeAttribute('list'); source.autocomplete = 'off'; }
      else {
        source.dataset.customSelect = 'true'; source.hidden = true;
        trigger = document.createElement('button'); trigger.type = 'button'; trigger.className = 'dropdown-trigger'; wrapper.append(trigger);
      }
      trigger.setAttribute('role', 'combobox'); trigger.setAttribute('aria-label', name);
      trigger.setAttribute('aria-haspopup', 'listbox'); trigger.setAttribute('aria-expanded', 'false');
      if (editable) trigger.setAttribute('aria-autocomplete', 'list');
      const arrow = document.createElement('span'); arrow.className = 'dropdown-arrow'; arrow.innerHTML = chevron; arrow.setAttribute('aria-hidden', 'true'); wrapper.append(arrow);
      const popup = document.createElement('div'); popup.className = 'dropdown-popup'; popup.setAttribute('popover', 'manual');
      const heading = document.createElement('div'); heading.className = 'dropdown-heading'; heading.textContent = name; popup.append(heading);
      const list = document.createElement('div'); list.className = 'dropdown-list'; list.id = 'dropdown-list-' + ++serial; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', name); popup.append(list); wrapper.append(popup);
      trigger.setAttribute('aria-controls', list.id);
      let selecting = false, shown = false, cursor = -1, visible = [], typeahead = '', lastType = 0;
      const sync = () => { if (!editable) { trigger.textContent = source.selectedOptions[0]?.label || '请选择'; trigger.title = trigger.textContent; trigger.disabled = source.disabled; } };
      const paint = () => {
        [...list.children].forEach((row, index) => row.classList.toggle('highlighted', index === cursor));
        if (cursor >= 0) { const row = list.children[cursor]; trigger.setAttribute('aria-activedescendant', row.id); row.scrollIntoView({ block: 'nearest' }); }
        else trigger.removeAttribute('aria-activedescendant');
      };
      const position = () => {
        const rect = trigger.getBoundingClientRect(), below = innerHeight - rect.bottom - 12, above = rect.top - 12;
        const upward = below < 220 && above > below, room = Math.max(60, upward ? above : below);
        popup.style.width = Math.min(Math.max(rect.width, 220), innerWidth - 24) + 'px';
        popup.style.maxHeight = Math.min(340, room) + 'px';
        popup.style.left = Math.max(12, Math.min(rect.left, innerWidth - popup.offsetWidth - 12)) + 'px';
        popup.style.top = (upward ? Math.max(12, rect.top - popup.offsetHeight - 6) : rect.bottom + 6) + 'px';
      };
      const controller = { close() {
        if (shown) popup.hidePopover(); shown = false; wrapper.classList.remove('is-open'); trigger.setAttribute('aria-expanded', 'false'); trigger.removeAttribute('aria-activedescendant'); if (active === controller) active = null;
      }, contains(target) { return wrapper.contains(target); }, popup, trigger };
      const choose = index => {
        const item = visible[index]; if (!item || item.disabled) return;
        source.value = item.value; sync(); controller.close(); trigger.focus();
        selecting = true;
        try { source.dispatchEvent(new Event('input', { bubbles: true })); source.dispatchEvent(new Event('change', { bubbles: true })); } finally { selecting = false; }
        if (!trigger.isConnected) document.getElementById(source.id)?.parentElement?.querySelector('[role=combobox]')?.focus({ preventScroll: true });
      };
      const draw = (filter = false) => {
        const query = filter ? source.value.toLocaleLowerCase() : '';
        visible = items().filter(item => !query || item.label.toLocaleLowerCase().includes(query)); list.replaceChildren();
        visible.forEach((item, index) => {
          const row = document.createElement('div'); row.className = 'dropdown-option'; row.id = list.id + '-' + index; row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(item.value === source.value)); row.setAttribute('aria-disabled', String(item.disabled));
          const text = document.createElement('span'); text.textContent = item.label; row.append(text);
          const check = document.createElement('span'); check.className = 'dropdown-check'; check.textContent = item.value === source.value ? '✓' : ''; check.setAttribute('aria-hidden', 'true'); row.append(check);
          row.onpointermove = () => { if (!item.disabled && cursor !== index) { cursor = index; paint(); } };
          row.onpointerdown = event => event.preventDefault(); row.onclick = event => { event.preventDefault(); choose(index); }; list.append(row);
        });
        if (!visible.length) { const empty = document.createElement('div'); empty.className = 'dropdown-empty'; empty.textContent = '使用输入的模型 ID'; list.append(empty); }
        cursor = visible.findIndex(item => item.value === source.value && !item.disabled); paint();
      };
      const open = (filter = false) => {
        if (source.disabled) return;
        if (active !== controller) close(); active = controller;
        draw(filter); if (!shown) { popup.showPopover(); shown = true; } wrapper.classList.add('is-open'); trigger.setAttribute('aria-expanded', 'true'); position(); paint();
      };
      trigger.addEventListener('click', () => shown && !editable ? controller.close() : open());
      if (editable) source.addEventListener('input', () => { if (!selecting && document.activeElement === source) open(true); });
      source.addEventListener('change', sync);
      trigger.addEventListener('keydown', event => {
        const key = event.key;
        if (key === 'Tab') { controller.close(); return; }
        if (key === 'Escape' && shown) { event.preventDefault(); event.stopPropagation(); controller.close(); return; }
        if (['ArrowDown', 'ArrowUp'].includes(key) || (!editable && ['Home', 'End'].includes(key))) {
          event.preventDefault();
          const wasOpen = shown; if (!shown) open();
          const enabled = visible.map((item, i) => !item.disabled ? i : -1).filter(i => i >= 0);
          if (key === 'Home') cursor = enabled[0] ?? -1;
          else if (key === 'End') cursor = enabled.at(-1) ?? -1;
          else if (wasOpen || cursor < 0) { const i = enabled.indexOf(cursor), step = key === 'ArrowDown' ? 1 : -1; cursor = enabled[(i + step + enabled.length) % enabled.length] ?? -1; }
          paint(); return;
        }
        if (key === 'Enter' || (!editable && key === ' ')) {
          if (shown && cursor >= 0) { event.preventDefault(); choose(cursor); }
          else if (!editable) { event.preventDefault(); open(); }
          else controller.close();
          return;
        }
        if (!editable && key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault(); if (!shown) open(); const now = Date.now(); typeahead = now - lastType > 700 ? key : typeahead + key; lastType = now;
          const found = visible.findIndex(item => !item.disabled && item.label.toLocaleLowerCase().startsWith(typeahead.toLocaleLowerCase())); if (found >= 0) { cursor = found; paint(); }
        }
      });
      sync();
    });
  }
  document.addEventListener('pointerdown', event => { if (active && !active.contains(event.target)) close(); }, true);
  document.addEventListener('focusin', event => { if (active && !active.contains(event.target)) close(); });
  document.addEventListener('scroll', event => { if (active && !active.popup.contains(event.target)) close(); }, true);
  window.addEventListener('resize', close);
  return { enhance, close, chevron };
})();
