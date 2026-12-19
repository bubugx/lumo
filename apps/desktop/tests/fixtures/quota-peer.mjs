import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const fixtureProtocol = process.env.LUMO_QA_QUOTA_PROTOCOL;
const used = fixtureProtocol
  ? Number(
      readFileSync(
        join(
          process.env[fixtureProtocol === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"],
          "quota.txt",
        ),
        "utf8",
      ),
    )
  : 25.5;

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (fixtureProtocol === "codex") {
    if (message.method === "initialized") continue;
    if (!["initialize", "account/rateLimits/read"].includes(message.method))
      throw Error("Quota query attempted a model turn");
    const result =
      message.method === "initialize"
        ? {}
        : {
            rateLimitsByLimitId: {
              codex: { primary: { usedPercent: used, windowDurationMins: 300 } },
            },
          };
    process.stdout.write(JSON.stringify({ id: message.id, result }) + "\n");
    continue;
  }
  if (message.type !== "control_request") throw Error("Quota query attempted a model turn");
  const request = message.request.subtype;
  if (!["initialize", "get_usage"].includes(request)) throw Error("Unexpected control request");
  const response =
    request === "initialize"
      ? {}
      : process.env.LUMO_QA_QUOTA_UNAVAILABLE === "1"
        ? { rate_limits_available: false }
        : {
            rate_limits_available: true,
            rate_limits: {
              five_hour: { utilization: used, resets_at: "2026-11-07T18:00:00Z" },
              seven_day: { utilization: 10, resets_at: "2026-11-10T18:00:00Z" },
            },
          };
  process.stdout.write(
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response },
    }) + "\n",
  );
}
