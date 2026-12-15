export const invoke = (action, args: any = {}) => window.lumo.invoke("git." + action, args);
export const errorText = (error) => (error instanceof Error ? error.message : String(error));
export const shortHash = (sha) => (sha ? sha.slice(0, 8) : "未提交");
export function operationSuccess(result, operation, args: any = {}) {
  const details = typeof result?.message === "string" ? result.message.trim() : "";
  const unchanged =
    /already up[ -]to[ -]date|everything up[ -]to[ -]date|已经是最新|已是最新/i.test(details);
  const titles = {
    fetch: "远端更新已获取",
    pull: unchanged ? "当前分支已是最新" : "已拉取上游更新",
    push: unchanged ? "远端分支已是最新" : "当前分支已推送",
    commit: "提交已创建",
    branchCreate: "分支已创建",
    branchDelete: "本地分支已删除",
    tagDelete: "本地标签已删除",
    switch: "已切换分支",
    merge: unchanged ? "当前分支已包含目标分支的更新" : "分支已合并",
    stashSave: /no local changes to save|没有要保存的本地修改/i.test(details)
      ? "没有需要保存的本地更改"
      : "本地更改已保存到 Stash",
    stashApply: "已应用 Stash 中的更改",
    stashDrop: "Stash 记录已删除",
    discard: "未暂存的更改已丢弃",
  };
  let description = "";
  if ((operation === "pull" || operation === "merge" || operation === "commit") && !unchanged) {
    const files = /([\d,]+) files? changed/i.exec(details);
    const additions = /([\d,]+) insertions?\(\+\)/i.exec(details);
    const deletions = /([\d,]+) deletions?\(-\)/i.exec(details);
    if (files)
      description = [
        `${files[1]} 个文件有变更`,
        ...(additions ? [`新增 ${additions[1]} 行`] : []),
        ...(deletions ? [`删除 ${deletions[1]} 行`] : []),
      ].join(" · ");
  }
  if (!description)
    description =
      {
        fetch: "远程分支信息已更新，可在提交图中查看。",
        pull: unchanged ? "无需拉取新的提交。" : "上游提交已同步到当前分支。",
        push: unchanged ? "无需推送新的提交。" : "远端已收到当前分支的提交。",
        branchCreate: args.branch,
        branchDelete: args.branch,
        tagDelete: args.tag,
        switch: args.branch,
        merge: args.target,
        discard: args.path,
      }[operation] || "";
  return { title: titles[operation] || "Git 操作已完成", description, details };
}

export function operationFailure(error, operation) {
  const details = errorText(error);
  const label =
    {
      fetch: "获取远端更新",
      pull: "拉取上游更新",
      push: "推送分支",
      stage: "暂存文件",
      unstage: "取消暂存",
      commit: "创建提交",
      branchCreate: "创建分支",
      branchDelete: "删除分支",
      tagDelete: "删除标签",
      switch: "切换分支",
      merge: "合并分支",
      stashSave: "保存本地更改",
      stashApply: "应用 Stash",
      stashDrop: "删除 Stash 记录",
      discard: "丢弃未暂存更改",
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
