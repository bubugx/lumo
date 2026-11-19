import React,{useEffect,useMemo,useRef,useState,useId} from 'react';
import {Button} from '@lumo/ui';
import {Check,Clock3,LoaderCircle,GitBranch,LocateFixed,ArrowRight,AlertCircle,Expand} from 'lucide-react';
import {labels} from './model.mjs';
import {taskGraph,timingFor,pipelineSummary,durationLabel,timeLabel} from './pipeline.mjs';
export function Pipeline({view,onSelect}){
 const [clock,setClock]=useState(Date.now),[scale,setScale]=useState(1),scroll=useRef(null),marker=useId().replace(/:/g,''),live=!view.historical&&view.run?.status==='active';
 useEffect(()=>{if(!live)return;const timer=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(timer)},[live]);
 const graph=useMemo(()=>taskGraph(view),[view]),timings=useMemo(()=>timingFor(view,clock),[view,clock]),summary=pipelineSummary(view,timings,clock),roles=new Map(view.roles.map(r=>[r.id,r]));
 const locate=()=>{const node=scroll.current?.querySelector('[data-status="running"]');if(node)scroll.current.scrollTo({left:node.offsetLeft*scale-24,top:node.offsetTop*scale-24,behavior:'auto'})};
 const fit=()=>{if(scroll.current){setScale(Math.min(1,(scroll.current.clientWidth-2)/graph.width));scroll.current.scrollTo({left:0,top:0,behavior:'auto'})}};
 return <section className="pipeline-view" aria-label="协作工作流水线">
  <div className="pipeline-toolbar"><div className="pipeline-metrics"><span><strong>{summary.completed}/{summary.total}</strong> 任务完成</span><span><strong>{summary.running}</strong> 正在执行</span><span>流程历时 <strong>{durationLabel(summary.elapsedMs)}</strong></span></div><div className="pipeline-controls"><Button onClick={fit}><Expand size={14}/>适应宽度</Button>{scale<1&&<Button onClick={()=>setScale(1)}>100%</Button>}<Button onClick={locate} disabled={!summary.running}><LocateFixed size={14}/>定位执行中</Button></div></div>
  <div className="pipeline-legend"><span><i className="edge-key"/>任务依赖</span><span><i className="edge-key handoff"/>派工 / 结果交接</span><span title="实际并发受角色、文件范围和执行名额约束"><GitBranch size={13}/>同列为独立分支</span>{view.historical&&<span>回放至 {timeLabel(view.asOf)}</span>}</div>
  {graph.cyclic&&<p className="pipeline-warning">部分旧任务存在循环关系，已保留任务详情；连线暂不可用。</p>}
  {graph.missing>0&&<p className="pipeline-warning">当前记录省略了 {graph.missing} 项依赖或交接关系，图中仅连接已记录的任务。</p>}
  <div className="pipeline-scroll" ref={scroll} tabIndex={0} aria-label="任务依赖图，可横向与纵向滚动">
   <div className="pipeline-size" style={{width:graph.width*scale,height:graph.height*scale}}><div className="pipeline-canvas" style={{width:graph.width,height:graph.height,transform:`scale(${scale})`,transformOrigin:'top left'}}>
    <svg className="pipeline-edges" width={graph.width} height={graph.height} aria-label="任务之间的依赖和交接连线" role="img"><defs>{['dependency','handoff'].map(kind=><marker key={kind} id={marker+kind} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M 0 0 L 8 4 L 0 8 z"/></marker>)}</defs>{graph.edges.map(edge=><path key={edge.id} data-from={edge.from} data-to={edge.to} className={'pipeline-edge '+edge.kind+' '+edge.targetStatus} d={edge.path} markerEnd={`url(#${marker+edge.kind})`}><title>{graph.nodes.find(n=>n.id===edge.from)?.title} → {graph.nodes.find(n=>n.id===edge.to)?.title} · {edge.kind==='dependency'?'任务依赖':'派工 / 结果交接'}</title></path>)}</svg>
    {graph.nodes.map((task,index)=>{const time=timings.get(task.id),role=roles.get(task.roleId),StatusIcon=task.status==='completed'?Check:task.status==='running'?LoaderCircle:task.status==='error'?AlertCircle:Clock3;return <Button key={task.id} data-task-node={task.id} data-status={task.status} className={'pipeline-node '+task.status} style={{left:task.x,top:task.y,width:task.width,height:task.height,'--role-color':role?.color||'#8ba588'}} onClick={()=>onSelect(task.roleId)} aria-label={`${task.title}，${role?.name||task.roleId}，${labels[task.status]||task.status}`}>
     <span className="node-top"><span className="node-phase">{String(index+1).padStart(2,'0')} · {labels[task.phase]||'执行'}</span><span className="node-status"><StatusIcon size={12}/>{labels[task.status]||task.status}</span></span>
     <strong className="node-title">{task.title}</strong><span className="node-role"><i/>{role?.name||task.roleId}{task.roleId===view.run?.coordinatorId?' · 总调度':''}<ArrowRight size={12}/></span>
     <span className="node-times"><span><span>开始</span><time>{time.startedAt===undefined?'尚未开始':timeLabel(time.startedAt)}</time></span><span><span>结束</span><time>{time.endedAt!==undefined?timeLabel(time.endedAt):task.status==='running'?'执行中':'—'}</time></span><span className="node-duration"><span>{time.startedAt===undefined?'已等待':'执行耗时'}</span><strong>{durationLabel(time.startedAt===undefined?time.waitMs:time.elapsedMs)}</strong></span></span>
     {task.waitingReason&&<span className="node-wait" title={task.waitingReason}>{task.waitingReason}</span>}
    </Button>})}
   </div></div>
  </div>
  {!graph.nodes.length&&<p className="pipeline-empty">任务开始后，实际派工、并行分支、交接和执行时间会显示在这里。</p>}
 </section>;
}
