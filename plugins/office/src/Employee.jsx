import React,{useEffect,useMemo,useRef,useState} from 'react';
import {useFrame} from '@react-three/fiber';
import {gsap} from 'gsap';
import {Box,Ball,Cylinder,Sign} from './objects';
import {colors,roleState} from './model.mjs';
import {workstation,characterStyle,routeLength,sampleRoute} from './layout.mjs';
import {employeeActivity,pathBetween} from './behavior.mjs';
import {EmployeeJourney} from './journey.mjs';
const ink='#514b45';
function Glasses(){return <group position={[0,1.23,.36]}>{[-.17,.17].map(x=><mesh key={x} position={[x,0,0]}><torusGeometry args={[.12,.018,6,20]}/><meshStandardMaterial color={ink}/></mesh>)}<Box size={[.1,.025,.02]} color={ink}/></group>}
export function Employee({role,index,view,selected,onSelect,animate,snap,speed=1,onBusy,onActivity}){
 const info=roleState(view,role.id),style=useMemo(()=>characterStyle(role.id,index),[role.id,index]),home=workstation(index,view.roles.length),color=colors[index%colors.length];
 const root=useRef(),body=useRef(),head=useRef(),leftArm=useRef(),rightArm=useRef(),leftLeg=useRef(),rightLeg=useRef(),time=useRef(0),gesture=useRef({wave:0}),journey=useRef(null),lastBusy=useRef(false),wasAnimating=useRef(animate),renderedEvent=useRef(view.event?.id);
 if(!journey.current)journey.current=new EmployeeJourney(view,index);
 const [display,setDisplay]=useState(()=>journey.current.state(false));
 const activity=display.action,moving=display.walking;
 useEffect(()=>{journey.current.observe(view);if(snap&&renderedEvent.current!==view.event?.id)journey.current.tick(0,{snap:true});renderedEvent.current=view.event?.id;if(!wasAnimating.current&&view.historical&&animate&&!journey.current.active&&!journey.current.queue.length)journey.current.enqueue(view,view.event);wasAnimating.current=animate;if(animate&&journey.current.queue.length){lastBusy.current=true;onBusy(role.id,true)}},[view,animate]);
 useEffect(()=>()=>onBusy(role.id,false),[]);
 useEffect(()=>onActivity(role.id,{zone:display.action.zone,label:display.action.label,walking:display.walking}),[display.action,display.walking,onActivity]);
 useEffect(()=>{const ctx=gsap.context(()=>{if(animate&&(activity.pose==='talk'||activity.pose==='present'||activity.pose==='lead'||selected)){gsap.timeline({repeat:-1,repeatDelay:1.6}).to(gesture.current,{wave:1,duration:.4,ease:'sine.inOut'}).to(gesture.current,{wave:-.3,duration:.25,repeat:3,yoyo:true}).to(gesture.current,{wave:0,duration:.4})}});return()=>ctx.revert()},[animate,activity.pose,selected]);
 useFrame((_,delta)=>{
  if(!root.current)return;const dt=Math.min(delta,.15)*speed;if(animate)time.current+=dt;
  const state=journey.current.tick(dt,{animate}),action=state.action,walking=state.walking;
  if(state.busy!==lastBusy.current){lastBusy.current=state.busy;onBusy(role.id,state.busy)}
  if(display.action!==action||display.walking!==walking)setDisplay(state);
  root.current.position.set(state.point[0],0,state.point[1]);
  const target=state.angle;
  root.current.rotation.y+=Math.atan2(Math.sin(target-root.current.rotation.y),Math.cos(target-root.current.rotation.y))*(animate?Math.min(1,delta*9):1);
  const t=time.current,stride=animate?Math.sin(t*11+index):0,typing=!walking&&action.pose==='type',talking=!walking&&['talk','present','lead'].includes(action.pose);
  const seated=!walking&&(action.zone==='desk'||action.zone==='sofa');
  leftLeg.current.rotation.x=walking?stride*.65:seated?-1.15:0;rightLeg.current.rotation.x=walking?-stride*.65:seated?-1.15:0;
  leftArm.current.rotation.x=walking?-stride*.5:typing?-1.3+stride*.08:action.pose==='read'?-.7:0;
  rightArm.current.rotation.x=walking?stride*.5:typing?-1.3-stride*.08:action.pose==='read'?-.95:talking?-.6:0;
  rightArm.current.rotation.z=talking?gesture.current.wave*.9:selected?gesture.current.wave*.5:0;
  body.current.position.y=(seated?(action.zone==='sofa'?.29:.13):0)+(animate?(walking?Math.abs(stride)*.065:Math.sin(t*2)*.018):0);
  head.current.rotation.y=animate&&!walking?Math.sin(t*.9+index)*.14:0;
 });
 const v=style.variant,fur=style.fur;
 return <group ref={root} position={[journey.current.point[0],0,journey.current.point[1]]} name={'employee-'+role.id}>
 <group scale={style.height} onClick={e=>{if(e.delta>5)return;e.stopPropagation();onSelect(role.id)}} onPointerOver={e=>{e.stopPropagation();document.body.style.cursor='pointer'}} onPointerOut={()=>document.body.style.cursor=''}>
 <mesh rotation-x={-Math.PI/2} position={[0,.055,0]}><ringGeometry args={[.39,selected?.49:.42,40]}/><meshBasicMaterial color={selected?'#b58750':color} transparent opacity={selected?1:.55}/></mesh>
 <group ref={body}>
 {[[-.17,leftLeg],[.17,rightLeg]].map(([x,ref],i)=><group key={i} ref={ref} position={[x,.38,0]}><Box position={[0,-.11,0]} size={[.19,.28,.22]} color={v===2?'#84938e':'#a48a70'} radius={.07}/><Ball position={[0,-.28,.06]} size={[.15,.1,.22]} color='#786c5e'/></group>)}
 <Box position={[0,.67,0]} size={[v===4?.75:.65,.65,.44]} color={color} radius={.21}/>
 <Box position={[0,.7,.232]} size={[.025,.44,.014]} color='#fff6df'/><Ball size={[.025,.025,.015]} position={[.08,.75,.24]} color='#fff6df'/>
 <group ref={head} position={[0,0,0]}><Ball position={[0,1.24,0]} size={[v===4?.5:.45,.4,.36]} color={fur}/>
 {[-1,1].map(side=>v===1||v===5?<group key={side}><Ball position={[side*.28,1.64,-.03]} size={[.105,v===1?.32:.23,.1]} color={fur} rotation-z={side*-.17}/><Ball position={[side*.28,1.66,.055]} size={[.047,.17,.025]} color='#e6b9ac'/></group>:<Ball key={side} position={[side*.34,1.53,-.03]} size={[v===3?.17:.14,.16,.13]} color={fur}/>)}
 <Ball position={[-.16,1.27,.332]} size={[.034,.047,.024]} color={ink}/><Ball position={[.16,1.27,.332]} size={[.034,.047,.024]} color={ink}/><Ball position={[0,1.15,.364]} size={[.045,.03,.024]} color='#a77d67'/>
 {[-.27,.27].map(x=><Ball key={x} position={[x,1.16,.3]} size={[.068,.035,.022]} color='#e7b6a2'/>)}
 {(v===0||v===4)&&<Glasses/>}
 {v===1&&<group><mesh position={[0,1.32,0]} rotation-z={Math.PI/2}><torusGeometry args={[.43,.045,8,24,Math.PI]}/><meshStandardMaterial color='#766d66'/></mesh>{[-.44,.44].map(x=><Ball key={x} position={[x,1.27,0]} size={[.09,.15,.15]} color='#8d9c99'/>)}</group>}
 {v===2&&<group><Ball position={[0,1.58,0]} size={[.43,.14,.34]} color='#c1a0b8' rotation-z={-.16}/><Ball position={[.13,1.72,0]} size={[.06,.06,.06]} color='#aa7e9f'/></group>}
 {v===3&&<group><Box position={[0,1.49,-.04]} size={[.8,.21,.57]} color='#b0bf9f' radius={.1}/><Box position={[0,1.44,.34]} size={[.63,.07,.35]} color='#b0bf9f'/></group>}
 {v===5&&<Ball position={[.25,1.48,.22]} size={[.14,.09,.05]} color='#d39b84' rotation-z={-.3}/>}
 </group>
 {[[-.4,leftArm],[.4,rightArm]].map(([x,ref],i)=><group key={i} ref={ref} position={[x,.85,0]}><Ball position={[0,-.12,0]} size={[.12,.2,.13]} color={color}/><Ball position={[0,-.3,.01]} size={[.11,.1,.11]} color={fur}/></group>)}
 {v===0&&<group position={[0,.9,.25]}><Box size={[.38,.07,.07]} color='#c18d76'/><Box position={[.12,-.13,0]} size={[.1,.3,.06]} color='#c18d76' rotation-z={-.15}/></group>}
 {v===2&&<Box size={[.35,.36,.025]} position={[0,.61,.25]} color='#f5e8d2' radius={.05}/>}
 {v===3&&<Box size={[.18,.21,.025]} position={[-.15,.65,.24]} color='#fff0d5' radius={.03}/>}
 {v===4&&<Box size={[.41,.45,.15]} position={[0,.73,-.27]} color='#c2956f' radius={.1}/>}
 {activity.pose==='read'&&<group position={[0,.66,.48]} rotation-x={-.4}><Box size={[.4,.3,.04]} color='#c69b79'/><Box position={[0,.01,.03]} size={[.35,.26,.025]} color='#fff3d8'/></group>}
 {activity.pose==='present'&&<Box size={[.42,.32,.06]} position={[.15,.8,.4]} color='#f6dfac'/>}
 </group></group>
 <Sign text={role.name+' · '+(moving?({desk:'返回工位',meeting:'前往会议区',board:'前往白板区',lounge:'前往休息区',coffee:'前往茶水区',sofa:'前往统筹沙发',reception:'前往统领者处'}[activity.zone]):activity.label)} small position={[0,2.15,0]}/>
 {!moving&&activity.pose==='present'&&<Sign text={activity.label} position={[0,2.65,0]} bg='#fff0cc'/>}
 </group>
}
