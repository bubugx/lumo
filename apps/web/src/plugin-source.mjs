export function pluginSource(plugin) {
  return { href: `https://www.npmjs.com/package/${plugin.packageName}`, label: 'npm' };
}
