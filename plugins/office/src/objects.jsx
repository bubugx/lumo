import React,{useMemo,useEffect} from 'react';
import {extend} from '@react-three/fiber';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {CanvasTexture,SRGBColorSpace} from 'three';
extend({RoundedBoxGeometry});
const ink='#514b45',cream='#fff5e4',wood='#ddbc97';
export function Box({size=[1,1,1],color=cream,radius=.08,...props}){return <mesh castShadow receiveShadow {...props}><roundedBoxGeometry args={[...size,3,Math.min(radius,...size.map(v=>v/2))]}/><meshStandardMaterial color={color} roughness={.85}/></mesh>}
export function Ball({size=[1,1,1],color,...props}){return <mesh castShadow {...props} scale={size}><sphereGeometry args={[1,20,14]}/><meshStandardMaterial color={color} roughness={.85}/></mesh>}
export function Cylinder({radius=.15,height=.3,color,...props}){return <mesh castShadow receiveShadow {...props}><cylinderGeometry args={[radius,radius*.85,height,20]}/><meshStandardMaterial color={color} roughness={.85}/></mesh>}
export function Sign({text,position,small=false,color=ink,bg='#fffbf2'}){
 const texture=useMemo(()=>{const c=document.createElement('canvas');c.width=512;c.height=small?96:128;const x=c.getContext('2d');x.fillStyle=bg;x.beginPath();x.roundRect(0,0,c.width,c.height,32);x.fill();x.fillStyle=color;x.textAlign='center';x.textBaseline='middle';x.font=`600 ${small?30:32}px -apple-system, sans-serif`;x.fillText(text.length>19?text.slice(0,18)+'…':text,256,c.height/2,470);const t=new CanvasTexture(c);t.colorSpace=SRGBColorSpace;return t;},[text,small,color,bg]);
 useEffect(()=>()=>texture.dispose(),[texture]);
 return <sprite position={position} scale={[small?1.9:2.35,small?.36:.58,1]}><spriteMaterial map={texture} transparent depthTest={false} toneMapped={false}/></sprite>;
}
export function Plant({position,scale=1}){return <group position={position} scale={scale}><Cylinder radius={.27} height={.43} position={[0,.22,0]} color='#dbb191'/><Cylinder radius={.22} height={.04} position={[0,.44,0]} color='#75634b'/><Cylinder radius={.035} height={.7} position={[0,.75,0]} color='#7f9a70'/>{[0,1,2,3,4].map((i)=><Ball key={i} size={[.19,.35,.11]} color={i%2?'#a1b99a':'#7f9e7b'} position={[Math.sin(i*2)*.22,.8+i*.11,Math.cos(i*2)*.2]} rotation={[.2,i*2,.6]}/>)}</group>}
export function Desk({position,color,working}){return <group position={position}>
 <Box position={[0,.8,0]} size={[2.15,.17,1.05]} color={wood} radius={.1}/>
 {[-.85,.85].flatMap(x=>[-.34,.34].map(z=><Box key={x+':'+z} position={[x,.37,z]} size={[.11,.75,.11]} color='#c3a486'/>))}
 <Box position={[0,1.22,-.25]} size={[.8,.56,.1]} color='#f9f2e8' radius={.07}/><Box position={[0,1.23,-.18]} size={[.68,.43,.025]} color={working?'#8aada6':'#adb4b2'} radius={.04}/>
 {[0,1,2].map(i=><Box key={i} position={[-.11,1.32-i*.08,-.16]} size={[.31-i*.06,.025,.01]} color={working?'#e0ece1':'#c8d2ce'}/>)}
 <Box position={[0,.96,-.25]} size={[.08,.2,.08]} color='#ebe2d6'/><Box position={[0,.9,-.22]} size={[.34,.045,.21]} color='#f5ece0'/>
 <Box position={[0,.91,.2]} size={[.6,.045,.24]} color='#f9f0df'/><Cylinder position={[.77,.98,.12]} radius={.1} height={.2} color={color}/>
 <mesh position={[.88,.99,.12]} rotation={[0,Math.PI/2,0]}><torusGeometry args={[.07,.025,8,18]}/><meshStandardMaterial color={color}/></mesh>
 <Box position={[-.77,.92,.03]} size={[.26,.06,.34]} color='#a9bba5'/>

 <Box position={[0,.4,.88]} size={[.62,.13,.55]} color={color}/><Box position={[0,.8,1.1]} size={[.65,.65,.14]} color={color} radius={.14}/><Cylinder radius={.06} height={.37} position={[0,.17,.88]} color='#b7a79a'/>
 </group>}
