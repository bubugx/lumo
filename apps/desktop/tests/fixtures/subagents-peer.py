#!/usr/bin/env python3
"""Deterministic CLI peer for native subagent UI acceptance across all four adapters."""
import json
import os
from pathlib import Path
import sqlite3
import sys
import threading
import time

protocol = sys.argv[1]
session = "subagents-" + protocol
index_only = "index-only" in sys.argv[2:]
if index_only:
    session = "00000000-0000-4000-8000-000000000001"
for stream in (sys.stdin, sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8")


def send(value):
    print(json.dumps(value), flush=True)


def reply(request, result):
    send({"jsonrpc": "2.0", "id": request["id"], "result": result})


def notify(method, params):
    send({"jsonrpc": "2.0", "method": method, "params": params})


def codex_index_only():
    home = Path(os.environ["CODEX_HOME"])
    child = "00000000-0000-4000-8000-000000000002"
    path = home / "sessions" / "2026" / "12" / "29" / "rollout-child.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    agent_path = "/root/索引核验"
    rows = [
        {"type": "session_meta", "payload": {"id": child, "source": {"subagent": {
            "thread_spawn": {"parent_thread_id": session, "agent_path": agent_path, "agent_role": "reviewer"}
        }}}},
        {"type": "session_meta", "payload": {"id": session}},
        {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "parent-history"}},
        {"type": "response_item", "payload": {"type": "message", "role": "assistant",
            "phase": "final_answer", "content": [{"type": "output_text", "text": "INHERITED_PARENT"}]}},
        {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "child-turn",
            "turn_attribution": {"parent_turn_id": "turn", "initiating_agent_path": "/root"}}},
        {"type": "response_item", "payload": {"type": "agent_message", "author": "/root",
            "recipient": agent_path, "content": [{"type": "text", "text":
                f"Message Type: NEW_TASK\nTask name: {agent_path}\nSender: /root\nPayload:\n"
                "核对 Codex 子线程索引和父会话的归属，检查任务与结果能否从历史记录恢复。"}]}},
        {"type": "response_item", "payload": {"type": "function_call", "name": "read_session_index"}},
        {"type": "response_item", "payload": {"type": "message", "role": "assistant",
            "phase": "commentary", "content": [{"type": "output_text", "text":
                "已找到子线程及其父会话关联，正在核对执行日志。"}]}},
    ]
    with path.open("w", encoding="utf8") as out:
        for row in rows:
            print(json.dumps(row), file=out)
    with sqlite3.connect(home / "state_5.sqlite") as db:
        db.executescript("""
          CREATE TABLE IF NOT EXISTS thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY, status TEXT);
          CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY, agent_path TEXT, agent_nickname TEXT,
              model TEXT, reasoning_effort TEXT, rollout_path TEXT);
        """)
        db.execute("INSERT OR REPLACE INTO thread_spawn_edges VALUES (?, ?, 'open')", (session, child))
        db.execute("INSERT OR REPLACE INTO threads VALUES (?, ?, 'Fixture', 'fixture', 'low', ?)",
                   (child, agent_path, str(path)))
    await_running_observation(0, 4.7)
    with path.open("a", encoding="utf8") as out:
        print(json.dumps({"type": "event_msg", "payload": {"type": "task_complete",
            "turn_id": "child-turn", "last_agent_message":
                "已确认子线程属于当前会话，任务与执行结果均可从原生记录恢复。"}}), file=out)
    notify("item/completed", {"threadId": session, "turnId": "turn",
        "item": {"type": "agentMessage", "id": "index-parent", "text": "INDEX_PARENT_OK"}})
    notify("turn/completed", {"threadId": session, "turn": {"id": "turn", "status": "completed"}})


def await_running_observation(index, fallback=0.2):
    # Hold the first running state until the native UI observes it. WebKit can
    # batch a short-lived turn into one render when the machine is busy.
    marker = os.environ.get("LUMO_QA_RUNNING_MARKER")
    if index or not marker:
        time.sleep(fallback)
        return
    deadline = time.monotonic() + 15
    while not Path(marker).exists():
        if time.monotonic() >= deadline:
            raise TimeoutError(f"{protocol} running state was not observed")
        time.sleep(0.05)


