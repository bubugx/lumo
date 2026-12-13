import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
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
              five_hour: { utilization: 25.5, resets_at: "2026-11-07T18:00:00Z" },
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
