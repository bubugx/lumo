#!/usr/bin/env python3
"""Cline's one-provider-per-process ACP catalog and saved-key routing."""
import json
import os
import sys

args = sys.argv[1:]
assert args == ["--acp"] or (len(args) == 3 and args[:2] == ["--acp", "--data-dir"])
provider = os.environ["CLINE_PROVIDER"]
key = os.environ["CLINE_API_KEY"]
model = "shared-model"
if len(args) == 3:
    with open(os.path.join(args[2], "settings", "providers.json")) as file:
        settings = json.load(file)["providers"][provider]["settings"]
    assert key == settings["apiKey"], "credentials must come from the child's configuration directory"
    model = settings["model"]
else:
    assert key == provider + "-fixture-key"

def send(value):
    print(json.dumps(value), flush=True)

for line in sys.stdin:
    request = json.loads(line)
    method = request.get("method")
    result = {}
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}}
    elif method in ("session/new", "session/load"):
        result = {"sessionId": "cline-fixture", "models": {
            "currentModelId": model, "availableModels": [{"modelId": model, "name": "Shared Model"}]
        }}
    elif method in ("session/set_model", "session/set_config_option"):
        selected = request["params"].get("modelId", request["params"].get("value"))
        assert selected == model, "provider-qualified ids must be unwrapped before reaching Cline"
    elif method == "session/prompt":
        send({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "cline-fixture", "update": {"sessionUpdate": "agent_message_chunk",
                "content": {"type": "text", "text": "PROVIDER=" + provider + ";KEY=" + key + ";MODEL=" + model}}
        }})
        result = {"stopReason": "end_turn"}
    if "id" in request:
        send({"jsonrpc": "2.0", "id": request["id"], "result": result})
