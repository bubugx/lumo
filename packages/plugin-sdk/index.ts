import type * as Contract from "./contracts.d.ts";
export type * from "./contracts.d.ts";
const request = <T = any>(method: string, args: Record<string, unknown> = {}): Promise<T> => {
  if (!globalThis.lumo?.invoke) return Promise.reject(new Error("请在 Lumo 插件容器中运行"));
  return globalThis.lumo.invoke(method, args);
};
export const invoke: typeof Contract.invoke = request;
export const knowledge: typeof Contract.knowledge = {
  list: () => request("knowledge.list"),
  save: (name, sources, path) => request("knowledge.save", { name, sources, path }),
  search: (paths, query) => request("knowledge.search", { paths, query }),
  pickSources: (directory = false) => request("knowledge.pickSources", { directory }),
};
export const storage: typeof Contract.storage = {
  get: (key) => request("storage.get", { key }),
  set: (key, value) => request("storage.set", { key, value }),
  delete: (key, collection) => request("storage.delete", { key, collection }),
  list: (options = {}) => request("storage.list", options),
  batch: (operations) => request("storage.batch", { operations }),
  stats: () => request("storage.stats"),
  collection: (collection) => ({
    get: (key) => request("storage.get", { collection, key }),
    set: (key, value) => request("storage.set", { collection, key, value }),
    delete: (key) => request("storage.delete", { collection, key }),
    list: (options = {}) => request("storage.list", { ...options, collection }),
  }),
};
export const composer: typeof Contract.composer = {
  write: (text, options = {}) => request("composer.write", { ...options, text }),
};
export const notifications: typeof Contract.notifications = {
  send: (args) => request("notifications.send", args),
};
export const sidebar: typeof Contract.sidebar = {
  setBadge: (count) => request("sidebar.setBadge", { count }),
};
export const concierge: typeof Contract.concierge = {
  push: (args) => request("concierge.push", args),
};
export const backgroundProcess: typeof Contract.backgroundProcess = {
  start: () => request("process.start"),
  status: () => request("process.status"),
  stop: () => request("process.stop"),
  write: (text) => request("process.write", { text }),
};
export const figma: typeof Contract.figma = {
  status: () => request("figma.status"),
  connect: (token) => request("figma.connect", { token }),
  disconnect: () => request("figma.disconnect"),
  file: (fileKey) => request("figma.file", { fileKey }),
  nodes: (fileKey, ids) => request("figma.nodes", { fileKey, ids }),
  render: (fileKey, nodeId, format = "png") => request("figma.render", { fileKey, nodeId, format }),
};

export const on: typeof Contract.on = (event, callback) =>
  globalThis.lumo?.on?.(event, callback) || (() => {});
export const agent: typeof Contract.agent = {
  attachContext: (context) => request("agent.attachContext", context),
};

export const design: typeof Contract.design = {
  list: () => request("design.list"),
  get: (projectId) => request("design.get", { projectId }),
  create: (args) => request("design.create", args),
  edit: (args) => request("design.apply", { ...args }),
  undo: (args) => request("design.undo", args),
  redo: (args) => request("design.redo", args),
  invoke: (action, args) => request("design." + action, args),
};

/** Register a sandboxed Agent tool handler in the background runtime. */
export const tools: typeof Contract.tools = {
  search: (options = {}) => request("tools.search", options),
  load: (options) => request("tools.load", options),
  read: (options) => request("tools.read", options),
  call: (options) => request("tools.call", options),
  graph: (options = {}) => request("tools.graph", options),
  handle: (command, handler) => {
    if (!globalThis.lumo?.isRuntime || !globalThis.lumo?.tools) return () => {};
    return globalThis.lumo.tools.handle(command, handler);
  },
  get isRuntime() {
    return globalThis.lumo?.isRuntime === true;
  },
};

/** User-initiated rich-document capabilities. Requires storage / editor.ai. */
export const editor: typeof Contract.editor = {
  context: () => request("editor.context"),
  assist: (args) => request("editor.assist", { ...args }),
  asset: (args) => request("editor.asset", args),
};

/** Current team only; requires session.read and an interactive surface. */
export const collaboration: typeof Contract.collaboration = {
  action: (args) => request("collaboration.action", args),
  snapshot: () => request("collaboration.snapshot"),
  openResource: (key) => request("collaboration.openResource", { key }),
  onChanged: (callback) => on("collaboration.changed", callback),
};
