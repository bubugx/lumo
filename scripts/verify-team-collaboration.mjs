// Exercise the production Host RPCs through an actual relay and separate databases.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { crc32 } from "node:zlib";
import { createApp } from "../apps/server/src/app.ts";
import { teamChatFileLimit } from "../packages/protocol/team-chat.ts";
import { LocalRelayRouter } from "../apps/server/src/relay-router.ts";

const root = await mkdtemp(join(tmpdir(), "lumo-team-edge-"));
const binary = resolve(
  process.env.LUMO_HEADLESS_BINARY || "apps/desktop/src-tauri/target/debug/lumo",
);
const database = join(root, "relay.sqlite");
class ObservedRelay extends LocalRelayRouter {
  packets = 0;
  faults = new Map();

  async join(room, role, ...args) {
    const handle = await super.join(room, role, ...args);
    return {
      ...handle,
      send: async (packet) => {
        if (room.startsWith("edge:") && packet.type === "packet") this.packets++;
        const fault = packet.type === "packet" && this.faults.get(room);
        if (fault) {
          if (role === "mobile") fault.requested = true;
          else if (fault.release) fault.newHint = true;
          else if (fault.requested) {
            fault.release = () => handle.send(packet);
            return;
          }
        }
        return handle.send(packet);
      },
    };
  }

  connectedEdges() {
    return [...this.rooms]
      .filter(([room, slots]) => room.startsWith("edge:") && slots.desktop && slots.mobile)
      .map(([room]) => room);
  }
}
const observedRelay = new ObservedRelay();
const service = await createApp({ database, relayRouter: observedRelay });
const nodes = [];

async function launch(name) {
  const directory = join(root, name);
  await mkdir(directory, { recursive: true });
  const child = spawn(binary, ["--headless-host"], {
    env: { ...process.env, LUMO_HOST_DATA_ROOT: directory, DISPLAY: "", WAYLAND_DISPLAY: "" },
  });
  const exit = once(child, "exit");
  const node = { child, directory, exit, logs: "" };
  nodes.push(node);
  child.stdout.on("data", (data) => {
    node.logs += data;
  });
  child.stderr.on("data", (data) => {
    node.logs += data;
  });
  let error;
  child.once("error", (value) => {
    error = value;
  });
  for (let attempt = 0; attempt < 240; attempt++) {
    if (error) throw error;
    if (child.exitCode !== null) throw new Error(node.logs || `Host exited with ${child.exitCode}`);
    const raw = await readFile(join(directory, "host-runtime/endpoint.json"), "utf8").catch(
      () => "",
    );
    if (raw && JSON.parse(raw).pid === child.pid) {
      node.endpoint = JSON.parse(raw);
      return node;
    }
    await delay(50);
  }
  throw new Error(`Host endpoint unavailable: ${node.logs}`);
}

async function rpc(node, method, params = {}) {
  const { port, host, token } = node.endpoint;
  const socket = createConnection({ host, port });
  socket.setTimeout(30_000, () => socket.destroy(new Error(`RPC timed out: ${method}`)));
  try {
    await once(socket, "connect");
    const body = Buffer.from(JSON.stringify({ id: randomUUID(), method, params, token }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    socket.write(Buffer.concat([length, body]));
    let data = Buffer.alloc(0);
    for await (const part of socket) {
      data = Buffer.concat([data, part]);
      if (data.length >= 4 && data.length >= 4 + data.readUInt32BE()) {
        const response = JSON.parse(data.subarray(4, 4 + data.readUInt32BE()));
        if (response.error) throw new Error(response.error);
        return response.result;
      }
    }
    throw new Error(`Host closed before its response: ${method}`);
  } finally {
    socket.destroy();
  }
}

const state = (node, refresh = false) => rpc(node, "collaboration.state", { refresh });
const setEnabled = (node, enabled) => rpc(node, "collaboration.set_enabled", { enabled });
const command = (node, action, input, commandId = randomUUID(), localId) =>
  rpc(node, "collaboration.command", { request: { ...input, action, commandId }, localId });
const chat = (node, teamId, before) => rpc(node, "collaboration.chat.state", { teamId, before });
const post = (node, teamId, text, fields = {}) =>
  rpc(node, "collaboration.chat.send", {
    teamId,
    draft: { commandId: randomUUID(), text, mentions: [], ...fields },
  });
const context = (node, action, taskId, input = {}) =>
  rpc(node, "collaboration.context", { ...input, action, taskId });
const taskOf = (state, id) => {
  const task = state.tasks.find((task) => task.id === id);
  assert(task, `Missing task ${id}`);
  return task;
};
async function update(node, action, id, input = {}) {
  const task = taskOf(await state(node, true), id);
  return command(node, action, { taskId: id, revision: task.revision, ...input });
}
async function cachedTask(node, id, stage, minRevision = 0) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const task = (await state(node)).tasks.find((entry) => entry.id === id);
    if (task && task.revision >= minRevision && (stage === undefined || task.stage === stage))
      return task;
    await delay(50);
  }
  throw Error(`Task ${id} did not update through the relay to ${stage || "the local cache"}`);
}

async function waitForRelay(predicate, timeout = 8_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  }
  throw Error("Expected notification traffic did not reach the relay");
}

async function finishPushedTask(sender, recipient, id) {
  const offered = await cachedTask(recipient, id, "offered");
  const accepted = await command(recipient, "accept", { taskId: id, revision: offered.revision });
  await command(recipient, "deliver", {
    taskId: id,
    revision: taskOf(accepted.state, id).revision,
    summary: "Verified the assignment in the local cache",
    artifacts: [],
  });
  const delivery = await cachedTask(sender, id, "review");
  await command(sender, "review", {
    taskId: id,
    revision: delivery.revision,
    version: 1,
    verdict: "accept",
  });
  await cachedTask(recipient, id, "done");
}
function insertNote(node, id, text) {
  const database = new DatabaseSync(join(node.directory, "host-runtime", "host.sqlite"), {
    timeout: 3_000,
  });
  try {
    const at = Date.now();
    database
      .prepare("INSERT INTO task_inbox_timeline VALUES(?,?,?,?,'note',?)")
      .run(
        id,
        "note/test",
        at,
        at,
        JSON.stringify({ kind: "note", revision: 1, text, editedAt: null }),
      );
  } finally {
    database.close();
  }
}

function configureDirectExecution(db, enabled = true) {
  // Acceptance creates the local task and can start scheduling immediately.
  db.prepare("INSERT OR REPLACE INTO task_defaults_settings VALUES (1,1,?)").run(
    JSON.stringify({ revision: 1, agentId: "codex", permissionMode: "ask", roleMode: "direct" }),
  );
  db.prepare("INSERT OR REPLACE INTO task_automation_settings VALUES (1,1,?)").run(
    JSON.stringify({
      revision: 1,
      enabled,
      concurrency: 1,
      rules: "",
      notificationChannelIds: [],
      columns: [],
    }),
  );
}

async function verifyChat({ owner, worker, observer, teamId, ownerId, workerId, separateId }) {
  await state(worker, true);
  assert.deepEqual((await chat(worker, teamId)).messages, []);
  await assert.rejects(post(owner, separateId, "Outside my team"), /不可访问/);
  await assert.rejects(post(worker, teamId, " "), /有效的群消息/);
  const chatId = randomUUID();
  await post(worker, teamId, "Shared hello", { commandId: chatId, mentions: [ownerId] });
  await state(worker, true);
  await post(worker, teamId, "Shared hello", { commandId: chatId, mentions: [ownerId] });
  await state(worker, true);
  await state(observer, true);
  const delivered = (await chat(owner, teamId)).messages.filter(({ id }) => id === chatId);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].author, workerId);
  assert.deepEqual(delivered[0].mentions, [ownerId]);
  assert.equal((await chat(owner, teamId)).unread[teamId], 1);
  await rpc(owner, "collaboration.chat.read", { teamId, seq: delivered[0].seq });
  assert.equal((await chat(owner, teamId)).unread[teamId], 0);
  assert.deepEqual(
    (await chat(observer, teamId)).messages.map(({ id }) => id),
    [chatId],
  );
  assert.deepEqual((await chat(worker, separateId)).messages, []);
  await post(owner, teamId, "Acknowledged", { replyTo: chatId });
  await state(owner, true);
  await state(worker, true);
  assert.equal((await chat(worker, teamId)).messages.at(-1).replyTo, chatId);
  assert.deepEqual((await chat(worker, teamId, delivered[0].seq)).messages, []);
  // The sending Host persists work even while the authoritative edge is unavailable.
  await setEnabled(owner, false);
  const queuedId = randomUUID();
  await post(worker, teamId, "Queued with authority disconnected", { commandId: queuedId });
  assert.equal((await chat(worker, teamId)).pending.find(({ id }) => id === queuedId).error, null);
  await setEnabled(owner, true);
  await state(owner, true);
  await state(worker, true);
  assert.equal((await chat(owner, teamId)).messages.filter(({ id }) => id === queuedId).length, 1);
  assert.equal(
    (await chat(worker, teamId)).pending.some(({ id }) => id === queuedId),
    false,
  );
  console.log(
    "Verified group messages, replies, mentions, cursor isolation, read tracking, and offline send recovery over the relay.",
  );
  const image =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/8Gk3WQAAAABJRU5ErkJggg==";
  const largeFile = Buffer.alloc(
    teamChatFileLimit - Buffer.byteLength(image, "base64"),
    0x5a,
  ).toString("base64");
  await assert.rejects(
    post(worker, teamId, "", {
      files: [
        { name: "too-large.bin", data: Buffer.alloc(teamChatFileLimit + 1).toString("base64") },
      ],
    }),
    /超过 2 MiB/,
  );
  const attachmentId = randomUUID();
  await post(worker, teamId, "", {
    commandId: attachmentId,
    files: [
      { name: "check.png", data: image },
      { name: "report.txt", data: largeFile },
    ],
  });
  await state(worker, true);
  await state(observer, true);
  const attachmentMessage = (await chat(observer, teamId)).messages.find(
    ({ id }) => id === attachmentId,
  );
  assert(
    attachmentMessage,
    JSON.stringify({
      authoritative: (await chat(owner, teamId)).messages.find(({ id }) => id === attachmentId),
      pending: (await chat(worker, teamId)).pending.find(({ id }) => id === attachmentId),
    }),
  );
  assert.deepEqual(
    attachmentMessage.attachments.map(({ name, mime }) => [name, mime]),
    [
      ["check.png", "image/png"],
      ["report.txt", "application/octet-stream"],
    ],
  );
  const getFile = (node, teamId, messageId, file) =>
    rpc(node, "collaboration.chat.file", { teamId, messageId, file });
  assert.equal((await getFile(observer, teamId, attachmentId, 0)).data, image);
  assert.equal((await getFile(observer, teamId, attachmentId, 1)).data, largeFile);
  await assert.rejects(getFile(worker, separateId, attachmentId, 1), /不可访问/);
  await assert.rejects(getFile(observer, teamId, attachmentId, 2), /不可访问/);
  console.log(
    "Verified separate binary chunks, image MIME, exact file bytes and download authorization.",
  );

  const lastRead = (await chat(worker, teamId)).messages.at(-1).seq;
  await rpc(worker, "collaboration.chat.read", { teamId, seq: lastRead });
  await rpc(worker, "host.shutdown");
  await worker.exit;
  const offlineTask = (
    await command(owner, "create-task", {
      teamId,
      title: "Offline assignment",
      instruction: "TASK_OFFLINE_TEAM",
      assignee: workerId,
    })
  ).result.taskId;
  await post(owner, teamId, "Message while worker was offline", {
    taskRefs: [offlineTask],
    files: [
      {
        name: "offline.txt",
        data: Buffer.from("Message and attachment recovered").toString("base64"),
      },
    ],
  });
  await state(owner, true);
  const workerConfig = join(worker.directory, "workspace.json");
  const workspace = JSON.parse(
    await readFile(workerConfig, "utf8").catch((error) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    }),
  );
  const executionLog = join(worker.directory, "offline-execution.jsonl");
  await writeFile(
    workerConfig,
    JSON.stringify({
      ...workspace,
      agents: [
        {
          id: "codex",
          name: "Offline test fixture",
          command: process.execPath,
          protocol: "codex",
          args: [resolve("apps/desktop/tests/fixtures/queue-peer.mjs")],
          env: { LUMO_QA_QUEUE_LOG: executionLog },
        },
      ],
    }),
  );
  const settingsDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"));
  try {
    configureDirectExecution(settingsDb);
  } finally {
    settingsDb.close();
  }
  worker = await launch("worker");
  let reconnected;
  let recovered;
  for (let attempt = 0; attempt < 75; attempt++) {
    reconnected = await state(worker);
    recovered = (await chat(worker, teamId)).messages.at(-1);
    if (
      recovered?.text === "Message while worker was offline" &&
      reconnected.tasks.some(({ id }) => id === offlineTask)
    )
      break;
    await delay(200);
  }
  assert.equal(reconnected.enabled, true);
  assert.equal(reconnected.memberId, workerId);
  assert.equal(recovered?.text, "Message while worker was offline");
  assert.equal((await chat(worker, teamId)).unread[teamId], 1);
  assert.deepEqual(recovered.taskRefs, [offlineTask]);
  assert.equal(
    Buffer.from((await getFile(worker, teamId, recovered.id, 0)).data, "base64").toString(),
    "Message and attachment recovered",
  );
  assert.equal(taskOf(reconnected, offlineTask).stage, "offered");
  assert.equal(
    reconnected.bindings.some(({ taskId }) => taskId === offlineTask),
    false,
  );
  const received = await update(worker, "accept", offlineTask);
  const execution = received.state.bindings.find(({ taskId }) => taskId === offlineTask);
  assert(execution);
  const executionDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"));
  try {
    let native;
    for (let attempt = 0; attempt < 100; attempt++) {
      native = JSON.parse(
        executionDb.prepare("SELECT document FROM task_inbox WHERE id=?").get(execution.localId)
          .document,
      );
      if (native.stage === "review") break;
      await delay(220);
    }
    assert.equal(native.stage, "review", JSON.stringify(native));
    assert.equal(native.automation?.roleMode, "direct");
    assert.equal(native.management.attempt, 1);
    const launches = (await readFile(executionLog, "utf8")).trim().split("\n").map(JSON.parse);
    assert.equal(
      launches.filter(({ kind, task }) => kind === "turn" && task === "TASK_OFFLINE_TEAM").length,
      1,
    );
    const events = (await rpc(worker, "event.replay", { cursor: 0, limit: 500 })).events;
    assert(
      events.some(
        (event) =>
          event.kind === "agent.text" &&
          event.data.text === "NATIVE_QUEUE_RESULT_TASK_OFFLINE_TEAM",
      ),
    );
  } finally {
    executionDb.close();
  }
  await update(worker, "deliver", offlineTask, {
    summary: "Fixture produced execution receipt",
    artifacts: [],
  });
  await update(owner, "review", offlineTask, { version: 1, verdict: "accept" });
  console.log(
    "Verified an assignment and attachment submitted while the recipient was offline, intake after restart and a single native CLI execution after acceptance.",
  );
  await command(owner, "remove-member", { teamId, memberId: workerId });
  await state(worker, true);
  await assert.rejects(chat(worker, teamId), /不可访问/);
  await assert.rejects(getFile(worker, teamId, recovered.id, 0), /不可访问/);
}

