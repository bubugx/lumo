import { uiText } from "@lumo/ui/locale";
const call = <T>(command: string, args: Record<string, unknown> = {}): Promise<T> =>
  window.lumo.invoke("git.forge." + command.slice("forge_".length), args);
export type ForgeProvider = "github" | "gitlab" | "gitee";
export interface ForgeConnection {
  provider: ForgeProvider;
  host: string;
  connected: boolean;
  source?: "saved" | "system";
  account?: string;
  identity?: string;
}
export interface ForgePage<T> {
  items: T[];
  page: number;
  hasNext: boolean;
}
export interface ForgeRequest {
  id: string;
  number: number;
  title: string;
  state: string;
  author: string;
  sourceBranch: string;
  targetBranch: string;
  headSha?: string;
  webUrl: string;
  updatedAt?: string;
  repositoryUrl: string;
  draft: boolean;
  body: string;
}
export interface ForgeCheck {
  id: string;
  name: string;
  status: string;
  conclusion?: string;
  url?: string;
}
export interface ForgeComment {
  id: string;
  author: string;
  body: string;
  createdAt?: string;
  url?: string;
  path?: string;
  line?: number;
  kind: string;
  state?: string;
}
export interface ForgeFile {
  path: string;
  previousPath?: string;
  status: string;
  additions?: number;
  deletions?: number;
  patch?: string;
  truncated: boolean;
}
export interface ForgeLink {
  repositoryUrl: string;
  number: number;
  title: string;
  webUrl: string;
}
export type ForgeWriteAction =
  | {
      kind: "create";
      title: string;
      body: string;
      source: string;
      target: string;
      draft: boolean;
    }
  | { kind: "comment"; number: number; body: string }
  | {
      kind: "review";
      number: number;
      head: string;
      target: string;
      decision: "approve" | "request_changes" | "comment";
      body: string;
    }
  | {
      kind: "merge";
      number: number;
      head: string;
      target: string;
      method: "merge" | "squash" | "rebase" | "project";
    };
export interface ForgeWriteRequest {
  commandId: string;
  repositoryUrl: string;
  accountIdentity: string;
  action: ForgeWriteAction;
}
export interface ForgeWriteReceipt {
  commandId: string;
  repositoryUrl: string;
  account: string;
  action: string;
  number?: number;
  status: "uncertain" | "succeeded" | "rejected";
  message: string;
  url: string;
  remoteId?: string;
  acknowledgedAt?: number;
  createdAt: number;
  updatedAt: number;
}
export const forgeWriteStatus = (status: ForgeWriteReceipt["status"]) =>
  ({
    uncertain: uiText("待核对", "Verification pending"),
    succeeded: uiText("已成功", "Succeeded"),
    rejected: uiText("未接受", "Rejected"),
  })[status];
export const forgeWriteLabel = (kind: string) =>
  ({
    create: uiText("创建请求", "Create request"),
    comment: uiText("发表评论", "Post comment"),
    review: uiText("提交评审", "Submit review"),
    merge: uiText("合并请求", "Merge changes"),
  })[kind] || uiText("托管操作", "Hosting operation");
