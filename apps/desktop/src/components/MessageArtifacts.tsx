import {useEffect,useState} from 'react';
import {call,desktop} from '../lib/bridge';
import {useHub} from '../lib/store';
import {Button} from '@lumo/ui';
import {FileText,Image,Table2,Presentation,FileArchive,ArrowUpRight} from 'lucide-react';
import type {Message} from '../lib/types';
import {messageArtifacts} from '../lib/message-artifacts';
import {openArtifact} from '../lib/file-preview';
export function MessageArtifacts({message,sessionId}:{message:Message;sessionId:string}) {
  const candidates=messageArtifacts(message);
  const [files,setFiles]=useState<typeof candidates>([]);
  const cwd=useHub(s=>{const session=s.sessions.find(t=>t.id===sessionId);return s.workspaces.find(w=>w.id===session?.workspaceId)?.path||session?.directory||'';});
  const paths=JSON.stringify(candidates.map(f=>f.path));
  useEffect(()=>{
    let active=true;setFiles([]);
    if(!desktop||!cwd||message.status==='thinking')return;
    void call<{path:string;modified?:number}[]>('list_session_artifacts',{cwd,sessionId,runId:message.runId || null,paths:JSON.parse(paths)})
      .then(entries=>{
        if(!active)return;
        // The host only discovers this run’s folder, so parallel roles cannot claim each other’s files.
        const selected=entries;
        setFiles(messageArtifacts({...message,fileChanges:selected.map(e=>({path:e.path,status:'A'})),blocks:[]}));
      }).catch(()=>{if(active)setFiles([]);});
    return()=>{active=false;};
  },[cwd,sessionId,paths,message.status,message.time,message.runId]);
  const artifacts=desktop?files:candidates;
  if(!artifacts.length||message.status==='thinking')return null;
  return <section className="message-artifacts" aria-label="交付产物">
    <div className="message-artifacts-heading">交付产物 <span>{artifacts.length}</span></div>
    {artifacts.map(file=>{const Icon=/^(PPT|PPTX|ODP)$/.test(file.extension)?Presentation:/^(XLSX?|CSV|ODS)$/.test(file.extension)?Table2:/^(PNG|JPE?G|WEBP|SVG|GIF|AVIF|FIG|SKETCH|DESIGN)$/.test(file.extension)?Image:file.extension==='ZIP'?FileArchive:FileText;
      return <Button key={file.path} className="message-artifact-card" title={file.path} onClick={()=>openArtifact(file.path,false,sessionId)}><span className="message-artifact-icon"><Icon size={22}/></span><span className="message-artifact-name">{file.name}<small>{file.extension}</small></span><ArrowUpRight size={15}/></Button>;
    })}
  </section>;
}
