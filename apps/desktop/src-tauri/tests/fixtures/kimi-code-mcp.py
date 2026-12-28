#!/usr/bin/env python3
"""Kimi Code ACP fixture: MCP is passed through session/new and invoked."""
import json
import sys
from pathlib import Path

assert sys.argv[1:] == ["acp"]


def send(value):
    print(json.dumps(value), flush=True)


for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    result = {}
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {"loadSession": True, "mcpCapabilities": {"http": True, "sse": True}}}
    elif method in ("session/new", "session/load"):
        servers = request["params"].get("mcpServers", [])
        by_name = {server["name"]: server for server in servers}
        assert Path(by_name["probe"]["command"]).name.lower() in ("node", "node.exe")
        assert by_name["probe_http"]["type"] == "http"
        assert by_name["probe_sse"]["type"] == "sse"
        assert "Bearer fixture-native-token" in json.dumps(by_name["probe_http"])
        result = {"sessionId": "kimi-code-fixture"}
    elif method == "session/prompt":
        assert "Use the selected Skill from Lumo." in json.dumps(request["params"])
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "kimi-code-fixture", "update": {"sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": "KIMI_CODE_MCP_OK"}}
        }})
        result = {"stopReason": "end_turn"}
    if "id" in request:
        send({"jsonrpc": "2.0", "id": request["id"], "result": result})
