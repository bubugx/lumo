import { parseMcpDocument } from "./mcp-config";
import type { Hub } from "./hub-types";
import type { Message, Role, Session } from "./types";

export const WORKFLOW_PLUGIN = "lumo.workflow-studio";
export const WORKFLOW_CHANGED = "lumo:workflows-changed";
export const WORKFLOW_MENTION = "workflow:";
const COLLECTION = "workflows";
const idPattern = /^[a-z0-9_-]{1,100}$/i;

type WorkflowPort = "next" | "pass" | "fail" | `choice:${string}`;
type AskMode = "text" | "confirm" | "choice" | "multiple";
type WorkflowChoice = { id: string; label: string; next?: string };

function nodePorts(node: WorkflowNode): WorkflowPort[] {
  if (node.askMode === "choice")
    return node.choices!.map<WorkflowPort>((option) => `choice:${option.id}`);
  return node.kind === "review" || node.askMode === "confirm" ? ["pass", "fail"] : ["next"];
}

function destinations(node: WorkflowNode, port: WorkflowPort) {
  if (port !== "next" && port !== "pass" && port !== "fail")
    return [node.choices!.find((option) => `choice:${option.id}` === port)!.next!];
  return node.routes?.[port] ?? [node[port]];
}

export interface WorkflowNode {
  id: string;
  name: string;
  kind: "task" | "role" | "workflow" | "tool" | "review" | "custom" | "ask";
  askMode?: AskMode;
  choices?: WorkflowChoice[];
  prompt: string;
  roleId: string;
  agentId: string;
  model?: { agentId: string; id: string };
  skillIds: string[];
  mcpIds: string[];
  knowledgeIds: string[];
  childId?: string;
  tool?: { resourceId: string; server: string; name: string };
  outputKey?: string;
  shareKey?: string;
  routes?: Partial<Record<WorkflowPort, string[]>>;
  next: string;
  pass: string;
  fail: string;
  x: number;
  y: number;
}

export type WorkflowQuestion = {
  id: string;
  workflowName: string;
  nodeName: string;
  prompt: string;
  mode: AskMode;
  choices?: Pick<WorkflowChoice, "id" | "label">[];
};
export type WorkflowAnswer = { text: string; approved?: boolean; choiceIds?: string[] };

export function selectedWorkflowChoices(
  mode: AskMode | undefined,
  choices: WorkflowQuestion["choices"],
  ids: unknown,
) {
  if (mode !== "choice" && mode !== "multiple") return [];
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 4 ||
    (mode === "choice" && ids.length !== 1) ||
    new Set(ids).size !== ids.length
  )
    throw Error("请选择有效的工作流选项");
  const selected = choices?.filter((option) => ids.includes(option.id)) || [];
  if (selected.length !== ids.length) throw Error("请选择有效的工作流选项");
  return selected;
}

export interface Workflow {
  version: 1 | 2 | 3 | 4;
  id: string;
  name: string;
  description: string;
  start: string;
  maxSteps: number;
  knowledgeIds: string[];
  nodes: WorkflowNode[];
}

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("工作流数据格式无效");
  return value as Record<string, unknown>;
}

function string(value: unknown, field: string, max: number, required = false) {
  if (typeof value !== "string" || value.length > max || (required && !value.trim()))
    throw Error(`${field}需填写有效文本（最多 ${max} 字符）`);
  return value.trim();
}

function reference(value: unknown, field: string, required = false) {
  const id = string(value, field, 100, required);
  if (id && !idPattern.test(id)) throw Error(`${field}无效`);
  return id;
}

function resourceIds(value: unknown, field: string) {
  if (!Array.isArray(value) || value.length > 50) throw Error(`${field}最多绑定 50 项资源`);
  return [...new Set(value.map((id) => string(id, field, 250, true)))];
}

function number(value: unknown, min: number, max: number, field: string) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw Error(`${field}必须介于 ${min} 和 ${max} 之间`);
  return value;
}

