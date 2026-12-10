import * as Primitive from '@radix-ui/react-select';
import {Check, ChevronDown} from 'lucide-react';
import {useRef,useState} from 'react';
export function Select({value,onValueChange,options,label,disabled,className='',placeholder='选择',scopeKey,classes={}}) {
  const trigger=useRef(null);
  const [container,setContainer]=useState(undefined);
  const token = value => value || '__lumo_empty';
  const groups = [];
  for (const option of options) {
    const last = groups.at(-1);
    if (last && last.label === option.group) last.options.push(option);
    else groups.push({ label: option.group, options: [option] });
  }
  return <Primitive.Root key={scopeKey} onOpenChange={open=>{if(open)setContainer(trigger.current?.closest('dialog')||undefined)}} value={token(value)} onValueChange={value=>onValueChange(value==='__lumo_empty'?'':value)} disabled={disabled || !options.length}>
    <Primitive.Trigger ref={trigger} className={`lumo-select-trigger ${classes.trigger || 'select-trigger'} ${className}`} aria-label={label}>
      {options.length ? <Primitive.Value placeholder={placeholder}/> : <span>{placeholder}</span>}
      <Primitive.Icon className="lumo-select-icon"><ChevronDown size={14}/></Primitive.Icon>
    </Primitive.Trigger>
    <Primitive.Portal container={container}><Primitive.Content className={`lumo-select-menu ${classes.menu || 'select-content'}`} position="popper" align="start" sideOffset={6} collisionPadding={12}>
      <Primitive.Viewport>{groups.map(group => <Primitive.Group key={group.options[0].value} className="lumo-select-group">
        {group.label && <Primitive.Label className="lumo-select-label">{group.label}</Primitive.Label>}
        {group.options.map(option => (
        <Primitive.Item key={option.value} textValue={option.label} value={token(option.value)} disabled={option.disabled} className={`lumo-select-option ${classes.option || 'select-item'}`}>
          <span className="lumo-select-option-copy"><Primitive.ItemText>{option.label}</Primitive.ItemText>{option.description && <span className="lumo-select-option-description">{option.description}</span>}</span><Primitive.ItemIndicator><Check size={14}/></Primitive.ItemIndicator>
        </Primitive.Item>
        ))}
      </Primitive.Group>)}</Primitive.Viewport>
    </Primitive.Content></Primitive.Portal>
  </Primitive.Root>;
}
