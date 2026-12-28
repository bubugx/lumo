#!/usr/bin/env python3
"""Model-free Cline ACP peer: only the native MCP settings file is consumed."""
import json
import os
import subprocess
import sys

assert "--acp" in sys.argv
assert os.environ["CLINE_SESSION_BACKEND_MODE"] == "local", "Hub ignores child MCP settings"
settings_path = os.environ["CLINE_MCP_SETTINGS_PATH"]
with open(settings_path) as file:
    settings = json.load(file)
with open(os.environ["CLINE_QA_SETTINGS_LOG"], "a") as file:
    file.write(settings_path + "\n")


def send(value):
    print(json.dumps(value), flush=True)


for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    result = {}
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}}
    elif method in ("session/new", "session/load"):
        assert request["params"]["mcpServers"] == [], "Use native settings exactly once"
        result = {"sessionId": "cline-mcp-fixture"}
    elif method == "session/prompt":
        server = settings["mcpServers"][os.environ.get("CLINE_QA_PROBE_SERVER", "lumo_resource_probe")]
        requests = [
            {"id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05"}},
            {"id": 2, "method": "tools/list"},
            {"id": 3, "method": "tools/call", "params": {"name": "read_nonce", "arguments": {}}},
        ]
        child = subprocess.run(
            [server["command"], *server["args"]],
            input="".join(json.dumps({"jsonrpc": "2.0", **item}) + "\n" for item in requests),
            text=True, capture_output=True, check=True, timeout=5,
            cwd=server["cwd"], env={**os.environ, **server.get("env", {})},
        )
        responses = [json.loads(packet) for packet in child.stdout.splitlines()]
        text = next(item for item in responses if item["id"] == 3)["result"]["content"][0]["text"]
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "cline-mcp-fixture", "update": {"sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": text}}
        }})
        result = {"stopReason": "end_turn"}
    if "id" in request:
        send({"jsonrpc": "2.0", "id": request["id"], "result": result})