async function verifyReplies({ owner, worker, teamId, workerId, separateId }) {
  const requests = [];
  const model = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(request);
    const input = request.messages.at(-1).content;
    const { request: query } = JSON.parse(typeof input === "string" ? input : input[0].text);
    const content = query.includes("自动整理验收")
      ? JSON.stringify({
          summary: "需要补齐窄窗口的验收记录。",
          tasks: [
            { title: "补齐窄窗口验收", instruction: "核对讨论输入框位置，并附一张验收截图。" },
            { title: "Shared onboarding", instruction: "Use the existing onboarding task." },
          ],
        })
      : query.includes("OUT_OF_SCOPE")
        ? "SKIP"
        : "Verified only the shared task status.";
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      }),
    );
  });
  await new Promise((done) => model.listen(0, "127.0.0.1", done));
  try {
    const profileId = "team-reply-model";
    const credential =
      createHash("sha256")
        .update("model:" + profileId)
        .digest("hex") + ".json";
    await Promise.all(
      [owner, worker].map(async ({ directory }) => {
        await mkdir(join(directory, "credentials"), { recursive: true });
        await writeFile(
          join(directory, "credentials", credential),
          JSON.stringify({ value: "fixture-only" }),
        );
        await writeFile(
          join(directory, "workspace.json"),
          JSON.stringify({
            profiles: [
              {
                id: profileId,
                name: "QA",
                protocol: "openai",
                model: "qa",
                baseUrl: "http://127.0.0.1:" + model.address().port + "/v1",
              },
            ],
            sessions: [{ id: "private-session", name: "PRIVATE_CONVERSATION_SENTINEL" }],
          }),
        );
      }),
    );
    const config = (node, teamId, settings) =>
      rpc(node, "collaboration.chat.reply_settings", { teamId, settings });
    assert.deepEqual(await config(worker, teamId), { enabled: false, profileId: "" });
    await config(worker, teamId, { enabled: false, profileId });

    const assigned = await command(owner, "create-task", {
      teamId,
      assignee: workerId,
      title: "Shared onboarding",
      instruction: "PRIVATE_TASK_DETAIL_SENTINEL",
    });
    const taskId = assigned.result.taskId;
    const rootMessage = randomUUID();
    const disabled = randomUUID();
    await post(owner, teamId, "Shared discussion", { commandId: rootMessage, taskRefs: [taskId] });
    await post(owner, teamId, "DISABLED_REQUEST", {
      commandId: disabled,
      replyTo: rootMessage,
      mentions: [workerId],
    });
    await state(owner, true);
    await state(worker, true);
    assert.deepEqual(await config(worker, teamId, { enabled: true, profileId }), {
      enabled: true,
      profileId,
    });
    assert.deepEqual(await config(worker, separateId), { enabled: false, profileId: "" });
    await assert.rejects(config(owner, separateId), /不可访问/);
    const noTask = randomUUID();
    const implicit = randomUUID();
    const explicit = randomUUID();
    await post(owner, teamId, "NO_TASK_REQUEST", { commandId: noTask, mentions: [workerId] });
    await post(owner, teamId, "What is the assignment status?", {
      commandId: implicit,
      mentions: [workerId],
      messageRefs: [rootMessage],
    });
    await post(owner, teamId, "OUT_OF_SCOPE request for outside files", {
      commandId: explicit,
      agentTarget: workerId,
      taskRefs: [taskId],
    });
    await config(owner, teamId, { enabled: false, profileId });
    const lumo = randomUUID();
    await post(owner, teamId, "Only summarize this thread", {
      commandId: lumo,
      agentTarget: "lumo",
      replyTo: rootMessage,
    });
    await state(owner, true);
    let replies;
    for (let attempt = 0; attempt < 210; attempt++) {
      replies = (await chat(owner, teamId)).messages.filter(({ agent }) => agent);
      if (requests.length >= 3 && replies.length >= 2) break;
      await delay(200);
    }
    assert.deepEqual(
      replies.map(({ agent, replyTo }) => [agent, replyTo]).sort(),
      [
        ["lumo", lumo],
        ["member", implicit],
      ],
      JSON.stringify(requests.map(({ messages }) => messages.at(-1))),
    );
    assert.equal(replies.find(({ agent }) => agent === "member").author, workerId);
    const memberRequests = requests.filter((request) =>
      JSON.stringify(request.messages[0]).includes("public team-chat"),
    );
    assert.equal(memberRequests.length, 2);
    const memberData = JSON.stringify(memberRequests);
    assert.match(memberData, /Shared onboarding/);
    assert.match(memberData, /Shared discussion/);
    assert.doesNotMatch(memberData, /PRIVATE_|DISABLED_REQUEST|NO_TASK_REQUEST/);
    assert(requests.every(({ tools, tool_choice }) => !tools?.length && !tool_choice));
    await state(worker, true);
    const replica = (await chat(worker, teamId)).messages;
    assert.equal(replica.find(({ id }) => id === implicit).messageRefs[0], rootMessage);
    assert.equal(
      replica.filter(({ replyTo, agent }) => replyTo === implicit && agent === "member").length,
      1,
    );
    assert.equal(replica.find(({ replyTo }) => replyTo === lumo).agent, "lumo");
    const create = randomUUID();
    const query = "请自动整理验收群聊，创建团队任务。";
    await post(worker, teamId, query, { commandId: create, agentTarget: "lumo" });
    let taskReply;
    for (let attempt = 0; attempt < 160; attempt++) {
      taskReply = (await chat(owner, teamId)).messages.find(
        ({ agent, replyTo }) => agent === "lumo" && replyTo === create,
      );
      if (taskReply) break;
      await delay(200);
    }
    assert(taskReply, "Lumo should confirm creation in the original chat");
    assert.equal(taskReply.author, workerId);
    assert.match(taskReply.text, /已创建 1 项团队任务，关联 1 项已有任务/);
    const shared = (await state(owner)).tasks.filter(({ title }) => title === "补齐窄窗口验收");
    assert.equal(shared.length, 1);
    assert.equal(shared[0].assignee, workerId);
    assert.equal(shared[0].stage, "ready");
    assert.deepEqual(taskReply.taskRefs, [shared[0].id, taskId]);
    await post(worker, teamId, query, { commandId: create, agentTarget: "lumo" });
    const received = await state(worker, true);
    assert.equal(received.tasks.filter(({ title }) => title === "补齐窄窗口验收").length, 1);
    assert.equal(
      taskOf(received, shared[0].id).instruction,
      "核对讨论输入框位置，并附一张验收截图。",
    );
    assert(received.bindings.some((binding) => binding.taskId === shared[0].id));
    assert.equal(
      (await chat(worker, teamId)).messages.filter(({ replyTo }) => replyTo === create).length,
      1,
    );
    await config(worker, teamId, { enabled: false, profileId });
    assert.equal((await config(worker, teamId)).enabled, false);
    console.log(
      "Verified member opt-in, scoped model input, summary-only replies, and automatic team task creation with a synced chat receipt.",
    );
  } finally {
    await new Promise((done) => model.close(done));
  }
}

