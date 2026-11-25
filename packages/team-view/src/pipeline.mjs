import {framesFor} from './model.mjs';

const terminal=new Set(['completed','error','cancelled','superseded']);
const timestamp=value=>Number.isFinite(value)?value:undefined;
export function durationLabel(ms){if(ms===undefined)return '—';const seconds=Math.max(0,Math.floor(ms/1000));if(seconds<60)return `${seconds}秒`;if(seconds<3600)return `${Math.floor(seconds/60)}分${seconds%60}秒`;return `${Math.floor(seconds/3600)}小时${Math.floor(seconds%3600/60)}分`}
export function timeLabel(at){return at===undefined?'—':new Date(at).toLocaleTimeString('zh-CN',{hour12:false})}

/** Host event times, capped by replay time. Repeated metadata frames cannot
 * restart a timer; paused/checkpoint attempts are counted as separate spans. */
export function timingFor(view,clock=Date.now()){
 const now=view.historical?view.asOf??0:clock,frames=view.frames??framesFor(view),groups=new Map(),messages=new Map();
 for(const frame of frames){if(timestamp(frame.at)===undefined||frame.at>now)continue;const list=groups.get(frame.taskId)||[];list.push(frame);groups.set(frame.taskId,list)}
 for(const message of view.messages||[]){if(!message.taskId||timestamp(message.time)===undefined||message.time>now)continue;const list=messages.get(message.taskId)||[];list.push(message);messages.set(message.taskId,list)}
 const result=new Map();
 for(const task of view.run?.tasks||[]){
  const events=(groups.get(task.id)||[]).sort((a,b)=>a.at-b.at),spans=[];let open,startedAt,endedAt;
  for(const event of events){if(event.status==='running'){if(open===undefined){open=event.at;startedAt??=event.at}}else if(open!==undefined){spans.push([open,event.at]);open=undefined}if(terminal.has(event.status)){endedAt??=event.at}else endedAt=undefined}
  if(startedAt===undefined){for(const message of messages.get(task.id)||[]){startedAt=startedAt===undefined?message.time:Math.min(startedAt,message.time);const end=timestamp(message.finishedAt);if(end!==undefined&&end<=now){spans.push([message.time,end]);endedAt=Math.max(endedAt??0,end)}else if(task.status==='running'){open=message.time;endedAt=undefined}}}
  if(open!==undefined)spans.push([open,now]);
  if(!terminal.has(task.status))endedAt=undefined;
  const createdAt=events[0]?.at??startedAt;
  result.set(task.id,{startedAt,endedAt,createdAt,elapsedMs:startedAt===undefined?undefined:spans.reduce((n,[start,end])=>n+Math.max(0,end-start),0),waitMs:createdAt===undefined||startedAt!==undefined?undefined:Math.max(0,now-createdAt),attempts:spans.length});
 }
 return result;
}

/** Solid edges are scheduling dependencies; dashed edges are host-authored
 * assignment/context handoffs. Redundant shortcuts are hidden, preserving reachability. */
