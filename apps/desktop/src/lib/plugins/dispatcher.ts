import { useDesignFocus } from "../design-focus";
import { composerWireFiles } from "@lumo/ui/composer-files";
import type { Hub } from "../hub-types";
import type { Attachment, Resource } from "../types";
import { wholeFileReference } from "../text-references";
import { preparePluginDraft } from "../plugin-composer";
import { collaborationSnapshot } from "../plugin-collaboration";
import { navigateCollaboration } from "../collaboration-actions";
import { devices, deviceCoordinator } from "../devices";
import { authorizeRuntimeRequest, type ToolJob } from "./runtime-policy";
import { usePluginArtifact, isDesignArtifact } from "../plugin-artifact";
import {
  refreshSessionDeliveries,
  usePluginResourceFocus,
  type DeliverySnapshot,
} from "../session-deliveries";
import { openSessionDelivery } from "../delivery-navigation";
import { isTaskPreviewSession } from "../task-artifact-preview";
import {
  bindWorkflow,
  deleteWorkflow,
  listWorkflows,
  readWorkflow,
  saveWorkflow,
  workflowAgent,
  workflowLibrary,
  workflowResources,
  WORKFLOW_CHANGED,
  WORKFLOW_PLUGIN,
} from "../workflows";
import { parseMcpDocument } from "../mcp-config";
import { discoverModels } from "../agent-models";
import { instanceAgent } from "../provider-instances";
import {
  parseWorkflowSuggestion,
  releaseWorkflowCapture,
  workflowAssistantEnabled,
  workflowAuthoringContext,
  workflowAuthoringData,
  workflowAuthoringInstructions,
  workflowCapture,
} from "../workflow-authoring";
import { workflowArtifactRequest } from "../workflow-conversation";
import { recordFeatureUsage } from "../usage";

export interface PluginDispatcherDependencies {
  getState: () => Hub;
  syncState: (state: Hub) => Promise<void>;
  call: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  activeJob: () => ToolJob | null;
  completeJob: (job: ToolJob) => void;
  createChannel: () => {
    onmessage: (payload: Record<string, unknown>) => void;
  };
  postEvent: (event: string, detail: unknown) => void;
  emit: (event: string, detail?: unknown) => void;
  storage: Pick<Storage, "getItem" | "removeItem">;
}

const sameScope = (a: object, b: object) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
/** Per-sandbox application service. UI owns transport and lifetime; this service
 * owns permission checks, state synchronization and capability routing. */
export class PluginDispatcher {
  private disposed = false;

  constructor(
    private readonly pluginId: string,
    private readonly runtimeOnly: boolean,
    private readonly dependencies: PluginDispatcherDependencies,
  ) {}

  dispose(): void {
    this.disposed = true;
  }

  private assertActive(): void {
    if (this.disposed) throw Error("插件运行时已关闭，请重试");
  }

  async invoke(method: string, args: Record<string, any> = {}): Promise<unknown> {
    this.assertActive();
    return this.invokeCapability(method, args);
  }

