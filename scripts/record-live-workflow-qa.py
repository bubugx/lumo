"""Read actual Lumo data after manual UI acceptance; never supplies model replies."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import sqlite3

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--data-root", required=True)
parser.add_argument("--name", required=True, help="Exact name created through the real UI")
parser.add_argument("--out", required=True)
parser.add_argument("--previous", help="Prior receipt; requires an update to the same workflow ID")
args = parser.parse_args()
root = Path(args.data_root).resolve()
snapshot = json.loads((root / "workspace.json").read_text())
db = sqlite3.connect((root / "host-runtime/host.sqlite").as_uri() + "?mode=ro", uri=True)
rows = db.execute(
    "SELECT key_name,value,updated FROM plugin_records WHERE plugin=? AND collection=?",
    ("lumo.workflow-studio", "workflows"),
).fetchall()
db.close()
workflows = []
for key, raw, updated in rows:
    value = json.loads(raw)
    canonical = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    workflows.append({
        "id": value["id"], "storageKey": key, "name": value["name"],
        "description": value.get("description", ""), "nodes": len(value["nodes"]),
        "nodeIds": [node["id"] for node in value["nodes"]],
        "definitionSha256": hashlib.sha256(canonical.encode()).hexdigest(),
        "updatedAt": updated,
    })
matches = [item for item in workflows if item["name"] == args.name]
assert len(matches) == 1, "Expected one real stored workflow named {!r}; found {}".format(args.name, len(matches))
target = matches[0]
assert target["storageKey"] == target["id"], "Workflow storage key differs from its ID"
plugin = next(item for item in snapshot["plugins"] if item["id"] == "lumo.workflow-studio")
assert plugin["enabled"], "Workflow plugin is disabled"
assets = {}
plugin_root = root / "plugins/lumo.workflow-studio"
installed = json.loads((plugin_root / "lumo.plugin.json").read_text())
for name in [installed.get("entry"), installed.get("panel"), "lumo.plugin.json"]:
    if not name:
        continue
    path = plugin_root / name
    if path.is_file():
        assets[name] = {"bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
artifacts = []
for session in snapshot["sessions"]:
    for message in session.get("messages", []):
        artifact = message.get("workflowArtifact")
        if artifact and artifact["id"] == target["id"]:
            artifacts.append({"sessionId": session["id"], "messageId": message["id"],
                "status": message.get("status"), "artifact": artifact})
report = {"checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "source": "Read-only inspection of files and SQLite written by the real Lumo application",
    "dataRoot": str(root), "workflowPlugin": {"enabled": plugin["enabled"],
        "version": plugin["manifest"]["version"], "assets": assets},
    "workflowCount": len(workflows), "workflow": target, "conversationArtifacts": artifacts}
if args.previous:
    previous = json.loads(Path(args.previous).read_text())
    assert previous["workflow"]["id"] == target["id"], "Update created a different workflow ID"
    assert previous["workflow"]["definitionSha256"] != target["definitionSha256"], "Workflow definition did not change"
    assert previous["workflowCount"] == len(workflows), "Workflow update changed the number of saved workflows"
    report["verifiedUpdate"] = {"sameId": True, "definitionChanged": True, "workflowCountUnchanged": True}
out = Path(args.out).resolve()
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
print(json.dumps({"receipt": str(out), "id": target["id"], "name": target["name"],
    "nodes": target["nodes"], "workflowCount": len(workflows), "verifiedUpdate": report.get("verifiedUpdate")}, ensure_ascii=False))
