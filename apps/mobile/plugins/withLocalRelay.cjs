const {
  withAndroidManifest,
  withDangerousMod,
} = require("expo/config-plugins");
const { mkdir, writeFile } = require("node:fs/promises");
const path = require("node:path");

// Production pairing requires HTTPS. Keep the loopback development pairing
// usable with `adb reverse`, without permitting cleartext to remote hosts.
module.exports = function withLocalRelay(config) {
  config = withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    if (application)
      application.$["android:networkSecurityConfig"] =
        "@xml/lumo_network_security";
    return config;
  });
  return withDangerousMod(config, [
    "android",
    async (config) => {
      const directory = path.join(
        config.modRequest.platformProjectRoot,
        "app/src/main/res/xml",
      );
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, "lumo_network_security.xml"),
        `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">::1</domain>
  </domain-config>
</network-security-config>
`,
      );
      return config;
    },
  ]);
};
