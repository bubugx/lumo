import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export function useConversationScroll(sessionId:string|undefined,revision:unknown){
 const scroll=useRef<HTMLDivElement>(null),follow=useRef(true),frame=useRef(0);
 const [atBottom,setAtBottom]=useState(true);
 const bottom=()=>{follow.current=true;setAtBottom(true);const el=scroll.current;if(el)el.scrollTop=Math.max(0,el.scrollHeight-el.clientHeight);};
 const schedule=()=>{cancelAnimationFrame(frame.current);frame.current=requestAnimationFrame(()=>{if(follow.current)bottom();});};
 useLayoutEffect(()=>{follow.current=true;bottom();return()=>cancelAnimationFrame(frame.current);},[sessionId]);
 useEffect(()=>{
  const el=scroll.current;if(!el)return;
  const sync=()=>{const near=el.scrollHeight-el.scrollTop-el.clientHeight<40;setAtBottom(near);follow.current=near;};
  const wheel=(e:WheelEvent)=>{if(e.deltaY<0){follow.current=false;cancelAnimationFrame(frame.current);setAtBottom(false);}};
  const resize=new ResizeObserver(schedule);
  const observe=()=>{resize.disconnect();for(const child of el.children)resize.observe(child);};
  const mutation=new MutationObserver(()=>{observe();if(follow.current)schedule();});
  observe();mutation.observe(el,{childList:true});
  el.addEventListener('scroll',sync,{passive:true});el.addEventListener('wheel',wheel,{passive:true});
  return()=>{resize.disconnect();mutation.disconnect();cancelAnimationFrame(frame.current);el.removeEventListener('scroll',sync);el.removeEventListener('wheel',wheel);};
 },[sessionId]);
 useEffect(()=>{if(follow.current)schedule();},[revision]);
 return {scroll,atBottom,bottom};
}