def delegated(request):
    kinds = [("explore", "梳理会话记录"), ("reviewer", "核对恢复逻辑"), ("tester", "回归归档场景")]
    for index, (role, title) in enumerate(kinds):
        tool_id = "task-" + str(index)
        instruction = {"description": title, "prompt": "验证恢复状态 " + str(index + 1), "subagent_type": role}
        failed = index == 2
        result = "CLI_CHILD_ERROR" if failed else "CLI_CHILD_OK_" + str(index)
        if protocol == "codex":
            child = "native-child-" + str(index)
            base = {"id": tool_id, "type": "collabAgentToolCall", "tool": "spawnAgent", "senderThreadId": session, "receiverThreadIds": [child], "prompt": instruction["prompt"], "agentRole": role, "status": "completed", "agentsStates": {child: {"status": "running", "message": None}}}
            notify("item/completed", {"threadId": session, "turnId": "turn", "item": base})
            await_running_observation(index)
            notify("item/completed", {"threadId": session, "turnId": "turn", "item": {**base, "id": "wait-" + tool_id, "tool": "wait", "agentsStates": {child: {"status": "errored" if failed else "completed", "message": result}}}})
        elif protocol == "claude":
            send({"type": "assistant", "message": {"id": "tools-" + tool_id, "content": [{"type": "tool_use", "id": tool_id, "name": "Agent", "input": instruction}]}})
            task = "claude-task-" + str(index)
            send({"type": "system", "subtype": "task_started", "session_id": session,
                  "task_type": "local_agent", "task_id": task, "tool_use_id": tool_id})
            send({"type": "assistant", "parent_tool_use_id": tool_id, "message": {
                "id": "child-" + tool_id, "content": [{"type": "text", "text": "CLAUDE_CHILD_STEP"}]
            }})
            await_running_observation(index)
            send({"type": "user", "tool_use_result": {"agentId": "claude-child-" + str(index)}, "message": {"content": [{"type": "tool_result", "tool_use_id": tool_id, "is_error": failed, "content": [{"type": "text", "text": result}]}]}})
            send({"type": "system", "subtype": "task_notification", "session_id": session,
                  "task_id": task, "status": "failed" if failed else "completed", "summary": result})
        elif protocol == "acp":
            notify("session/update", {"sessionId": session, "update": {"sessionUpdate": "tool_call", "toolCallId": tool_id, "title": "task", "kind": "other", "status": "in_progress", "rawInput": instruction}})
            child = {"sessionUpdate": "subagent_update", "sessionId": "acp-child-" + str(index),
                     "title": instruction["description"], "toolCallId": tool_id}
            notify("session/update", {"sessionId": session, "update": {**child, "state": {"state": "running"}}})
            await_running_observation(index)
            notify("session/update", {"sessionId": session, "update": {"sessionUpdate": "tool_call_update", "toolCallId": tool_id, "status": "failed" if failed else "completed", "rawOutput": [{"type": "content", "content": {"type": "text", "text": result}}]}})
            notify("session/update", {"sessionId": session, "update": {
                "sessionUpdate": "subagent_update", "sessionId": child["sessionId"],
                "state": {"state": "idle", "stopReason": "error" if failed else "end_turn", "message": result}
            }})
        else:
            base = {"toolCallId": tool_id, "toolName": "Task", "input": instruction}
            notify("session/event", {"sessionId": session, "eventId": tool_id + "-start", "type": "tool.updated", "payload": {**base, "kind": "running"}})
            child = {"childSessionId": "zcode-child-" + str(index), "parentToolCallId": tool_id,
                     "description": instruction["description"]}
            notify("session/event", {"sessionId": session, "eventId": tool_id + "-child-start",
                  "type": "session.updated", "payload": child})
            await_running_observation(index)
            notify("session/event", {"sessionId": session, "eventId": tool_id + "-done", "type": "tool.updated", "payload": {"toolCallId": tool_id, "kind": "failed" if failed else "completed", "result": {"content": [{"type": "text", "text": result}]}}})
            notify("session/event", {"sessionId": session, "eventId": tool_id + "-child-done",
                  "type": "session.updated", "payload": {
                      "childSessionId": child["childSessionId"],
                      "status": "failed" if failed else "completed", "result": result
                  }})
    if protocol == "codex":
        notify("item/completed", {"threadId": session, "turnId": "turn", "item": {"type": "agentMessage", "id": "reply", "text": "PARENT_OK"}})
        notify("turn/completed", {"threadId": session, "turn": {"id": "turn", "status": "completed"}})
    elif protocol == "claude":
        send({"type": "assistant", "message": {"id": "reply", "content": [{"type": "text", "text": "PARENT_OK"}]}})
        send({"type": "result", "is_error": False, "result": "PARENT_OK"})
    elif protocol == "acp":
        notify("session/update", {"sessionId": session, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "PARENT_OK"}}})
        reply(request, {"stopReason": "end_turn"})
    else:
        notify("state.updated", {"sessionId": session, "reason": "prompt_completed"})


for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if method == "initialize":
        reply(request, {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}})
    elif method in ("config/read", "account/read"):
        reply(request, {})
    elif method == "model/list":
        reply(request, {"data": [{"model": "fixture", "displayName": "Fixture", "isDefault": True}]})
    elif method in ("thread/start", "thread/resume"):
        reply(request, {"thread": {"id": session}})
    elif method in ("session/new", "session/load"):
        reply(request, {"sessionId": session})
    elif method in ("session/create", "session/resume"):
        reply(request, {"protocol": {"name": "ZCode Protocol", "version": 1}, "session": {"sessionId": session}, "messages": []})
    elif method == "session/subscribe":
        reply(request, {})
    elif method == "session/read":
        reply(request, {"messages": [{"info": {"messageId": "reply", "role": "assistant"}, "parts": [{"type": "text", "text": "PARENT_OK"}]}]})
    elif method in ("turn/start", "session/prompt", "session/send"):
        if method == "turn/start":
            reply(request, {"turn": {"id": "turn"}})
        elif method == "session/send":
            reply(request, {})
        if index_only:
            threading.Thread(target=codex_index_only, daemon=True).start()
        else:
            delegated(request)
    elif request.get("type") == "control_request":
        send({"type": "control_response", "response": {"subtype": "success", "request_id": request["request_id"], "response": {}}})
    elif request.get("type") == "user":
        send({"type": "system", "session_id": session})
        delegated(request)
    elif "id" in request:
        reply(request, {})