  private async invokeCapability(method: string, args: Record<string, any> = {}): Promise<unknown> {
    const requestStartedAt = performance.now();
    this.assertActive();
    if (typeof method !== "string" || !method || method.length > 100) throw Error("插件方法无效");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw Error("插件参数必须为对象");
    let result: unknown;
    let state = this.dependencies.getState();
    if (!state.plugins.some((p) => p.id === this.pluginId && p.enabled))
      throw new Error("插件已停用");
    // Pure renderer projections need no disk I/O. Native APIs still wait
    // for their authorization snapshot, shared by concurrent startup reads.
    // These reads use persisted native authorization plus the live checks below.
    // They must not wait for a full transcript save or its streaming drain loop.
    const persistedRead = [
      "design.list",
      "design.get",
      "storage.get",
      "artifact.read",
      "artifact.reveal",
      "artifact.reference",
      "storage.list",
      "storage.stats",
      "requirements.list",
      "requirements.get",
      "requirements.bound",
      "requirements.targets",
      "requirements.groups",
      "knowledge.list",
      "knowledge.search",
      "workflow.catalog",
      "workflow.models",
      "workflow.list",
      "workflow.assistantContext",
      "workflow.cancelGeneration",
      "workflow.releaseCapture",
      "git.context",
      "git.refs",
      "git.graph",
      "git.diff",
      "git.compare",
      "git.commitDiff",
      "git.stashes",
      "git.history",
      "git.openDiff",
      "tools.search",
      "tools.load",
      "tools.read",
      "tools.call",
      "tools.graph",
    ].includes(method);
    if (
      method !== "designReference.read" &&
      method !== "context.read" &&
      method !== "collaboration.snapshot" &&
      method !== "collaboration.openResource" &&
      method !== "collaboration.action" &&
      method !== "resource.read" &&
      method !== "composer.write" &&
      method !== "agent.attachContext" &&
      !(method.startsWith("process.") && method !== "process.start") &&
      !persistedRead
    ) {
      await this.dependencies.syncState(state);
      this.assertActive();
      state = this.dependencies.getState();
    }
    const current = state.plugins.find((p) => p.id === this.pluginId);
    if (!current?.enabled) throw new Error("插件已停用");
    const permissions = current.manifest.permissions;
    if (method.startsWith("process.")) {
      if (this.runtimeOnly) throw Error("后台进程只能由插件的交互或独立运行实例调用");
      if (!permissions.includes("process.background"))
        throw Error("插件缺少 process.background 权限");
      if (current.settings?.allowBackgroundProcess !== true)
        throw Error("请先在插件权限中允许后台进程");
      const action = method.slice("process.".length);
      if (action === "write") {
        if (typeof args.text !== "string") throw Error("后台进程输入必须是字符串");
        return this.dependencies.call("plugin_background_process", {
          pluginId: this.pluginId,
          request: { action, text: args.text },
        });
      }
      if (!["start", "status", "stop"].includes(action)) throw Error("不支持的后台进程方法");
      return this.dependencies.call("plugin_background_process", {
        pluginId: this.pluginId,
        request: action === "start" ? { action, sessionId: state.activeSession || "" } : { action },
      });
    }
    if (
      ["tools.search", "tools.load", "tools.read", "tools.call", "tools.graph"].includes(method)
    ) {
      if (!permissions.includes("tools.read") && !permissions.includes("tools.call"))
        throw Error("插件缺少 tools.read 或 tools.call 权限");
      const job = this.dependencies.activeJob();
      if (this.runtimeOnly && !job) throw Error("后台工具没有来源调用上下文");
      if (
        method === "tools.call" &&
        (!permissions.includes("tools.call") || (job && job.request.readOnly))
      )
        throw Error("当前插件或只读调用链没有写入授权，请使用 tools.read");
      return this.dependencies.call("plugin_tool_gateway", {
        pluginId: this.pluginId,
        sessionId: job?.sessionId || state.activeSession,
        method: method.replace(".", "_"),
        args,
        job: job || undefined,
      });
    }
    await authorizeRuntimeRequest(
      method,
      args,
      this.runtimeOnly,
      this.dependencies.activeJob(),
      (job) =>
        this.dependencies.call("plugin_tool_runtime", {
          pluginId: this.pluginId,
          action: "authorize",
          args: job,
        }),
    );
    this.assertActive();
    if (method === "sidebar.setBadge") {
      if (!permissions.includes("sidebar.badge")) throw Error("插件缺少 sidebar.badge 权限");
      if (!Number.isInteger(args.count) || args.count < 0 || args.count > 0xffffffff)
        throw Error("徽标数量必须是有效的非负整数");
      return this.dependencies.call("plugin_sidebar_set_badge", {
        pluginId: this.pluginId,
        count: args.count,
      });
    }
    if (method === "tasks.propose") {
      if (!permissions.includes("tasks.propose")) throw new Error("插件缺少 tasks.propose 权限");
      const { stage, evidence, ...proposal } = args;
      return this.dependencies.call("task_inbox_plugin_propose", {
        pluginId: this.pluginId,
        proposal,
        stage,
        evidence,
      });
    }
    if (method === "notifications.send") {
      if (!permissions.includes(method)) throw Error("插件缺少 notifications.send 权限");
      const { title, text } = args;
      if (typeof title !== "string" || typeof text !== "string")
        throw Error("通知标题和正文必须为字符串");
      await this.dependencies.call("plugin_notification_send", {
        pluginId: this.pluginId,
        notice: { title, text },
      });
      return null;
    }
    if (method === "concierge.push") {
      if (!permissions.includes(method)) throw Error("插件缺少 concierge.push 权限");
      const { idempotencyKey, mode, title, text, sourceRef, workspaceIds, desktopNotify } = args;
      if (typeof idempotencyKey !== "string" || !idempotencyKey.trim())
        throw Error("idempotencyKey 必须为非空字符串");
      if (mode !== "notify" && mode !== "wake") throw Error("mode 必须为 notify 或 wake");
      if (typeof text !== "string" || !text.trim()) throw Error("推送正文必须为非空字符串");
      if (title !== undefined && typeof title !== "string") throw Error("标题必须为字符串");
      if (
        sourceRef !== undefined &&
        (!sourceRef ||
          typeof sourceRef !== "object" ||
          Array.isArray(sourceRef) ||
          typeof sourceRef.label !== "string" ||
          (sourceRef.url !== undefined && typeof sourceRef.url !== "string"))
      )
        throw Error("sourceRef 格式无效");
      if (
        workspaceIds !== undefined &&
        (!Array.isArray(workspaceIds) || workspaceIds.some((id) => typeof id !== "string"))
      )
        throw Error("workspaceIds 必须为字符串数组");
      if (desktopNotify !== undefined && typeof desktopNotify !== "boolean")
        throw Error("desktopNotify 必须为布尔值");
      return this.dependencies.call("plugin_concierge_push", {
        pluginId: this.pluginId,
        request: {
          idempotencyKey,
          mode,
          text,
          ...(title !== undefined ? { title } : {}),
          ...(sourceRef !== undefined
            ? {
                sourceRef: {
                  label: sourceRef.label,
                  ...(sourceRef.url !== undefined ? { url: sourceRef.url } : {}),
                },
              }
            : {}),
          ...(workspaceIds !== undefined ? { workspaceIds } : {}),
          ...(desktopNotify !== undefined ? { desktopNotify } : {}),
        },
      });
    }
    if (method === "tools.respond") {
      const job = this.dependencies.activeJob();
      if (!this.runtimeOnly || !job || args.claim !== job.claim)
        throw Error("没有匹配的待处理工具调用");
      result = await this.dependencies.call("plugin_tool_runtime", {
        pluginId: this.pluginId,
        action: "respond",
        args: { ...args, ...job },
      });
      this.dependencies.completeJob(job);
    } else if (
      method === "artifact.read" ||
      method === "artifact.reveal" ||
      method === "artifact.reference"
    ) {
      if (this.runtimeOnly) throw Error("交付文件仅供用户打开的交互面板读取");
      const request = usePluginArtifact.getState();
      if (request.pluginId !== this.pluginId || request.sessionId !== state.activeSession) {
        if (method === "artifact.reveal")
          throw Error("交付文件引用已失效，请从原会话重新打开设计稿");
        return null;
      }
      if (
        this.pluginId !== "lumo.figma" ||
        !permissions.includes("design.read") ||
        !isDesignArtifact(request.path)
      )
        throw Error("此插件没有当前交付文件的读取授权");
      const session = state.sessions.find((s) => s.id === request.sessionId);
      if (
        method === "artifact.reference" &&
        (!permissions.includes("composer.write") || !session || session.archivedAt)
      )
        throw Error("此设计稿无法添加到当前会话");
      const cwd =
        session?.directory || state.workspaces.find((w) => w.id === session?.workspaceId)?.path;
      if (!cwd) throw Error("交付文件所属会话目录不可用");
      if (method === "artifact.reveal") {
        await this.dependencies.call("reveal_workspace_file", {
          cwd,
          path: request.path,
        });
        return null;
      }
      const file = await this.dependencies.call<{ data: string }>("read_workspace_asset", {
        cwd,
        path: request.path,
      });
      this.assertActive();
      const outdated = () =>
        usePluginArtifact.getState().revision !== request.revision ||
        this.dependencies.getState().activeSession !== request.sessionId ||
        !this.dependencies
          .getState()
          .plugins.some((plugin) => plugin.id === this.pluginId && plugin.enabled);
      if (outdated()) return null;
      const name = request.path.split(/[\\/]/).pop() || request.path;
      if (method === "artifact.reference") {
        const attachment = await this.dependencies.call<Attachment>("import_attachment", {
          name,
          data: file.data,
          sessionId: request.sessionId,
        });
        this.assertActive();
        if (outdated()) return null;
        const reference = wholeFileReference(
          crypto.randomUUID(),
          request.sessionId,
          request.path,
          attachment,
        );
        this.dependencies.emit("lumo:compose", {
          text: "",
          mode: "append",
          sessionId: request.sessionId,
          attachments: [],
          textReferences: [reference],
        });
        return { ok: true };
      }
      result = {
        ...request,
        name,
        data: file.data,
      };
    } else if (method === "workspace.read") {
      if (!permissions.includes("workspace.read")) throw new Error("插件缺少 workspace.read 权限");
      const workspace = state.workspaces.find((w) => w.id === state.activeWorkspace);
      if (!workspace) throw new Error("没有工作区");
      result = await this.dependencies.call("plugin_read_file", {
        pluginId: this.pluginId,
        cwd: workspace.path,
        path: String(args.path || ""),
      });
    } else if (method === "collaboration.openResource" || method === "resource.read") {
      if (this.runtimeOnly) throw Error("成果导航仅供交互面板使用");
      if (
        method === "collaboration.openResource"
          ? !permissions.includes("session.read")
          : !["requirements.read", "design.read", "deploy.read"].some((p) =>
              permissions.includes(p),
            )
      )
        throw Error("插件缺少成果读取权限");
      const focus = usePluginResourceFocus.getState();
      const sessionId = state.activeSession || "";
      if (
        method === "resource.read" &&
        (focus.sessionId !== sessionId || focus.pluginId !== this.pluginId)
      )
        return null;
      const snapshot = await this.dependencies.call<DeliverySnapshot>("session_deliveries", {
        sessionId,
      });
      this.assertActive();
      if (this.dependencies.getState().activeSession !== sessionId)
        throw Error("会话已切换，请重新打开");
      const resource = snapshot.resources.find(
        (r) =>
          r.key === (method === "resource.read" ? focus.key : args.key) &&
          (method !== "resource.read" || r.pluginId === this.pluginId),
      );
      if (!resource) throw Error("关联内容已移除、解除关联或插件已停用，请刷新");
      if (method === "resource.read") return { ...resource, focusRevision: focus.revision };
      openSessionDelivery(resource, sessionId);
      result = { opened: true };
    } else if (method === "collaboration.action") {
      if (!permissions.includes("session.read") || this.runtimeOnly)
        throw Error("协作操作仅供当前会话的交互面板使用");
      if (
        ![
          "focus",
          "supplement",
          "reconcile",
          "source-session",
          "changes",
          "artifact",
          "manage-role",
        ].includes(args.action)
      )
        throw Error("不支持的协作操作");
      if (
        ["taskId", "attemptId", "requestId", "path"].some(
          (key) =>
            args[key] !== undefined && (typeof args[key] !== "string" || args[key].length > 4096),
        )
      )
        throw Error("协作操作参数无效");
      result = await navigateCollaboration(
        state,
        args as import("../collaboration-actions").CollaborationAction,
      );
    } else if (method === "collaboration.snapshot") {
      if (!permissions.includes("session.read")) throw Error("插件缺少 session.read 权限");
      if (this.runtimeOnly) throw Error("协作快照仅供交互面板读取");
      const session = state.sessions.find((s) => s.id === state.activeSession);
      const deliveries = session
        ? await refreshSessionDeliveries(
            session.id,
            () =>
              this.dependencies.call<DeliverySnapshot>("session_deliveries", {
                sessionId: session.id,
              }),
            3000,
          )
        : undefined;
      this.assertActive();
      const latest = this.dependencies.getState();
      if (latest.activeSession !== state.activeSession) throw Error("会话已切换，请刷新");
      result = collaborationSnapshot(
        latest.sessions.find((s) => s.id === latest.activeSession),
        latest.roles,
        deliveries?.resources,
        {
          deviceRuns: deviceCoordinator.runs,
          devices: (devices.state.devices || []).map((device) => {
            const connection = devices.snapshotFor(device.id);
            const target = session?.deviceTargets?.find((t) => t.deviceId === device.id);
            return {
              id: device.id,
              name: device.name,
              status: connection?.status || "unknown",
              enabled: !!target,
              workspaceId: target?.workspaceId,
              workspaceName: connection?.snapshot.workspaces.find(
                (w) => w.id === target?.workspaceId,
              )?.name,
              agentNames: connection?.snapshot.agents.map((a) => a.name),
            };
          }),
          workspaceName: latest.workspaces.find((w) => w.id === session?.workspaceId)?.name,
          projectPath: latest.workspaces.find((w) => w.id === session?.workspaceId)?.path,
        },
      );
    } else if (method === "designReference.read") {
      if (!permissions.includes("design.read")) throw Error("插件缺少 design.read 权限");
      const focus = useDesignFocus.getState();
      const grant = state.sessions
        .find((s) => s.id === state.activeSession)
        ?.pluginContexts?.some(
          (r) =>
            r.pluginId === this.pluginId &&
            r.scope.projectId === focus.projectId &&
            r.scope.nodeId === focus.nodeId,
        );
      result =
        !this.runtimeOnly &&
        grant &&
        focus.pluginId === this.pluginId &&
        focus.sessionId === state.activeSession
          ? focus
          : null;
    } else if (method === "context.read") {
      if (!permissions.includes("session.read")) throw Error("插件缺少 session.read 权限");
      const session = state.sessions.find((s) => s.id === state.activeSession);
      result = {
        sessionId: session?.id || "",
        sessionName: session?.name || "",
        surface: state.page === "plugin" ? "sidebar" : "tool",
      };
    } else if (method.startsWith("git.")) {
      if (this.runtimeOnly) throw Error("Git 工具由宿主执行");
      const sessionId = state.activeSession || "";
      if (method === "git.openDiff") {
        if (this.pluginId !== "lumo.git-workspace" || !permissions.includes("git.read"))
          throw Error("插件缺少 Git 差异查看权限");
        const action = String(args.action);
        if (!["diff", "compare", "commitDiff"].includes(action)) throw Error("未知的 Git 差异类型");
        const diff = await this.dependencies.call<{
          path: string;
          original: string;
          modified: string;
        }>("plugin_git", {
          pluginId: this.pluginId,
          action,
          args: { ...args, editor: true },
          sessionId,
        });
        this.assertActive();
        if ((this.dependencies.getState().activeSession || "") !== sessionId)
          throw Error("会话已切换，请重新打开");
        this.dependencies.emit("lumo:git-diff", diff);
        result = true;
      } else {
        result = await this.dependencies.call("plugin_git", {
          pluginId: this.pluginId,
          action: method.slice(4),
          args,
          sessionId,
        });
        if (method === "git.write") {
          const { operation, checkout } = args;
          if (["switch", "branchCreate", "branchDelete"].includes(operation))
            this.dependencies.emit("lumo:project-git-change", {
              sessionId,
              worktreeChanged:
                operation === "switch" || (operation === "branchCreate" && checkout === true),
            });
          else if (
            [
              "stage",
              "unstage",
              "commit",
              "merge",
              "stashSave",
              "stashApply",
              "pull",
              "discard",
            ].includes(operation)
          )
            this.dependencies.emit("lumo:files-changed", { sessionId });
        }
      }
    } else if (method.startsWith("deploy.")) {
      const action = method.slice(7);
      const permission = ["catalog", "context", "job", "history"].includes(action)
        ? "deploy.read"
        : "deploy.manage";
      if (!permissions.includes(permission)) throw Error(`插件缺少 ${permission} 权限`);
      if (this.runtimeOnly) throw Error("部署工具直接由宿主执行");
      result = await this.dependencies.call("plugin_deploy", {
        pluginId: this.pluginId,
        action,
        args,
        sessionId: state.activeSession || "",
      });
    } else if (method.startsWith("requirements.")) {
      const action = method.slice("requirements.".length);
      const permission = ["list", "get", "bound", "targets", "groups"].includes(action)
        ? "requirements.read"
        : "requirements.write";
      if (!permissions.includes(permission)) throw Error(`插件缺少 ${permission} 权限`);
      if (action === "targets" && !permissions.includes("session.read"))
        throw Error("插件缺少 session.read 权限");
      if (this.runtimeOnly) throw Error("需求工具直接由宿主持久化接口执行");
      result = await this.dependencies.call("plugin_requirements", {
        pluginId: this.pluginId,
        action,
        args,
        sessionId: state.activeSession || "",
      });
      if (!["list", "get", "bound", "targets", "groups"].includes(action))
        this.dependencies.emit("lumo:requirements-change");
    } else if (method.startsWith("workflow.")) {
      if (this.runtimeOnly || this.pluginId !== WORKFLOW_PLUGIN || !permissions.includes("storage"))
        throw Error("工作流编排仅供工作流插件面板使用");
      const call = this.dependencies.call;
      const session = state.sessions.find((item) => item.id === state.activeSession);
      if (method === "workflow.catalog") {
        const label = ({ id, name }: { id: string; name: string }) => ({ id, name });
        result = {
          modelSelection: true,
          userQuestions: true,
          authoring: workflowAssistantEnabled(state),
          agents: state.agents.map((agent) => ({
            ...label(agent),
            installed: state.detections.some((d) => d.id === agent.id && d.installed),
          })),
          roles: state.roles.map((role) => ({ ...label(role), agentId: role.agentId })),
          resources: workflowResources(state, session)
            .filter((resource) => ["skill", "mcp", "knowledge"].includes(resource.kind))
            .map((resource) => {
              let servers: string[] = [];
              if (resource.kind === "mcp") {
                try {
                  servers = Object.keys(parseMcpDocument(resource.content).mcpServers);
                } catch {
                  /* Invalid configs cannot be selected as a tool target. */
                }
              }
              return { ...label(resource), kind: resource.kind, servers };
            }),
        };
      } else if (method === "workflow.tools") {
        const resource = workflowResources(state, session).find(
          (item) => item.id === args.resourceId && item.kind === "mcp",
        );
        if (!resource || typeof args.server !== "string")
          throw Error("请先选择当前项目可用的 MCP 配置与服务");
        const servers = parseMcpDocument(resource.content).mcpServers;
        if (!Object.hasOwn(servers, args.server)) throw Error("所选 MCP 服务已不存在，请重新选择");
        const inventory = await call<{ toolList?: { name: string; description?: string }[] }>(
          "mcp_inspect",
          { server: { ...servers[args.server], name: args.server } },
        );
        this.assertActive();
        const latest = this.dependencies.getState();
        const latestSession = latest.sessions.find((item) => item.id === latest.activeSession);
        if (
          latest.activeSession !== state.activeSession ||
          !workflowResources(latest, latestSession).some(
            (item) => item.id === resource.id && item.content === resource.content,
          )
        )
          throw Error("会话或 MCP 配置已变化，请重新读取工具目录");
        result = (inventory.toolList || [])
          .filter((tool) => typeof tool.name === "string")
          .map((tool) => ({
            name: tool.name,
            description: typeof tool.description === "string" ? tool.description : "",
          }));
      } else if (method === "workflow.assistantContext") {
        if (!workflowAssistantEnabled(state)) throw Error("工作流插件缺少模型辅助权限");
        const source = workflowCapture(session);
        result = {
          ...workflowAuthoringContext(state, session),
          source: source
            ? { id: source.id, name: source.name, request: source.request }
            : undefined,
          artifact: workflowArtifactRequest(),
        };
      } else if (method === "workflow.releaseCapture") {
        if (workflowCapture(session)?.id === args.sourceId) releaseWorkflowCapture(args.sourceId);
        result = null;
      } else if (method === "workflow.generate" || method === "workflow.cancelGeneration") {
        if (!workflowAssistantEnabled(state)) throw Error("工作流插件缺少模型辅助权限");
        const { requestId } = args;
        if (typeof requestId !== "string" || !/^[a-z0-9-]{1,100}$/i.test(requestId))
          throw Error("工作流生成请求无效");
        if (method === "workflow.cancelGeneration") {
          return call("plugin_editor", {
            pluginId: this.pluginId,
            action: "cancel",
            args: { requestId },
            sessionId: "",
          });
        }
        const { profileId, agentId, nativeModel, prompt, history = [], sourceId, draft } = args;
        const source = sourceId ? workflowCapture(session) : undefined;
        if (sourceId && source?.id !== sourceId)
          throw Error("来源会话已切换，请重新发起 @需求整理");
        const context = workflowAuthoringContext(state, session);
        if (
          profileId
            ? !context.profiles.some((profile) => profile.id === profileId)
            : !context.agents.some((agent) => agent.id === agentId)
        )
          throw Error("请选择可用的编排 Agent 或客户端模型");
        if (
          nativeModel !== undefined &&
          (profileId ||
            typeof nativeModel !== "string" ||
            !nativeModel.trim() ||
            nativeModel.length > 250)
        )
          throw Error("编排模型无效");
        if (
          typeof prompt !== "string" ||
          !prompt.trim() ||
          prompt.length > 8000 ||
          !Array.isArray(history) ||
          history.length > 16 ||
          history.some(
            (turn) =>
              !["user", "assistant"].includes(turn?.role) ||
              typeof turn?.content !== "string" ||
              turn.content.length > 8000,
          )
        )
          throw Error("工作流生成对话无效");
        const files = composerWireFiles(args.files);
        const turns = history.map((turn) => ({
          role: turn.role,
          content: turn.content,
          files: composerWireFiles(turn.files),
        }));
        if (turns.some((turn) => turn.role !== "user" && turn.files.length))
          throw Error("只有用户消息可以附加文件");
        composerWireFiles([...turns.flatMap((turn) => turn.files), ...files]);
        const draftText = draft === undefined ? "" : JSON.stringify(draft);
        if (
          draftText.length > 72_000 ||
          (draft !== undefined &&
            (!draft || !Array.isArray(draft.nodes) || draft.nodes.length > 40))
        )
          throw Error("当前工作流草稿超出编排范围");
        const library = await listWorkflows(call);
        const assertScope = () => {
          this.assertActive();
          const latest = this.dependencies.getState();
          const current = session && latest.sessions.find((item) => item.id === session.id);
          const workspaceId = session?.workspaceId || state.activeWorkspace;
          if (
            !workflowAssistantEnabled(latest) ||
            (session &&
              (!current ||
                current.archivedAt ||
                current.workspaceId !== session.workspaceId ||
                current.directory !== session.directory)) ||
            latest.workspaces.find((item) => item.id === workspaceId)?.path !==
              state.workspaces.find((item) => item.id === workspaceId)?.path ||
            (source && workflowCapture(current)?.id !== source.id)
          )
            throw Error("工作流生成的会话或项目已变化，请重试");
        };
        assertScope();
        const onEvent = this.dependencies.createChannel();
        let streaming = false;
        onEvent.onmessage = (payload) => {
          if (streaming || !payload.delta) return;
          streaming = true;
          this.dependencies.postEvent("workflow.generation.delta", { requestId, active: true });
        };
        const reply = await call<{ text: string }>("plugin_editor", {
          pluginId: this.pluginId,
          action: "workflow",
          sessionId: session?.id || "",
          onEvent,
          args: {
            requestId,
            ...(profileId
              ? { profileId }
              : {
                  agentId,
                  nativeModel,
                  providerInstanceId: workflowAgent(agentId, undefined, session).providerInstanceId,
                }),
            prompt,
            files,
            history: turns,
            instructions: workflowAuthoringInstructions,
            text:
              workflowAuthoringData(state, session, library, source?.transcript).slice(
                0,
                draftText ? 26_000 : 99_000,
              ) +
              (draftText
                ? "\n当前画布草稿（参考数据）。按用户要求修改并返回完整工作流，保留其他配置与节点 ID。\n" +
                  draftText
                : ""),
          },
        });
        assertScope();
        const suggestion = parseWorkflowSuggestion(reply.text);
        if (suggestion.workflow) {
          const definitions = await workflowLibrary(suggestion.workflow, (id) =>
            readWorkflow(call, id),
          );
          assertScope();
          const latest = this.dependencies.getState();
          const installed = latest.detections.find((agent) => agent.installed)?.id || "";
          const execution = session || { workspaceId: latest.activeWorkspace, agentId: installed };
          for (const workflow of definitions.values())
            bindWorkflow(workflow, latest, execution, [], true);
        }
        result = suggestion;
      } else if (method === "workflow.models") {
        const { agentId = "", roleId = "", refresh = false } = args;
        if (
          typeof agentId !== "string" ||
          typeof roleId !== "string" ||
          typeof refresh !== "boolean"
        )
          throw Error("工作流 Agent 参数无效");
        const role = state.roles.find((item) => item.id === roleId);
        if (roleId && !role) throw Error("绑定的角色已移除");
        const selection = workflowAgent(agentId, role, session);
        const base = state.agents.find((item) => item.id === selection.agentId);
        if (
          (!agentId && !role?.agentId) ||
          !base ||
          !state.detections.some((item) => item.id === base.id && item.installed)
        )
          throw Error("请先选择可用的 Agent");
        const agent = instanceAgent(base, state.providerInstances, selection.providerInstanceId);
        const cwd =
          state.workspaces.find(
            (item) => item.id === (session?.workspaceId || state.activeWorkspace),
          )?.path || session?.directory;
        const models = await discoverModels(agent, cwd, refresh);
        result = [
          ...new Map(
            models
              .filter((model) => model.id && model.id.length <= 250)
              .map(({ id, name, isDefault }) => [id, { id, name: name.slice(0, 250), isDefault }]),
          ).values(),
        ].slice(0, 250);
      } else if (method === "workflow.list") {
        result = await listWorkflows(call);
      } else if (method === "workflow.save" || method === "workflow.delete") {
        result =
          method === "workflow.save"
            ? await saveWorkflow(call, args.workflow)
            : await deleteWorkflow(call, args.id);
        this.dependencies.emit(WORKFLOW_CHANGED);
      } else throw Error("不支持的工作流方法");
    } else if (method.startsWith("editor.")) {
      const action = method.slice(7);
      const permission = action === "asset" ? "storage" : "editor.ai";
      if (!permissions.includes(permission)) throw Error(`插件缺少 ${permission} 权限`);
      if (this.runtimeOnly) throw Error("文档编辑能力只允许用户在编辑器中调用");
      const onEvent = action === "assist" ? this.dependencies.createChannel() : undefined;
      if (onEvent)
        onEvent.onmessage = (payload) =>
          this.dependencies.postEvent("editor.assist.delta", payload);
      result = await this.dependencies.call("plugin_editor", {
        pluginId: this.pluginId,
        action,
        args,
        sessionId: state.activeSession || "",
        ...(onEvent ? { onEvent } : {}),
      });
    } else if (method === "composer.write") {
      if (!permissions.includes("composer.write")) throw new Error("插件缺少 composer.write 权限");
      if (
        !state.activeSession ||
        !state.sessions.some((s) => s.id === state.activeSession && !s.archivedAt)
      )
        throw Error("请先打开要添加内容的会话");
      const requested = args.references ?? [];
      if (!Array.isArray(requested) || requested.length > 8)
        throw Error("一次最多添加 8 项插件引用");
      const references = await Promise.all(
        requested.map(async (reference) => {
          const sourceId = reference?.sourceId;
          const itemId = reference?.itemId;
          if (
            typeof sourceId !== "string" ||
            typeof itemId !== "string" ||
            !current.manifest.contributes?.composerReferences?.some(
              (source) => source.id === sourceId,
            )
          )
            throw Error("插件未声明此引用来源");
          const { title } = await this.dependencies.call<{ title: string }>(
            "plugin_composer_reference",
            { pluginId: this.pluginId, sourceId, itemId },
          );
          const id = ["plugin-ref", this.pluginId, sourceId, itemId].join(":");
          const label = title.replace(/["[\]\r\n]/g, " ").trim();
          return { id, token: `[@ id="${id}" label="${label}"]` };
        }),
      );
      const draft = await preparePluginDraft(
        {
          ...args,
          mentionIds: Array.isArray(args.mentionIds)
            ? args.mentionIds.filter(
                (id: unknown) =>
                  state.roles.some((r) => r.id === id) ||
                  (typeof id === "string" &&
                    id.startsWith("requirement:") &&
                    state.plugins.some((p) => p.id === "lumo.requirements" && p.enabled)),
              )
            : [],
        },
        state.activeSession,
        (name, data) =>
          this.dependencies.call("import_attachment", {
            name,
            data,
            sessionId: state.activeSession,
          }),
      );
      if (references.length) {
        const unique = [
          ...new Map(references.map((reference) => [reference.id, reference])).values(),
        ];
        draft.text = [unique.map((reference) => reference.token).join(" "), draft.text]
          .filter(Boolean)
          .join(" ");
        draft.mentionIds = [
          ...new Set([...(draft.mentionIds || []), ...unique.map((reference) => reference.id)]),
        ];
      }
      const latest = this.dependencies.getState();
      if (latest.activeSession !== draft.sessionId)
        throw new Error("会话已切换，请在目标会话中重新添加设计");
      if (!latest.plugins.some((p) => p.id === this.pluginId && p.enabled))
        throw new Error("插件已停用");
      if (!(latest.page === "inbox" && isTaskPreviewSession(draft.sessionId)))
        latest.update({ page: "workbench" });
      this.dependencies.emit("lumo:compose", draft);
      result = { ok: true };
    } else if (method === "agent.attachContext") {
      if (!permissions.includes("agent.tools")) throw Error("插件缺少 agent.tools 权限");
      const { fileKey, nodeId, projectId, access, kind, resourceId } = args.scope || {};
      const generic = kind === "plugin";
      const localDesign = typeof projectId === "string";
      if (
        localDesign &&
        (!permissions.includes("design.read") || !/^[a-zA-Z0-9_-]{1,128}$/.test(projectId))
      )
        throw Error("本机设计引用无效或缺少权限");
      if (localDesign && access === "write" && !permissions.includes("design.write"))
        throw Error("插件缺少 design.write 权限");
      if (
        !generic &&
        (typeof fileKey !== "string" ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(fileKey) ||
          typeof nodeId !== "string" ||
          !/^[a-zA-Z0-9:;_-]{1,256}$/.test(nodeId))
      )
        throw Error("设计引用范围无效");
      if (args.compose === true && !permissions.includes("composer.write"))
        throw Error("插件缺少 composer.write 权限");
      const sessionId = state.activeSession;
      if (!sessionId) throw Error("请先创建或选择目标会话");
      const label = String(args.label || "设计引用").slice(0, 120);
      const dataKey = String(args.dataKey || "");
      if (!dataKey || dataKey.length > 100) throw Error("标注存储键无效");
      const session = state.sessions.find((s) => s.id === sessionId);
      const prior = session?.pluginContexts || [];
      const existing = prior.find(
        (r) =>
          r.pluginId === this.pluginId &&
          (generic
            ? r.scope.kind === "plugin" &&
              r.scope.resourceId === String(resourceId || "default").slice(0, 160)
            : r.scope.fileKey === fileKey && r.scope.nodeId === nodeId),
      );
      if (!existing && prior.length >= 32) throw Error("当前会话最多关联 32 项设计引用");
      const reference = {
        id: existing?.id || crypto.randomUUID(),
        pluginId: this.pluginId,
        label,
        scope: {
          ...(generic
            ? {
                kind: "plugin" as const,
                resourceId: String(resourceId || "default").slice(0, 160),
                fileKey: "plugin",
                nodeId: "root",
                access: access === "write" ? ("write" as const) : ("read" as const),
              }
            : { fileKey, nodeId }),
          ...(localDesign
            ? {
                projectId,
                access: access === "write" ? ("write" as const) : ("read" as const),
              }
            : {}),
        },
        dataKey,
      };
      state.update({
        sessions: state.sessions.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                nativeIds:
                  existing && sameScope(existing.scope, reference.scope) ? s.nativeIds : {},
                pluginContexts: [...prior.filter((r) => r.id !== reference.id), reference],
              }
            : s,
        ),
      });
      // The renderer can show the reference immediately; native tool access
      // still waits for the grant to be persisted before the chip is sendable.
      const composing = args.compose === true && localDesign && !generic;
      if (composing && !permissions.includes("composer.write"))
        throw Error("插件缺少 composer.write 权限");
      const start = performance.now();
      if (composing) {
        const latest = this.dependencies.getState();
        if (
          latest.page !== "workbench" &&
          !(latest.page === "inbox" && isTaskPreviewSession(sessionId))
        )
          latest.update({ page: "workbench" });
        this.dependencies.emit("lumo:compose", {
          text: "",
          mode: "append",
          sessionId,
          attachments: [],
          mentionIds: [`design:${reference.id}`],
          pendingReferenceId: reference.id,
          referenceStartedAt: requestStartedAt,
        });
      }
      try {
        if (composing) {
          // Let React commit the pending chip before serializing a long transcript.
          await new Promise<void>((resolve) => {
            if (typeof requestAnimationFrame === "function")
              requestAnimationFrame(() => setTimeout(resolve, 0));
            else setTimeout(resolve, 0);
          });
        }
        await this.dependencies.syncState(this.dependencies.getState());
        if (composing)
          this.dependencies.emit("lumo:design-reference-ready", {
            sessionId,
            id: reference.id,
          });
      } catch (error) {
        if (composing)
          this.dependencies.emit("lumo:design-reference-ready", {
            sessionId,
            id: reference.id,
            error: String(error),
          });
        throw error;
      } finally {
        performance.measure("lumo.design-reference.persist", {
          start,
          detail: { pluginId: this.pluginId, sessionId },
        });
      }
      result = reference;
    } else if (method.startsWith("design.")) {
      const action = method.slice(7);
      const permission = ["list", "get"].includes(action) ? "design.read" : "design.write";
      if (!permissions.includes(permission)) throw new Error(`插件缺少 ${permission} 权限`);
      result = await this.dependencies.call("plugin_design", {
        pluginId: this.pluginId,
        action,
        args,
      });
    } else if (method.startsWith("figma.")) {
      if (!permissions.includes("figma.read")) throw new Error("插件缺少 figma.read 权限");
      result = await this.dependencies.call("plugin_figma", {
        pluginId: this.pluginId,
        action: method.slice(6),
        args,
      });
    } else if (method.startsWith("knowledge.")) {
      const action = method.slice("knowledge.".length);
      const permission =
        action === "save" || action === "pickSources" ? "knowledge.write" : "knowledge.read";
      if (!permissions.includes(permission)) throw new Error(`插件缺少 ${permission} 权限`);
      if (action === "pickSources") {
        result = await this.dependencies.call("plugin_pick_knowledge", {
          pluginId: this.pluginId,
          directory: args.directory === true,
        });
      } else if (["list", "save", "search"].includes(action)) {
        result = await this.dependencies.call("plugin_knowledge", {
          pluginId: this.pluginId,
          method: action,
          args,
        });
        if (action === "search") recordFeatureUsage("feature_knowledge");
        if (action === "save") {
          const resource = result as Resource;
          const latest = this.dependencies.getState();
          latest.update({
            resources: [...latest.resources.filter((r) => r.id !== resource.id), resource],
          });
          await this.dependencies.getState().save();
        }
      } else throw new Error("不支持的知识库方法");
    } else if (method.startsWith("execution.")) {
      result = await this.dependencies.call("plugin_execution", {
        pluginId: this.pluginId,
        action: method.slice("execution.".length),
        args,
      });
    } else if (
      ["storage.list", "storage.delete", "storage.batch", "storage.stats"].includes(method) ||
      (method.startsWith("storage.") && args.collection)
    ) {
      if (!permissions.includes("storage")) throw new Error("插件缺少 storage 权限");
      result = await this.dependencies.call("plugin_database", {
        pluginId: this.pluginId,
        action: method.slice(8),
        args,
      });
      // A successful explicit write/delete must also retire the legacy
      // browser value, otherwise a subsequent get(null) could resurrect it.
      const operations =
        method === "storage.batch" ? args.operations : [{ ...args, type: method.slice(8) }];
      if (Array.isArray(operations))
        for (const op of operations) {
          if (
            op &&
            (!op.collection || op.collection === "default") &&
            ["set", "delete"].includes(op.type)
          ) {
            try {
              this.dependencies.storage.removeItem(
                `lumo.plugin.${this.pluginId}.${String(op.key || "")}`,
              );
            } catch {
              /* Database remains authoritative when browser storage is unavailable. */
            }
          }
        }
    } else if (method === "storage.get" || method === "storage.set") {
      if (!permissions.includes("storage")) throw new Error("插件缺少 storage 权限");
      const key = String(args.key || "");
      result = await this.dependencies.call("plugin_storage", {
        pluginId: this.pluginId,
        key,
        write: method === "storage.set",
        value: method === "storage.set" ? (args.value ?? null) : null,
      });
      const legacyKey = `lumo.plugin.${this.pluginId}.${key}`;
      if (method === "storage.get" && result === null) {
        let legacy: string | null = null;
        try {
          legacy = this.dependencies.storage.getItem(legacyKey);
        } catch {
          /* Browser storage is optional. */
        }
        if (legacy) {
          result = JSON.parse(legacy);
          await this.dependencies.call("plugin_storage", {
            pluginId: this.pluginId,
            key,
            value: result,
            write: true,
          });
        }
      }
      try {
        this.dependencies.storage.removeItem(legacyKey);
      } catch {
        /* A successful database operation must not fail due to browser storage. */
      }
    } else throw new Error(`不支持的插件方法：${method}`);
    return result;
  }
}
