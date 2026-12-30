import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  deploymentEnvironment,
  deploymentOrigin,
  deploymentAdmin,
} from "./deployment-environment.mjs";
const environment = deploymentEnvironment();
const admin = deploymentAdmin(environment);
import { validateClientRelease } from "../apps/server/src/client-updates.ts";
const origin = deploymentOrigin(environment);
if (!environment.LUMO_ADMIN_PASSWORD)
  throw new Error("LUMO_ADMIN_PASSWORD is required to publish a client update");
const staged = JSON.parse(
  await readFile(resolve("apps/web/public/downloads/updates.json"), "utf8"),
);
const release = {
  version: staged.version,
  notes: staged.notes,
  artifacts: staged.artifacts.map((a) => ({
    target: a.target,
    url: new URL(a.url, origin).href,
    signature: a.signature,
  })),
};
validateClientRelease(release, true);
for (const artifact of release.artifacts) {
  const response = await fetch(artifact.url, { method: "HEAD" });
  if (!response.ok) throw new Error("Update artifact unavailable: " + artifact.target);
}
const headers = { origin, "x-lumo-client": "web", "content-type": "application/json" };
const login = await fetch(origin + "/v1/auth/admin/login", {
  method: "POST",
  headers,
  body: JSON.stringify({ email: admin, password: environment.LUMO_ADMIN_PASSWORD }),
});
if (!login.ok) throw new Error("Administrator authentication failed");
headers.cookie = login.headers.get("set-cookie").split(";")[0];
const request = async (path, body) => {
  const response = await fetch(origin + path, {
    headers,
    method: body ? "POST" : "GET",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.message || `HTTP ${response.status}`);
  return data;
};
const existing = (await request("/v1/admin/client-releases")).releases.find(
  (r) => r.version === release.version,
);
if (
  existing &&
  (!isDeepStrictEqual(existing.artifacts, release.artifacts) || existing.notes !== release.notes)
)
  throw new Error("An existing release with different content cannot be overwritten");
if (existing?.status === "withdrawn")
  throw new Error("This version was withdrawn; republish it in the admin console");
const record = existing || (await request("/v1/admin/client-releases", release)).release;
await request(`/v1/admin/client-releases/${record.id}/status`, { status: "published" });
const channel = release.version.endsWith("-beta") ? "?channel=beta" : "";
for (const artifact of release.artifacts) {
  const [os, arch] = artifact.target.split("-");
  const response = await fetch(`${origin}/v1/client-updates/${os}/${arch}/0.0.0${channel}`);
  if (response.status !== 200)
    throw new Error("Published update is unavailable: " + artifact.target);
  const feed = await response.json();
  if (
    feed.version !== release.version ||
    feed.signature !== artifact.signature ||
    feed.url !== artifact.url
  )
    throw new Error("Published update feed did not match " + artifact.target);
  console.log(`PASS update detection for ${feed.version}: ${artifact.target}`);
}
console.log(`Published signed client update ${release.version}`);
