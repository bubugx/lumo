import { useEffect, useId, useRef, useState } from "react";
import { Button, Input, InputNumber, MessageFeedback } from "@lumo/ui";
import { Select } from "@lumo/ui/select";
import { invoke } from "@lumo/plugin-sdk";
import { ArrowRight, Braces, ChevronDown, GitBranch } from "lucide-react";
import { askModes, nodeType, portLabel } from "./model";
import { connectPort, nodePorts, portTargets } from "./graph";
import { PromptEditor } from "./prompt-editor";
import { WorkflowKnowledge } from "./knowledge";

function Field({ label, children }: any) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Options({ label, value = "", options, empty, onChange }: any) {
  const choices = options.map(({ id, name, disabled }) => ({
    value: id,
    label: name,
    disabled,
  }));
  if (empty) choices.unshift({ value: "", label: empty });
  if (value && !choices.some((item) => item.value === value))
    choices.push({ value, label: "已不可用 · " + value });
  return (
    <div className="field">
      <span>{label}</span>
      <Select label={label} value={value} options={choices} onValueChange={onChange} />
    </div>
  );
}

function QuestionOptions({ node, workflow, onChange }: any) {
  const hints: Record<string, any> = {
    text: "收到非空回答后沿「已回答」继续。",
    confirm: "确认和拒绝各有一条路线。拒绝也可以停止流程。",
    choice: "每个选项可接到不同节点，也可以完成工作流。",
    multiple: "用户可以勾选多项，所选内容会一起传给下一步。",
  };
  const add = () => ({
    id: crypto.randomUUID(),
    label: "",
    ...(node.askMode === "choice" ? { next: "" } : {}),
  });
  function changeMode(askMode) {
    const firstPort = nodePorts(node)[0];
    const targets = portTargets(node, firstPort);
    const first = targets[0];
    const choices =
      askMode === "choice" || askMode === "multiple"
        ? (node.choices || [add(), add()]).map(({ id, label }, index) => ({
            id,
            label,
            ...(askMode === "choice" ? { next: index === 0 ? first : "" } : {}),
          }))
        : undefined;
    const port = askMode === "confirm" ? "pass" : "next";
    onChange({
      askMode,
      choices,
      next: port === "next" && askMode !== "choice" ? first : "",
      pass: port === "pass" ? first : "",
      fail: "",
      routes: askMode !== "choice" && targets.length > 1 ? { [port]: targets } : undefined,
    });
  }
  return (
    <>
      <Options label="询问方式" value={node.askMode} options={askModes} onChange={changeMode} />
      <p className="help">{hints[node.askMode]}</p>
      {node.choices?.map((option, index) => (
        <div className="question-option-editor" key={option.id}>
          <Field label={`选项 ${index + 1}`}>
            <Input
              value={option.label}
              maxLength={40}
              onChange={(event) =>
                onChange({
                  choices: node.choices.map((item) =>
                    item.id === option.id ? { ...item, label: event.target.value } : item,
                  ),
                })
              }
            />
          </Field>
          {node.askMode === "choice" && (
            <Options
              label={`选项 ${index + 1} 的路线`}
              value={option.next ?? ":disconnected"}
              options={[
                { id: ":disconnected", name: "待连接", disabled: true },
                { id: "", name: "完成工作流" },
                ...workflow.nodes.map(({ id, name }) => ({ id, name })),
              ]}
              onChange={(target) =>
                onChange({ choices: connectPort(node, "choice:" + option.id, target).choices })
              }
            />
          )}
          {node.choices.length > 2 && (
            <Button
              type="button"
              onClick={() =>
                onChange({ choices: node.choices.filter((item) => item.id !== option.id) })
              }
            >
              移除选项 {index + 1}
            </Button>
          )}
        </div>
      ))}
      {node.choices && node.choices.length < 4 && (
        <Button type="button" onClick={() => onChange({ choices: [...node.choices, add()] })}>
          添加选项
        </Button>
      )}
    </>
  );
}