async function verifyDeferredRetirement(owner, teamId, ownerId) {
  const created = await command(owner, "create-task", {
    teamId,
    assignee: ownerId,
    title: "Withdraw during workspace cleanup",
    instruction: "Wait for the local workspace to finish saving",
  });
  const taskId = created.result.taskId;
  const local = created.state.bindings.find((binding) => binding.taskId === taskId).localId;
  const db = new DatabaseSync(join(owner.directory, "host-runtime", "host.sqlite"), {
    timeout: 3_000,
  });
  try {
    const workspace = db.prepare(
      "UPDATE task_inbox SET document=json_set(document,'$.management.workspace',json(?)) WHERE id=?",
    );
    workspace.run(
      JSON.stringify({
        path: "",
        source: "",
        kind: "project",
        outputRoot: "",
        status: "releasing",
      }),
      local,
    );
    const receipt = await command(owner, "withdraw", {
      taskId,
      revision: taskOf(created.state, taskId).revision,
    });
    assert.match(receipt.state.error, /工作区正在保存或恢复/);
    assert.equal(taskOf(receipt.state, taskId).assignee, "");
    assert(receipt.state.bindings.some((binding) => binding.localId === local));
    workspace.run("null", local);
    // Read only the cache. A local retry must finish cleanup and clear its own warning.
    const deadline = Date.now() + 16_000;
    let view = await state(owner);
    while (
      (view.bindings.some((binding) => binding.localId === local) || view.error) &&
      Date.now() < deadline
    ) {
      await delay(100);
      view = await state(owner);
    }
    assert(!view.bindings.some((binding) => binding.localId === local));
    assert.equal(view.error, undefined);
    assert.equal(view.connected, true);
  } finally {
    db.close();
  }
}

async function verifyAssignmentChanges({
  owner,
  worker,
  observer,
  workerId,
  observerId,
  teamId,
  workerChannel,
}) {
  const commandId = randomUUID();
  const created = await command(owner, "create-task", {
    teamId,
    assignee: workerId,
    title: "Team handoff",
    instruction: "TASK_HOLD",
  });
  const id = created.result.taskId;
  const offered = await cachedTask(worker, id, "offered");
  const workerDatabase = join(worker.directory, "host-runtime", "host.sqlite");
  const db = new DatabaseSync(workerDatabase, { timeout: 3_000 });
  try {
    configureDirectExecution(db, false);
    const received = await command(worker, "accept", { taskId: id, revision: offered.revision });
    const oldLocal = received.state.bindings.find(({ taskId }) => taskId === id).localId;
    const native = () =>
      JSON.parse(db.prepare("SELECT document FROM task_inbox WHERE id=?").get(oldLocal).document);
    assert.equal(native().automation?.roleMode, "direct");
    // Finish acceptance before scheduling. An unrelated queue event wakes only
    // the scheduler, so the sender must learn about dispatch from the task itself.
    await cachedTask(owner, id, "ready");
    configureDirectExecution(db);
    await rpc(worker, "run.submit", { workspaceId: "", agentId: "codex", text: "TASK_WAKE" });
    const running = await cachedTask(owner, id, "running").catch((error) => {
      throw new Error(`${error.message}. Local task: ${JSON.stringify(native())}`, {
        cause: error,
      });
    });
    const executionLog = join(worker.directory, "assignment-execution.jsonl");
    for (let i = 0; i < 70; i++) {
      if ((await readFile(executionLog, "utf8").catch(() => "")).includes('"task":"TASK_HOLD"'))
        break;
      await delay(100);
    }
    assert.match(await readFile(executionLog, "utf8"), /"task":"TASK_HOLD"/);
    await assert.rejects(
      command(observer, "assign", { taskId: id, revision: running.revision, assignee: observerId }),
      /不允许/,
    );
    await assert.rejects(
      command(worker, "withdraw", { taskId: id, revision: running.revision }),
      /不允许/,
    );
    await assert.rejects(
      command(worker, "delete-task", { taskId: id, teamId, revision: running.revision }),
      /不允许/,
    );
    const session = native().sessionId;
    const transfer = await command(owner, "assign", {
      taskId: id,
      revision: running.revision,
      assignee: observerId,
    });
    assert.equal(taskOf(transfer.state, id).stage, "offered");
    const newOffer = await cachedTask(observer, id, "offered");
    assert.equal(newOffer.assignee, observerId);
    assert(!(await state(observer)).bindings.some((binding) => binding.taskId === id));
    let revoked;
    for (let i = 0; i < 100; i++) {
      revoked = (await state(worker)).tasks.find(
        (task) => task.id === id && task.assignee === observerId,
      );
      if (revoked) break;
      await delay(100);
    }
    assert(revoked);
    assert.equal(revoked.summaryOnly, true);
    assert.equal(revoked.instruction, "");
    for (
      let i = 0;
      i < 100 && db.prepare("SELECT 1 FROM task_inbox WHERE id=?").get(oldLocal);
      i++
    ) {
      await delay(100);
    }
    assert.equal(db.prepare("SELECT 1 FROM task_inbox WHERE id=?").get(oldLocal), undefined);
    assert.equal(
      db
        .prepare(
          "SELECT count(*) AS n FROM host_commands WHERE session_id=? AND kind='agent.run' AND status IN ('accepted','running')",
        )
        .get(session).n,
      0,
    );
    assert(!(await state(worker)).bindings.some((binding) => binding.taskId === id));
    await assert.rejects(
      command(worker, "progress", { taskId: id, revision: newOffer.revision, stage: "running" }),
      /不允许/,
    );
    await assert.rejects(
      command(owner, "withdraw", { taskId: id, revision: running.revision }),
      /版本已更新/,
    );

    const accepted = await command(observer, "accept", { taskId: id, revision: newOffer.revision });
    const newLocal = accepted.state.bindings.find(({ taskId }) => taskId === id).localId;
    assert.notEqual(newLocal, oldLocal);
    const withdrawn = await update(owner, "withdraw", id);
    assert.equal(taskOf(withdrawn.state, id).assignee, "");
    assert.equal(taskOf(withdrawn.state, id).stage, "offered");
    await cachedTask(observer, id, "offered");
    assert.equal((await cachedTask(observer, id)).summaryOnly, true);
    assert(!(await state(observer)).bindings.some((binding) => binding.taskId === id));

    // A new assignment may reuse the team ID but must use a fresh execution.
    await update(owner, "assign", id, { assignee: workerId });
    const again = await cachedTask(worker, id, "offered");
    const execution = await command(worker, "accept", { taskId: id, revision: again.revision });
    const secondLocal = execution.state.bindings.find(({ taskId }) => taskId === id).localId;
    assert.notEqual(secondLocal, oldLocal);
    const secondRevision = taskOf(execution.state, id).revision;
    await observedRelay.revoke(workerChannel);
    const away = await command(owner, "assign", {
      taskId: id,
      revision: secondRevision,
      assignee: observerId,
    });
    const back = await command(owner, "assign", {
      taskId: id,
      revision: taskOf(away.state, id).revision,
      assignee: workerId,
    });
    const recovered = await cachedTask(worker, id, "offered");
    assert.equal(recovered.revision, taskOf(back.state, id).revision);
    const newExecution = await command(worker, "accept", {
      taskId: id,
      revision: recovered.revision,
    });
    const thirdLocal = newExecution.state.bindings.find(({ taskId }) => taskId === id).localId;
    assert.notEqual(thirdLocal, secondLocal);
    assert.equal(db.prepare("SELECT 1 FROM task_inbox WHERE id=?").get(secondLocal), undefined);
    const revision = taskOf(newExecution.state, id).revision;
    const before = observedRelay.rooms.get(workerChannel)?.mobile;
    await observedRelay.revoke(workerChannel);
    const deletion = { teamId, taskId: id, revision };
    const removed = await command(owner, "delete-task", deletion, commandId);
    assert.deepEqual(
      (await command(owner, "delete-task", deletion, commandId)).result,
      removed.result,
    );
    assert(!removed.state.tasks.some((task) => task.id === id));
    await waitForRelay(() => {
      const subscriber = observedRelay.rooms.get(workerChannel)?.mobile;
      return subscriber && subscriber !== before;
    }, 13_000);
    for (const node of [worker, observer]) {
      for (let i = 0; i < 100; i++) {
        const view = await state(node);
        if (
          !view.tasks.some((task) => task.id === id) &&
          !view.bindings.some((binding) => binding.taskId === id)
        )
          break;
        await delay(100);
      }
      const view = await state(node);
      assert(!view.tasks.some((task) => task.id === id));
      assert(!view.bindings.some((binding) => binding.taskId === id));
    }
    assert.equal(db.prepare("SELECT 1 FROM task_inbox WHERE id=?").get(thirdLocal), undefined);

    const memberOffer = await command(worker, "create-task", {
      teamId,
      assignee: observerId,
      title: "Delete a member's assignment",
      instruction: "Verify deletion receipts through the team owner",
    });
    const memberTask = memberOffer.result.taskId;
    const memberDelete = {
      teamId,
      taskId: memberTask,
      revision: taskOf(memberOffer.state, memberTask).revision,
    };
    const memberDeleteKey = randomUUID();
    await cachedTask(observer, memberTask, "offered");
    const memberReceipt = await command(worker, "delete-task", memberDelete, memberDeleteKey);
    assert(!memberReceipt.state.tasks.some(({ id }) => id === memberTask));
    assert.deepEqual(
      (await command(worker, "delete-task", memberDelete, memberDeleteKey)).result,
      memberReceipt.result,
    );
    console.log(
      "Verified reassignment after acceptance and execution, former assignee scope, withdrawal, offline reassignment back, owner and member deletion replay, and disconnected receiver recovery.",
    );
  } finally {
    db.close();
  }
}

