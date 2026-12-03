import { useId, useState } from "react";
import { Button, Input, InputNumber } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { Braces } from "lucide-react";
import { nodeType } from "./model";
import { PromptEditor } from "./prompt-editor";
import { WorkflowKnowledge } from "./knowledge";

function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

function Options({ label, value = "", options, empty, onChange }) {
  const choices = options.map(({ id, name, disabled }) => ({ value: id, label: name, disabled }));
  if (empty) choices.unshift({ value: "", label: empty });
  if (value && !choices.some(item => item.value === value)) choices.push({ value, label: "已不可用 · " + value });
  return <div className="field"><span>{label}</span><Select label={label} value={value} options={choices} onValueChange={onChange}/></div>;
}

export function Inspector({ node, workflow, catalog, library, onChange }) {
  const [tab, setTab] = useState("settings");
  const { icon: Icon, label } = nodeType(node.kind);
  const detected = catalog.agents.filter(agent => agent.installed);
  const unavailableAgent = node.agentId && !detected.some(agent => agent.id === node.agentId);
  const tool = node.tool || { resourceId: "", server: "", name: "" };
  const mcp = catalog.resources.filter(item => item.kind === "mcp" && item.servers?.length);
  const servers = mcp.find(resource => resource.id === tool.resourceId)?.servers || [];
  return <>
    <header className="inspector-header"><span className={`node-icon ${node.kind}`}><Icon size={17}/></span><div><h2>{node.name || "未命名节点"}</h2><p>{label}节点</p></div></header>
    <div className="inspector-tabs" role="group" aria-label="节点配置分区">
      <Button type="button" aria-pressed={tab === "settings"} onClick={() => setTab("settings")}>配置</Button>
      <Button type="button" aria-pressed={tab === "output"} onClick={() => setTab("output")}>输出</Button>
    </div>
    <div className="inspector-scroll">
      {tab === "settings" ? <div className="inspector-fields">
        <Field label="节点名称"><Input value={node.name} maxLength={80} onChange={event => onChange({ name: event.target.value })}/></Field>
        {node.kind === "workflow" ? <Options label="子工作流" value={node.childId} empty="请选择子工作流"
          options={library.filter(item => item.id !== workflow.id)} onChange={childId => onChange({ childId })}/>
          : <>
            <Options label="角色" value={node.roleId} empty={node.kind === "role" ? "请选择角色" : "使用通用助手"} options={catalog.roles} onChange={roleId => onChange({ roleId })}/>
            {unavailableAgent ? <div className="field">
              <span>执行 Agent</span>
              <Select label="执行 Agent" value={node.agentId} placeholder="请选择新的执行 Agent"
                options={[{ value: "", label: "继承角色或对话 Agent" }, ...detected.map(agent => ({ value: agent.id, label: agent.name }))]}
                onValueChange={agentId => onChange({ agentId })}/>
              <p className="help unavailable-agent">此节点原来绑定的 Agent 当前不可用。请选择已检测到的 Agent，或切换为继承。</p>
            </div> : <Options label="执行 Agent" value={node.agentId} empty="继承角色或对话 Agent"
              options={detected} onChange={agentId => onChange({ agentId })}/>}
          </>}
        {node.kind === "tool" && <>
          <Options label="MCP 配置" value={tool.resourceId} empty="请选择 MCP 配置" options={mcp}
            onChange={resourceId => {
              const available = mcp.find(resource => resource.id === resourceId)?.servers;
              onChange({ tool: { resourceId, server: available?.length === 1 ? available[0] : "", name: "" } });
            }}/>
          <Options label="MCP 服务" value={tool.server} empty="请选择 MCP 服务" options={servers.map(server => ({ id: server, name: server }))}
            onChange={server => onChange({ tool: { ...tool, server } })}/>
          <Field label="工具名称"><Input value={tool.name} placeholder="例如 knowledge_search" maxLength={160} onChange={event => onChange({ tool: { ...tool, name: event.target.value } })}/></Field>
        </>}
        <PromptEditor node={node} workflow={workflow} library={library} resources={catalog.resources} onChange={onChange}/>
      </div> : <div className="inspector-fields">
        <div className="output-info"><Braces size={17}/><p>节点结果会自动传给下一个执行节点。设置变量名后，可在其他节点用 <kbd>@</kbd> 引用。</p></div>
        <Field label="节点输出变量"><Input value={node.outputKey || ""} placeholder="例如 draft" maxLength={100} onChange={event => onChange({ outputKey: event.target.value })}/></Field>
        <Field label="写入共享上下文"><Input value={node.shareKey || ""} placeholder="例如 findings" maxLength={100} onChange={event => onChange({ shareKey: event.target.value })}/></Field>
        <p className="help">变量名可用英文、数字、下划线和连字符。共享变量在本次运行的所有后续节点及子工作流中可用。同名变量会被最新输出更新。</p>
      </div>}
    </div>
  </>;
}

export function Settings({ workflow, catalog, onChange, onKnowledgeImport }) {
  const limitId = useId();
  return <>
    <header className="inspector-header"><h2>流程设置</h2></header>
    <div className="inspector-scroll inspector-fields">
      <Field label="工作流说明"><Input value={workflow.description} placeholder="显示在 @ 选择列表中" maxLength={300} onChange={event => onChange({ description: event.target.value })}/></Field>
      <Options label="入口节点" value={workflow.start} options={workflow.nodes} onChange={start => onChange({ start })}/>
      <div className="field">
        <label htmlFor={limitId}>运行步数上限</label>
        <InputNumber id={limitId} aria-describedby={limitId + "-help"} min={1} max={100}
          value={workflow.maxSteps} onValueChange={maxSteps => onChange({ maxSteps })}/>
        <p id={limitId + "-help"} className="help">范围 1–100，含返工和子工作流的步骤。</p>
      </div>
      <WorkflowKnowledge resources={catalog.resources} selected={workflow.knowledgeIds} onImport={onKnowledgeImport}
        onChange={knowledgeIds => onChange({ knowledgeIds })}/>
    </div>
  </>;
}
