import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  terminalStates,
  validateServer,
  environmentMembers,
} from "../src/model.js";
test("environment presentation keeps configured node roles and missing connections visible", () => {
  const members = environmentMembers(
    {
      members: [
        { serverId: "a", role: "control-plane" },
        { serverId: "b", role: "worker" },
      ],
    },
    [{ id: "a", name: "node" }],
  );
  assert.equal(members[0].server.name, "node");
  assert.equal(members[1].server, undefined);
  assert.equal(members[1].role, "worker");
});
test("connection form requires confirmed host identity and valid port", () => {
  const s = {
    name: "prod",
    host: "server.example",
    username: "ops",
    port: 22,
    fingerprint: "",
  };
  assert.match(validateServer(s), /指纹/);
  assert.equal(validateServer({ ...s, fingerprint: "confirmed" }), "");
  assert.match(validateServer({ ...s, port: 0 }), /端口/);
});
test("failed, cancelled and interrupted jobs stop running indicators", () => {
  for (const s of [
    "failed",
    "cancelled",
    "timed_out",
    "interrupted",
    "succeeded",
  ])
    assert(terminalStates.has(s));
  for (const s of ["queued", "running", "cancelling"])
    assert(!terminalStates.has(s));
});
test("distribution metadata and declared tools remain consistent", async () => {
  const manifest = JSON.parse(
      await readFile(new URL("../lumo.plugin.json", import.meta.url)),
    ),
    pkg = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url)),
    );
  assert.deepEqual(pkg.lumo.manifest, manifest);
  assert(manifest.permissions.includes("deploy.manage"));
  assert.equal(manifest.contributes.agentTools.length, 10);
  assert(
    !manifest.contributes.agentTools.some((t) =>
      ["deploy.bind", "deploy.server_save", "deploy.fingerprint"].includes(
        t.method,
      ),
    ),
  );
  assert(
    manifest.contributes.agentTools.some((t) => t.method === "deploy.transfer"),
  );
});

test("late history responses cannot turn completed work back into running", async () => {
  const { mergeJob } = await import("../src/model.js");
  const complete = { id: "a", status: "failed", exitCode: 7 };
  assert.deepEqual(
    mergeJob(complete, { id: "a", status: "running" }),
    complete,
  );
  assert.equal(
    mergeJob(complete, { id: "b", status: "queued" }).status,
    "queued",
  );
});
