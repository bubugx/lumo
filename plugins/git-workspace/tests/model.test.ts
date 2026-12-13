import test from "node:test";
import assert from "node:assert/strict";
import { graphRows } from "../src/graph.ts";
import { changes, hostedRemote, operationFailure } from "../src/git.ts";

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
