import { spawn } from "node:child_process";
import { isDeepStrictEqual, parseArgs } from "node:util";
import {
  deploymentAdmin,
  deploymentEnvironment,
  deploymentHost,
} from "./deployment-environment.mjs";
import { pluginPackages, preparedPluginPackages } from "./plugin-packages.mjs";

const environment = deploymentEnvironment();
const host = deploymentHost(environment),
  admin = deploymentAdmin(environment);
const { values } = parseArgs({ options: { "prepared-directory": { type: "string" } } });
const packages = values["prepared-directory"]
  ? await preparedPluginPackages(values["prepared-directory"])
  : await pluginPackages();
// Confirm every publication exists before changing the production catalog.
for (const plugin of packages) {
  const response = await fetch(
    `https://registry.npmjs.org/${encodeURIComponent(plugin.package.name)}/${plugin.package.version}`,
    { signal: AbortSignal.timeout(30000) },
  );
  if (!response.ok)
    throw Error(
      `${plugin.package.name}@${plugin.package.version} is not published: HTTP ${response.status}`,
    );
  const metadata = await response.json();
  if (!isDeepStrictEqual(metadata.lumo, plugin.package.lumo))
    throw Error(`Published metadata differs: ${plugin.package.name}`);
}
const configurations = packages.map((plugin) => ({
  name: plugin.package.name,
  version: plugin.package.version,
}));
const script = `import { publishOfficialPlugin } from './apps/server/src/official-plugin.ts';
for (const item of ${JSON.stringify(configurations)}) {
  console.log(JSON.stringify(await publishOfficialPlugin({ dbPath: process.env.LUMO_SERVER_DB,
    packageName: item.name, version: item.version, adminAccount: ${JSON.stringify(admin)} })));
}`;
const sshArgs = environment.LUMO_SSH_CONTROL ? ["-S", environment.LUMO_SSH_CONTROL] : [];
await new Promise((done, reject) => {
  const child = spawn(
    "ssh",
    [
      ...sshArgs,
      host,
      "docker exec -i lumo-api-1 node --experimental-strip-types --input-type=module -",
    ],
    {
      env: environment,
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
  child.once("error", reject);
  child.stdin.once("error", reject);
  child.once("exit", (code) =>
    code === 0 ? done() : reject(Error(`Plugin registration exited ${code}`)),
  );
  child.stdin.end(script);
});
console.log(`Registered ${configurations.length} verified official npm packages`);