async function verifyTaskDiscussions({
  owner,
  worker,
  observer,
  teamId,
  ownerId,
  workerId,
  observerId,
}) {
  const parent = await command(owner, "create-task", {
    teamId,
    assignee: ownerId,
    title: "Release validation",
    instruction: "Verify the acceptance cases",
  });
  const parentId = parent.result.taskId;
  const child = await command(owner, "create-task", {
    teamId,
    parentId,
    assignee: workerId,
    title: "Narrow-window checks",
    instruction: "Check the board in a narrow window",
  });
  const childId = child.result.taskId;
  await assert.rejects(update(observer, "accept", childId), /不允许/);
  await update(worker, "accept", childId);
  const summary = "The narrow-window run is ready for review.";
  const progressed = await update(worker, "progress", childId, {
    stage: "ready",
    summary,
  });
  const observedProgress = await cachedTask(
    observer,
    childId,
    "ready",
    taskOf(progressed.state, childId).revision,
  );
  assert.equal(observedProgress.summaryOnly, true);
  assert.equal(observedProgress.progress, summary);
  await assert.rejects(update(observer, "progress", childId, { stage: "running" }), /不允许/);
  await assert.rejects(update(observer, "assign", childId, { assignee: observerId }), /不允许/);
  await assert.rejects(context(observer, "sources", childId), /授权范围|执行节点/);
  const legacy = await update(owner, "discuss", childId, {
    title: "Check the requirement",
    anchor: "Acceptance",
    text: "Need evidence",
    blocking: true,
  });
  const threadId = taskOf(legacy.state, childId).threads[0].id;
  await update(observer, "reply", childId, { threadId, text: "I checked the narrow layout." });
  await assert.rejects(
    update(observer, "resolve", childId, { threadId, text: "Cannot close a delivery blocker" }),
    /没有确认讨论权限/,
  );
  await update(owner, "resolve", childId, { threadId, text: "Evidence attached" });

  const comment = { taskId: childId, text: "Please include the narrow-window result." };
  await assert.rejects(command(observer, "comment", { ...comment, text: "   " }), /评论内容/);
  const commentKey = randomUUID();
  const initialChat = (await chat(owner, teamId)).messages;
  const commentReceipt = await command(observer, "comment", comment, commentKey);
  const commentedTask = taskOf(commentReceipt.state, childId);
  assert.equal(commentedTask.comments.length, 1);
  assert.equal(commentedTask.comments[0].author, observerId);
  assert.equal(commentedTask.comments[0].text, comment.text);
  assert.equal(commentedTask.summaryOnly, true);
  assert.equal(commentedTask.instruction, "");
  assert.equal(commentedTask.contexts, undefined);
  assert.equal(commentedTask.progress, summary);
  assert.ok(commentedTask.events.some(({ text }) => text === "更新执行进度"));
  assert.equal(commentedTask.threads[0].conclusion, "Evidence attached");
  assert.equal(taskOf(commentReceipt.state, parentId).comments, undefined);
  const retriedComment = await command(observer, "comment", comment, commentKey);
  assert.equal(taskOf(retriedComment.state, childId).comments.length, 1);
  assert.equal(taskOf(await state(owner, true), childId).comments[0].text, comment.text);
  const reply = await command(observer, "reply-comment", {
    ...comment,
    replyTo: commentedTask.comments[0].id,
    text: "Please attach the dark theme as well.",
  });
  const syncedReply = await cachedTask(
    worker,
    childId,
    undefined,
    taskOf(reply.state, childId).revision,
  );
  assert.equal(syncedReply.comments[1].text, "Please attach the dark theme as well.");
  assert.equal(taskOf(await state(observer, true), childId).comments.length, 2);
  assert.deepEqual((await chat(owner, teamId)).messages, initialChat);

  const groupTopic = {
    taskId: childId,
    title: "Confirm test scope",
    text: "Please review the acceptance cases.",
    blocking: true,
  };
  await assert.rejects(command(observer, "discuss-in-chat", groupTopic), /阻塞讨论/);
  await assert.rejects(
    command(worker, "discuss-in-chat", { ...groupTopic, text: "a".repeat(4000) }),
    /群消息/,
  );
  assert.equal(taskOf(await state(owner), childId).threads.length, 1);
  const groupTopicId = randomUUID();
  const postedDiscussion = await command(worker, "discuss-in-chat", groupTopic, groupTopicId);
  const groupThread = taskOf(postedDiscussion.state, childId).threads[1];
  assert.equal(postedDiscussion.result.messageId, groupTopicId);
  assert.equal(groupThread.chatMessageId, groupTopicId);
  assert.equal(groupThread.blocking, true);
  assert.deepEqual(
    (await command(worker, "discuss-in-chat", groupTopic, groupTopicId)).result,
    postedDiscussion.result,
  );
  assert.equal(taskOf(await state(owner), childId).threads.length, 2);
  const syncedDiscussion = await cachedTask(
    observer,
    childId,
    undefined,
    taskOf(postedDiscussion.state, childId).revision,
  );
  assert.equal(syncedDiscussion.threads[1].chatMessageId, groupTopicId);
  await state(observer, true);
  const chatTopic = (await chat(observer, teamId)).messages.filter(({ id }) => id === groupTopicId);
  assert.equal(chatTopic.length, 1);
  assert.equal(chatTopic[0].text, "Confirm test scope\n\nPlease review the acceptance cases.");
  assert.deepEqual(chatTopic[0].taskRefs, [childId]);
  await post(observer, teamId, "Scope reviewed", { replyTo: groupTopicId });
  await state(observer, true);
  await state(owner, true);
  assert.ok((await chat(owner, teamId)).messages.some(({ replyTo }) => replyTo === groupTopicId));
  await assert.rejects(
    update(worker, "deliver", childId, { summary: "Blocked by group discussion", artifacts: [] }),
    /阻塞/,
  );
  await update(owner, "resolve", childId, { threadId: groupThread.id, text: "Scope confirmed" });
  const observerTopic = await command(observer, "discuss-in-chat", {
    ...groupTopic,
    title: "Follow-up from a team member",
    blocking: false,
  });
  const followUp = taskOf(observerTopic.state, childId).threads.find(
    (thread) => thread.chatMessageId === observerTopic.result.messageId,
  );
  assert.equal(followUp.blocking, false);
  await update(observer, "resolve", childId, { threadId: followUp.id, text: "Follow-up recorded" });
  console.log(
    "Verified notification-driven progress, comments and discussions, retries, and participant-only task actions and delivery blockers.",
  );
  await update(worker, "deliver", childId, { summary: "Validated", artifacts: [] });
  const observedDelivery = await cachedTask(observer, childId, "review");
  assert.deepEqual(observedDelivery.deliveries, []);
  assert.ok(!(await state(observer)).bindings.some(({ taskId }) => taskId === childId));
}

async function verifyCommentImages({ owner, worker, observer, teamId, workerId, observerId }) {
  const {
    result: { taskId },
  } = await command(owner, "create-task", {
    teamId,
    title: "Review image comments",
    instruction: "Private instructions",
    assignee: workerId,
  });
  await cachedTask(observer, taskId, "offered");
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII=",
    "base64",
  );
  const payload = Buffer.from(`QA\0${"x".repeat(160 * 1024)}`);
  const chunk = Buffer.alloc(12 + payload.length);
  chunk.writeUInt32BE(payload.length);
  chunk.write("tEXt", 4);
  payload.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const png = Buffer.concat([pixel.subarray(0, -12), chunk, pixel.subarray(-12)]);
  const image = { name: "layout.png", data: png.toString("base64") };
  const readImage = (node, messageId, overrideTask = taskId) =>
    rpc(node, "collaboration.comment.image", { teamId, taskId: overrideTask, messageId, file: 0 });

  const key = randomUUID();
  const input = { taskId, text: "", images: [image] };
  const receipt = await command(observer, "comment", input, key);
  const posted = taskOf(receipt.state, taskId);
  assert.equal(posted.summaryOnly, true);
  assert.equal(posted.instruction, "");
  assert.equal(posted.comments.length, 1);
  const [comment] = posted.comments;
  assert.equal(comment.author, observerId);
  assert.equal(comment.text, "");
  assert.deepEqual(comment.attachments, [
    { name: image.name, size: png.length, mime: "image/png" },
  ]);
  assert.equal(
    taskOf((await command(observer, "comment", input, key)).state, taskId).comments.length,
    1,
  );
  assert.equal(
    (await cachedTask(worker, taskId, "offered", posted.revision)).comments[0].id,
    comment.id,
  );
  assert.equal((await readImage(owner, comment.id)).data, image.data);
  assert.equal((await readImage(worker, comment.id)).data, image.data);
  await assert.rejects(readImage(worker, comment.id, randomUUID()), /不存在或不可访问/);
  await assert.rejects(
    command(observer, "comment", {
      taskId,
      text: "",
      images: [{ name: "not-image.png", data: "aGVsbG8=" }],
    }),
    /PNG/,
  );

  const replied = await command(owner, "reply-comment", {
    taskId,
    text: "Image reply",
    replyTo: comment.id,
    images: [image],
  });
  const replyTask = taskOf(replied.state, taskId);
  const reply = (await cachedTask(observer, taskId, "offered", replyTask.revision)).comments[1];
  assert.equal(reply.replyTo, comment.id);
  assert.equal(reply.text, "Image reply");
  assert.equal((await readImage(observer, reply.id)).data, image.data);
  await command(owner, "member-access", { teamId, memberId: observerId, enabled: false });
  await assert.rejects(readImage(observer, reply.id), /停用|撤销|不可访问|没有|请选择|仅/);
  console.log(
    "Verified image-only comments, image replies, automatic metadata sync, byte-for-byte reads, safe retry and membership checks.",
  );
}

async function verifyCommentExecutionContext({
  owner,
  worker,
  observer,
  teamId,
  ownerId,
  workerId,
  observerId,
}) {
  const create = async (title, assignee, parentId) =>
    (
      await command(owner, "create-task", {
        teamId,
        parentId,
        title,
        instruction: "Implement the team layout",
        assignee,
      })
    ).result.taskId;
  const parentId = await create("Layout rollout", ownerId);
  const taskId = await create("Update the tablet layout", workerId, parentId);
  await command(owner, "comment", { taskId: parentId, text: "Feedback on the parent only" });
  const opening = await command(observer, "comment", {
    taskId,
    text: "Use the compact toolbar for tablets.",
  });
  const [comment] = taskOf(opening.state, taskId).comments;
  const discussion = await update(owner, "discuss", taskId, {
    title: "Tablet layout",
    anchor: "requirements",
    text: "Confirm which layout to use.",
    blocking: false,
  });
  const [thread] = taskOf(discussion.state, taskId).threads;
  await update(owner, "resolve", taskId, {
    threadId: thread.id,
    text: "Use two columns on tablets.",
  });

  const db = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
    timeout: 3_000,
  });
  const readPromptContext = async (index) => {
    const path = join(worker.directory, "assignment-execution.jsonl");
    const prompt = await waitForRelay(async () => {
      const log = await readFile(path, "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      return log
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse)
        .filter(({ kind }) => kind === "turn")[index]?.prompt;
    }, 25_000);
    assert.doesNotMatch(prompt, /Feedback on the parent only/);
    const shared = prompt.match(/\[Lumo 团队任务共享上下文[^\n]+\]\n([^\n]+)/)?.[1];
    assert(shared, "The Agent turn must include the team task context");
    return JSON.parse(shared);
  };
  try {
    configureDirectExecution(db);
    const accepted = await update(worker, "accept", taskId);
    const { localId } = accepted.state.bindings.find((binding) => binding.taskId === taskId);
    const initial = await readPromptContext(0);
    assert.equal(initial.taskId, taskId);
    assert.equal(initial.currentTaskComments.recentComments[0].text, comment.text);
    assert.equal(initial.currentTaskComments.recentComments[0].author, observerId);
    assert.equal(
      initial.currentTaskDiscussions.threads[0].conclusion,
      "Use two columns on tablets.",
    );
    await waitForRelay(() => {
      const { document } = db.prepare("SELECT document FROM task_inbox WHERE id=?").get(localId);
      return JSON.parse(document).stage === "review";
    });
    await update(worker, "deliver", taskId, { summary: "First revision", artifacts: [] });

    const reply = await command(observer, "reply-comment", {
      taskId,
      replyTo: comment.id,
      text: "Keep the toolbar labels visible.",
    });
    await update(owner, "review", taskId, {
      version: 1,
      verdict: "rework",
      feedback: "Address the additional feedback.",
    });
    const continued = await readPromptContext(1);
    const recent = continued.currentTaskComments.recentComments;
    assert.deepEqual(
      recent.map(({ id }) => id),
      taskOf(reply.state, taskId).comments.map(({ id }) => id),
    );
    assert.equal(recent[1].replyTo, comment.id);
    assert.equal(recent[1].text, "Keep the toolbar labels visible.");
  } finally {
    db.close();
  }
  console.log(
    "Verified the Agent receives task comments and discussion conclusions on first execution, and updated replies on rework.",
  );
}

