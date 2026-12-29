import { expect, test } from "vitest";
import {
  moveVisibleIds,
  orderProjectSessions,
  retainRunningSessionOrders,
  type SidebarOrders,
} from "../src/lib/sidebar-order";

const idle = (id: string) => ({ id, busy: false });
const scopes = (sessions: ReturnType<typeof idle>[]) => new Map([["workspace:lumo", sessions]]);
const ids = (sessions: ReturnType<typeof idle>[], orders: SidebarOrders) =>
  orderProjectSessions(sessions, orders["workspace:lumo"]).map((session) => session.id);

test("an old manual order cannot hide a running session below idle conversations", () => {
  const sessions = [idle("first"), idle("second"), { id: "running", busy: true }];
  const orders = { "workspace:lumo": ["first", "second", "running"] };
  expect(ids(sessions, orders)).toEqual(["running", "first", "second"]);
  expect(orders["workspace:lumo"]).toEqual(["first", "second", "running"]);
});

test("starting a session persists the promoted order through completion and restoration", () => {
  const sessions = [idle("first"), idle("second"), { id: "running", busy: true }];
  const before = { "workspace:lumo": ["first", "second", "running"] };
  const promoted = retainRunningSessionOrders(scopes(sessions), before);
  expect(promoted["workspace:lumo"]).toEqual(["running", "first", "second"]);
  const finished = sessions.map((session) => ({ ...session, busy: false }));
  const completed = retainRunningSessionOrders(scopes(finished), promoted);
  expect(completed).toBe(promoted);
  expect(ids(finished, JSON.parse(JSON.stringify(completed)))).toEqual([
    "running",
    "first",
    "second",
  ]);
});

test.each(["a", "b"])(
  "overlapping tasks keep running tasks ahead when %s completes first",
  (first) => {
    const sessions = [idle("history"), idle("a"), idle("b")];
    let orders = { "workspace:lumo": ["history", "a", "b"] };
    sessions[1].busy = true;
    orders = retainRunningSessionOrders(scopes(sessions), orders);
    sessions[2].busy = true;
    orders = retainRunningSessionOrders(scopes(sessions), orders);
    expect(ids(sessions, orders)).toEqual(["a", "b", "history"]);
    sessions.find((session) => session.id === first)!.busy = false;
    orders = retainRunningSessionOrders(scopes(sessions), orders);
    const expected = [first === "a" ? "b" : "a", first, "history"];
    expect(ids(sessions, orders)).toEqual(expected);
    sessions.forEach((session) => {
      session.busy = false;
    });
    expect(ids(sessions, retainRunningSessionOrders(scopes(sessions), orders))).toEqual(expected);
  },
);

test("an old conversation that runs again moves ahead and retains that position", () => {
  const sessions = [idle("old"), idle("newer"), idle("latest")];
  const before = { "workspace:lumo": ["latest", "newer", "old"] };
  sessions[0].busy = true;
  const promoted = retainRunningSessionOrders(scopes(sessions), before);
  sessions[0].busy = false;
  expect(ids(sessions, promoted)).toEqual(["old", "latest", "newer"]);
});

test("parallel projects keep their own order and preserve unrelated sidebar preferences", () => {
  const current = {
    projects: ["lumo", "other"],
    pinnedChats: ["pinned"],
    "workspace:lumo": ["idle", "run"],
    "workspace:other": ["other-a", "other-b"],
  };
  const next = retainRunningSessionOrders(
    new Map([
      ["workspace:lumo", [idle("idle"), { id: "run", busy: true }]],
      ["workspace:other", [idle("other-a"), idle("other-b")]],
    ]),
    current,
  );
  expect(next["workspace:lumo"]).toEqual(["run", "idle"]);
  expect(next.projects).toBe(current.projects);
  expect(next.pinnedChats).toBe(current.pinnedChats);
  expect(next["workspace:other"]).toBe(current["workspace:other"]);
});

test("streaming and title updates with the same running order do not rewrite preferences", () => {
  const sessions = [{ id: "running", busy: true }, idle("idle")];
  const current = { "workspace:lumo": ["running", "idle"] };
  expect(retainRunningSessionOrders(scopes(sessions), current)).toBe(current);
  expect(retainRunningSessionOrders(scopes(sessions.map((s) => ({ ...s }))), current)).toBe(
    current,
  );
});

test("new running conversations missing from a saved order are promoted, then stay ahead after completion", () => {
  const sessions = [idle("first"), { id: "new", busy: true }];
  const orders = retainRunningSessionOrders(scopes(sessions), { "workspace:lumo": ["first"] });
  expect(orders["workspace:lumo"]).toEqual(["new", "first"]);
  expect(
    ids(
      sessions.map((s) => ({ ...s, busy: false })),
      orders,
    ),
  ).toEqual(["new", "first"]);
});

test("moving navigation entries preserves the saved slots of hidden entries", () => {
  const order = ["workbench", "teams", "inbox", "plugin:disabled", "tools", "plugin:enabled"];
  const visible = ["workbench", "inbox", "tools", "plugin:enabled"];
  expect(moveVisibleIds(order, visible, 3, 0)).toEqual([
    "plugin:enabled",
    "teams",
    "workbench",
    "plugin:disabled",
    "inbox",
    "tools",
  ]);
  expect(moveVisibleIds(order, visible, 0, -1)).toBe(order);
});
