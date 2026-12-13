import { expect, test, vi } from "vitest";
import {
  refreshSessionDeliveries,
  useSessionDeliveries,
  deliveriesForMessage,
  type SessionDelivery,
} from "../src/lib/session-deliveries";
import type { Message } from "../src/lib/types";
const doc = {
  key: "req:a",
  pluginId: "lumo.requirements",
  pluginName: "需求空间",
  kind: "requirement",
  id: "a",
  title: "需求",
  association: "session",
  createdAt: 20,
} as SessionDelivery;
test("all readers share one native query and unchanged metadata retains its identity", async () => {
  let done!: (v: any) => void;
  const read = vi.fn(() => new Promise<any>((r) => (done = r)));
  const first = refreshSessionDeliveries("qa", read),
    second = refreshSessionDeliveries("qa", read);
  expect(first).toBe(second);
  expect(read).toHaveBeenCalledTimes(1);
  done({ resources: [doc], errors: [] });
  await first;
  const before = useSessionDeliveries.getState().sessions.qa;
  await refreshSessionDeliveries("qa", async () => ({ resources: [{ ...doc }], errors: [] }));
  expect(useSessionDeliveries.getState().sessions.qa).toBe(before);
  const cached = vi.fn(async () => ({ resources: [], errors: [] }));
  await refreshSessionDeliveries("qa", cached, 3000);
  expect(cached).not.toHaveBeenCalled();
});
test("message cards only attribute records created during that completed turn", () => {
  const message = { time: 10, finishedAt: 30 } as Message;
  expect(
    deliveriesForMessage(
      [
        doc,
        { ...doc, id: "older", createdAt: 5 },
        { ...doc, id: "project", association: "project" },
        { ...doc, id: "later", createdAt: 40 },
      ],
      message,
    ),
  ).toEqual([doc]);
  expect(deliveriesForMessage([doc], { time: 10 } as Message)).toEqual([]);
});
test("overlapping team turns do not claim another role record from timestamps alone", () => {
  const task = { time: 10, finishedAt: 30, teamTaskId: "work", roleId: "analyst" } as Message;
  expect(
    deliveriesForMessage([doc, { ...doc, id: "product", createdByRoleId: "product" }], task),
  ).toEqual([]);
  expect(deliveriesForMessage([{ ...doc, createdByRoleId: "analyst" }], task)).toHaveLength(1);
});