async function verifyPendingConversation({
  owner,
  worker,
  observer,
  teamId,
  workerId,
  observerId,
}) {
  const {
    result: { taskId },
  } = await command(owner, "create-task", {
    teamId,
    assignee: workerId,
    title: "Discuss before accepting the task",
    instruction: "Private instructions for the assigned member",
  });
  const pending = await cachedTask(observer, taskId, "offered");
  assert.equal(pending.summaryOnly, true);
  assert.equal(pending.instruction, "");

  const commentText = "I can review the plan before the assignee accepts.";
  const comment = await command(observer, "comment", { taskId, text: commentText });
  const commented = taskOf(comment.state, taskId);
  assert.equal(commented.comments[0].author, observerId);
  assert.equal(commented.comments[0].text, commentText);
  assert.equal(
    (await cachedTask(worker, taskId, "offered", commented.revision)).comments[0].text,
    commentText,
  );

  const discussion = await command(observer, "discuss-in-chat", {
    taskId,
    title: "Check the plan",
    text: "Let's review the plan before execution.",
    blocking: false,
  });
  const discussed = taskOf(discussion.state, taskId);
  const synced = await cachedTask(worker, taskId, "offered", discussed.revision);
  const topic = synced.threads[0];
  const discussionId = discussion.result.messageId;
  const readTopic = (node, id) =>
    rpc(node, "collaboration.chat.topics", { teamId, discussionId: id });
  const changeStatus = (node, status) =>
    update(node, "discussion-status", taskId, { threadId: topic.id, status });
  const seenInChat = async (node, id) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const room = await chat(node, teamId);
      const result =
        room.messages.find((message) => message.id === id) ??
        room.pending.find((message) => message.id === id && message.error);
      if (result) return result;
      await delay(50);
    }
    throw Error(`Group chat did not receive ${id}`);
  };
  assert.equal(topic.chatMessageId, discussionId);
  assert.equal(topic.messages[0].author, observerId);
  assert.equal(topic.blocking, false);
  assert.equal(topic.status, "active");
  for (const node of [owner, worker]) {
    const message = await seenInChat(node, discussionId);
    assert.equal(message.author, observerId);
    assert.deepEqual(message.discussion, {
      title: "Check the plan",
      text: "Let's review the plan before execution.",
      taskId,
      taskTitle: pending.title,
    });
    assert.deepEqual(await readTopic(node), { messageIds: [discussionId] });
  }

  const replyId = randomUUID();
  const nestedId = randomUUID();
  const otherId = randomUUID();
  await post(worker, teamId, "The plan looks good", { commandId: replyId, replyTo: discussionId });
  await seenInChat(owner, replyId);
  await post(owner, teamId, "Document the result", { commandId: nestedId, replyTo: replyId });
  await post(owner, teamId, "A separate room message", { commandId: otherId });
  await seenInChat(observer, otherId);
  assert.deepEqual(
    (await readTopic(observer, discussionId)).messages.map(({ id }) => id),
    [replyId, nestedId],
  );
  await assert.rejects(readTopic(observer, otherId), /讨论不可访问/);

  await assert.rejects(changeStatus(worker, "paused"), /发起人或团队管理员/);
  const paused = await changeStatus(observer, "paused");
  const pausedOnWorker = await cachedTask(
    worker,
    taskId,
    "offered",
    taskOf(paused.state, taskId).revision,
  );
  assert.equal(pausedOnWorker.threads[0].status, "paused");
  const pausedReply = randomUUID();
  await post(worker, teamId, "Reply to a paused discussion", {
    commandId: pausedReply,
    replyTo: nestedId,
  });
  assert.match((await seenInChat(worker, pausedReply)).error, /讨论已暂停/);
  await command(owner, "member-role", { teamId, memberId: workerId, role: "admin" });
  const resumed = await changeStatus(worker, "active");
  assert.equal(taskOf(resumed.state, taskId).threads[0].status, "active");
  const resumedReply = randomUUID();
  await post(worker, teamId, "Reply after resuming", {
    commandId: resumedReply,
    replyTo: discussionId,
  });
  await seenInChat(owner, resumedReply);
  const closed = await changeStatus(worker, "closed");
  const closedOnObserver = await cachedTask(
    observer,
    taskId,
    "offered",
    taskOf(closed.state, taskId).revision,
  );
  assert.equal(closedOnObserver.threads[0].status, "closed");
  assert.equal(closedOnObserver.threads[0].resolved, true);
  assert.deepEqual(
    (await readTopic(observer, discussionId)).messages.map(({ id }) => id),
    [replyId, nestedId, resumedReply],
  );
  const closedReply = randomUUID();
  await post(observer, teamId, "Reply after closure", {
    commandId: closedReply,
    replyTo: discussionId,
  });
  assert.match((await seenInChat(observer, closedReply)).error, /讨论已结束/);
  await assert.rejects(
    command(observer, "accept", { taskId, revision: closedOnObserver.revision }),
    /不允许/,
  );
  console.log(
    "Verified pending-task comments, authored discussion cards, scoped replies, and author/admin pause, resume, and close across three hosts.",
  );
}

async function verifyGroupMoves({ owner, worker, observer, teamId, workerId }) {
  const created = await command(owner, "create-task", {
    teamId,
    title: "Move tasks between groups",
    instruction: "Verify classification from each member's Host",
    assignee: workerId,
  });
  const { taskId } = created.result;
  const original = await cachedTask(observer, taskId, "offered");
  assert.equal(original.summaryOnly, true);
  assert.deepEqual([original.group, original.type], ["", ""]);

  const move = (host, revision, group, type = "") =>
    command(host, "classify-task", { taskId, revision, group, type });
  await assert.rejects(move(observer, original.revision, "默认分组"), /成员角色不允许/);
  await move(worker, original.revision, "默认分组");
  const grouped = await cachedTask(observer, taskId, "offered", original.revision + 1);
  assert.equal(grouped.group, "默认分组");
  await assert.rejects(move(owner, original.revision, ""), /任务版本已更新/);

  await move(owner, grouped.revision, "", "设计");
  const legacy = await cachedTask(worker, taskId, "offered", grouped.revision + 1);
  assert.deepEqual([legacy.group, legacy.type], ["", "设计"]);
  await move(worker, legacy.revision, "");
  const ungrouped = await cachedTask(observer, taskId, "offered", legacy.revision + 1);
  assert.deepEqual([ungrouped.group, ungrouped.type], ["", ""]);

  await finishPushedTask(owner, worker, taskId);
  const completed = await cachedTask(worker, taskId, "done");
  await assert.rejects(move(observer, completed.revision, "默认分组"), /成员角色不允许/);
  const regrouped = taskOf((await move(worker, completed.revision, "默认分组")).state, taskId);
  assert.equal(regrouped.stage, "done");
  assert.deepEqual(regrouped.deliveries, completed.deliveries);
  const observerTask = await cachedTask(observer, taskId, "done", regrouped.revision);
  assert.equal(observerTask.group, "默认分组");
  await move(owner, regrouped.revision, "");
  assert.equal((await cachedTask(worker, taskId, "done", regrouped.revision + 1)).group, "");
  console.log(
    "Verified group moves for pending and completed tasks, preserved deliveries, legacy type clearing, revision checks, and team-wide sync.",
  );
}

