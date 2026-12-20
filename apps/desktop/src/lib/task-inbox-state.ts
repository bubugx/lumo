import { create } from "zustand";
import type { TaskInboxPage } from "@lumo/protocol/task-inbox";

export const emptyInboxPage: TaskInboxPage = {
  items: [],
  total: 0,
  counts: { pending: 0, started: 0, dismissed: 0 },
};
export const useTaskInbox = create<{ page: TaskInboxPage; error: string }>(() => ({
  page: emptyInboxPage,
  error: "",
}));