export function parseWorkflow(value: unknown): Workflow {
  const data = fields(value);
  if (data.version !== 1 && data.version !== 2 && data.version !== 3 && data.version !== 4)
    throw Error("当前客户端无法读取此版本的工作流");
  if (!Array.isArray(data.nodes) || data.nodes.length < 1 || data.nodes.length > 40)
    throw Error("工作流需要 1 至 40 个节点");
  const nodes: WorkflowNode[] = data.nodes.map((input, index) => {
    const node = fields(input);
    const name = string(node.name, `第 ${index + 1} 个节点的名称`, 80, true);
    const field = `节点「${name}」的`;
    const kind = node.kind as WorkflowNode["kind"];
    if (!["task", "role", "workflow", "tool", "review", "custom", "ask"].includes(kind))
      throw Error(`${field}类型无效`);
    const mode = node.askMode as AskMode;
    const askMode =
      kind === "ask" && (["text", "confirm", "choice", "multiple"] as const).includes(mode)
        ? mode
        : undefined;
    if (kind === "ask" && !askMode) throw Error(field + "询问方式无效");
    const decisions = kind === "review" || askMode === "confirm";
    let choices: WorkflowChoice[] | undefined;
    if (askMode === "choice" || askMode === "multiple") {
      if (!Array.isArray(node.choices) || node.choices.length < 2 || node.choices.length > 4)
        throw Error(field + "选项数量必须为 2 至 4 个");
      choices = node.choices.map((value) => {
        const option = fields(value);
        return {
          id: reference(option.id, field + "选项标识", true),
          label: string(option.label, field + "选项名称", 40, true),
          ...(askMode === "choice" ? { next: reference(option.next, field + "选项路线") } : {}),
        };
      });
      if (
        new Set(choices.map((option) => option.id)).size !== choices.length ||
        new Set(choices.map((option) => option.label)).size !== choices.length
      )
        throw Error(field + "选项标识和名称不能重复");
    }
    const roleId = string(node.roleId, field + "角色", 250, kind === "role");
    const agentId = string(node.agentId, field + " Agent", 250);
    const selection =
      kind !== "workflow" && kind !== "ask" && node.model !== undefined
        ? fields(node.model)
        : undefined;
    const model = selection && {
      agentId: string(selection.agentId, field + "模型所属 Agent", 250, true),
      id: string(selection.id, field + "执行模型", 250, true),
    };
    if (model && (agentId ? model.agentId !== agentId : !roleId))
      throw Error(`${field}执行模型需要绑定到所选 Agent 或角色`);
    const childId =
      kind === "workflow" ? reference(node.childId, field + "子工作流", true) : undefined;
    if (childId && childId === data.id) throw Error(`${field}子工作流不能引用自身`);
    const toolFields = kind === "tool" ? fields(node.tool) : undefined;
    const tool = toolFields && {
      resourceId: string(toolFields.resourceId, field + " MCP 配置", 250, true),
      server: string(toolFields.server, field + " MCP 服务", 120, true),
      name: string(toolFields.name, field + "工具名称", 160, true),
    };
    const routes: WorkflowNode["routes"] = {};
    if (node.routes !== undefined) {
      const raw = fields(node.routes);
      const ports = decisions
        ? (["pass", "fail"] as const)
        : askMode === "choice"
          ? []
          : (["next"] as const);
      for (const port of ports) {
        if (raw[port] === undefined) continue;
        const values = raw[port];
        if (!Array.isArray(values) || values.length < 2 || values.length > 40)
          throw Error(field + "并发连线数量无效");
        const ids = values.map((id) => reference(id, field + "并发连线", true));
        if (new Set(ids).size !== ids.length) throw Error(field + "并发连线重复");
        routes[port] = ids;
      }
    }
    return {
      id: reference(node.id, field + "标识", true),
      name,
      kind,
      ...(askMode ? { askMode } : {}),
      ...(choices ? { choices } : {}),
      prompt: string(
        node.prompt,
        field + (kind === "review" ? "审核标准" : kind === "ask" ? "提问内容" : "任务指令"),
        8000,
        kind !== "workflow",
      ),
      roleId,
      agentId,
      model,
      skillIds: resourceIds(node.skillIds, field + " Skills"),
      mcpIds: resourceIds(node.mcpIds, field + " MCP"),
      knowledgeIds: resourceIds(node.knowledgeIds, field + "知识库"),
      childId,
      tool,
      outputKey: reference(node.outputKey ?? "", field + "输出变量"),
      shareKey: reference(node.shareKey ?? "", field + "共享变量"),
      ...(Object.keys(routes).length ? { routes } : {}),
      next:
        decisions || askMode === "choice"
          ? ""
          : (routes.next?.[0] ?? reference(node.next, field + "下一步")),
      pass: decisions ? (routes.pass?.[0] ?? reference(node.pass, field + "通过分支")) : "",
      fail: decisions ? (routes.fail?.[0] ?? reference(node.fail, field + "未通过分支")) : "",
      x: number(node.x, -16000, 16000, field + "横坐标"),
      y: number(node.y, -16000, 16000, field + "纵坐标"),
    };
  });
  const start = reference(data.start, "入口节点", true);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) throw Error("工作流包含重复的节点标识");
  if (!byId.has(start)) throw Error("请选择有效的入口节点");
  const outputKeys = nodes.flatMap((node) => (node.outputKey ? [node.outputKey] : []));
  if (new Set(outputKeys).size !== outputKeys.length)
    throw Error("同一工作流的节点输出变量名不能重复");
  const targets = (node: WorkflowNode) =>
    nodePorts(node).flatMap((port) => destinations(node, port));
  for (const node of nodes)
    if (targets(node).some((id) => id && !byId.has(id)))
      throw Error(`节点「${node.name}」连到了不存在的节点`);

  const visited = new Set<string>();
  const pending = [start];
  let canFinish = false;
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = byId.get(id)!;
    if (nodePorts(node).some((port) => port !== "fail" && destinations(node, port).includes("")))
      canFinish = true;
    pending.push(...targets(node).filter(Boolean));
  }
  const unreachable = nodes.find((node) => !visited.has(node.id));
  if (unreachable) throw Error(`入口无法到达「${unreachable.name}」，请检查连线`);
  if (!canFinish) throw Error("至少需要一条从入口到达「完成工作流」的路线");
  if (nodes.some((node) => node.routes)) {
    const checking = new Set<string>();
    const checked = new Set<string>();
    function checkCycles(id: string) {
      if (checking.has(id)) throw Error("包含并发出口的工作流不能形成循环，请拆分返工流程");
      if (checked.has(id)) return;
      checking.add(id);
      for (const target of targets(byId.get(id)!).filter(Boolean)) checkCycles(target);
      checking.delete(id);
      checked.add(id);
    }
    checkCycles(start);
  }
  return {
    version: nodes.some((node) => node.choices)
      ? 4
      : nodes.some((node) => node.routes)
        ? 3
        : data.version,
    id: reference(data.id, "工作流标识", true),
    name: string(data.name, "工作流名称", 80, true),
    description: string(data.description, "工作流说明", 300),
    start,
    maxSteps: number(data.maxSteps, 1, 100, "运行步数上限"),
    knowledgeIds: resourceIds(data.knowledgeIds, "工作流知识库"),
    nodes,
  };
}