function ModelOptions({ node, agent, catalog, onChange }: any) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<any>(null);
  const { roleId, agentId } = node;
  const available = catalog.modelSelection && agent?.installed;
  useEffect(() => {
    if (!available) return;
    let active = true;
    invoke<any>("workflow.models", { roleId, agentId, refresh: request > 0 }).then(
      (models) => {
        if (active) setResult({ catalog, request, models });
      },
      () => {
        if (active) setResult({ catalog, request, models: [], failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [available, catalog, roleId, agentId, request]);

  if (!catalog.modelSelection && !node.model) return null;
  const selected = node.model?.id;
  const current = result?.catalog === catalog && result.request === request ? result : null;
  const loading = available && !current;
  const models = current?.models || [];
  const needsSelection = selected && node.model.agentId !== agent?.id;
  const missing = selected && !models.some((model) => model.id === selected);
  const value = selected ? (needsSelection ? "saved:" : "model:") + selected : "";
  const options: any[] = [
    { value: "", label: "使用默认设置" },
    ...models.map((model) => ({
      value: "model:" + model.id,
      label: model.name,
      description: model.id === model.name ? undefined : model.id,
    })),
  ];
  if (needsSelection || missing)
    options.push({ value, label: "已保存 · " + selected, disabled: true });
  const hint = !catalog.modelSelection
    ? "请更新客户端以配置执行模型。"
    : !agent
      ? "指定执行 Agent 或绑定角色后即可选择模型。"
      : !agent.installed
        ? "当前 Agent 不可用。"
        : loading
          ? "正在读取模型列表…"
          : current?.failed
            ? "暂时无法读取模型列表。"
            : needsSelection
              ? "当前执行 Agent 已变更，请重新选择模型。"
              : !models.length
                ? "当前 Agent 未提供可选模型。"
                : missing
                  ? "模型列表中没有已保存的模型。"
                  : "";
  return (
    <div className="field">
      <span>执行模型</span>
      <Select
        label="执行模型"
        value={value}
        options={options}
        disabled={!available && !selected}
        onValueChange={(choice) =>
          onChange({ model: choice ? { agentId: agent.id, id: choice.slice(6) } : undefined })
        }
      />
      {hint && (
        <p className="help" role="status">
          {hint}
        </p>
      )}
      {available && !loading && (
        <Button type="button" onClick={() => setRequest((value) => value + 1)}>
          刷新模型列表
        </Button>
      )}
    </div>
  );
}

function ToolCatalog({ tool, onChange }: any) {
  const [result, setResult] = useState<any>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function load() {
    setBusy(true);
    setError("");
    try {
      const tools = await invoke<any>("workflow.tools", {
        resourceId: tool.resourceId,
        server: tool.server,
      });
      if (alive.current) setResult(tools);
    } catch (error) {
      if (alive.current) setError(error.message || String(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const tools = result || [];
  const selected = result?.find((item) => item.name === tool.name);
  return (
    <section className="workflow-tool-catalog">
      <h3>调用工具</h3>
      <Button type="button" disabled={busy || !tool.resourceId || !tool.server} onClick={load}>
        {busy ? "正在读取工具…" : result ? "刷新工具目录" : "读取工具目录"}
      </Button>
      {error && (
        <MessageFeedback>
          {error} 可重试读取，或在高级设置中输入工具名。
        </MessageFeedback>
      )}
      {result && (
        <>
          <Select
            label="调用的 MCP 工具"
            value={tool.name}
            placeholder="选择工具"
            options={tools.map((item) => ({
              value: item.name,
              label: item.name,
              description: item.description,
            }))}
            onValueChange={(name) => onChange({ tool: { ...tool, name } })}
          />
          {selected?.description && <p className="help">{selected.description}</p>}
          {!tools.length && <p className="help">没有可用的工具</p>}
        </>
      )}
      <details className="workflow-tool-manual">
        <summary>手动输入工具名称{tool.name && !selected ? " · " + tool.name : ""}</summary>
        <Field label="工具名称">
          <Input
            value={tool.name}
            placeholder="例如 knowledge_search"
            maxLength={160}
            onChange={(event) => onChange({ tool: { ...tool, name: event.target.value } })}
          />
        </Field>
      </details>
    </section>
  );
}
export function Inspector({ node, workflow, catalog, library, onChange, onSelect }: any) {
  const [tab, setTab] = useState("settings");
  const { icon: Icon, label } = nodeType(node.kind);
  const detected = catalog.agents.filter((agent) => agent.installed);
  const unavailableAgent = node.agentId && !detected.some((agent) => agent.id === node.agentId);
  const roleAgent = catalog.roles.find((role) => role.id === node.roleId)?.agentId;
  const executionAgent = catalog.agents.find((agent) => agent.id === (node.agentId || roleAgent));
  const changeAgent = (agentId) => {
    if (agentId !== node.agentId) onChange({ agentId, model: undefined });
  };
  const changeRole = (roleId) => {
    if (roleId !== node.roleId) onChange({ roleId, model: undefined });
  };
  const tool = node.tool || { resourceId: "", server: "", name: "" };
  const mcp = catalog.resources.filter((item) => item.kind === "mcp" && item.servers?.length);
  const servers = mcp.find((resource) => resource.id === tool.resourceId)?.servers || [];
  return (
    <>
      <header className="inspector-header">
        <span className={`node-icon ${node.kind}`}>
          <Icon size={17} />
        </span>
        <div>
          <h2>{node.name || "未命名节点"}</h2>
          <p>{label}节点</p>
        </div>
      </header>
      <div className="inspector-tabs" role="group" aria-label="节点配置分区">
        <Button type="button" aria-pressed={tab === "settings"} onClick={() => setTab("settings")}>
          配置
        </Button>
        <Button type="button" aria-pressed={tab === "output"} onClick={() => setTab("output")}>
          输出
        </Button>
      </div>
      <div className="inspector-scroll">
        {tab === "settings" ? (
          <div className="inspector-fields">
            <Field label="节点名称">
              <Input
                value={node.name}
                maxLength={80}
                onChange={(event) => onChange({ name: event.target.value })}
              />
            </Field>
            <PromptEditor
              node={node}
              workflow={workflow}
              library={library}
              resources={node.kind === "ask" ? [] : catalog.resources}
              onChange={onChange}
            />

            {node.kind === "ask" ? (
              <QuestionOptions node={node} workflow={workflow} onChange={onChange} />
            ) : node.kind === "workflow" ? (
              <Options
                label="子工作流"
                value={node.childId}
                empty="请选择子工作流"
                options={library.filter((item) => item.id !== workflow.id)}
                onChange={(childId) => onChange({ childId })}
              />
            ) : (
              <details
                className="inspector-section execution-settings"
                open={unavailableAgent || undefined}
              >
                <summary>
                  执行设置{" "}
                  <span>
                    {executionAgent?.name || "继承对话 Agent"}
                    {node.model?.id ? " · " + node.model.id : " · 默认模型"}
                  </span>
                  <ChevronDown size={14} aria-hidden="true" />
                </summary>
                <Options
                  label="角色"
                  value={node.roleId}
                  empty={node.kind === "role" ? "请选择角色" : "使用通用助手"}
                  options={catalog.roles}
                  onChange={changeRole}
                />
                {unavailableAgent ? (
                  <div className="field">
                    <span>执行 Agent</span>
                    <Select
                      label="执行 Agent"
                      value={node.agentId}
                      placeholder="请选择新的执行 Agent"
                      options={[
                        { value: "", label: "继承角色或对话 Agent" },
                        ...detected.map((agent) => ({ value: agent.id, label: agent.name })),
                      ]}
                      onValueChange={changeAgent}
                    />
                    <p className="help unavailable-agent">
                      此节点原来绑定的 Agent 当前不可用。请选择已检测到的 Agent，或切换为继承。
                    </p>
                  </div>
                ) : (
                  <Options
                    label="执行 Agent"
                    value={node.agentId}
                    empty="继承角色或对话 Agent"
                    options={detected}
                    onChange={changeAgent}
                  />
                )}
                <ModelOptions
                  key={JSON.stringify([node.roleId, node.agentId, executionAgent?.id])}
                  node={node}
                  agent={executionAgent}
                  catalog={catalog}
                  onChange={onChange}
                />
              </details>
            )}
            {node.kind === "tool" && (
              <>
                <Options
                  label="MCP 配置"
                  value={tool.resourceId}
                  empty="请选择 MCP 配置"
                  options={mcp}
                  onChange={(resourceId) => {
                    const available = mcp.find((resource) => resource.id === resourceId)?.servers;
                    onChange({
                      tool: {
                        resourceId,
                        server: available?.length === 1 ? available[0] : "",
                        name: "",
                      },
                    });
                  }}
                />
                <Options
                  label="MCP 服务"
                  value={tool.server}
                  empty="请选择 MCP 服务"
                  options={servers.map((server) => ({ id: server, name: server }))}
                  onChange={(server) => onChange({ tool: { ...tool, server } })}
                />
                <ToolCatalog
                  key={tool.resourceId + ":" + tool.server}
                  tool={tool}
                  onChange={onChange}
                />
              </>
            )}
            <section className="node-routes" aria-label="后续路线">
              <h3>
                <GitBranch size={15} aria-hidden="true" />
                后续路线
              </h3>
              {nodePorts(node).flatMap((port) =>
                portTargets(node, port).map((id) => {
                  const key = JSON.stringify([port, id]);
                  const target = workflow.nodes.find((item) => item.id === id);
                  const destination =
                    target?.name ??
                    (id === "" ? (port === "fail" ? "停止工作流" : "完成工作流") : "待连接");
                  const row = (
                    <>
                      <span className={`route-tag ${port}`}>{portLabel(node, port)}</span>
                      <ArrowRight size={14} aria-hidden="true" />
                      <span title={destination}>{destination}</span>
                    </>
                  );
                  return target ? (
                    <Button
                      type="button"
                      key={key}
                      className="route-row"
                      onClick={() => onSelect(target.id)}
                    >
                      {row}
                    </Button>
                  ) : (
                    <div key={key} className="route-row">
                      {row}
                    </div>
                  );
                }),
              )}
            </section>
          </div>
        ) : (
          <div className="inspector-fields">
            <div className="output-info">
              <Braces size={17} />
              <p>
                {node.kind === "ask"
                  ? "用户的回答会传给下一步。执行确认还会包含用户的选择。"
                  : "节点结果会自动传给下一个执行节点。"}
                设置变量名后，可在其他节点用 <kbd>@</kbd> 引用。
              </p>
            </div>
            <Field label="节点输出变量">
              <Input
                value={node.outputKey || ""}
                placeholder="例如 draft"
                maxLength={100}
                onChange={(event) => onChange({ outputKey: event.target.value })}
              />
            </Field>
            <Field label="写入共享上下文">
              <Input
                value={node.shareKey || ""}
                placeholder="例如 findings"
                maxLength={100}
                onChange={(event) => onChange({ shareKey: event.target.value })}
              />
            </Field>
            <p className="help">
              变量名可用英文、数字、下划线和连字符。共享变量在本次运行的所有后续节点及子工作流中可用。同名变量会被最新输出更新。
            </p>
          </div>
        )}
      </div>
    </>
  );
}

export function Settings({ workflow, catalog, onChange, onKnowledgeImport }: any) {
  const limitId = useId();
  return (
    <>
      <header className="inspector-header">
        <h2>流程设置</h2>
      </header>
      <div className="inspector-scroll inspector-fields">
        <Field label="工作流说明">
          <Input
            value={workflow.description}
            placeholder="显示在 @ 选择列表中"
            maxLength={300}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        </Field>
        <Options
          label="入口节点"
          value={workflow.start}
          options={workflow.nodes}
          onChange={(start) => onChange({ start })}
        />
        <div className="field">
          <label htmlFor={limitId}>运行步数上限</label>
          <InputNumber
            id={limitId}
            aria-describedby={limitId + "-help"}
            min={1}
            max={100}
            value={workflow.maxSteps}
            onValueChange={(maxSteps) => onChange({ maxSteps })}
          />
          <p id={limitId + "-help"} className="help">
            范围 1–100，含返工和子工作流的步骤。
          </p>
        </div>
        <WorkflowKnowledge
          resources={catalog.resources}
          selected={workflow.knowledgeIds}
          onImport={onKnowledgeImport}
          onChange={(knowledgeIds) => onChange({ knowledgeIds })}
        />
      </div>
    </>
  );
}
