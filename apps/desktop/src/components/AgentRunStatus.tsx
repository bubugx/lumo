import type {Message} from '../lib/types';
import {agentHealthLabel} from '../lib/agent-health';

/** Kept outside tool groups: a later commentary message must not hide a
 * provider outage or the effective settings of the still-running turn. */
export function AgentRunStatus({message}:{message:Message}){
  const configuration=message.agentConfiguration;
  const active=['thinking','approval'].includes(message.status||'');
  const health=active&&agentHealthLabel(message)?message.agentHealth:undefined;
  if(!configuration?.model&&!health)return null;
  return <div className="agent-run-status">
    {configuration?.model&&<small className="execution-runtime-config">{configuration.model}{configuration.reasoningEffort?` · 思考深度 ${configuration.reasoningEffort}`:''}</small>}
    {health&&<p className="execution-current" role="status">{health.detail}{health.idleMs>=1000?` · ${Math.floor(health.idleMs/1000)} 秒无新进展`:''}</p>}
  </div>;
}
