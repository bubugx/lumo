const { withAndroidManifest } = require("expo/config-plugins");

// Incremental prebuild preserves the old RECORD_AUDIO removal directive even
// after removing it from blockedPermissions. Explicitly migrate that entry.
module.exports = function withSpeechPermissions(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    const permissions = (manifest["uses-permission"] ||= []);
    const name = "android.permission.RECORD_AUDIO";
    const microphone = permissions.find((item) => item.$["android:name"] === name);
    if (microphone) delete microphone.$["tools:node"];
    else permissions.push({ $: { "android:name": name } });
    return config;
  });
};
