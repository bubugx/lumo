#!/usr/bin/env python3
"""Deterministic CLI peer for native subagent UI acceptance across all four adapters."""
import json
import sys
import time

protocol = sys.argv[1]
session = "subagents-" + protocol
for stream in (sys.stdin, sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8")


def send(value):
    print(json.dumps(value), flush=True)


def reply(request, result):
    send({"jsonrpc": "2.0", "id": request["id"], "result": result})


def notify(method, params):
    send({"jsonrpc": "2.0", "method": method, "params": params})


def delegated(request):
    for index in range(3):
        tool_id = "task-" + str(index)
        instruction = {"description": "恢复检查 " + str(index + 1), "prompt": "验证恢复状态 " + str(index + 1), "subagent_type": "explore"}
        failed = index == 2
        result = "CLI_CHILD_ERROR" if failed else "CLI_CHILD_OK_" + str(index)
        if protocol == "codex":
            child = "native-child-" + str(index)
            base = {"id": tool_id, "type": "collabAgentToolCall", "tool": "spawnAgent", "senderThreadId": session, "receiverThreadIds": [child], "prompt": instruction["prompt"], "status": "completed", "agentsStates": {child: {"status": "running", "message": None}}}
            notify("item/completed", {"threadId": session, "turnId": "turn", "item": base})
            time.sleep(0.2)
            notify("item/completed", {"threadId": session, "turnId": "turn", "item": {**base, "id": "wait-" + tool_id, "tool": "wait", "agentsStates": {child: {"status": "errored" if failed else "completed", "message": result}}}})
        elif protocol == "claude":
            send({"type": "assistant", "message": {"id": "tools-" + tool_id, "content": [{"type": "tool_use", "id": tool_id, "name": "Agent", "input": instruction}]}})
            time.sleep(0.2)
            send({"type": "user", "tool_use_result": {"agentId": "claude-child-" + str(index)}, "message": {"content": [{"type": "tool_result", "tool_use_id": tool_id, "is_error": failed, "content": [{"type": "text", "text": result}]}]}})
        elif protocol == "acp":
            notify("session/update", {"sessionId": session, "update": {"sessionUpdate": "tool_call", "toolCallId": tool_id, "title": "task", "kind": "other", "status": "in_progress", "rawInput": instruction}})
            time.sleep(0.2)
            notify("session/update", {"sessionId": session, "update": {"sessionUpdate": "tool_call_update", "toolCallId": tool_id, "status": "failed" if failed else "completed", "rawOutput": [{"type": "content", "content": {"type": "text", "text": result}}]}})
        else:
            base = {"toolCallId": tool_id, "toolName": "Task", "input": instruction}
            notify("session/event", {"sessionId": session, "eventId": tool_id + "-start", "type": "tool.updated", "payload": {**base, "kind": "running"}})
            time.sleep(0.2)
            notify("session/event", {"sessionId": session, "eventId": tool_id + "-done", "type": "tool.updated", "payload": {"toolCallId": tool_id, "kind": "failed" if failed else "completed", "result": {"content": [{"type": "text", "text": result}]}}})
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
        delegated(request)
    elif request.get("type") == "control_request":
        send({"type": "control_response", "response": {"subtype": "success", "request_id": request["request_id"], "response": {}}})
    elif request.get("type") == "user":
        send({"type": "system", "session_id": session})
        delegated(request)
    elif "id" in request:
        reply(request, {})