export const forgeHosts = {
  github: "github.com",
  gitlab: "gitlab.com",
  gitee: "gitee.com",
} as const;
export const forgeNames = {
  github: "GitHub",
  gitlab: "GitLab",
  gitee: "Gitee",
} as const;
export function forgeHost(raw: string): string {
  const host = raw
    .trim()
    .replace(/^https:\/\//, "")
    .replace(/\/$/, "")
    .toLowerCase();
  if (!host || /[\s/?#@\\]/.test(host))
    throw Error(
      uiText(
        "请输入服务域名或 HTTPS 地址，不包含仓库路径",
        "Enter the service domain or HTTPS base URL without a repository path",
      ),
    );
  const url = new URL(`https://${host}`);
  if (!url.hostname || url.username || url.password)
    throw Error(uiText("托管服务地址无效", "Invalid hosting service URL"));
  return url.host;
}
export function forgeTokenUrl(
  provider: ForgeProvider,
  rawHost = forgeHosts[provider] as string,
): string {
  const host = forgeHost(rawHost);
  return `https://${host}${provider === "github" ? "/settings/tokens?type=beta" : provider === "gitlab" ? "/-/user_settings/personal_access_tokens" : "/profile/personal_access_tokens"}`;
}
export const forgeState = (value: string) =>
  ({
    open: uiText("待处理", "Open"),
    opened: uiText("待处理", "Open"),
    closed: uiText("已关闭", "Closed"),
    merged: uiText("已合并", "Merged"),
    success: uiText("通过", "Passed"),
    failure: uiText("失败", "Failed"),
    failed: uiText("失败", "Failed"),
    error: uiText("错误", "Error"),
    pending: uiText("等待中", "Waiting"),
    queued: uiText("排队中", "Queued"),
    in_progress: uiText("执行中", "Running"),
    running: uiText("执行中", "Running"),
    completed: uiText("已完成", "Completed"),
    cancelled: uiText("已取消", "Canceled"),
    canceled: uiText("已取消", "Canceled"),
    skipped: uiText("已跳过", "Skipped"),
    neutral: uiText("中立", "Neutral"),
    timed_out: uiText("已超时", "Timed out"),
    action_required: uiText("需要操作", "Action required"),
    APPROVED: uiText("已通过评审", "Approved"),
    CHANGES_REQUESTED: uiText("请求修改", "Request changes"),
    COMMENTED: uiText("已评审", "Reviewed"),
    DISMISSED: uiText("已撤销", "Revoked"),
  })[value] || uiText("未知状态", "Unknown status");

/** Credentials never live in a shared frontend store, snapshot or query key. */
export class ForgeClient {
  constructor(private invoke: typeof call = call) {}
  connections() {
    return this.invoke<ForgeConnection[]>("forge_connections");
  }
  status(provider: ForgeProvider, host = forgeHosts[provider] as string, repositoryUrl?: string) {
    return this.invoke<ForgeConnection>("forge_status", {
      provider,
      rawHost: forgeHost(host),
      repositoryUrl,
    });
  }
  connect(provider: ForgeProvider, token: string, host = forgeHosts[provider] as string) {
    return this.invoke<ForgeConnection>("forge_connect", {
      provider,
      rawHost: forgeHost(host),
      token,
    });
  }
  disconnect(provider: ForgeProvider, host = forgeHosts[provider] as string) {
    return this.invoke<void>("forge_disconnect", {
      provider,
      rawHost: forgeHost(host),
    });
  }
  requests(repositoryUrl: string, stateFilter: string, page: number) {
    return this.invoke<ForgePage<ForgeRequest>>("forge_pull_requests", {
      repositoryUrl,
      stateFilter,
      page,
    });
  }
  detail(repositoryUrl: string, number: number) {
    return this.invoke<ForgeRequest>("forge_pull_request", {
      repositoryUrl,
      number,
    });
  }
  checks(repositoryUrl: string, number: number, page: number) {
    return this.invoke<ForgePage<ForgeCheck>>("forge_pull_request_checks", {
      repositoryUrl,
      number,
      page,
    });
  }
  comments(repositoryUrl: string, number: number, kind: string, page: number) {
    return this.invoke<ForgePage<ForgeComment>>("forge_pull_request_comments", {
      repositoryUrl,
      number,
      kind,
      page,
    });
  }
  files(repositoryUrl: string, number: number, page: number) {
    return this.invoke<ForgePage<ForgeFile>>("forge_pull_request_files", {
      repositoryUrl,
      number,
      page,
    });
  }
  write(request: ForgeWriteRequest) {
    return this.invoke<ForgeWriteReceipt>("forge_write", { request });
  }
  history(repositoryUrl: string) {
    return this.invoke<ForgeWriteReceipt[]>("forge_write_history", {
      repositoryUrl,
    });
  }
  acknowledge(commandId: string) {
    return this.invoke<ForgeWriteReceipt>("forge_write_acknowledge", {
      commandId,
    });
  }
}
export const forgeClient = new ForgeClient();
export function forgeRepository(
  value: string,
  provider: ForgeProvider,
  host = forgeHosts[provider] as string,
) {
  host = forgeHost(host);
  const raw = value
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  const match = raw.match(/^https:\/\/([^/]+)\/(.+)$/);
  if (!match || match[1].toLowerCase() !== host)
    throw Error(
      uiText("请使用 {0} 的仓库首页链接", "Use the repository homepage URL from {0}", host),
    );
  const parts = match[2].split("/");
  if (
    parts.length < 2 ||
    (provider !== "gitlab" && parts.length !== 2) ||
    parts.some((part) => !/^[\w.-]{1,200}$/.test(part) || [".", ".."].includes(part))
  )
    throw Error(
      uiText(
        "请粘贴仓库首页链接，不要包含分支、请求编号或查询参数",
        "Paste the repository homepage URL without a branch, request number, or query parameters",
      ),
    );
  return `https://${host}/${parts.join("/")}`;
}
