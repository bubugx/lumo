export const invoke = (action, args: any = {}) => window.lumo.invoke("git." + action, args);
export const errorText = (error) => (error instanceof Error ? error.message : String(error));
export const shortHash = (sha) => (sha ? sha.slice(0, 8) : "未提交");
export function operationFailure(error, operation) {
  const details = errorText(error);
  const label =
    {
      fetch: "获取远端更新",
      pull: "拉取上游更新",
      push: "推送分支",
      stage: "暂存文件",
      unstage: "取消暂存",
      branchDelete: "删除分支",
    }[operation] || "Git 操作";
  const description = /timed? out|timeout|超时/i.test(details)
    ? "连接远端超时，请检查网络或 SSH 连接后重试。"
    : /permission denied|authentication failed|publickey/i.test(details)
      ? "远端认证失败，请检查 SSH 密钥或仓库访问权限。"
      : /could not resolve|name resolution/i.test(details)
        ? "无法解析远端地址，请检查网络和仓库地址。"
        : /not fully merged/i.test(details)
          ? "分支尚未合并，请先合并需要保留的提交。"
          : "操作未完成，请查看详细信息后重试。";
  return { title: label + "失败", description, details };
}

export function changes(files) {
  return {
    index: files.filter((file) => file.index !== " " && file.index !== "?" && !file.conflict),
    tree: files.filter((file) => file.tree !== " " || file.conflict),
  };
}

export function hostedRemote(remotes: any = []) {
  for (const { url } of [...remotes].sort(
    (a, b) => Number(b.name === "origin") - Number(a.name === "origin"),
  )) {
    const scp = /^(?:[^@/]+@)?([\w.-]+):([^/].+)$/.exec(url);
    if (scp && !/^[A-Z]:/i.test(url) && !url.includes("://"))
      return "https://" + scp[1] + "/" + scp[2];
    try {
      const parsed = new URL(url);
      if (!["https:", "ssh:", "git:"].includes(parsed.protocol) || !parsed.hostname) continue;
      return (
        "https://" +
        (parsed.protocol === "https:" ? parsed.host : parsed.hostname) +
        parsed.pathname
      );
    } catch {
      // Local paths are valid Git remotes, but do not represent a hosting API.
    }
  }
  return "";
}