async function verifyTeamCollaboration(mode) {
  await service.listen({
    port: Number(process.env.LUMO_TEAM_RELAY_TEST_PORT ?? 4545),
    host: "127.0.0.1",
  });
  if (mode === "assignment" || mode === "comment-context") {
    const directory = join(root, "worker");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "workspace.json"),
      JSON.stringify({
        version: 1,
        sessions: [],
        workspaces: [],
        profiles: [],
        roles: [],
        resources: [],
        plugins: [],
        hostEventCursor: 0,
        hostSessionRevision: 0,
        agents: [
          {
            id: "codex",
            name: "Assignment fixture",
            command: process.execPath,
            protocol: "codex",
            args: [resolve("apps/desktop/tests/fixtures/queue-peer.mjs")],
            env: { LUMO_QA_QUEUE_LOG: join(directory, "assignment-execution.jsonl") },
          },
        ],
      }),
    );
  }
  const [owner, initialWorker, observer] = await Promise.all(
    ["owner", "worker", "observer"].map(launch),
  );
  let worker = initialWorker;
  for (const node of [owner, worker, observer]) {
    const fresh = await state(node, true);
    assert.equal(fresh.enabled, false);
    assert.equal(fresh.connected, false);
    assert.deepEqual(fresh.teams, []);
  }
  await assert.rejects(command(owner, "create-team", { name: "Disabled" }), /团队协作已关闭/);
  await assert.rejects(context(worker, "sources", "unrelated"), /团队协作已关闭/);
  await Promise.all(
    [owner, worker, observer].map(async (node) => {
      assert.equal((await setEnabled(node, true)).enabled, true);
    }),
  );
  const created = await command(owner, "create-team", {
    name: "Team edge QA",
    memberName: "Owner",
  });
  const teamId = created.result.teamId;
  const ownerId = created.state.memberId;
  if (mode === "assignment") await verifyDeferredRetirement(owner, teamId, ownerId);
  if (mode === "chat") {
    await post(owner, teamId, "Before membership");
    await state(owner, true);
  }
  const workerInvite = await command(owner, "invite", { teamId });
  const workerId = (
    await command(worker, "join", { code: workerInvite.inviteCode, memberName: "Worker" })
  ).state.memberId;
  const workerChannel = [
    "comment-context",
    "discussion",
    "comment-images",
    "pending-conversation",
    "group-moves",
  ].includes(mode)
    ? undefined
    : await waitForRelay(() => observedRelay.connectedEdges()[0]);
  await assert.rejects(
    command(observer, "join", { code: workerInvite.inviteCode, memberName: "Observer" }),
    /邀请已被使用/,
  );
  const observerInvite = await command(owner, "invite", { teamId });
  const observerId = (
    await command(observer, "join", { code: observerInvite.inviteCode, memberName: "Observer" })
  ).state.memberId;
  if (mode === "assignment") {
    await verifyAssignmentChanges({
      owner,
      worker,
      observer,
      workerId,
      observerId,
      teamId,
      workerChannel,
    });
    return;
  }

  if (mode === "discussion") {
    await verifyTaskDiscussions({ owner, worker, observer, teamId, ownerId, workerId, observerId });
    return;
  }
  if (mode === "comment-images") {
    await verifyCommentImages({ owner, worker, observer, teamId, workerId, observerId });
    return;
  }
  if (mode === "comment-context") {
    await verifyCommentExecutionContext({
      owner,
      worker,
      observer,
      teamId,
      ownerId,
      workerId,
      observerId,
    });
    return;
  }
  if (mode === "pending-conversation") {
    await verifyPendingConversation({ owner, worker, observer, teamId, workerId, observerId });
    return;
  }
  if (mode === "group-moves") {
    await verifyGroupMoves({ owner, worker, observer, teamId, workerId });
    return;
  }

  // Read only the receiving Host's cache throughout. No explicit refresh is
  // allowed to satisfy an assignment, delivery or review notification.
  const pushTask = (sender, assignee, title) =>
    command(sender, "create-task", {
      teamId,
      title,
      instruction: "Verify event-driven assignment",
      assignee,
    }).then(({ result }) => result.taskId);
  const pushStarted = Date.now();
  const ownerPush = await pushTask(owner, workerId, "Owner relay notification");
  await cachedTask(worker, ownerPush, "offered");
  const ownerPushMs = Date.now() - pushStarted;
  assert.equal((await cachedTask(observer, ownerPush)).summaryOnly, true);
  await finishPushedTask(owner, worker, ownerPush);
  const memberPush = await pushTask(worker, observerId, "Member relay notification");
  assert.equal((await cachedTask(owner, memberPush)).summaryOnly, true);
  await finishPushedTask(worker, observer, memberPush);

  // The former polling interval was 12 seconds. Count opaque relay packets,
  // including requests that receive an unchanged response and write nothing.
  await delay(350);
  const packetsBeforeIdle = observedRelay.packets;
  const channels = observedRelay.connectedEdges();
  assert.equal(channels.length, 2, "Expected one standing notification connection per member");
  const subscribersBeforeIdle = channels.map((room) => observedRelay.rooms.get(room)?.mobile);
  await delay(13_000);
  assert.equal(observedRelay.packets, packetsBeforeIdle, "Idle teams must not check for updates");
  for (const [index, room] of channels.entries()) {
    assert.equal(
      observedRelay.rooms.get(room)?.mobile,
      subscribersBeforeIdle[index],
      "Idle teams must reuse the standing relay connection",
    );
  }

  // Delay an already-computed reply, then forward a newer invalidation first.
  // The receiver must apply the reply and immediately read the newer state.
  const overlap = {};
  observedRelay.faults.set(workerChannel, overlap);
  const subscriberBeforeOverlap = observedRelay.rooms.get(workerChannel)?.mobile;
  const firstVersion = await pushTask(owner, workerId, "Notification with a delayed reply");
  await waitForRelay(() => overlap.release);
  const newerVersion = await pushTask(owner, workerId, "Notification ahead of the delayed reply");
  await waitForRelay(() => overlap.newHint);
  observedRelay.faults.delete(workerChannel);
  await overlap.release();
  await cachedTask(worker, firstVersion, "offered");
  await cachedTask(worker, newerVersion, "offered");
  assert.equal(
    observedRelay.rooms.get(workerChannel)?.mobile,
    subscriberBeforeOverlap,
    "Overlapping hints reuse the socket",
  );
  await finishPushedTask(owner, worker, firstVersion);
  await finishPushedTask(owner, worker, newerVersion);

  // Lose the reply after the notification was received. The subscriber's own
  // read deadline must recover even when the relay socket remains open.
  const previousSubscriber = observedRelay.rooms.get(workerChannel)?.mobile;
  assert.ok(previousSubscriber);
  const missingReply = {};
  observedRelay.faults.set(workerChannel, missingReply);
  const interrupted = await pushTask(owner, workerId, "Notification whose reply is lost");
  await waitForRelay(() => missingReply.release);
  observedRelay.faults.delete(workerChannel);
  assert.equal(
    (await state(worker)).tasks.some(({ id }) => id === interrupted),
    false,
  );
  // Six seconds for the lost response plus the staggered reconnect delay.
  await waitForRelay(() => {
    const subscriber = observedRelay.rooms.get(workerChannel)?.mobile;
    return subscriber && subscriber !== previousSubscriber;
  }, 13_000);
  await cachedTask(worker, interrupted, "offered");
  await finishPushedTask(owner, worker, interrupted);

  await Promise.all(channels.map((room) => observedRelay.revoke(room)));
  const missedPush = await pushTask(
    owner,
    workerId,
    "Assignment while notification channel is down",
  );
  assert.equal(
    observedRelay.connectedEdges().length,
    0,
    "The update must land before reconnection",
  );
  assert.equal(
    (await state(worker)).tasks.some((task) => task.id === missedPush),
    false,
  );
  await finishPushedTask(owner, worker, missedPush);
  console.log(
    `Verified relay-driven assignment (${ownerPushMs} ms), zero state packets while idle, overlapping hints, lost-response recovery, and reconnection catch-up.`,
  );

  // A second team has a separate authority. The same member keeps one profile.
  const separate = await command(observer, "create-team", {
    name: "Second team",
    memberName: "Observer",
  });
  const separateId = separate.result.teamId;
  const secondInvite = await command(observer, "invite", { teamId: separateId });
  await command(worker, "join", {
    code: secondInvite.inviteCode,
    memberName: "Other display name",
  });
  if (mode === "chat") {
    await verifyChat({ owner, worker, observer, teamId, ownerId, workerId, separateId });
    return;
  }
  if (mode === "replies") {
    await verifyReplies({ owner, worker, teamId, workerId, separateId });
    return;
  }

  await assert.rejects(command(owner, "invite", { teamId: separateId }), /团队不存在|不可访问/);
  await assert.rejects(
    command(worker, "classification", { teamId, kind: "groups", name: "Admin only" }),
    /管理员/,
  );
  await assert.rejects(
    command(worker, "member-role", { teamId, memberId: workerId, role: "admin" }),
    /管理员/,
  );
  await assert.rejects(
    rpc(worker, "collaboration.set_profile", { name: "Worker", avatar: "not a JPEG" }),
    /头像/,
  );
  await rpc(worker, "collaboration.set_profile", { name: "Worker across teams" });
  await state(worker, true);
  for (const [node, id] of [
    [owner, teamId],
    [observer, separateId],
  ]) {
    const current = (await state(node, true)).teams.find((entry) => entry.id === id);
    const member = current.members.find((entry) => entry.id === workerId);
    assert.equal(member.name, "Worker across teams");
    assert.equal(member.role, "member");
  }
  const replicaDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
    timeout: 3_000,
  });
  try {
    replicaDb.exec(`
      CREATE TABLE qa_team_replica_writes(team_id TEXT NOT NULL);
      CREATE TRIGGER qa_count_team_replica_updates AFTER UPDATE ON team_edge_joined
      BEGIN INSERT INTO qa_team_replica_writes VALUES(NEW.team_id); END;
    `);
    for (let i = 0; i < 3; i++) await state(worker, true);
    assert.equal(replicaDb.prepare("SELECT count(*) AS n FROM qa_team_replica_writes").get().n, 0);
    await command(owner, "classification", { teamId, kind: "groups", name: "Changed team only" });
    await state(worker, true);
    assert.deepEqual(
      replicaDb
        .prepare("SELECT team_id FROM qa_team_replica_writes")
        .all()
        .map((row) => row.team_id),
      [teamId],
    );
  } finally {
    replicaDb.close();
  }
  console.log(
    "Verified role and team isolation, global profile sync and zero replica writes for three unchanged refreshes.",
  );

  // Members have symmetric assignment rights. Management roles do not grant private content.
  for (const [sender, recipient, recipientId] of [
    [worker, observer, observerId],
    [observer, worker, workerId],
  ]) {
    const instruction = "Participant-only " + randomUUID();
    const offered = await command(sender, "create-task", {
      teamId,
      title: "Member to member",
      instruction,
      assignee: recipientId,
    });
    const id = offered.result.taskId;
    const ownerSummary = taskOf(await state(owner, true), id);
    assert.equal(ownerSummary.summaryOnly, true);
    assert.equal(ownerSummary.instruction, "");
    assert.equal(taskOf(await state(recipient, true), id).instruction, instruction);
    assert.equal(taskOf((await update(recipient, "accept", id)).state, id).stage, "ready");
    await update(recipient, "deliver", id, { summary: "Member delivered", artifacts: [] });
    assert.equal(
      taskOf((await update(sender, "review", id, { version: 1, verdict: "accept" })).state, id)
        .stage,
      "done",
    );
  }
  await assert.rejects(command(owner, "leave-team", { teamId }), /所有者不能退出/);
  await assert.rejects(
    command(worker, "member-access", { teamId, memberId: observerId, enabled: false }),
    /管理员/,
  );
  await assert.rejects(
    command(worker, "remove-member", { teamId, memberId: observerId }),
    /管理员/,
  );
  await command(owner, "member-role", { teamId, memberId: observerId, role: "admin" });
  for (const action of ["member-access", "remove-member"]) {
    await assert.rejects(
      command(observer, action, { teamId, memberId: ownerId, enabled: false }),
      /不能修改该成员/,
    );
  }
  console.log(
    "Verified symmetric member assignment, task summary boundaries and management role limits.",
  );

  const fields = {
    teamId,
    group: "默认分组",
    type: "测试",
    instruction: "Participant-only requirements",
  };
  const key = randomUUID();
  const parent = await command(owner, "create-task", {
    ...fields,
    assignee: ownerId,
    title: "Parent",
  });
  const parentId = parent.result.taskId;
  const childFields = { ...fields, parentId, assignee: workerId, title: "Child" };
  const offer = await command(owner, "create-task", childFields, key);
  const childId = offer.result.taskId;
  assert.equal((await command(owner, "create-task", childFields, key)).result.taskId, childId);
  assert.equal(taskOf(offer.state, childId).type, "测试");
  const unclassified = await command(owner, "create-task", {
    teamId,
    assignee: ownerId,
    title: "Unclassified assignment",
    instruction: "Verify that a group and type can be left empty",
  });
  const unclassifiedTask = taskOf(unclassified.state, unclassified.result.taskId);
  assert.deepEqual([unclassifiedTask.group, unclassifiedTask.type], ["", ""]);
  await assert.rejects(
    command(owner, "create-task", {
      teamId,
      assignee: workerId,
      title: "Invalid group",
      instruction: "Unknown group values should still be rejected",
      group: "Not a team group",
    }),
    /分组/,
  );
  const seen = taskOf(await state(observer, true), childId);
  assert.equal(seen.summaryOnly, true);
  assert.equal(seen.instruction, "");
  await assert.rejects(
    update(observer, "discuss", childId, {
      title: "No",
      anchor: "Task",
      text: "No",
      blocking: true,
    }),
  );
  await assert.rejects(
    update(owner, "deliver", parentId, { summary: "Too early", artifacts: [] }),
    /子任务/,
  );
  await assert.rejects(update(owner, "accept", childId));
  await update(worker, "decline", childId, { note: "Please confirm ownership" });
  await update(owner, "assign", childId, { assignee: workerId });
  const accepted = await update(worker, "accept", childId);
  assert.equal(taskOf(accepted.state, childId).stage, "ready");
  const localId = accepted.state.bindings.find((binding) => binding.taskId === childId).localId;
  assert(localId);
  await assert.rejects(command(worker, "leave-team", { teamId }), /尚未结束的任务/);
  await assert.rejects(
    command(observer, "remove-member", { teamId, memberId: workerId }),
    /尚未结束的任务/,
  );

  assert.equal((await setEnabled(worker, false)).enabled, false);
  const paused = await state(worker, true);
  assert.equal(paused.enabled, false);
  assert.equal(paused.connected, false);
  assert.deepEqual(paused.teams, []);
  assert.deepEqual(paused.tasks, []);
  assert.equal(paused.bindings.find((binding) => binding.taskId === childId).localId, localId);
  await assert.rejects(context(worker, "sources", childId), /团队协作已关闭/);
  await assert.rejects(chat(worker, teamId), /团队协作已关闭/);
  await assert.rejects(command(worker, "deliver", { taskId: childId }), /团队协作已关闭/);
  await rpc(worker, "host.shutdown");
  await worker.exit;
  worker = await launch("worker");
  assert.equal((await state(worker, true)).enabled, false);
  await setEnabled(worker, true);
  const reenabled = await state(worker, true);
  assert.equal(reenabled.memberId, workerId);
  assert.equal(taskOf(reenabled, childId).stage, "ready");
  assert.equal(reenabled.bindings.find((binding) => binding.taskId === childId).localId, localId);

  // Seed existing personal records in the isolated Host. The handoff uses the
  // public command, and the receiving Host materializes its own execution.
  const existingDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
    timeout: 3_000,
  });
  try {
    const template = JSON.parse(
      existingDb.prepare("SELECT document FROM task_inbox WHERE id=?").get(localId).document,
    );
    function seedPersonal(title, sessionId) {
      const id = randomUUID();
      const source = { kind: "manual", id: "manual", eventId: id, name: "Manual" };
      const now = Date.now();
      const task = {
        ...template,
        id,
        title,
        source,
        stage: "ready",
        state: sessionId ? "started" : "pending",
        sessionId,
        runId: sessionId && `${sessionId}-run`,
        clarificationRequired: false,
        projectRequired: false,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      existingDb
        .prepare(
          `INSERT INTO task_inbox(id,source_id,idempotency_key,fingerprint,state,revision,document,created_at,updated_at)
          VALUES(?,?,?,?,?,1,?,?,?)`,
        )
        .run(id, source.id, id, id, task.state, JSON.stringify(task), now, now);
      return task;
    }
    const assign = (local, group, commandId) =>
      command(
        worker,
        "create-task",
        {
          teamId,
          assignee: ownerId,
          title: local.title,
          instruction: local.instruction,
          group,
        },
        commandId,
        local.id,
      );
    const pending = seedPersonal("Saved personal task");
    const assigned = await assign(pending, undefined);
    const assignedId = assigned.result.taskId;
    assert.equal(taskOf(assigned.state, assignedId).stage, "offered");
    assert.equal(taskOf(assigned.state, assignedId).group, "");
    assert.deepEqual(
      assigned.state.bindings.find((binding) => binding.taskId === assignedId),
      { taskId: assignedId, localId: pending.id, mode: "outgoing" },
    );
    const received = await update(owner, "accept", assignedId);
    const receivedBinding = received.state.bindings.find(
      (binding) => binding.taskId === assignedId,
    );
    assert.equal(receivedBinding.mode, "execution");
    assert.notEqual(receivedBinding.localId, pending.id);

    const started = seedPersonal("Existing task with a previous run", "personal-handoff-session");
    existingDb
      .prepare(
        `INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at)
        VALUES(?,?,'agent.run','fixture','running',?,?)`,
      )
      .run(started.runId, started.sessionId, Date.now(), Date.now());
    const handoffKey = randomUUID();
    await assert.rejects(assign(started, "默认分组", handoffKey), /执行结束/);
    assert.equal(
      (await state(worker, true)).bindings.some((binding) => binding.localId === started.id),
      false,
    );
    existingDb
      .prepare("UPDATE host_commands SET status='cancelled' WHERE command_id=?")
      .run(started.runId);
    const handedOff = await assign(started, "默认分组", handoffKey);
    assert.equal(taskOf(handedOff.state, handedOff.result.taskId).group, "默认分组");
    assert.equal(taskOf(handedOff.state, handedOff.result.taskId).type, "");
    const retained = JSON.parse(
      existingDb.prepare("SELECT document FROM task_inbox WHERE id=?").get(started.id).document,
    );
    assert.equal(retained.sessionId, started.sessionId);
    assert.equal(retained.runId, started.runId);
    await update(owner, "accept", handedOff.result.taskId);
    for (const id of [assignedId, handedOff.result.taskId]) {
      await update(owner, "deliver", id, { summary: "Assigned work delivered", artifacts: [] });
      await update(worker, "review", id, { version: 1, verdict: "accept" });
    }
  } finally {
    existingDb.close();
  }

  const privateText = "PRIVATE_NOTE_ONLY_AT_SOURCE_" + randomUUID();
  insertNote(worker, localId, privateText);
  const candidates = await context(worker, "sources", childId);
  assert(candidates.sources.some((source) => source.text === privateText));
  assert(!JSON.stringify(await state(owner, true)).includes(privateText));
  await assert.rejects(context(owner, "read", childId, { contextId: randomUUID() }), /未授权/);
  await assert.rejects(context(worker, "sources", parentId), /授权范围|执行节点/);
  const grantFields = { title: "Reproduction notes", reader: ownerId, hours: 1, sourceRevision: 1 };
  await assert.rejects(
    context(worker, "grant", childId, { ...grantFields, sourceId: "../workspace.json" }),
    /笔记不属于/,
  );
  await context(worker, "grant", childId, { ...grantFields, sourceId: "note/test" });
  const grant = taskOf(await state(owner, true), childId).contexts[0];
  assert.equal("key" in grant, false);
  assert.equal("route" in grant, false);
  assert.equal((await context(owner, "read", childId, { contextId: grant.id })).text, privateText);
  await assert.rejects(context(owner, "read", parentId, { contextId: grant.id }), /未授权/);
  await assert.rejects(context(observer, "read", childId, { contextId: grant.id }), /未授权/);
  await assert.rejects(context(observer, "sources", childId), /授权范围|执行节点/);
  await assert.rejects(context(owner, "revoke", childId, { contextId: grant.id }), /仅来源节点/);
  await setEnabled(worker, false);
  await assert.rejects(context(owner, "read", childId, { contextId: grant.id }), /不可达|断开/);
  await setEnabled(worker, true);
  await state(worker, true);
  const sourceDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
    timeout: 3_000,
  });
  try {
    sourceDb
      .prepare(
        "UPDATE task_inbox_timeline SET document=json_set(document, '$.revision', 2) WHERE task_id=? AND id='note/test'",
      )
      .run(localId);
  } finally {
    sourceDb.close();
  }
  await assert.rejects(context(owner, "read", childId, { contextId: grant.id }), /来源内容已更新/);
  await context(worker, "revoke", childId, { contextId: grant.id });
  await assert.rejects(context(owner, "read", childId, { contextId: grant.id }));

  await context(worker, "grant", childId, {
    ...grantFields,
    sourceId: "note/test",
    sourceRevision: 2,
  });
  const suspendedGrant = taskOf(await state(owner, true), childId).contexts[0];
  await command(observer, "member-access", { teamId, memberId: workerId, enabled: false });
  await assert.rejects(context(owner, "read", childId, { contextId: suspendedGrant.id }));
  const suspended = await state(worker, true);
  assert.deepEqual(
    suspended.teams.find(({ id }) => id === teamId).members.map(({ id }) => id),
    [workerId],
  );
  assert.equal(suspended.teams.find(({ id }) => id === teamId).members[0].accessDisabled, true);
  assert.equal(
    suspended.tasks.some(({ teamId: id }) => id === teamId),
    false,
  );
  assert(suspended.teams.some(({ id }) => id === separateId));
  await assert.rejects(chat(worker, teamId), /不可访问/);
  await assert.rejects(post(worker, teamId, "Revoked sender"), /不可访问/);
  const suspendedDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
    readOnly: true,
  });
  try {
    assert.equal(
      suspendedDb.prepare("SELECT count(*) AS n FROM team_chat_messages WHERE team=?").get(teamId)
        .n,
      0,
    );
  } finally {
    suspendedDb.close();
  }
  await assert.rejects(
    command(worker, "create-task", {
      teamId,
      title: "Suspended assignment",
      instruction: "Test",
      assignee: ownerId,
    }),
    /访问权限已停用/,
  );
  await assert.rejects(
    command(owner, "create-task", {
      teamId,
      title: "Unavailable assignee",
      instruction: "Test",
      assignee: workerId,
    }),
    /已启用的成员/,
  );
  await assert.rejects(context(worker, "sources", childId), /不可访问/);
  await command(observer, "member-access", { teamId, memberId: workerId, enabled: true });
  assert.equal(taskOf(await state(worker, true), childId).stage, "ready");
  await assert.rejects(
    context(owner, "read", childId, { contextId: suspendedGrant.id }),
    /未授权|授权已变更/,
  );
  console.log(
    "Verified suspension redacts the replica, rejects assignment and revokes private grants across restoration.",
  );

  const discussion = await update(owner, "discuss", childId, {
    title: "Check the requirement",
    anchor: "Acceptance",
    text: "Need evidence",
    blocking: true,
  });
  const threadId = taskOf(discussion.state, childId).threads[0].id;
  await assert.rejects(
    update(worker, "deliver", childId, { summary: "Blocked", artifacts: [] }),
    /阻塞/,
  );
  await update(worker, "reply", childId, { threadId, text: "Evidence is available" });
  await update(owner, "resolve", childId, { threadId, text: "Evidence attached" });

  const delivery = await update(worker, "deliver", childId, {
    summary: "First pass",
    artifacts: ["https://example.test/result"],
  });
  assert.equal(taskOf(delivery.state, childId).deliveries[0].version, 1);
  const summaryOnly = taskOf(await state(observer, true), childId);
  assert.equal(summaryOnly.summaryOnly, true);
  assert.equal(summaryOnly.instruction, "");
  assert.equal(
    summaryOnly.threads.find((thread) => thread.id === threadId).conclusion,
    "Evidence attached",
  );
  assert.deepEqual(summaryOnly.deliveries, []);
  assert.equal(summaryOnly.contexts, undefined);

  await assert.rejects(
    command(worker, "progress", { taskId: childId, revision: 1, stage: "running" }),
    /版本/,
  );
  await update(owner, "review", childId, {
    version: 1,
    verdict: "rework",
    feedback: "Improve the result",
  });
  await update(worker, "deliver", childId, { summary: "Second pass", artifacts: [] });
  await assert.rejects(update(owner, "review", childId, { version: 1, verdict: "accept" }), /版本/);
  await update(owner, "review", childId, { version: 2, verdict: "accept" });
  const completed = await state(worker, true);
  assert.equal(taskOf(completed, childId).stage, "done");
  assert.equal(completed.error, undefined);
  const local = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
    readOnly: true,
  });
  try {
    const row = local.prepare("SELECT document FROM task_inbox WHERE id=?").get(localId);
    assert.equal(JSON.parse(row.document).recordedStage, "done");
    assert.equal(local.prepare("SELECT count(*) AS n FROM team_context_reads").get().n, 1);
  } finally {
    local.close();
  }

  {
    const delivered = await command(owner, "create-task", {
      ...fields,
      title: "Approve the generated report",
      assignee: workerId,
    });
    const deliveryTask = delivered.result.taskId;
    const taken = await update(worker, "accept", deliveryTask);
    const executionId = taken.state.bindings.find(
      (binding) => binding.taskId === deliveryTask,
    ).localId;
    const sessionId = "report-execution";
    const runId = "report-attempt";
    const workspace = join(worker.directory, "report-workspace");
    const runOutput = join(workspace, ".lumo", "sessions", sessionId, "artifacts", runId);
    await mkdir(runOutput, { recursive: true });
    const report = Buffer.from("Reviewed actual result.\n".repeat(10_000));
    await writeFile(join(runOutput, "report.md"), report);
    await writeFile(join(runOutput, "exclude.md"), "Unchecked intermediary");
    await writeFile(join(workspace, "unrelated.md"), "Unrelated project file");
    const stateFile = join(worker.directory, "workspace.json");
    const stored = await readFile(stateFile, "utf8").then(JSON.parse, () => ({
      version: 1,
      agents: [],
      profiles: [],
      workspaces: [],
      sessions: [],
    }));
    stored.sessions.push({
      id: sessionId,
      name: "Report execution",
      agentId: "codex",
      profileId: "",
      workspaceId: "",
      mode: "single",
      status: "completed",
      created: Date.now(),
      directory: workspace,
      messages: [
        {
          id: "previous",
          role: "assistant",
          runId: "old-attempt",
          time: 1,
          status: "completed",
          blocks: [{ id: "old-body", type: "text", text: "Previous attempt output" }],
        },
        {
          id: "reply",
          role: "assistant",
          runId,
          time: Date.now(),
          status: "completed",
          blocks: [
            { id: "hidden", type: "thought", text: "Private deliberation" },
            { id: "summary", type: "text", text: "Completed the report and verified the checks." },
          ],
        },
      ],
    });
    await writeFile(stateFile, JSON.stringify(stored));
    const deliveryDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
      timeout: 3_000,
    });
    try {
      const item = JSON.parse(
        deliveryDb.prepare("SELECT document FROM task_inbox WHERE id=?").get(executionId).document,
      );
      item.state = "started";
      item.sessionId = sessionId;
      item.runId = runId;
      item.management.workspace = {
        path: workspace,
        source: "",
        kind: "isolated",
        status: "ready",
        outputRoot: runOutput,
      };
      deliveryDb
        .prepare("UPDATE task_inbox SET state='started',document=? WHERE id=?")
        .run(JSON.stringify(item), executionId);
      deliveryDb
        .prepare(
          "INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES(?,?,'agent.run','fixture','completed',?,?)",
        )
        .run(runId, sessionId, Date.now(), Date.now());
    } finally {
      deliveryDb.close();
    }

    const draft = await rpc(worker, "collaboration.delivery", {
      taskId: deliveryTask,
      action: "draft",
    });
    assert.equal(draft.summary, "Completed the report and verified the checks.");
    assert.deepEqual(draft.artifacts.map((file) => file.name).sort(), ["exclude.md", "report.md"]);
    await assert.rejects(
      rpc(observer, "collaboration.delivery", { taskId: deliveryTask, action: "draft" }),
      /无法访问/,
    );
    const selectedFile = draft.artifacts.find((file) => file.name === "report.md");
    const sample = await rpc(worker, "collaboration.delivery", {
      taskId: deliveryTask,
      action: "preview",
      artifact: selectedFile.id,
      offset: 0,
    });
    assert.deepEqual(Buffer.from(sample.data, "base64"), report.subarray(0, sample.nextOffset));
    assert.equal(taskOf(await state(owner, true), deliveryTask).deliveries.length, 0);

    const idempotencyKey = randomUUID();
    const request = {
      taskId: deliveryTask,
      revision: taskOf(await state(worker, true), deliveryTask).revision,
      summary: draft.summary,
      artifactIds: [selectedFile.id],
    };
    const receipt = await command(worker, "deliver", request, idempotencyKey);
    const refs = taskOf(receipt.state, deliveryTask).deliveries[0].artifacts;
    assert.equal(refs.length, 1);
    assert.match(refs[0], /\/report\.md$/);
    await rm(join(runOutput, "report.md"));
    const retry = await command(worker, "deliver", request, idempotencyKey);
    assert.equal(taskOf(retry.state, deliveryTask).deliveries.length, 1);
    let offset = 0;
    const parts = [];
    do {
      const page = await rpc(owner, "collaboration.delivery", {
        taskId: deliveryTask,
        action: "read",
        artifact: refs[0],
        offset,
      });
      assert.equal(page.name, "report.md");
      parts.push(Buffer.from(page.data, "base64"));
      offset = page.nextOffset;
    } while (offset !== null);
    assert.deepEqual(Buffer.concat(parts), report);
    const summaryOnly = taskOf(await state(observer, true), deliveryTask);
    assert.equal(summaryOnly.summaryOnly, true);
    assert.deepEqual(summaryOnly.deliveries, []);
    await assert.rejects(
      rpc(observer, "collaboration.delivery", {
        taskId: deliveryTask,
        action: "read",
        artifact: refs[0],
        offset: 0,
      }),
      /无法访问/,
    );
    await update(owner, "review", deliveryTask, { version: 1, verdict: "accept" });

    const textTask = (
      await command(owner, "create-task", {
        ...fields,
        title: "Deliver a text conclusion",
        assignee: workerId,
      })
    ).result.taskId;
    await update(worker, "accept", textTask);
    const textDelivery = await update(worker, "deliver", textTask, {
      summary: "Verified the behavior. No file was required.",
      artifactIds: [],
    });
    assert.deepEqual(taskOf(textDelivery.state, textTask).deliveries[0].artifacts, []);
    await update(owner, "review", textTask, { version: 1, verdict: "accept" });
    console.log(
      "Verified drafts from the current run, optional files, confirmed private download, retry and text-only delivery.",
    );
  }

  const manualRecovery = await command(owner, "create-task", {
    ...fields,
    title: "Deliver after local execution stopped",
    assignee: workerId,
  });
  const recoveryId = manualRecovery.result.taskId;
  const recovery = await update(worker, "accept", recoveryId);
  const recoveryLocalId = recovery.state.bindings.find(
    (binding) => binding.taskId === recoveryId,
  ).localId;
  const recoveryDb = new DatabaseSync(join(worker.directory, "host-runtime", "host.sqlite"), {
    timeout: 3_000,
  });
  try {
    recoveryDb
      .prepare(
        `UPDATE task_inbox SET state='started',
        document=json_set(document,'$.state','started','$.sessionId','recovery-session',
                          '$.runId','recovery-run','$.clarificationRequired',json('false'))
        WHERE id=?`,
      )
      .run(recoveryLocalId);
    recoveryDb
      .prepare(
        `INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at)
        VALUES('recovery-run','recovery-session','agent.run','fixture','running',?,?)`,
      )
      .run(Date.now(), Date.now());
    await assert.rejects(
      update(worker, "deliver", recoveryId, { summary: "Too early", artifacts: [] }),
      /等待本机执行结束/,
    );
    assert.equal(taskOf(await state(owner, true), recoveryId).deliveries.length, 0);
    recoveryDb
      .prepare("UPDATE host_commands SET status='cancelled' WHERE command_id='recovery-run'")
      .run();
    const receipt = await update(worker, "deliver", recoveryId, {
      summary: "Verified manually after stopping",
      artifacts: [],
    });
    assert.equal(taskOf(receipt.state, recoveryId).stage, "review");
    assert.equal(receipt.state.error, undefined);
    const readExecution = () =>
      JSON.parse(
        recoveryDb.prepare("SELECT document FROM task_inbox WHERE id=?").get(recoveryLocalId)
          .document,
      );
    assert.equal(readExecution().recordedStage, "review");
    await update(owner, "review", recoveryId, { version: 1, verdict: "accept" });
    assert.equal(taskOf(await state(worker, true), recoveryId).stage, "done");
    assert.equal(readExecution().recordedStage, "done");
    assert.equal(readExecution().runId, "recovery-run");
  } finally {
    recoveryDb.close();
  }
  await update(owner, "deliver", parentId, { summary: "Parent complete", artifacts: [] });
  await update(owner, "review", parentId, { version: 1, verdict: "accept" });
  assert.equal(taskOf(await state(owner), parentId).stage, "done");
  await rpc(owner, "host.shutdown");
  await owner.exit;
  const cached = await state(worker, true);
  // Only the first authority stopped. The second team is still reachable.
  assert.equal(cached.connected, true);
  assert.deepEqual(cached.offlineTeamIds, [teamId]);
  assert.equal(cached.error, undefined);
  assert.equal(taskOf(cached, childId).stage, "done");
  const resumed = await launch("owner");
  const restored = await state(resumed, true);
  assert.equal(restored.enabled, true);
  assert.equal(taskOf(restored, parentId).stage, "done");
  const reconnected = await state(worker, true);
  assert.equal(reconnected.connected, true);
  assert.deepEqual(reconnected.offlineTeamIds, []);
  await command(observer, "remove-member", { teamId, memberId: workerId });
  const removedMemberState = await state(worker, true);
  assert.deepEqual(
    removedMemberState.teams.map(({ id }) => id),
    [separateId],
  );
  assert.equal(
    removedMemberState.bindings.find((binding) => binding.taskId === childId).localId,
    localId,
  );

  // A new invitation can restore membership after removal. A suspended member can
  // still leave and neither action changes their membership of another team.
  const reinvite = await command(resumed, "invite", { teamId });
  await command(worker, "join", { code: reinvite.inviteCode, memberName: "Worker" });
  await command(observer, "member-access", { teamId, memberId: workerId, enabled: false });
  const left = await command(worker, "leave-team", { teamId });
  assert.deepEqual(
    left.state.teams.map(({ id }) => id),
    [separateId],
  );
  assert.equal(
    left.state.tasks.some(({ teamId: id }) => id === teamId),
    false,
  );
  assert(
    !(await state(resumed, true)).teams
      .find(({ id }) => id === teamId)
      .members.some(({ id }) => id === workerId),
  );
  await command(observer, "leave-team", { teamId });
  assert.deepEqual(
    (await state(observer, true)).teams.map(({ id }) => id),
    [separateId],
  );
  console.log(
    "Verified admin removal, fresh invitations and voluntary exit with team-scoped cleanup.",
  );

  const relay = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(relay.prepare("SELECT count(*) AS n FROM rooms").get().n, 0);
    assert.equal(
      relay
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE name LIKE '%collaboration%' OR name LIKE 'team_%'",
        )
        .get().n,
      0,
    );
  } finally {
    relay.close();
  }
  assert.equal((await service.inject("/v1/team-collaboration")).statusCode, 404);
  console.log(
    "Verified default off, restart persistence, invitation, optional grouping and type compatibility, assignment of existing tasks before and after execution, active execution protection, task receipt replay, split, reassign, discussion, versioned delivery, review, native projection, scoped context access, member removal, and relay-only storage.",
  );
}

try {
  // Run the chat and task suites separately so their loopback Hosts use independent relay budgets.
  const mode =
    [
      "assignment",
      "comment-context",
      "comment-images",
      "discussion",
      "pending-conversation",
      "group-moves",
      "replies",
      "chat",
    ].find((name) => process.argv.includes(`--${name}`)) ?? "tasks";
  await verifyTeamCollaboration(mode);
} finally {
  await Promise.all(
    nodes.map(async ({ child, exit }) => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await Promise.race([exit, delay(5000, null, { ref: false })]);
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await exit;
        }
      }
    }),
  );
  await service.close();
  await rm(root, { recursive: true, force: true, maxRetries: 8 });
}
