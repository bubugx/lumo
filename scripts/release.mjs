import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { deploymentEnvironment, deploymentHost } from './deployment-environment.mjs';
import { releaseBase, validateManifests, verifyBytes } from './github-release.mjs';

const { values } = parseArgs({ options: {
  tag: { type: 'string' },
  help: { type: 'boolean' },
} });
if (values.help || !values.tag) {
  console.log('pnpm run release --tag v0.1.60');
  console.log('Verify a published GitHub Release and register its download links and signed update metadata on your Lumo server.');
  if (!values.help) process.exitCode = 1;
} else {
  const environment = deploymentEnvironment();
  deploymentHost(environment);
  const base = releaseBase(environment.LUMO_GITHUB_REPOSITORY, values.tag);
  const get = async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok) throw Error(`GitHub asset unavailable (HTTP ${response.status}): ${url}`);
    return response;
  };
  const [latest, updates] = await Promise.all(['latest.json', 'updates.json']
    .map(async file => (await get(base + file)).json()));
  validateManifests(latest, updates, base, values.tag);
  const unique = new Map([
    ...latest.artifacts.map(item => [item.downloadUrl, item]),
    ...updates.artifacts.map(item => [item.url, item]),
  ]);
  await Promise.all([...unique].map(async ([url, item]) => {
    try {
      await verifyBytes(item, (await get(url)).body);
    } catch (error) {
      throw new Error(`Could not verify GitHub release asset: ${url}`, { cause: error });
    }
  }));
  const directory = await mkdtemp(join(tmpdir(), 'lumo-release-'));
  const run = (script) => new Promise((done, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...environment, LUMO_CLIENT_OUTPUT: directory, LUMO_DOWNLOAD_METADATA_ONLY: '1' },
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? done() : reject(Error(`${script} exited ${code}`)));
  });
  try {
    await writeFile(join(directory, 'latest.json'), JSON.stringify(latest));
    await writeFile(join(directory, 'updates.json'), JSON.stringify(updates));
    await run('scripts/publish-client-update-over-ssh.mjs');
    await run('scripts/publish-downloads.mjs');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
