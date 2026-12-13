import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { publishOfficialPlugin } from "../src/official-plugin.ts";
const { values } = parseArgs({
  options: {
    config: { type: "string" },
    package: { type: "string" },
    version: { type: "string" },
    admin: { type: "string" },
  },
});
const configurations = values.config
  ? JSON.parse(await readFile(values.config, "utf8"))
  : { name: values.package, version: values.version };
if (!values.admin || !process.env.LUMO_SERVER_DB) throw new Error("需要 --admin 及 LUMO_SERVER_DB");
for (const config of Array.isArray(configurations) ? configurations : [configurations]) {
  if (!config.name || !config.version) throw new Error("需要有效的插件包名和版本");
  console.log(
    JSON.stringify(
      await publishOfficialPlugin({
        dbPath: process.env.LUMO_SERVER_DB,
        packageName: config.name,
        version: config.version,
        adminAccount: values.admin,
      }),
      null,
      2,
    ),
  );
}
