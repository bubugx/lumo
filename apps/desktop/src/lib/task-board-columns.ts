import { t } from "./i18n";
export const inboxStages = [
  {
    id: "clarify",
    get label() {
      return t("待澄清", "Needs clarification");
    },
  },
  {
    id: "ready",
    get label() {
      return t("待执行", "Ready");
    },
  },
  {
    id: "running",
    get label() {
      return t("执行中", "Running");
    },
  },
  {
    id: "review",
    get label() {
      return t("待审核", "In review");
    },
  },
  {
    id: "done",
    get label() {
      return t("已完成", "Done");
    },
  },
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
