export const invoke = (method, args = {}) => {
  if (!globalThis.lumo?.invoke)
    return Promise.reject(new Error("请在 Lumo 插件容器中运行"));
  return globalThis.lumo.invoke(method, args);
};
export const knowledge = {
  list: () => invoke("knowledge.list"),
  save: (name, sources, path) =>
    invoke("knowledge.save", { name, sources, path }),
  search: (paths, query) => invoke("knowledge.search", { paths, query }),
  pickSources: (directory = false) =>
    invoke("knowledge.pickSources", { directory }),
};
export const storage = {
  get: (key) => invoke("storage.get", { key }),
  set: (key, value) => invoke("storage.set", { key, value }),
  delete: (key, collection) => invoke("storage.delete", {key, collection}),
  list: (options = {}) => invoke("storage.list", options),
  batch: (operations) => invoke("storage.batch", {operations}),
  stats: () => invoke("storage.stats"),
  collection: (collection) => ({
    get: (key) => invoke("storage.get", {collection,key}),
    set: (key,value) => invoke("storage.set", {collection,key,value}),
    delete: (key) => invoke("storage.delete", {collection,key}),
    list: (options={}) => invoke("storage.list", {...options,collection}),
  }),
};
export const composer = {
  write: (text, options = {}) => invoke("composer.write", { ...options, text }),
};
export const figma = {
  status: () => invoke("figma.status"),
  connect: (token) => invoke("figma.connect", { token }),
  disconnect: () => invoke("figma.disconnect"),
  file: (fileKey) => invoke("figma.file", { fileKey }),
  nodes: (fileKey, ids) => invoke("figma.nodes", { fileKey, ids }),
  render: (fileKey, nodeId, format = "png") =>
    invoke("figma.render", { fileKey, nodeId, format }),
};

export const on = (event, callback) =>
  globalThis.lumo?.on?.(event, callback) || (() => {});
export const agent = {
  attachContext: (context) => invoke("agent.attachContext", context),
};

export const design = {
  list: () => invoke("design.list"),
  get: (projectId) => invoke("design.get", { projectId }),
  create: (args) => invoke("design.create", args),
  edit: (args) => invoke("design.apply", args),
  undo: (args) => invoke("design.undo", args),
  redo: (args) => invoke("design.redo", args),
  invoke: (action, args) => invoke("design." + action, args),
};

/** Register a sandboxed Agent tool handler in the background runtime. */
export const tools = {
  handle: (command, handler) => {
    if (!globalThis.lumo?.isRuntime || !globalThis.lumo?.tools) return () => {};
    return globalThis.lumo.tools.handle(command, handler);
  },
  get isRuntime() {
    return globalThis.lumo?.isRuntime === true;
  },
};

/** User-initiated rich-document capabilities. Requires storage / editor.ai. */
export const editor = {
 context: () => invoke("editor.context"),
 assist: args => invoke("editor.assist", args),
 asset: args => invoke("editor.asset", args),
};

/** Current team only; requires session.read and an interactive surface. */
export const collaboration = {
  snapshot: () => invoke('collaboration.snapshot'),
  openResource: key => invoke('collaboration.openResource', { key }),
  onChanged: (callback) => on('collaboration.changed', callback),
};
