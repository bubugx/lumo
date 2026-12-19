import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { parseEnv } from "node:util";

/** Operator configuration stays local; explicit environment settings win. */
export function deploymentEnvironment(environment = process.env) {
  const file =
    environment.LUMO_DEPLOY_CONFIG || resolve(import.meta.dirname, "../deploy/.env.local");
  let local = {};
  try {
    local = parseEnv(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" || environment.LUMO_DEPLOY_CONFIG) throw error;
  }
  return { ...local, ...environment };
}

export function deploymentHost(environment) {
  const host = environment.LUMO_DEPLOY_HOST;
  // eslint-disable-next-line no-control-regex -- Reject control characters in deployment host input.
  if (!host || host.startsWith("-") || /[\s\x00-\x1f]/.test(host))
    throw Error(
      "请在 deploy/.env.local 或环境变量中设置 LUMO_DEPLOY_HOST（例如 deploy@203.0.113.10）",
    );
  return host;
}

export function serviceOrigin(value, name, { allowLoopback = false } = {}) {
  const url = URL.parse(value ?? "");
  const loopback =
    url?.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    !url ||
    (url.protocol !== "https:" && !(allowLoopback && loopback)) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.href !== url.origin + "/"
  )
    throw Error(`Set ${name} to an HTTPS origin (scheme, host and optional port)`);
  return url.origin;
}

export function deploymentOrigin(environment) {
  return serviceOrigin(environment.LUMO_PUBLIC_ORIGIN, "LUMO_PUBLIC_ORIGIN");
}

export function deploymentAdmin(environment) {
  const admin = environment.LUMO_ADMIN_EMAIL || environment.LUMO_DEPLOY_ADMIN;
  if (!admin)
    throw Error("Set LUMO_DEPLOY_ADMIN or LUMO_ADMIN_EMAIL in the deployment environment");
  return admin;
}

export function deploymentSshArgs(environment) {
  return [
    ...(environment.LUMO_SSH_CONTROL ? ["-S", environment.LUMO_SSH_CONTROL] : []),
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
  ];
}

export function verificationBrowserOptions(environment) {
  return {
    headless: true,
    channel: environment.LUMO_BROWSER_CHANNEL || "chrome",
    ...(environment.LUMO_BROWSER_DIRECT === "1" ? { args: ["--no-proxy-server"] } : {}),
  };
}

/** Never include operator configuration or keys in a release payload. */
export function deploymentAsset(source) {
  const name = basename(source);
  return !(
    (/^\.env(?:\.|$)/.test(name) && !name.endsWith(".example")) ||
    ["runtime.env", "deploy.env", ".npmrc.local", ".ssh", "private"].includes(name) ||
    /\.(pem|key|p8|p12|pfx|jks|keystore|mobileprovision|provisionprofile|kdbx)$/i.test(name)
  );
}
