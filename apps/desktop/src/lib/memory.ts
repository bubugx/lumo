export interface MemorySettings {
  enabled: boolean;
  recallEnabled: boolean;
  compactHistory: boolean;
  recallBudget: number;
  retentionDays: number;
  extractionProfileId: string;
}
export interface MemoryFact {
  id: string;
  scope: string;
  kind: string;
  content: string;
  priority: number;
  confidence: number;
  state: string;
  createdAt: number;
  updatedAt: number;
  lastUsed: number;
  uses: number;
  pinned: boolean;
}
export interface MemoryTurn {
  id: string;
  sessionId: string;
  messageId: string;
  scope: string;
  project: string;
  userText: string;
  assistantText: string;
  tools: string;
  status: string;
  createdAt: number;
  analyzed: boolean;
  detail: string;
  summary?: string;
  summaryMethod?: "agent" | "agent_pending" | "extractive" | "";
}
export interface MemoryOverview {
  settings: MemorySettings;
  facts: MemoryFact[];
  turns: MemoryTurn[];
  edges: { source: string; target: string }[];
  projects: { id: string; name: string; turns: number }[];
  total: number;
  sceneTotal?: number;
  page: number;
  stats: {
    active: number;
    candidates: number;
    turns: number;
    pinned: number;
    vectors: number;
    errors: number;
    recallTokens: number;
    sourceTokens: number;
    recalls: number;
    summaries?: number;
    recalledScenes?: number;
  };
}
export interface MemoryEvidence {
  id: string;
  sessionId: string;
  messageId: string;
  project: string;
  userText: string;
  assistantText: string;
  quote: string;
  createdAt: number;
  status: string;
}
export interface MemoryDetail {
  kind: "fact" | "turn";
  fact?: MemoryFact;
  turn?: MemoryTurn;
  evidence?: MemoryEvidence[];
}
export const memoryKind = (kind: string) =>
  ({ persona: "用户偏好", instruction: "长期约定", episodic: "项目事实" })[
    kind
  ] || kind;
export const memoryState = (state: string) =>
  ({ active: "已收录", candidate: "待确认", disabled: "已停用" })[state] ||
  state;
export interface MemoryGraphNode {
  id: string;
  label: string;
  subtitle: string;
  x: number;
  y: number;
  kind: "profile" | "project" | "turn" | "fact";
  state?: string;
}
export function memoryGraph(data: MemoryOverview) {
  const nodes: MemoryGraphNode[] = [];
  const edges: { source: string; target: string }[] = [];
  const height = Math.max(
    440,
    Math.max(data.facts.length, data.turns.length) * 72 + 80,
  );
  nodes.push({
    id: "profile",
    label: "用户画像",
    subtitle: "偏好与长期约定",
    x: 100,
    y: Math.min(height / 2, 220),
    kind: "profile",
  });
  const projects = data.projects.filter(
    (p) =>
      data.turns.some((t) => t.scope === p.id) ||
      data.facts.some((f) => f.scope === p.id),
  );
  projects.forEach((p, i) => {
    nodes.push({
      id: `project:${p.id}`,
      label: p.name,
      subtitle: `${p.turns} 个执行场景`,
      x: 320,
      y: 100 + i * 120,
      kind: "project",
    });
    edges.push({ source: "profile", target: `project:${p.id}` });
  });
  data.turns.forEach((t, i) => {
    const id = `turn:${t.id}`;
    nodes.push({
      id,
      label: t.userText,
      subtitle: `${t.project} · 执行场景`,
      x: 550,
      y: 60 + i * 72,
      kind: "turn",
      state: t.detail ? "error" : undefined,
    });
    edges.push({ source: `project:${t.scope}`, target: id });
  });
  data.facts.forEach((f, i) => {
    const id = `fact:${f.id}`;
    nodes.push({
      id,
      label: f.content,
      subtitle: `${memoryKind(f.kind)} · ${memoryState(f.state)}`,
      x: 820,
      y: 60 + i * 72,
      kind: "fact",
      state: f.state,
    });
    edges.push({
      source: f.scope ? `project:${f.scope}` : "profile",
      target: id,
    });
  });
  const ids = new Set(nodes.map((n) => n.id));
  edges.push(...data.edges);
  return {
    nodes,
    edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    width: 1000,
    height,
  };
}
