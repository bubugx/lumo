import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { pluginPackages, preparedPluginPackages } from '../plugin-packages.mjs';

const { c: tarCreate } = createRequire(new URL('../../apps/server/package.json', import.meta.url))('tar');

async function fixture(t, { mismatchedManifest = false } = {}) {
  const root = await mkdtemp(resolve(tmpdir(), 'lumo-prepared-plugins-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = resolve(root, 'release');
  await mkdir(directory);
  await mkdir(resolve(root, 'package'));
  const manifest = { apiVersion: 1, id: 'lumo.example', name: 'Example', version: '1.0.0', permissions: [], panel: 'panel.html' };
  const pkg = { name: '@lumo-app/example', version: '1.0.0', lumo: { publisherId: 'publisher', manifest: mismatchedManifest ? { ...manifest, name: 'Different' } : manifest } };
  await writeFile(resolve(root, 'package/package.json'), JSON.stringify(pkg));
  await writeFile(resolve(root, 'package/lumo.plugin.json'), JSON.stringify(manifest));
  await writeFile(resolve(root, 'package/panel.html'), '<h1>Example</h1>');
  const chunks = [];
  for await (const chunk of tarCreate({ cwd: root, gzip: true }, ['package'])) chunks.push(chunk);
  const bytes = Buffer.concat(chunks), file = resolve(directory, 'lumo-app-example-1.0.0.tgz');
  const item = { name: pkg.name, version: pkg.version, file, bytes: bytes.length, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
  await writeFile(file, bytes);
  await writeFile(resolve(directory, 'packages.json'), JSON.stringify([item]));
  return { root, directory, file, pkg, manifest };
}

test('a prepared release keeps its packaged version after workspace development advances', async t => {
  const { root, directory, pkg, manifest } = await fixture(t);
  const source = resolve(root, 'plugins/example');
  await mkdir(source, { recursive: true });
  const nextManifest = { ...manifest, version: '2.0.0' };
  await writeFile(resolve(source, 'lumo.plugin.json'), JSON.stringify(nextManifest));
  await writeFile(resolve(source, 'package.json'), JSON.stringify({ ...pkg, version: '2.0.0', lumo: { ...pkg.lumo, manifest: nextManifest } }));
  assert.equal((await pluginPackages(root))[0].package.version, '2.0.0');
  const frozen = await preparedPluginPackages(directory);
  assert.equal(frozen[0].package.version, '1.0.0');
  assert.deepEqual(frozen[0].manifest, manifest);
});

test('a modified archive cannot resume an approved prepared release', async t => {
  const { directory, file } = await fixture(t);
  await writeFile(file, Buffer.concat([await readFile(file), Buffer.from([0])]));
  await assert.rejects(preparedPluginPackages(directory), /Prepared package changed/);
});

test('a valid archive hash cannot hide divergent npm and plugin manifests', async t => {
  const { directory } = await fixture(t, { mismatchedManifest: true });
  await assert.rejects(preparedPluginPackages(directory), /Prepared package metadata differs/);
});
