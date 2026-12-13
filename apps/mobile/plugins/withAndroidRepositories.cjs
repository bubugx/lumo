const { withProjectBuildGradle } = require("expo/config-plugins");

module.exports = function withAndroidRepositories(config) {
  return withProjectBuildGradle(config, (config) => {
    const marker = "// Lumo: repositories for dynamically linked Expo modules";
    if (!config.modResults.contents.includes(marker)) {
      config.modResults.contents += `
${marker}
gradle.beforeProject { project ->
  project.repositories.maven {
    url = uri('https://www.jitpack.io')
    content { includeGroup('com.github.Dimezis') }
  }
}
`;
    }
    return config;
  });
};
