import { emptyImage } from './empty-art.js';
export { emptyImage };
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
/** Safe markup for template-based plugins. Action IDs are escaped, never evaluated. */
export function emptyMarkup({title='暂无内容', description='', size='default', action} = {}) {
  return `<div class="lumo-empty${size === 'compact' ? ' lumo-empty--compact' : ''}"><div class="lumo-empty-art" aria-hidden="true"><img src="${emptyImage}" alt="" draggable="false" width="160" height="160" /></div><div class="lumo-empty-title">${escape(title)}</div>${description ? `<div class="lumo-empty-description">${escape(description)}</div>` : ''}${action ? `<div class="lumo-empty-actions"><button type="button" class="lumo-button primary" id="${escape(action.id)}">${escape(action.label)}</button></div>` : ''}</div>`;
}
