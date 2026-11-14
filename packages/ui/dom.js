export {emptyMarkup} from './empty.js';
/** Framework independent feedback, shared by sandboxed plugins and React clients. */
export function message(content, type = 'info', {duration = 4500, container, onClose} = {}) {
  if (!content) return () => {};
  const owner = container || document.querySelector('dialog[open]') || document.body;
  let region = owner.querySelector(':scope > .lumo-messages');
  if (!region) {
    region = document.createElement('div');
    region.className = 'lumo-messages';
    region.setAttribute('aria-label', '通知');
    owner.append(region);
  }
  // Coalesce identical errors during retries; keep separate operations visible.
  const existing = [...region.children].find(node => node.dataset.content === String(content));
  if (existing) existing.remove();
  const item = document.createElement('div');
  item.className = `lumo-message lumo-message-${type}`;
  item.dataset.content = String(content);
  item.setAttribute('role', type === 'error' ? 'alert' : 'status');
  item.setAttribute('aria-atomic', 'true');
  const symbol = document.createElement('span');
  symbol.className = 'lumo-message-symbol';
  symbol.setAttribute('aria-hidden', 'true');
  symbol.textContent = {error:'!', success:'✓', warning:'!', info:'i'}[type] || 'i';
  const text = document.createElement('span');
  text.textContent = String(content);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'lumo-message-close';
  close.setAttribute('aria-label', '关闭提示');
  close.textContent = '×';
  let timer;
  const dismiss = () => { clearTimeout(timer); item.remove(); if (!region.children.length) region.remove(); };
  const closeMessage = () => { dismiss(); onClose?.(); };
  close.onclick = closeMessage;
  item.append(symbol, text, close);
  region.append(item);
  while (region.children.length > 4) region.firstElementChild.remove();
  if (duration > 0) timer = setTimeout(closeMessage, duration);
  return dismiss;
}

/** Native confirm is disabled in sandboxed plugin frames. Use an accessible dialog. */
export function confirmAction(content, {title = '请确认', confirmText = '确认', danger = false} = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.className = 'lumo-confirm';
    const heading = document.createElement('h2');
    heading.id = `confirm-${createId()}`;
    heading.textContent = title;
    dialog.setAttribute('aria-labelledby', heading.id);
    const description = document.createElement('p');
    description.textContent = content;
    const actions = document.createElement('footer');
    const cancel = document.createElement('button');
    cancel.className = 'lumo-button secondary'; cancel.type = 'button'; cancel.textContent = '取消';
    const accept = document.createElement('button');
    accept.className = `lumo-button primary ${danger ? 'danger' : ''}`;
    accept.type = 'button'; accept.textContent = confirmText;
    const finish = value => { dialog.close(); dialog.remove(); previous?.focus(); resolve(value); };
    cancel.onclick = () => finish(false);
    accept.onclick = () => finish(true);
    dialog.oncancel = event => { event.preventDefault(); finish(false); };
    actions.append(cancel, accept); dialog.append(heading, description, actions);
    document.body.append(dialog); dialog.showModal(); cancel.focus();
  });
}

/** Adapt template based plugins without requiring a React runtime. */
export function mountControls(root = document.body) {
  const sync = () => root.querySelectorAll('button,input,textarea,select').forEach(element => {
    element.classList.add({BUTTON:'lumo-button',INPUT:'lumo-input',TEXTAREA:'lumo-textarea',SELECT:'lumo-select'}[element.tagName]);
  });
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(root, {childList:true, subtree:true});
  return () => observer.disconnect();
}

/** randomUUID is restricted to secure contexts; opaque plugin frames may lack it. */
export function createId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(byte=>byte.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
