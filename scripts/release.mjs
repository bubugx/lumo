import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { deploymentEnvironment, deploymentOrigin, deploymentHost } from './deployment-environment.mjs';
const environment = deploymentEnvironment();

const { values } = parseArgs({ options: {
  platforms: { type: 'string', default: 'mac-arm64,mac-x64,windows-x64,android' },
  help: { type: 'boolean', default: false },
} });
if (values.help) {
  console.log('pnpm run release --platforms mac-arm64,mac-x64,windows-x64,android');
  console.log('Default: mac-arm64,mac-x64,windows-x64,android plus iOS Web. Explicit ios requires Xcode and distribution signing.');
  console.log('Build and stage clients, deploy services, publish downloads, then verify the public site.');
  process.exit(0);
}
deploymentHost(environment);
const origin = deploymentOrigin(environment);
const supported = new Set(['mac-arm64', 'mac-x64', 'windows-x64', 'android', 'ios']);
const platforms = [...new Set(values.platforms.split(','))];
if (platforms.some(platform => !supported.has(platform))) throw new Error('Unsupported release platform');
if (!environment.LUMO_ADMIN_PASSWORD) throw new Error('LUMO_ADMIN_PASSWORD is required for final deployment verification');
if (platforms.includes('ios') && (process.platform !== 'darwin' || !environment.LUMO_IOS_EXPORT_OPTIONS)) {
  throw new Error('Explicit native iOS release requires Xcode/signing and LUMO_IOS_EXPORT_OPTIONS; the default release provides iOS Web');
}
if (platforms.some(platform => platform.startsWith('mac-')) && process.platform !== 'darwin') {
  throw new Error('macOS releases require a macOS builder');
}
const root = resolve(import.meta.dirname, '..');
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const run = (args, env = environment) => new Promise((done, reject) => {
  const child = spawn(pnpm, args, { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? done() : reject(new Error(`pnpm ${args.join(' ')} exited ${code}`)));
});
for (const platform of platforms) await run(['run', 'client:build', platform]);
if (['mac-arm64','mac-x64','windows-x64'].every(platform => platforms.includes(platform))) await run(['run','client:update:verify']);
await run(['run', 'plugin:publish']);
await run(['run', 'deploy']);
await run(['run', 'client:publish']);
const verificationEnv = { ...environment };
delete verificationEnv.LUMO_VERIFY_TRANSPORT;
delete verificationEnv.LUMO_VERIFY_SKIP_DOWNLOADS;
await run(['run', 'deploy:verify'], verificationEnv);
await run(['run', 'client:update:publish']);
console.log(`Release verified: ${platforms.join(', ')} at ${origin}`);
