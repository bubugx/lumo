export const inboxStages = [
  { id: "clarify", label: "待澄清" },
  { id: "ready", label: "待执行" },
  { id: "running", label: "执行中" },
  { id: "review", label: "待审核" },
  { id: "done", label: "已完成" },
] as const;

export type InboxBoardStage = (typeof inboxStages)[number]["id"];

export function taskBoardStageOrder(value: unknown): InboxBoardStage[] {
  const known = inboxStages.map((stage) => stage.id);
  return [...new Set([...(Array.isArray(value) ? value : []), ...known])].filter(
    (id): id is InboxBoardStage => known.includes(id),
  );
}

export function moveTaskBoardStage(
  order: InboxBoardStage[],
  stage: InboxBoardStage,
  target: InboxBoardStage,
): InboxBoardStage[] {
  const next = order.filter((id) => id !== stage);
  next.splice(order.indexOf(target), 0, stage);
  return next;
}
