export const invoke = (action, args = {}) => window.lumo.invoke("git." + action, args);
export const errorText = (error) => error instanceof Error ? error.message : String(error);
export const shortHash = (sha) => sha ? sha.slice(0, 8) : "未提交";

export function changes(files) {
  return {
    index: files.filter(file => file.index !== " " && file.index !== "?" && !file.conflict),
    tree: files.filter(file => file.tree !== " " || file.conflict),
  };
}

export function hostedRemote(remotes = []) {
  for (const { url } of [...remotes].sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"))) {
    const scp = /^(?:[^@/]+@)?([\w.-]+):([^/].+)$/.exec(url);
    if (scp && !/^[A-Z]:/i.test(url) && !url.includes("://")) return "https://" + scp[1] + "/" + scp[2];
    try {
      const parsed = new URL(url);
      if (!["https:", "ssh:", "git:"].includes(parsed.protocol) || !parsed.hostname) continue;
      return "https://" + (parsed.protocol === "https:" ? parsed.host : parsed.hostname) + parsed.pathname;
    } catch {
      // Local paths are valid Git remotes, but do not represent a hosting API.
    }
  }
  return "";
}
