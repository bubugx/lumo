import { readTranscriptBlock } from "../lib/transcript-text";
import { Empty } from "@lumo/ui";
import { useEffect, useMemo, useRef, useState } from 'react';
import {useHub} from '../lib/store';
import {useToolRequest} from '../lib/tool-navigation';
import {activityDetails,activityLabel,isToolActivity,isTerminalActivity} from '../lib/activity';
import {ToolImage,toolImagePath} from './ToolImage';
import type {Message,ToolBlock} from '../lib/types';
export function ToolHistory({terminalOnly=false,sessionId}:{terminalOnly?:boolean;sessionId?:string}){
 const active=useHub(s=>sessionId||s.activeSession),session=useHub(s=>s.sessions.find(t=>t.id===(sessionId||s.activeSession)));
 const request=useToolRequest();
 const tools=useMemo(()=>session?.messages.flatMap(message=>message.blocks.filter(b=>isToolActivity(b)&&(!terminalOnly||isTerminalActivity(b))).map(block=>({message,block})))||[],[session?.messages,terminalOnly]);
 return <div className="tool-history" aria-label={terminalOnly?'终端执行历史':'工具执行历史'}>
 {!tools.length&&<Empty size="compact" title={`暂无${terminalOnly?'终端':'工具'}执行记录`} />}
 {tools.map(({message,block})=><HistoryItem key={message.id+'/'+block.id} message={message} block={block} sessionId={active} selected={request.sessionId===active&&request.messageId===message.id&&request.blockId===block.id} revision={request.revision}/>)}
 </div>;
}
function HistoryItem({message,block,sessionId,selected,revision}:{message:Message;block:ToolBlock;sessionId:string;selected:boolean;revision:number}){
 const [open,setOpen]=useState(false),ref=useRef<HTMLDetailsElement>(null);
 useEffect(()=>{if(selected){setOpen(true);ref.current?.scrollIntoView({block:'center'});ref.current?.focus({preventScroll:true});}},[selected,revision]);
 const [full,setFull]=useState<ToolBlock>();
 const [readError,setReadError]=useState('');
 useEffect(()=>{let live=true;setFull(undefined);setReadError('');if(open&&block.textSource)void readTranscriptBlock(block).then(value=>{if(live)setFull(value)}).catch(error=>{if(live)setReadError(String(error))});return()=>{live=false}},[open,block]);
 const {label,detail}=activityLabel(block);
 const sections=open?activityDetails(full||block):[];
 return <details ref={ref} open={open} onToggle={e=>setOpen(e.currentTarget.open)} tabIndex={-1} data-tool-id={block.id} data-message-id={message.id} className={selected?'selected':''}>
 <summary><strong>{toolImagePath(block)?'已查看 1 张图像':label}</strong>{!toolImagePath(block)&&<span>{detail}</span>}<small>{block.status==='completed'?'已完成':block.status==='failed'?'失败':''}</small></summary>
 {open&&block.textSource&&!full&&<p role="status">{readError||'正在读取完整执行记录…'}</p>}
 {open&&(toolImagePath(block)?<ToolImage path={toolImagePath(block)} sessionId={sessionId}/>:sections.length?sections.map((s,i)=><section key={i}><small>{s.label}</small><pre>{s.text}</pre></section>):<p>工具尚未返回详细输出</p>)}
 </details>;
}
