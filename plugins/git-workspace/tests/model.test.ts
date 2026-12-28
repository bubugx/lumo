import test from "node:test";
import assert from "node:assert/strict";
import { graphRows } from "@lumo/ui/git-graph";
import { changes, hostedRemote, operationFailure, operationSuccess } from "../src/git.ts";

test("Git results summarize user-visible changes and keep command output in the disclosure", () => {
  const message = [
    "Updating e39caea5..3137526a",
    "Fast-forward",
    " src/transfer.ts | 78 +++++++++++++++++++++++++++++++++++++",
    " 6 files changed, 321 insertions(+), 12 deletions(-)",
  ].join("\n");
  assert.deepEqual(operationSuccess({ message }, "pull"), {
    title: "已拉取上游更新",
    description: "6 个文件有变更 · 新增 321 行 · 删除 12 行",
    details: message,
  });
  assert.equal(
    operationSuccess({ message: "Already up to date." }, "pull").title,
    "当前分支已是最新",
  );
  assert.equal(
    operationSuccess({ message: "Everything up-to-date" }, "push").title,
    "远端分支已是最新",
  );
  assert.equal(
    operationSuccess({ message: "No local changes to save" }, "stashSave").title,
    "没有需要保存的本地更改",
  );
  assert.equal(operationSuccess({}, "switch", { branch: "feature/ui" }).description, "feature/ui");
  assert.equal(
    operationSuccess({ message: "1 file changed, 2 deletions(-)" }, "commit").description,
    "1 个文件有变更 · 删除 2 行",
  );
  assert.equal(
    operationSuccess({ message: "Some unrecognized Git output" }, "merge").title,
    "分支已合并",
  );
});

test("remote errors show a short actionable summary and retain the original diagnostic separately", () => {
  const raw =
    "Connection to 20.247.166.64 port 22 timed out\nfatal: Could not read from remote repository.";
  const result = operationFailure(new Error(raw), "fetch");
  assert.equal(result.title, "获取远端更新失败");
  assert.match(result.description, /超时/);
  assert.equal(result.details, raw);
  assert.match(operationFailure("Permission denied (publickey)", "push").description, /SSH 密钥/);
  assert.match(
    operationFailure("branch is not fully merged", "branchDelete").description,
    /尚未合并/,
  );
});

test("graph keeps merge parents on separate lanes and joins both arms at a common ancestor", () => {
  const [merge, side, main, root] = graphRows([
    { sha: "merge", parents: ["main", "side"] },
    { sha: "side", parents: ["root"] },
    { sha: "main", parents: ["root"] },
    { sha: "root", parents: [] },
  ]);
  assert.equal(merge.edges.length, 2);
  assert.notEqual(merge.edges[0].to, merge.edges[1].to);
  assert.notEqual(side.column, main.column);
  assert.ok(main.edges.some((edge) => edge.to === root.column));
  assert.equal(root.edges.filter((edge) => edge.top).length, 1);
});

test("working tree separates indexed changes and hosted remotes omit URL credentials", () => {
  const mixed = { index: "M", tree: "M" };
  const untracked = { index: "?", tree: "?" };
  const conflict = { index: "U", tree: "U", conflict: true };
  assert.deepEqual(changes([mixed, untracked, conflict]), {
    index: [mixed],
    tree: [mixed, untracked, conflict],
  });
  assert.equal(
    hostedRemote([{ name: "origin", url: "git@gitlab.com:group/app.git" }]),
    "https://gitlab.com/group/app.git",
  );
  assert.equal(
    hostedRemote([
      { name: "origin", url: "https://user:token@git.example:8443/group/app.git?q=secret" },
    ]),
    "https://git.example:8443/group/app.git",
  );
  assert.equal(hostedRemote([{ name: "origin", url: "/tmp/origin.git" }]), "");
});
