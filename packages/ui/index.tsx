import {emptyImage} from './empty.js';
import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { createElement, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { message } from './dom.js';
export { message, confirmAction } from './dom.js';
export function Button({className = '', ...props}: ComponentProps<'button'>) {
  return createElement('button', {...props, className:`lumo-button ${className}`});
}
export function Input({className = '', ...props}: ComponentProps<'input'>) {
  return createElement('input', {...props, className:`lumo-input ${className}`});
}

export function SearchInput({className = '', ...props}: Omit<ComponentProps<'input'>, 'type'>) {
  return <label className={`lumo-composite-field lumo-search-input ${className}`}>
    <Search size={15} aria-hidden="true"/>
    <Input {...props} type="search" className="lumo-composite-input"/>
  </label>;
}

type InputNumberProps = Omit<ComponentProps<'input'>, 'type' | 'min' | 'max' | 'step' | 'value' | 'defaultValue' | 'onChange'> & {
  value: number;
  min: number;
  max: number;
  onValueChange: (value: number) => void;
};

/** A bounded integer field with the native spinbutton keyboard behavior and themed steppers. */
export function InputNumber({
  className = '', value, min, max, onValueChange, disabled, readOnly, onFocus, onBlur, ...props
}: InputNumberProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const clamp = (next: number) => Math.max(min, Math.min(max, Math.round(next)));
  const attrs = { disabled, readOnly, min, max, step: 1 };

  function step(delta: number) {
    const next = clamp(value + delta);
    if (editing !== null) setEditing(String(next));
    if (next !== value) onValueChange(next);
  }

  return <div className={`lumo-composite-field lumo-input-number ${className}`}>
    <Input {...props} {...attrs} type="number" inputMode="numeric" className="lumo-composite-input"
      value={editing ?? value}
      onFocus={event => { setEditing(String(value)); onFocus?.(event); }}
      onChange={event => {
        setEditing(event.currentTarget.value);
        const next = event.currentTarget.valueAsNumber;
        if (Number.isInteger(next) && next >= min && next <= max) onValueChange(next);
      }}
      onBlur={event => {
        const next = event.currentTarget.valueAsNumber;
        setEditing(null);
        if (Number.isFinite(next) && clamp(next) !== value) onValueChange(clamp(next));
        onBlur?.(event);
      }}/>
    <span className="lumo-input-number-actions">
      <Button type="button" tabIndex={-1} aria-label="增加数值" disabled={disabled || readOnly || value >= max}
        onMouseDown={event => event.preventDefault()} onClick={() => step(1)}><ChevronUp size={12} aria-hidden="true"/></Button>
      <Button type="button" tabIndex={-1} aria-label="减少数值" disabled={disabled || readOnly || value <= min}
        onMouseDown={event => event.preventDefault()} onClick={() => step(-1)}><ChevronDown size={12} aria-hidden="true"/></Button>
    </span>
  </div>;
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
