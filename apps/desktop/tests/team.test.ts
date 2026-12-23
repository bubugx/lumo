import { describe, expect, it, vi } from "vitest";
import {
  driveTeam,
  teamDirective,
  teamTasksConflict,
  visibleTeamText,
  teamControlProgress,
} from "../src/lib/team";
import type { Role, Status, TeamRun, TeamTask } from "../src/lib/types";
const roles: Role[] = ["lead", "a", "b", "c", "d"].map((id) => ({
  id,
  name: id,
  identity: id,
  agentId: "codex",
  profileId: "",
  color: "gray",
}));
const task = (id: string, extra: Partial<TeamTask> = {}): TeamTask => ({
  id,
  roleId: id,
  title: id,
  instruction: id,
  phase: "work",
  status: "pending",
  dependsOn: [],
  access: "read",
  paths: [],
  ...extra,
});
const directive = (tasks: TeamTask[] = [], state = "complete") =>
  `<lumo-team>${JSON.stringify({ state, tasks })}</lumo-team>`;
it("reports only fully emitted objects from the latest control draft without exposing instructions", () => {
  const first = '<lumo-team>{"tasks":[{"id":"old"}]}</lumo-team>';
  const current =
    '<lumo-team>{"requirements":[{"id":"r","taskIds":["a"]}],"tasks":[{"id":"a","instruction":"PRIVATE } \\" text","paths":[]},{"id":"b"';
  expect(teamControlProgress(first + current)).toEqual({
    tasks: 1,
    requirements: 1,
    closed: false,
  });
  expect(JSON.stringify(teamControlProgress(first + current))).not.toContain("PRIVATE");
  expect(teamControlProgress("安排还在准备中")).toBeUndefined();
  expect(teamControlProgress(first + "<lumo-team>{")).toEqual({
    tasks: 0,
    requirements: 0,
    closed: false,
  });
});
it("accepts corrected final allocations without retrying abandoned drafts", () => {
  const run = { tasks: [] } as unknown as TeamRun;
  const text = '<lumo-team>{"tasks":[{\n' + directive([task("a")], "continue");
  expect(teamDirective(text, run, roles).tasks.map((t) => t.id)).toEqual(["a"]);
  expect(() => teamDirective(directive([task("a")]) + "<lumo-team>{", run, roles)).toThrow();
});
function harness(initial: TeamTask[] = []) {
  let run: TeamRun = {
    id: "run",
    userMessageId: "user",
    coordinatorId: "lead",
    status: "active",
    tasks: initial,
  };
  const pending = new Map<string, (result: { status: Status; text: string }) => void>();
  const started: string[] = [];
  const instructions: string[] = [];
  const execute = vi.fn((t: TeamTask, prompt: string) => {
    started.push(t.id);
    instructions.push(prompt);
    return new Promise<{ status: Status; text: string }>((resolve) => pending.set(t.id, resolve));
  });
  const cancel = vi.fn(async () => {
    for (const resolve of pending.values()) resolve({ status: "cancelled", text: "" });
    pending.clear();
  });
  const start = () =>
    driveTeam({
      get: () => run,
      update: (fn) => {
        run = fn(run);
      },
      roles,
      uid: () => String(started.length),
      execute,
      cancel,
    });
  const finish = (id: string, text = directive(), status: Status = "completed") => {
    const resolve = pending.get(id);
    expect(resolve).toBeDefined();
    pending.delete(id);
    resolve!({ status, text });
  };
  const waitStarted = (id: string) => vi.waitFor(() => expect(started).toContain(id));
  return {
    get run() {
      return run;
    },
    set run(next: TeamRun) {
      run = next;
    },
    pending,
    started,
    instructions,
    execute,
    cancel,
    start,
    finish,
    waitStarted,
  };
}
describe("team control protocol", () => {
  it("hides complete and streaming control blocks while retaining the result", () => {
    expect(visibleTeamText(`交付结果\n${directive()}`)).toBe("交付结果");
    expect(visibleTeamText('交付结果\n<lumo-team>{"state":')).toBe("交付结果");
  });
  it("rejects unknown members, cycles, reused ids and escaping file scopes", () => {
    const h = harness();
    expect(() => teamDirective(directive([task("outsider")]), h.run, roles)).toThrow("成员");
    expect(() =>
      teamDirective(
        directive([task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] })]),
        h.run,
        roles,
      ),
    ).toThrow("循环");
    expect(() =>
      teamDirective(directive([task("a", { dependsOn: ["missing"] })]), h.run, roles),
    ).toThrow("不存在");
    for (const path of ["../secret", "/tmp", "C:\\secret", "..\\secret"])
      expect(() => teamDirective(directive([task("a", { paths: [path] })]), h.run, roles)).toThrow(
        "相对",
      );
    expect(() => teamDirective(directive([task("a"), task("a")]), h.run, roles)).toThrow("重复");
    h.run = { ...h.run, tasks: [task("a")] };
    expect(teamDirective(directive([task("a")]), h.run, roles).tasks).toEqual([]);
    expect(() => teamDirective(directive([task("a", { paths: ["src"] })]), h.run, roles)).toThrow(
      "重复",
    );
  });
  it("serializes the same role and overlapping writes, permitting independent file ranges", () => {
    expect(teamTasksConflict(task("a"), task("x", { roleId: "a" }))).toBe(true);
    expect(teamTasksConflict(task("a"), task("b"))).toBe(false);
    expect(teamTasksConflict(task("a", { access: "write" }), task("b"))).toBe(true);
    const file = task("b", { paths: ["src/ui2.ts"] });
    for (const path of ["src/ui*.ts", "src/ui?.ts", "src/ui[12].ts", "src/ui{1,2}.ts"]) {
      const writer = task("a", { access: "write", paths: [path] });
      expect(teamTasksConflict(writer, file)).toBe(true);
      expect(teamTasksConflict(file, writer)).toBe(true);
    }
    expect(teamTasksConflict(task("a", { access: "write", paths: ["src/ui"] }), file)).toBe(false);
    expect(
      teamTasksConflict(
        task("a", { access: "write", paths: ["src/api"] }),
        task("b", { paths: ["src/api/index.ts"] }),
      ),
    ).toBe(true);
    expect(
      teamTasksConflict(
        task("a", { access: "write", paths: ["src/api"] }),
        task("b", { access: "write", paths: ["docs"] }),
      ),
    ).toBe(false);
  });
});
describe("team scheduler", () => {
  it.each(["auto", "unlimited"] as const)(
    "fills every ready role in %s mode before a broad writer",
    async (mode) => {
      const ids = ["a", "b", "c", "d"];
      const h = harness([
        task("lead", { access: "write", paths: ["SRC"] }),
        ...ids.map((id) => task(id, { access: "write", paths: ["src/" + id] })),
      ]);
      h.run = { ...h.run, directed: true, concurrency: { mode } };
      const job = h.start();
      expect(h.started).toEqual(ids);
      for (const id of ids) h.finish(id);
      await h.waitStarted("lead");
      h.finish("lead");
      await job;
      expect(h.run.status).toBe("complete");
    },
  );
  it("starts a newly ready dependant at the custom limit while the other member is running", async () => {
    const h = harness([task("a"), task("b"), task("c", { dependsOn: ["a"] }), task("d")]);
    h.run = { ...h.run, directed: true, concurrency: { mode: "custom", limit: 2 } };
    const job = h.start();
    expect(h.started).toEqual(["a", "b"]);
    h.finish("a");
    await h.waitStarted("c");
    expect([...h.pending.keys()]).toEqual(["b", "c"]);
    h.finish("c");
    await h.waitStarted("d");
    h.finish("b");
    h.finish("d");
    await job;
    expect(h.run.status).toBe("complete");
  });
  it("starts dependants as soon as ready on older teams without a policy", async () => {
    const h = harness([task("a"), task("b"), task("c"), task("d", { dependsOn: ["a"] })]);
    const job = h.start();
    expect(h.started).toEqual(["a", "b", "c"]);
    h.finish("a");
    await h.waitStarted("d");
    expect(h.pending.has("b")).toBe(true);
    h.finish("b");
    h.finish("c");
    h.finish("d");
    await h.waitStarted("lumo-4");
    h.finish("lumo-4");
    await job;
    expect(h.run.status).toBe("complete");
  });
  it("does not overlap two writers on the same directory", async () => {
    const h = harness([
      task("a", { access: "write", paths: ["src"] }),
      task("b", { access: "write", paths: ["src/main.ts"] }),
    ]);
    const job = h.start();
    expect(h.started).toEqual(["a"]);
    h.finish("a");
    await h.waitStarted("b");
    h.finish("b");
    await h.waitStarted("lumo-2");
    h.finish("lumo-2");
    await job;
    expect(h.run.status).toBe("complete");
  });
  it("accepts dynamic handoffs and review rework beyond three successful stages", async () => {
    const h = harness();
    const job = h.start();
    h.finish("lumo-0", directive([task("a")], "continue"));
    await h.waitStarted("a");
    h.finish("a", directive([task("b", { dependsOn: ["a"] })]));
    await h.waitStarted("b");
    h.finish("b");
    await h.waitStarted("lumo-3");
    h.finish("lumo-3", directive([task("fix", { roleId: "a", dependsOn: ["b"] })], "continue"));
    await h.waitStarted("fix");
    h.finish("fix");
    await h.waitStarted("lumo-5");
    h.finish("lumo-5");
    await job;
    expect(h.started).toHaveLength(6);
    expect(h.run.status).toBe("complete");
  });
  it("cancels concurrent members on an error or request for user information", async () => {
    for (const status of ["error", "waiting"] as const) {
      const h = harness([task("a"), task("b")]);
      const job = h.start();
      h.finish(
        "a",
        status === "waiting" ? directive([], "waiting") : "offline",
        status === "error" ? "error" : "completed",
      );
      await job;
      expect(h.run.status).toBe(status);
      expect(h.cancel).toHaveBeenCalledOnce();
    }
  });
  it("ignores old instructions after a new user revision and preserves completed results", async () => {
    const h = harness([task("a"), task("b", { dependsOn: ["a"] })]);
    const job = h.start();
    h.run = {
      ...h.run,
      revision: 1,
      tasks: [
        ...h.run.tasks.map((t) => (t.id === "b" ? { ...t, status: "superseded" as const } : t)),
        task("new", {
          roleId: "lead",
          phase: "plan",
          instruction: "最新补充",
          dependsOn: ["a"],
        }),
      ],
    };
    h.finish("a", directive([task("obsolete", { roleId: "c" })]));
    await h.waitStarted("new");
    expect(h.instructions.at(-1)).toContain("最新补充");
    h.finish("new");
    await h.waitStarted("lumo-2");
    h.finish("lumo-2");
    await job;
    expect(h.started).toEqual(["a", "new", "lumo-2"]);
    expect(h.run.tasks.find((t) => t.id === "a")?.status).toBe("completed");
  });
  it("pauses after repeated invalid arrangements rather than silently completing", async () => {
    const h = harness();
    const job = h.start();
    h.finish("lumo-0", "plain");
    await h.waitStarted("lumo-1");
    expect(h.instructions.at(-1)).toContain("没有返回协作安排");
    h.finish("lumo-1", "plain");
    await h.waitStarted("lumo-2");
    h.finish("lumo-2", "plain");
    await job;
    expect(h.run.status).toBe("waiting");
  });
});

