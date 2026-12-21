import { call } from "./bridge";
export interface ControlProject {
  id: string;
  name: string;
  root: string;
  filePath?: string | null;
}
export interface ControlClient {
  id: string;
  name: string;
  redirectUris: string[];
  createdAt: number;
  disabled: boolean;
}
export interface ControlConsent {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  resource: string;
  scopes: string[];
  createdAt: number;
  expiresAt: number;
}
export interface ControlGrant {
  id: string;
  clientId: string;
  clientName: string;
  resource: string;
  scopes: string[];
  projects: ControlProject[];
  permissionMode: string;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number | null;
}
export interface ControlStatus {
  resource?: string | null;
  localAddress?: string | null;
  publicOrigin?: string | null;
  clients: ControlClient[];
  pending: ControlConsent[];
  grants: ControlGrant[];
  projects?: ControlProject[] | null;
  availableScopes: string[];
  audit: {
    id: number;
    family?: string | null;
    clientId: string;
    action: string;
    at: number;
  }[];
}
export const controlMcp = {
  status: (includeProjects = false) =>
    call<ControlStatus>("control_mcp_status", { includeProjects }),
  updateClient: (id: string, redirectUris: string[]) =>
    call<ControlClient>("control_mcp_update_client", { id, redirectUris }),
  toggle: (enabled: boolean, port?: number, publicOrigin?: string) =>
    call<string | null>("control_mcp_toggle", { enabled, port, publicOrigin }),
  verify: () => call<void>("control_mcp_verify"),
  register: (name: string, redirectUris: string[]) =>
    call<ControlClient>("control_mcp_register", { name, redirectUris }),
  decide: (id: string, allow: boolean, projectIds: string[], scopes: string[]) =>
    call<void>("control_mcp_decide", { id, allow, projectIds, scopes }),
  revoke: (id: string, client: boolean) => call<void>("control_mcp_revoke", { id, client }),
};
export const scopeLabel = (scope: string) =>
  ({
    "lumo:read": "项目、会话与执行状态",
    "lumo:files": "项目文件只读访问",
    "lumo:create": "创建会话",
    "lumo:execute": "执行任务",
    "lumo:propose": "提交待确认任务",
    "lumo:task-record": "登记外部任务进度与交付",
  })[scope] || "未知权限";
export const auditLabel = (action: string) =>
  ({
    "client.registered": "登记客户端",
    "client.disabled": "停用客户端",
    "client.updated": "更新精确回调",
    "client.callbacks_changed": "回调已修改，撤销原授权",
    "client.grant_revoked": "客户端停用，撤销授权",
    "authorization.requested": "请求访问",
    "authorization.approved": "批准访问",
    "authorization.denied": "拒绝访问",
    "authorization.code_issued": "交付授权码",
    "authorization.code_reuse": "授权码重复使用，已撤销",
    "grant.revoked": "撤销授权",
    "thread.created": "创建会话",
    "task.queued": "任务已入队",
    "task.proposed": "提交任务提案",
    "task.recorded": "登记外部任务进度或交付",
    "task.stop_requested": "请求停止任务",
    "token.issued": "发放令牌",
    "token.refreshed": "轮换令牌",
    "token.refresh_reuse": "刷新令牌重复使用，已撤销",
  })[action] || "授权状态更新";
