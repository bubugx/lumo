import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export async function runTaskFileActionsQA({
  rpc,
  execute,
  native,
  pass,
  output,
  buildRoot,
  endpoint,
  project,
  otherProject,
  log,
}) {
  await execute(
    "swiftc",
    [
      "-parse-as-library",
      resolve("scripts/fixtures/task-window-record.swift"),
      "-o",
      join(buildRoot, "window-recorder"),
    ],
    { timeout: 30000 },
  );
  const record = async (action, name = "task-projects-and-drag-delete") => {
    const result = await fetch(endpoint + "/record/" + action, {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    assert(result.ok, await result.text());
  };
  if (process.argv.includes("--record-drag-only")) {
    for (const scenario of ["enter", "delete"]) {
      // Start after theme/size changes: macOS may replace the captured window.
      const drag = await rpc("fileActionsPrepareDrag", { scenario, theme: "light" });
      await record("start", "task-drag-delete-" + scenario);
      try {
        const result = await Promise.allSettled([
          execute(
            "swift",
            [
              resolve("scripts/fixtures/task-board-input.swift"),
              String(native.pid),
              ...drag.coordinates.map(String),
              scenario === "enter" ? "--hold-cancel" : "--hold",
            ],
            { timeout: 30000 },
          ),
          rpc("fileActionsInspectDrag", drag),
        ]);
        for (const entry of result) if (entry.status === "rejected") throw entry.reason;
        await rpc("fileActionsFinishDrag", drag);
        pass("补录原生拖动回收区：" + scenario);
      } finally {
        await record("stop");
      }
    }
    return;
  }
  await record("start");
  try {
    await rpc("fileActionsPicker");
    await execute(
      "swift",
      [resolve("scripts/fixtures/task-board-input.swift"), String(native.pid), "--cancel-picker"],
      { timeout: 20000 },
    );
    pass("取消系统目录选择保留原项目与执行设置", await rpc("fileActionsPickerCancelled"));
    await execute(
      "swift",
      [
        resolve("scripts/fixtures/task-board-input.swift"),
        String(native.pid),
        "--choose-file",
        otherProject,
      ],
      { timeout: 30000 },
    );
    const multi = await rpc("fileActionsPickerDone", { path: otherProject });
    assert.equal(multi.workspace.kind, "project");
    assert.equal(await readFile(join(otherProject, "original.txt"), "utf8"), "USER_ORIGINAL");
    const turns = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const config = turns.find(
      (entry) => entry.kind === "thread/start" && entry.additionalRoots?.includes(project),
    );
    assert(config, "Selected additional project did not reach the real provider process");
    assert(config.instructions.includes(otherProject) && config.instructions.includes(project));
    pass("系统文件夹选择、多项目保存、默认原目录执行及原会话保留", multi);
    for (const scenario of [
      { scenario: "enter", theme: "light" },
      { scenario: "drop-cancel", theme: "dark" },
      { scenario: "delete", theme: "light" },
      { scenario: "column", theme: "light" },
      { scenario: "outside", theme: "dark", width: 1050 },
      { scenario: "escape", theme: "dark", width: 1050, reduce: true },
      { scenario: "running", theme: "light" },
    ]) {
      const drag = await rpc("fileActionsPrepareDrag", scenario);
      const cancel = ["enter", "escape"].includes(scenario.scenario);
      const result = await Promise.allSettled([
        execute(
          "swift",
          [
            resolve("scripts/fixtures/task-board-input.swift"),
            String(native.pid),
            ...drag.coordinates.map(String),
            cancel ? "--hold-cancel" : "--hold",
          ],
          { timeout: 30000 },
        ),
        rpc("fileActionsInspectDrag", drag),
      ]);
      for (const entry of result) if (entry.status === "rejected") throw entry.reason;
      pass("真实鼠标拖动反馈：" + scenario.scenario, result[1].value);
      pass(
        "松手/取消及原生任务结果：" + scenario.scenario,
        await rpc("fileActionsFinishDrag", drag),
      );
    }
    for (const theme of ["light", "dark"])
      for (const width of [1440, 1050])
        pass(
          "项目表单布局：" + theme + " " + width,
          await rpc("fileActionsLayout", { theme, width }),
        );
  } finally {
    await record("stop");
  }
}