describe("quota exhaustion and correctness boundaries", () => {
  it("halts peers and dependent tasks on quota exhaustion, retaining completed work without automatic reassignment", async () => {
    const h = harness([task("a"), task("b"), task("c"), task("d", { dependsOn: ["c"] })]);
    const job = h.start();
    h.finish("a");
    await vi.waitFor(() => expect(h.run.tasks.find((t) => t.id === "a")?.status).toBe("completed"));
    h.finish("c", "insufficient_quota: account token allowance exhausted", "error");
    await job;
    expect(h.run.status).toBe("error");
    expect(h.cancel).toHaveBeenCalledOnce();
    expect(h.run.tasks.find((t) => t.id === "a")?.status).toBe("completed");
    expect(h.run.tasks.find((t) => t.id === "c")?.status).toBe("error");
    expect(h.started).not.toContain("d");
    expect(h.started.filter((id) => id === "c")).toHaveLength(1);
    expect(h.pending.size).toBe(0);
  });
  it("cannot semantically reject a false result when every reviewer incorrectly approves it", async () => {
    const h = harness([task("a")]);
    const job = h.start();
    h.finish("a", "2 + 2 = 5. No evidence checked." + directive());
    await h.waitStarted("lumo-1");
    h.finish("lumo-1", "Approved without checking." + directive());
    await job;
    expect(h.run.status).toBe("complete");
  });
  it("directed member requests can finish without a coordinator review", async () => {
    const h = harness([task("a")]);
    h.run = { ...h.run, directed: true };
    const job = h.start();
    h.finish("a", "An unverified response");
    await job;
    expect(h.started).toEqual(["a"]);
    expect(h.run.status).toBe("complete");
  });
});
