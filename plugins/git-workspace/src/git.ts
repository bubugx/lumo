import { uiText } from "@lumo/ui/locale";
export const invoke = (action, args: any = {}) => window.lumo.invoke("git." + action, args);
export const errorText = (error) => (error instanceof Error ? error.message : String(error));
export const shortHash = (sha) => (sha ? sha.slice(0, 8) : uiText("未提交", "No commit yet"));
export function operationSuccess(result, operation, args: any = {}) {
  const details = typeof result?.message === "string" ? result.message.trim() : "";
  const unchanged =
    /already up[ -]to[ -]date|everything up[ -]to[ -]date|已经是最新|已是最新/i.test(details);
  const titles = {
    fetch: uiText("远端更新已获取", "Remote updates fetched"),
    pull: unchanged
      ? uiText("当前分支已是最新", "Current branch is up to date")
      : uiText("已拉取上游更新", "Upstream changes pulled"),
    push: unchanged
      ? uiText("远端分支已是最新", "Remote branch is up to date")
      : uiText("当前分支已推送", "Current branch pushed"),
    commit: uiText("提交已创建", "Commit created"),
    branchCreate: uiText("分支已创建", "Branch created"),
    branchDelete: uiText("本地分支已删除", "Local branch deleted"),
    tagDelete: uiText("本地标签已删除", "Local tag deleted"),
    switch: uiText("已切换分支", "Switched branches"),
    merge: unchanged
      ? uiText(
          "当前分支已包含目标分支的更新",
          "Current branch already contains the target branch's changes",
        )
      : uiText("分支已合并", "Branch merged"),
    stashSave: /no local changes to save|没有要保存的本地修改/i.test(details)
      ? uiText("没有需要保存的本地更改", "No local changes to stash")
      : uiText("本地更改已保存到 Stash", "Local changes stashed"),
    stashApply: uiText("已应用 Stash 中的更改", "Stash applied"),
    stashDrop: uiText("Stash 记录已删除", "Stash deleted"),
    discard: uiText("未暂存的更改已丢弃", "Unstaged changes discarded"),
  };
  let description = "";
  if ((operation === "pull" || operation === "merge" || operation === "commit") && !unchanged) {
    const files = /([\d,]+) files? changed/i.exec(details);
    const additions = /([\d,]+) insertions?\(\+\)/i.exec(details);
    const deletions = /([\d,]+) deletions?\(-\)/i.exec(details);
    if (files)
      description = [
        uiText("{0} 个文件有变更", "Changed files: {0}", files[1]),
        ...(additions ? [uiText("新增 {0} 行", "Lines added: {0}", additions[1])] : []),
        ...(deletions ? [uiText("删除 {0} 行", "Lines removed: {0}", deletions[1])] : []),
      ].join(" · ");
  }
  if (!description)
    description =
      {
        fetch: uiText(
          "远程分支信息已更新，可在提交图中查看。",
          "Remote branch information is up to date. See the commit graph for details.",
        ),
        pull: unchanged
          ? uiText("无需拉取新的提交。", "There are no new commits to pull.")
          : uiText("上游提交已同步到当前分支。", "Upstream commits synced to the current branch."),
        push: unchanged
          ? uiText("无需推送新的提交。", "There are no new commits to push.")
          : uiText(
              "远端已收到当前分支的提交。",
              "The remote received the commits from the current branch.",
            ),
        branchCreate: args.branch,
        branchDelete: args.branch,
        tagDelete: args.tag,
        switch: args.branch,
        merge: args.target,
        discard: args.path,
      }[operation] || "";
  return {
    title: titles[operation] || uiText("Git 操作已完成", "Git operation complete"),
    description,
    details,
  };
}

export function operationFailure(error, operation) {
  const details = errorText(error);
  const label =
    {
      fetch: uiText("获取远端更新", "Fetch remote updates"),
      pull: uiText("拉取上游更新", "Pull upstream changes"),
      push: uiText("推送分支", "Push branch"),
      stage: uiText("暂存文件", "Stage files"),
      unstage: uiText("取消暂存", "Unstage"),
      commit: uiText("创建提交", "Create commit"),
      branchCreate: uiText("创建分支", "Create branch"),
      branchDelete: uiText("删除分支", "Delete branch"),
      tagDelete: uiText("删除标签", "Delete tag"),
      switch: uiText("切换分支", "Switch branch"),
      merge: uiText("合并分支", "Merge branch"),
      stashSave: uiText("保存本地更改", "Stash local changes"),
      stashApply: uiText("应用 Stash", "Apply stash"),
      stashDrop: uiText("删除 Stash 记录", "Delete stash entry"),
      discard: uiText("丢弃未暂存更改", "Discard unstaged changes"),
    }[operation] || uiText("Git 操作", "Git operation");
  const description = /timed? out|timeout|超时/i.test(details)
    ? uiText(
        "连接远端超时，请检查网络或 SSH 连接后重试。",
        "The remote connection timed out. Check the network or SSH connection and try again.",
      )
    : /permission denied|authentication failed|publickey/i.test(details)
      ? uiText(
          "远端认证失败，请检查 SSH 密钥或仓库访问权限。",
          "Remote authentication failed. Check your SSH key or repository access.",
        )
      : /could not resolve|name resolution/i.test(details)
        ? uiText(
            "无法解析远端地址，请检查网络和仓库地址。",
            "The remote address could not be resolved. Check the network and repository URL.",
          )
        : /not fully merged/i.test(details)
          ? uiText(
              "分支尚未合并，请先合并需要保留的提交。",
              "The branch is unmerged. Merge the commits you want to keep first.",
            )
          : uiText(
              "操作未完成，请查看详细信息后重试。",
              "The operation could not complete. Review the details before trying again.",
            );
  return { title: uiText("{0}失败", "{0} failed", label), description, details };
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
