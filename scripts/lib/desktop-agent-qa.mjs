import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const variable = (id) => id.toUpperCase().replaceAll("-", "_");

export function redactQa(value, env) {
  if (typeof value === "string")
    return Object.entries(env).reduce(
      (text, [key, secret]) =>
        /key|token|secret|password/i.test(key) && typeof secret === "string" && secret.length > 5
          ? text.split(secret).join("<REDACTED>")
          : text,
      value,
    );
  if (Array.isArray(value)) return value.map((item) => redactQa(item, env));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactQa(item, env)]),
    );
  return value;
}

export function desktopApp(id, name, env = process.env, home = homedir()) {
  const explicit = env[`LUMO_QA_${variable(id)}_APP`];
  if (explicit) return explicit;
  const app = [join(home, "Applications", name), join("/Applications", name)].find(existsSync);
  if (!app)
    throw new Error(`Missing ${name}; set LUMO_QA_${variable(id)}_APP to its installation.`);
  return app;
}

export function vendorCommand(id, env = process.env, home = homedir()) {
  const defaults = {
    cline: ["cline", ["--acp"], "Cline.app", "Contents/MacOS/cline-cli"],
    hermes: ["hermes", ["acp"], "Hermes Agent.app", "Contents/Resources/agent-payload/bin/hermes"],
    omp: ["omp", ["acp"]],
    "kimi-code": ["kimi", ["acp"]],
    pi: ["pi-acp", []],
  };
  const spec = defaults[id];
  if (!spec) throw new Error(`Unknown CLI Agent: ${id}`);
  const override = env[`LUMO_QA_${id === "pi" ? "PI_ACP" : variable(id)}_COMMAND`];
  if (override) return [override, spec[1]];
  if (spec[2]) {
    try {
      const command = join(desktopApp(id, spec[2], env, home), spec[3]);
      if (existsSync(command)) return [command, spec[1]];
    } catch {
      /* A standalone CLI may still be on PATH. */
    }
  }
  if (id === "kimi-code") {
    const command = join(home, ".kimi-code/bin/kimi");
    if (existsSync(command)) return [command, spec[1]];
  }
  return [spec[0], spec[1]];
}
