import { uiText as t } from "@lumo/ui/locale";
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
    choices.push({ value, label: t("已不可用 · ", "Unavailable · ") + value });
  return (
    <div className="field">
      <span>{label}</span>
      <Select label={label} value={value} options={choices} onValueChange={onChange} />
    </div>
  );
}

function QuestionOptions({ node, workflow, onChange }: any) {
  const hints: Record<string, any> = {
    text: t(
      "收到非空回答后沿「已回答」继续。",
      "Continue along the Answered route after receiving a response.",
    ),
    confirm: t(
      "确认和拒绝各有一条路线。拒绝也可以停止流程。",
      "Confirmation and rejection have separate routes. Rejection can also stop the workflow.",
    ),
    choice: t(
      "每个选项可接到不同节点，也可以完成工作流。",
      "Each choice can lead to a different node or finish the workflow.",
    ),
    multiple: t(
      "用户可以勾选多项，所选内容会一起传给下一步。",
      "The next step receives all selected choices.",
    ),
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
      <Options
        label={t("询问方式", "Response type")}
        value={node.askMode}
        options={askModes}
        onChange={changeMode}
      />
      <p className="help">{hints[node.askMode]}</p>
      {node.choices?.map((option, index) => (
        <div className="question-option-editor" key={option.id}>
          <Field label={t("选项 {0}", "Choice {0}", index + 1)}>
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
              label={t("选项 {0} 的路线", "Route for choice {0}", index + 1)}
              value={option.next ?? ":disconnected"}
              options={[
                { id: ":disconnected", name: t("待连接", "Disconnected"), disabled: true },
                { id: "", name: t("完成工作流", "Finish workflow") },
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
              {t("移除选项 {0}", "Remove choice {0}", index + 1)}
            </Button>
          )}
        </div>
      ))}
      {node.choices && node.choices.length < 4 && (
        <Button type="button" onClick={() => onChange({ choices: [...node.choices, add()] })}>
          {t("添加选项", "Add choice")}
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
    { value: "", label: t("使用默认设置", "Use default") },
    ...models.map((model) => ({
      value: "model:" + model.id,
      label: model.name,
      description: model.id === model.name ? undefined : model.id,
    })),
  ];
  if (needsSelection || missing)
    options.push({ value, label: t("已保存 · ", "Saved · ") + selected, disabled: true });
  const hint = !catalog.modelSelection
    ? t("请更新客户端以配置执行模型。", "Update Lumo to configure the execution model.")
    : !agent
      ? t("指定执行 Agent 或绑定角色后即可选择模型。", "Assign an agent or role to select a model.")
      : !agent.installed
        ? t("当前 Agent 不可用。", "The current agent is unavailable.")
        : loading
          ? t("正在读取模型列表…", "Loading models…")
          : current?.failed
            ? t("暂时无法读取模型列表。", "Could not load models.")
            : needsSelection
              ? t(
                  "当前执行 Agent 已变更，请重新选择模型。",
                  "The execution agent changed. Choose a model.",
                )
              : !models.length
                ? t("当前 Agent 未提供可选模型。", "This agent provides no model choices.")
                : missing
                  ? t("模型列表中没有已保存的模型。", "The saved model is missing from the list.")
                  : "";
  return (
    <div className="field">
      <span>{t("执行模型", "Execution model")}</span>
      <Select
        label={t("执行模型", "Execution model")}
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
          {t("刷新模型列表", "Refresh models")}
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
      <h3>{t("调用工具", "Tool calls")}</h3>
      <Button type="button" disabled={busy || !tool.resourceId || !tool.server} onClick={load}>
        {busy
          ? t("正在读取工具…", "Loading tools…")
          : result
            ? t("刷新工具目录", "Refresh tools")
            : t("读取工具目录", "Load tools")}
      </Button>
      {error && (
        <MessageFeedback>
          {error}
          {t(
            " 可重试读取，或在高级设置中输入工具名。",
            " Try again or enter a tool name in advanced settings.",
          )}
        </MessageFeedback>
      )}
      {result && (
        <>
          <Select
            label={t("调用的 MCP 工具", "MCP tool")}
            value={tool.name}
            placeholder={t("选择工具", "Select a tool")}
            options={tools.map((item) => ({
              value: item.name,
              label: item.name,
              description: item.description,
            }))}
            onValueChange={(name) => onChange({ tool: { ...tool, name } })}
          />
          {selected?.description && <p className="help">{selected.description}</p>}
          {!tools.length && <p className="help">{t("没有可用的工具", "No tools available")}</p>}
        </>
      )}
      <details className="workflow-tool-manual">
        <summary>
          {t("手动输入工具名称", "Enter a tool name")}
          {tool.name && !selected ? " · " + tool.name : ""}
        </summary>
        <Field label={t("工具名称", "Tool name")}>
          <Input
            value={tool.name}
            placeholder={t("例如 knowledge_search", "e.g. knowledge_search")}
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
          <h2>{node.name || t("未命名节点", "Untitled node")}</h2>
          <p>{t("{0}节点", "{0} node", label)}</p>
        </div>
      </header>
      <div
        className="inspector-tabs"
        role="group"
        aria-label={t("节点配置分区", "Node settings tabs")}
      >
        <Button type="button" aria-pressed={tab === "settings"} onClick={() => setTab("settings")}>
          {t("配置", "Settings")}
        </Button>
        <Button type="button" aria-pressed={tab === "output"} onClick={() => setTab("output")}>
          {t("输出", "Output")}
        </Button>
      </div>
      <div className="inspector-scroll">
        {tab === "settings" ? (
          <div className="inspector-fields">
            <Field label={t("节点名称", "Node name")}>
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
                label={t("子工作流", "Sub-workflow")}
                value={node.childId}
                empty={t("请选择子工作流", "Select a sub-workflow")}
                options={library.filter((item) => item.id !== workflow.id)}
                onChange={(childId) => onChange({ childId })}
              />
            ) : (
              <details
                className="inspector-section execution-settings"
                open={unavailableAgent || undefined}
              >
                <summary>
                  {t("执行设置", "Execution settings")}{" "}
                  <span>
                    {executionAgent?.name || t("继承对话 Agent", "Inherit chat agent")}
                    {node.model?.id ? " · " + node.model.id : t(" · 默认模型", " · Default model")}
                  </span>
                  <ChevronDown size={14} aria-hidden="true" />
                </summary>
                <Options
                  label={t("角色", "Role")}
                  value={node.roleId}
                  empty={
                    node.kind === "role"
                      ? t("请选择角色", "Select a role")
                      : t("使用通用助手", "Use the general assistant")
                  }
                  options={catalog.roles}
                  onChange={changeRole}
                />
                {unavailableAgent ? (
                  <div className="field">
                    <span>{t("执行 Agent", "Execution agent")}</span>
                    <Select
                      label={t("执行 Agent", "Execution agent")}
                      value={node.agentId}
                      placeholder={t("请选择新的执行 Agent", "Choose another execution agent")}
                      options={[
                        {
                          value: "",
                          label: t("继承角色或对话 Agent", "Inherit role or chat agent"),
                        },
                        ...detected.map((agent) => ({ value: agent.id, label: agent.name })),
                      ]}
                      onValueChange={changeAgent}
                    />
                    <p className="help unavailable-agent">
                      {t(
                        "此节点原来绑定的 Agent 当前不可用。请选择已检测到的 Agent，或切换为继承。",
                        "The agent assigned to this node is unavailable. Select a detected agent or inherit one.",
                      )}
                    </p>
                  </div>
                ) : (
                  <Options
                    label={t("执行 Agent", "Execution agent")}
                    value={node.agentId}
                    empty={t("继承角色或对话 Agent", "Inherit role or chat agent")}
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
                  label={t("MCP 配置", "MCP configuration")}
                  value={tool.resourceId}
                  empty={t("请选择 MCP 配置", "Select MCP configuration")}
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
                  label={t("MCP 服务", "MCP server")}
                  value={tool.server}
                  empty={t("请选择 MCP 服务", "Select an MCP server")}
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
            <section className="node-routes" aria-label={t("后续路线", "Outgoing routes")}>
              <h3>
                <GitBranch size={15} aria-hidden="true" />
                {t("后续路线", "Outgoing routes")}
              </h3>
              {nodePorts(node).flatMap((port) =>
                portTargets(node, port).map((id) => {
                  const key = JSON.stringify([port, id]);
                  const target = workflow.nodes.find((item) => item.id === id);
                  const destination =
                    target?.name ??
                    (id === ""
                      ? port === "fail"
                        ? t("停止工作流", "Stop workflow")
                        : t("完成工作流", "Finish workflow")
                      : t("待连接", "Disconnected"));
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
                  ? t(
                      "用户的回答会传给下一步。执行确认还会包含用户的选择。",
                      "The next step receives the user's answer, including their choice for confirmation.",
                    )
                  : t(
                      "节点结果会自动传给下一个执行节点。",
                      "This node passes its result to the next node automatically.",
                    )}
                {t("设置变量名后，可在其他节点用 ", "Name a variable, then type ")}
                <kbd>@</kbd>
                {t(" 引用。", " in another node to reference it.")}
              </p>
            </div>
            <Field label={t("节点输出变量", "Output variable")}>
              <Input
                value={node.outputKey || ""}
                placeholder={t("例如 draft", "e.g. draft")}
                maxLength={100}
                onChange={(event) => onChange({ outputKey: event.target.value })}
              />
            </Field>
            <Field label={t("写入共享上下文", "Write to shared context")}>
              <Input
                value={node.shareKey || ""}
                placeholder={t("例如 findings", "e.g. findings")}
                maxLength={100}
                onChange={(event) => onChange({ shareKey: event.target.value })}
              />
            </Field>
            <p className="help">
              {t(
                "变量名可用英文、数字、下划线和连字符。共享变量在本次运行的所有后续节点及子工作流中可用。同名变量会被最新输出更新。",
                "Use English letters, numbers, underscores, and hyphens in variable names. Shared variables are available to subsequent nodes and sub-workflows in this run. The latest output replaces any value with the same name.",
              )}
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
        <h2>{t("流程设置", "Workflow settings")}</h2>
      </header>
      <div className="inspector-scroll inspector-fields">
        <Field label={t("工作流说明", "Workflow description")}>
          <Input
            value={workflow.description}
            placeholder={t("显示在 @ 选择列表中", "Shown in the @ suggestion list")}
            maxLength={300}
            onChange={(event) => onChange({ description: event.target.value })}
          />
        </Field>
        <Options
          label={t("入口节点", "Start node")}
          value={workflow.start}
          options={workflow.nodes}
          onChange={(start) => onChange({ start })}
        />
        <div className="field">
          <label htmlFor={limitId}>{t("运行步数上限", "Maximum run steps")}</label>
          <InputNumber
            id={limitId}
            aria-describedby={limitId + "-help"}
            min={1}
            max={100}
            value={workflow.maxSteps}
            onValueChange={(maxSteps) => onChange({ maxSteps })}
          />
          <p id={limitId + "-help"} className="help">
            {t(
              "范围 1–100，含返工和子工作流的步骤。",
              "Choose 1–100 steps, including rework and sub-workflows.",
            )}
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
