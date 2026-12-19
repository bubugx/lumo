#!/usr/bin/env python3
"""Deterministic Codex peer that actually queries the native Lumo MCP gateway."""
import json
import os
import subprocess
import sys

session = "lumo-guide-acceptance"
configuration = None
instructions = ""


def send(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def reply(request, result):
    send({"jsonrpc": "2.0", "id": request["id"], "result": result})


def notify(method, params):
    send({"jsonrpc": "2.0", "method": method, "params": params})


def consult(question):
    assert "## @lumo 统一管家" in instructions, "Missing mention policy at CLI boundary"
    assert "用户只要求分析或设计时" in instructions, "Missing user intent boundary"
    spec = configuration["mcp_servers"]["lumo_tools"]
    process = subprocess.Popen(
        [spec["command"], *spec.get("args", [])],
        env={**os.environ, **spec.get("env", {})},
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8",
    )
    exchanges = []

    def rpc(method, params):
        request = {"jsonrpc": "2.0", "id": len(exchanges) + 1, "method": method, "params": params}
        process.stdin.write(json.dumps(request) + "\n")
        process.stdin.flush()
        response = json.loads(process.stdout.readline())
        assert "error" not in response, response
        exchanges.append({"request": request, "response": response})
        return response["result"]

    def tool(name, arguments):
        result = rpc("tools/call", {"name": name, "arguments": arguments})
        assert not result.get("isError"), result
        return json.loads(result["content"][0]["text"])

    try:
        rpc("initialize", {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "guide-qa", "version": "1"}})
        entries = rpc("tools/list", {})["tools"]
        assert len(entries) == 4, entries
        found = tool("tools_search", {"query": "lumo"})
        assert any(module["module"] == "lumo" for module in found["modules"])
        loaded = tool("tools_load", {"module": "lumo", "tools": ["lumo_guide"]})
        assert loaded["tools"][0]["annotations"]["readOnlyHint"]
        guide = tool("tools_read", {"module": "lumo", "tool": "lumo_guide", "arguments": {"question": question[:2000]}})
        assert guide["consultationOnly"] is True
        assert any(module["module"] == "browser" for module in guide["availableModules"])
        assert any(module["module"] == "terminal" for module in guide["availableModules"])
        assert not any(module["module"] == "plugin:lumo.figma" for module in guide["availableModules"])
        return guide, exchanges
    finally:
        process.stdin.close()
        process.wait(timeout=10)


for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    if method == "initialize":
        reply(request, {})
    elif method in ("config/read", "account/read"):
        reply(request, {})
    elif method == "model/list":
        reply(request, {"data": [{"model": "fixture", "displayName": "Fixture", "isDefault": True}]})
    elif method in ("thread/start", "thread/resume"):
        configuration = request["params"]["config"]
        instructions = request["params"]["developerInstructions"]
        reply(request, {"thread": {"id": session}})
    elif method == "turn/start":
        reply(request, {"turn": {"id": "guide-turn"}})
        question = "\n".join(item.get("text", "") for item in request["params"].get("input", []))
        question = question.rsplit("@lumo", 1)[-1].split("\n\n以上", 1)[0].strip()
        try:
            assert "如何" in question, "User question was not delivered"
            guide, exchanges = consult(question)
            expected = "开发网页并验收" if "开发网页" in question else "设计界面与原型"
            assert guide["scenarios"][0]["name"] == expected, guide["scenarios"]
            with open(os.environ["LUMO_GUIDE_QA_REPORT"], "a", encoding="utf-8") as report:
                report.write(json.dumps({"question": question, "policy": instructions, "exchanges": exchanges}, ensure_ascii=False) + "\n")
            text = "已查询 Lumo 能力指南。\n\n" + "\n\n".join(
                scenario["name"] + "：\n" + "\n".join(scenario["steps"])
                for scenario in guide["scenarios"]
            ) + "\n\n以上是能力咨询方案；未创建、修改或执行任务。"
            notify("item/completed", {"threadId": session, "turnId": "guide-turn", "item": {"type": "agentMessage", "id": "guide-reply", "text": text}})
            notify("turn/completed", {"threadId": session, "turn": {"id": "guide-turn", "status": "completed"}})
        except Exception as error:
            notify("error", {"message": str(error)})
            notify("turn/completed", {"threadId": session, "turn": {"id": "guide-turn", "status": "failed", "error": {"message": str(error)}}})
    elif "id" in request:
        reply(request, {})
