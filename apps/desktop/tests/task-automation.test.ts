import { beforeEach, expect, it, vi } from "vitest";
import type { TaskAutomationSettings } from "@lumo/protocol/task-inbox";

const fixture = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({ desktop: false, call: fixture.call }));
vi.mock("../src/lib/store", () => ({ syncHostProjection: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import {
  refreshTaskAutomation,
  saveTaskAutomation,
  useTaskAutomation,
} from "../src/lib/task-inbox";

const settings = (revision: number): TaskAutomationSettings => ({
  revision,
  enabled: false,
  concurrency: 2,
  rules: "",
  notificationChannelIds: [],
  columns: revision ? [{ id: "acceptance", name: "测试验收", automatic: true }] : [],
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  fixture.call.mockReset();
  useTaskAutomation.setState({ settings: undefined, error: "" });
});

it("keeps a newly saved empty queue visible when an earlier refresh returns late", async () => {
  const reading = deferred<TaskAutomationSettings>();
  fixture.call.mockImplementation(async (command: string) => {
    if (command === "task_automation_settings") return reading.promise;
    if (command === "task_automation_save") return settings(1);
    if (command === "task_inbox_list") return { items: [], total: 0, counts: {} };
    throw Error(command);
  });
  const refreshing = refreshTaskAutomation();
  await saveTaskAutomation(settings(0));
  reading.resolve(settings(0));
  await refreshing;
  expect(useTaskAutomation.getState().settings).toEqual(settings(1));
});

it("keeps the saved queue when an earlier refresh fails after saving", async () => {
  const reading = deferred<TaskAutomationSettings>();
  fixture.call.mockImplementation(async (command: string) => {
    if (command === "task_automation_settings") return reading.promise;
    if (command === "task_automation_save") return settings(1);
    if (command === "task_inbox_list") return { items: [], total: 0, counts: {} };
    throw Error(command);
  });
  const refreshing = refreshTaskAutomation();
  await saveTaskAutomation(settings(0));
  reading.reject(Error("old request disconnected"));
  await refreshing;
  expect(useTaskAutomation.getState()).toEqual({ settings: settings(1), error: "" });
});

it("keeps a newer queue order when an older save receipt arrives late", async () => {
  const saving = deferred<TaskAutomationSettings>();
  const latest = {
    ...settings(2),
    columns: [{ id: "review", name: "审查", automatic: false }, ...settings(2).columns],
  };
  fixture.call.mockImplementation(async (command: string) => {
    if (command === "task_automation_settings") return latest;
    if (command === "task_automation_save") return saving.promise;
    if (command === "task_inbox_list") return { items: [], total: 0, counts: {} };
    throw Error(command);
  });
  const pending = saveTaskAutomation(settings(0));
  await refreshTaskAutomation();
  saving.resolve(settings(1));
  await pending;
  expect(useTaskAutomation.getState().settings).toEqual(latest);
});