export function workflowEnabled(state: Pick<Hub, "plugins">) {
  return state.plugins.some(
    (plugin) =>
      plugin.id === WORKFLOW_PLUGIN &&
      plugin.enabled &&
      plugin.manifest.permissions.includes("storage"),
  );
}

export function workflowResources(state: Hub, session?: Pick<Session, "workspaceId">) {
  const path = state.workspaces.find(
    (workspace) => workspace.id === (session ? session.workspaceId : state.activeWorkspace),
  )?.path;
  return state.resources.filter(
    (resource) =>
      (path && resource.path.startsWith(path + "/")) ||
      (state.libraryRoot && resource.path.startsWith(state.libraryRoot + "/")),
  );
}

type Call = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
function database<T>(call: Call, action: string, args: Record<string, unknown>) {
  return call<T>("plugin_database", {
    pluginId: WORKFLOW_PLUGIN,
    action,
    args: { collection: COLLECTION, ...args },
  });
}

export async function listWorkflows(call: Call): Promise<Workflow[]> {
  const result: Workflow[] = [];
  for (let offset = 0; ;) {
    const page = await database<{ items: { key: string; value?: unknown }[]; total: number }>(
      call,
      "list",
      {
        includeValues: true,
        offset,
        limit: 20,
      },
    );
    for (const item of page.items) {
      try {
        const workflow = parseWorkflow(item.value);
        if (workflow.id === item.key) result.push(workflow);
      } catch {
        // A corrupt or newer definition should not hide the rest of the library.
      }
    }
    offset += page.items.length;
    if (!page.items.length || offset >= page.total) break;
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

export async function readWorkflow(call: Call, id: string) {
  const value = await database<unknown>(call, "get", { key: reference(id, "工作流标识", true) });
  if (!value) throw Error("工作流已删除，请重新选择");
  const workflow = parseWorkflow(value);
  if (workflow.id !== id) throw Error("工作流标识与记录不一致");
  return workflow;
}

export async function saveWorkflow(call: Call, value: unknown) {
  const workflow = parseWorkflow(value);
  await workflowLibrary(workflow, (id) => readWorkflow(call, id));
  await database(call, "set", { key: workflow.id, value: workflow });
  return workflow;
}

export async function deleteWorkflow(call: Call, id: unknown) {
  const key = reference(id, "工作流标识", true);
  const parent = (await listWorkflows(call)).find((workflow) =>
    workflow.nodes.some((node) => node.childId === key),
  );
  if (parent) throw Error(`请先移除「${parent.name}」中对此子工作流的引用`);
  return database(call, "delete", { key });
}

export interface WorkflowBinding {
  agentId: string;
  providerInstanceId?: string;
  role?: Role;
  resourceIds: string[];
}

export function workflowAgent(
  override: string,
  role?: Role,
  session?: Pick<Session, "agentId" | "providerInstanceId">,
) {
  const inherited = role ?? session;
  const agentId = override || inherited?.agentId || "";
  return {
    agentId,
    providerInstanceId: agentId === inherited?.agentId ? inherited.providerInstanceId : undefined,
  };
}

export function bindWorkflow(
  workflow: Workflow,
  state: Hub,
  session: Pick<Session, "workspaceId" | "agentId" | "providerInstanceId">,
  inherited: string[] = [],
  allowUnavailableInheritedAgent = false,
) {
  const resources = workflowResources(state, session);
  return new Map(
    workflow.nodes.map((node) => {
      const fail = (reason: string): never => {
        throw Error(`节点「${node.name}」${reason}`);
      };
      const role = state.roles.find((item) => item.id === node.roleId);
      if (node.roleId && !role) fail("绑定的角色已移除");
      const agent = workflowAgent(node.agentId, role, session);
      const { agentId } = agent;
      if (node.model && node.model.agentId !== agentId)
        fail("配置的模型不属于当前执行 Agent，请重新选择模型");
      if (
        node.kind !== "workflow" &&
        node.kind !== "ask" &&
        (!allowUnavailableInheritedAgent || node.agentId || node.roleId) &&
        (!state.agents.some((agent) => agent.id === agentId) ||
          !state.detections.some((detection) => detection.id === agentId && detection.installed))
      )
        fail("绑定的 Agent 不可用，请检查 Agent 配置");
      const bindings = [
        ["skill", node.skillIds],
        ["mcp", [...node.mcpIds, ...(node.tool ? [node.tool.resourceId] : [])]],
        ["knowledge", [...workflow.knowledgeIds, ...node.knowledgeIds]],
      ] as const;
      for (const [kind, ids] of bindings)
        if (
          ids.some(
            (id) => !resources.some((resource) => resource.id === id && resource.kind === kind),
          )
        )
          fail(
            `有 ${{ skill: "Skill", mcp: "MCP", knowledge: "知识库" }[kind]} 绑定不在当前项目或全局资源库中`,
          );
      if (node.tool) {
        const config = resources.find((item) => item.id === node.tool!.resourceId)!;
        try {
          if (!Object.hasOwn(parseMcpDocument(config.content).mcpServers, node.tool.server))
            throw Error();
        } catch {
          fail("指定的 MCP 服务不在所选配置中");
        }
      }
      return [
        node.id,
        {
          ...agent,
          role,
          resourceIds: [...new Set([...inherited, ...bindings.flatMap(([, ids]) => ids)])],
        } satisfies WorkflowBinding,
      ] as const;
    }),
  );
}

export interface WorkflowVisit {
  node: WorkflowNode;
  number: number;
  attempt: number;
  previous?: { name: string; output: string };
  priorOutput?: string;
  review?: string;
  prompt?: string;
  shared?: string;
  path?: string;
}

export function workflowToolOutput(tool: NonNullable<WorkflowNode["tool"]>, messages: Message[]) {
  const qualified = `mcp__${tool.server}__${tool.name}`;
  const blocks = messages.flatMap((message) => message.blocks);
  for (const block of blocks.reverse()) {
    if (block.type !== "tool") continue;
    try {
      const data = JSON.parse(block.text);
      const codex =
        data.type === "mcpToolCall" && data.server === tool.server && data.tool === tool.name;
      const named = [data.name, data.title, data.rawInput?.name].includes(qualified);
      if ((!codex && !named) || String(data.status).toLowerCase() !== "completed") continue;
      const result = data.result ?? data.output ?? data.rawOutput ?? data.content;
      if (result == null || result.isError || result.is_error) continue;
      return typeof result === "string" ? result : JSON.stringify(result);
    } catch {
      /* Tool display can contain provider-specific text. */
    }
  }
  throw Error(`未收到 MCP 工具「${tool.name}」的成功回执`);
}

export async function workflowLibrary(root: Workflow, read: (id: string) => Promise<Workflow>) {
  const definitions = new Map([[root.id, root]]);
  let visits = 0;
  async function load(workflow: Workflow, ancestors: string[]) {
    if (ancestors.includes(workflow.id)) throw Error(`子工作流「${workflow.name}」形成循环引用`);
    if (ancestors.length >= 8) throw Error("子工作流最多嵌套 8 层");
    if (++visits > 400) throw Error("子工作流引用过多");
    for (const node of workflow.nodes) {
      if (!node.childId) continue;
      const child = definitions.get(node.childId) || (await read(node.childId));
      definitions.set(child.id, child);
      await load(child, [...ancestors, workflow.id]);
    }
  }
  await load(root, []);
  return definitions;
}

type Output = NonNullable<WorkflowVisit["previous"]>;
type Decision = (
  node: WorkflowNode,
  passed: boolean,
  next?: WorkflowNode,
  path?: string,
  choice?: string,
) => void;

export async function runWorkflowGraph(
  root: Workflow,
  definitions: Map<string, Workflow>,
  input: string,
  execute: (
    visit: WorkflowVisit,
    workflow: Workflow,
    input: string,
    inheritedFrom: { workflow: Workflow; node: WorkflowNode }[],
  ) => Promise<string>,
  decision: Decision,
  stopped: () => boolean,
  childStarted?: (node: WorkflowNode, child: Workflow) => void,
  ask?: (visit: WorkflowVisit) => Promise<WorkflowAnswer | null>,
  branchFailed?: () => void,
) {
  let steps = 0;
  const shared = new Map<string, string>();
  async function drive(
    workflow: Workflow,
    input: string,
    path: string,
    inheritedFrom: { workflow: Workflow; node: WorkflowNode }[],
  ): Promise<string | null> {
    const nodes = new Map(workflow.nodes.map((node) => [node.id, node]));
    const attempts = new Map<string, number>();
    const outputs = new Map<string, string>();
    const named = new Map<string, string>();
    let localSteps = 0;
    async function runNode(node: WorkflowNode, previous?: Output, review?: string) {
      if (stopped()) return null;
      const number = ++localSteps;
      if (number > workflow.maxSteps)
        throw Error(`工作流「${workflow.name}」已达到 ${workflow.maxSteps} 步运行上限`);
      if (++steps > root.maxSteps) throw Error(`已达到 ${root.maxSteps} 步运行上限`);
      const attempt = (attempts.get(node.id) || 0) + 1;
      attempts.set(node.id, attempt);
      const prompt = node.prompt
        .replace(
          /\{\{\s*(input|previous|outputs\.[a-zA-Z0-9_-]+|context\.[a-zA-Z0-9_-]+)\s*\}\}/g,
          (_, token: string) => {
            if (token === "input") return input.slice(-16000);
            if (token === "previous") return previous?.output || "（暂无上一步输出）";
            const [scope, key] = token.split(".");
            return (scope === "outputs" ? named : shared).get(key) ?? `（${token} 尚无值）`;
          },
        )
        .slice(0, 100000);
      const visit = {
        node,
        number,
        attempt,
        previous,
        review,
        priorOutput: outputs.get(node.id),
        prompt,
        path,
        shared: Array.from(shared, ([key, value]) => `${key}: ${value.slice(-4000)}`)
          .reverse()
          .join("\n\n")
          .slice(0, 24000),
      };
      let output: string | null;
      let approved: boolean | undefined;
      let choiceIds: string[] | undefined;
      if (node.kind === "ask") {
        if (!ask) throw Error("当前执行环境无法询问用户");
        const answer = await ask(visit);
        output = answer?.text ?? null;
        approved = answer?.approved;
        choiceIds = answer?.choiceIds;
      } else if (node.childId) {
        const child = definitions.get(node.childId);
        if (!child) throw Error(`节点「${node.name}」引用的子工作流无法读取`);
        childStarted?.(node, child);
        const childInput = prompt.trim() || previous?.output || input;
        output = await drive(child, childInput, path ? `${path} / ${child.name}` : child.name, [
          ...inheritedFrom,
          { workflow, node },
        ]);
      } else output = await execute(visit, workflow, input, inheritedFrom);
      if (stopped() || output === null) return null;
      let value = output.slice(-16000);
      let port: WorkflowPort = "next";
      const choices = selectedWorkflowChoices(node.askMode, node.choices, choiceIds);
      if (node.askMode === "choice") {
        const [choice] = choices;
        port = `choice:${choice.id}`;
        decision(node, true, nodes.get(destinations(node, port)[0]), path, choice.label);
      }
      if (node.kind === "review" || node.askMode === "confirm") {
        let passed: boolean;
        if (node.kind === "review") {
          const match = output.trimEnd().match(/(?:^|\n)WORKFLOW_DECISION:[ \t]*(PASS|FAIL)$/);
          if (!match) throw Error(`审核「${node.name}」未返回有效结论，工作流已停止`);
          passed = match[1] === "PASS";
          value = output.slice(0, match.index).trim().slice(-8000);
        } else {
          if (typeof approved !== "boolean") throw Error("缺少用户的确认结果");
          passed = approved;
        }
        port = passed ? "pass" : "fail";
        const next = destinations(node, port);
        for (const id of next) decision(node, passed, nodes.get(id), path);
        if (!passed && next.includes(""))
          throw Error(
            node.kind === "review"
              ? `审核「${node.name}」未通过`
              : `用户拒绝了「${node.name}」，工作流已停止`,
          );
      }
      outputs.set(node.id, value);
      if (node.outputKey) named.set(node.outputKey, value);
      if (node.shareKey) shared.set(node.shareKey, value);
      return { value, targets: destinations(node, port).filter(Boolean) };
    }

    if (!workflow.nodes.some((node) => node.routes)) {
      let previous: Output | undefined;
      let finalOutput = "";
      let review: string | undefined;
      let current = workflow.start;
      while (current) {
        const node = nodes.get(current)!;
        const result = await runNode(node, previous, review);
        if (!result) return null;
        if (node.kind === "review") review = result.value;
        else {
          previous = { name: node.name, output: result.value };
          review = undefined;
        }
        if (result.value) finalOutput = result.value;
        current = result.targets[0];
      }
      return finalOutput;
    }

    // A conditional route that wasn't selected settles without an output.
    // Every selected predecessor must finish before a join can run.
    type VisitResult = NonNullable<Awaited<ReturnType<typeof runNode>>>;
    const parents = new Map<string, WorkflowNode[]>();
    for (const node of workflow.nodes) {
      for (const id of new Set(
        nodePorts(node)
          .flatMap((port) => destinations(node, port))
          .filter(Boolean),
      )) {
        const incoming = parents.get(id) ?? [];
        incoming.push(node);
        parents.set(id, incoming);
      }
    }
    const jobs = new Map<string, Promise<VisitResult | null>>();
    let failure: { error: unknown } | undefined;
    const schedule = (node: WorkflowNode): Promise<VisitResult | null> => {
      const existing = jobs.get(node.id);
      if (existing) return existing;
      const job = Promise.resolve()
        .then(async () => {
          const incoming = parents.get(node.id) ?? [];
          const results = await Promise.all(incoming.map(schedule));
          const inputs = incoming.flatMap((parent, index) => {
            const result = results[index];
            return result?.targets.includes(node.id) ? [{ parent, value: result.value }] : [];
          });
          if (failure || stopped() || (node.id !== workflow.start && !inputs.length)) return null;
          const previous =
            inputs.length === 1
              ? { name: inputs[0].parent.name, output: inputs[0].value }
              : inputs.length > 1
                ? {
                    name: "并发分支",
                    output: inputs
                      .map((input) => {
                        const allowance =
                          Math.floor(16_000 / inputs.length) - input.parent.name.length - 5;
                        return `【${input.parent.name}】\n${input.value.slice(-allowance)}`;
                      })
                      .join("\n\n"),
                  }
                : undefined;
          const review = inputs
            .filter((input) => input.parent.kind === "review")
            .map((input) => input.value)
            .join("\n\n");
          return runNode(node, previous, review || undefined);
        })
        .catch((error) => {
          if (!failure) {
            failure = { error };
            branchFailed?.();
          }
          return null;
        });
      jobs.set(node.id, job);
      return job;
    };
    const results = await Promise.all(workflow.nodes.map(schedule));
    if (failure) throw failure.error;
    if (stopped()) return null;
    return results
      .filter((result) => result && !result.targets.length)
      .map((result) => result!.value)
      .filter(Boolean)
      .join("\n\n")
      .slice(-16000);
  }
  const output = await drive(root, input, "", []);
  return output === null ? null : { steps, output, shared };
}

export async function executeWorkflow(
  workflow: Workflow,
  execute: (visit: WorkflowVisit) => Promise<string>,
  decision: Decision,
  stopped: () => boolean,
) {
  return (
    (
      await runWorkflowGraph(
        workflow,
        new Map(),
        "",
        execute,
        (node, passed, next) => decision(node, passed, next),
        stopped,
      )
    )?.steps ?? null
  );
}