export function taskGraph(view){
 const tasks=view.run?.tasks||[],byId=new Map(tasks.map(t=>[t.id,t])),edges=new Map();let missing=0;
 const add=(from,to,kind)=>{if(from===to)return;if(!byId.has(from)){missing++;return}const key=from+'\0'+to;if(kind==='dependency'||!edges.has(key))edges.set(key,{from,to,kind})};
 for(const task of tasks){for(const from of task.handoffFrom||[])add(from,task.id,'handoff');for(const from of task.dependsOn||[])add(from,task.id,'dependency');missing+=Math.max(0,(task.dependencyCount||0)-(task.dependsOn?.length||0))+Math.max(0,(task.handoffCount||0)-(task.handoffFrom?.length||0))}
 const outgoing=new Map(tasks.map(t=>[t.id,[]])),incoming=new Map(tasks.map(t=>[t.id,[]]));
 for(const edge of edges.values()){outgoing.get(edge.from).push(edge);incoming.get(edge.to).push(edge)}
 const indegree=new Map(tasks.map(t=>[t.id,incoming.get(t.id).length])),ranks=new Map(tasks.map(t=>[t.id,0])),queue=tasks.filter(t=>!indegree.get(t.id)).map(t=>t.id),ordered=[];
 for(let i=0;i<queue.length;i++){const id=queue[i];ordered.push(id);for(const edge of outgoing.get(id)){ranks.set(edge.to,Math.max(ranks.get(edge.to),ranks.get(id)+1));indegree.set(edge.to,indegree.get(edge.to)-1);if(!indegree.get(edge.to))queue.push(edge.to)}}
 const cyclic=ordered.length!==tasks.length;
 // Persisted malformed legacy graphs still render without looping or hanging.
 if(cyclic)for(const task of tasks)if(!ordered.includes(task.id)){ranks.set(task.id,0);ordered.push(task.id)}
 const hasOtherPath=edge=>{const pending=outgoing.get(edge.from).filter(e=>e!==edge).map(e=>e.to),seen=new Set([edge.from]);while(pending.length){const id=pending.pop();if(id===edge.to)return true;if(seen.has(id))continue;seen.add(id);pending.push(...outgoing.get(id).map(e=>e.to))}return false};
 const visible=[...edges.values()].filter(edge=>!cyclic&&(edge.kind==='dependency'||!hasOtherPath(edge)));
 const columns=[];for(const task of tasks){const rank=ranks.get(task.id);(columns[rank]??=[]).push(task)}
 const longEdges=visible.filter(e=>ranks.get(e.to)-ranks.get(e.from)>1),width=240,gapX=76,height=184,gapY=28,pad=24,top=pad+Math.min(12,longEdges.length)*12,rows=Math.max(1,...columns.map(c=>c?.length||0)),contentHeight=rows*height+(rows-1)*gapY,canvasHeight=top+contentHeight+pad;
 const nodes=columns.flatMap((items,rank)=>{const columnHeight=items.length*height+(items.length-1)*gapY;return items.map((task,row)=>({...task,x:pad+rank*(width+gapX),y:top+(contentHeight-columnHeight)/2+row*(height+gapY),width,height,rank}))});
 const positions=new Map(nodes.map(n=>[n.id,n]));
 return {nodes,cyclic,missing,width:Math.max(width+pad*2,pad*2+columns.length*width+Math.max(0,columns.length-1)*gapX),height:canvasHeight,edges:visible.map(edge=>{const a=positions.get(edge.from),b=positions.get(edge.to),x=a.x+width,y=a.y+height/2,endX=b.x,endY=b.y+height/2,mid=x+(endX-x)/2,long=longEdges.indexOf(edge),path=long<0?`M ${x} ${y} H ${mid} V ${endY} H ${endX-8}`:`M ${x} ${y} H ${x+20} V ${pad+long%12*12} H ${endX-20} V ${endY} H ${endX-8}`;return {...edge,id:edge.from+'→'+edge.to,path,targetStatus:b.status}})};
}
export function pipelineSummary(view,timings,clock=Date.now()){
 const tasks=(view.run?.tasks||[]).filter(t=>t.status!=='superseded'),values=[...timings.values()],starts=values.map(t=>t.startedAt).filter(t=>t!==undefined),ends=values.map(t=>t.endedAt).filter(t=>t!==undefined),start=starts.length?Math.min(...starts):undefined;
 const knownEnd=tasks.length>0&&tasks.every(t=>timings.get(t.id)?.endedAt!==undefined);
 const end=view.run?.status==='complete'?(knownEnd&&ends.length?Math.max(...ends):undefined):view.historical?view.asOf:clock;
 const work=tasks.filter(t=>t.phase==='work');
 return {workTotal:work.length,workCompleted:work.filter(t=>t.status==='completed').length,planningOnly:work.length===0,total:tasks.length,completed:tasks.filter(t=>t.status==='completed').length,running:tasks.filter(t=>t.status==='running').length,elapsedMs:start===undefined||end===undefined?undefined:Math.max(0,end-start)};
}
