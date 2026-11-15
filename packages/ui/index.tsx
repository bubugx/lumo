import {emptyImage} from './empty.js';
import { createElement, useEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { message } from './dom.js';
export { message, confirmAction } from './dom.js';
export function Button({className = '', ...props}: ComponentProps<'button'>) {
  return createElement('button', {...props, className:`lumo-button ${className}`});
}
export function Input({className = '', ...props}: ComponentProps<'input'>) {
  return createElement('input', {...props, className:`lumo-input ${className}`});
}
/** Covers a positioned content region while retaining its layout. */
export function LoadingOverlay({children='正在加载…', indicator, className='', ...props}: ComponentProps<'div'> & {indicator?:ReactNode}) {
  return createElement('div', {...props, role:'status', className:`lumo-loading-overlay ${className}`},
    createElement('span', {className:'lumo-loading-overlay-content'}, indicator, children));
}
/** A native, keyboard-accessible checkbox with the shared visual treatment. */
export function Checkbox({className = '', ...props}: Omit<ComponentProps<'input'>, 'type'>) {
  return createElement('input', {...props, type:'checkbox', className:`lumo-checkbox ${className}`});
}
export function Textarea({className = '', ...props}: ComponentProps<'textarea'>) {
  return createElement('textarea', {...props, className:`lumo-textarea ${className}`});
}
/** Compatibility boundary for asynchronous operation errors in existing forms. */
export function MessageFeedback({children, id}: {children?: ReactNode; id?: string}) {
  const content = typeof children === 'string' || typeof children === 'number' ? String(children) : '';
  useEffect(() => { if (content) message(content, 'error'); }, [content]);
  return id ? createElement('span', {id, hidden:true}, content) : null;
}
export function MessageNotice({content, onClose}: {content: string; onClose: () => void}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!content) return;
    return message(content, 'info', {onClose: () => closeRef.current()});
  }, [content]);
  return null;
}

/** Shared empty content surface. Loading and failures keep their own semantics. */
export function Empty({title='暂无内容', description, image, size='default', children, className='', ...props}: Omit<ComponentProps<'div'>, 'title'> & {title?:ReactNode; description?:ReactNode; image?:ReactNode | false; size?:'default'|'compact'}) {
  return createElement('div', {...props, className:`lumo-empty${size==='compact'?' lumo-empty--compact':''} ${className}`},
    image !== false && createElement('div', {className:'lumo-empty-art', 'aria-hidden':true}, image ?? createElement('img', {src:emptyImage, alt:'', draggable:false, width:160, height:160})),
    title && createElement('div', {className:'lumo-empty-title'}, title),
    description && createElement('div', {className:'lumo-empty-description'}, description),
    children && createElement('div', {className:'lumo-empty-actions'}, children));
}

/** A themed native range control retaining keyboard and ARIA slider semantics. */
export function Slider({className = '', ...props}: Omit<ComponentProps<'input'>, 'type'>) {
  return createElement('input', {...props, type:'range', className:`lumo-slider ${className}`});
}
