import semver from "semver";
import type { DatabaseSync } from "node:sqlite";

// Fixed-size HyperLogLog (4096 registers). No installation identifiers or raw
// events are stored. Small cardinalities use linear-counting correction.
const SIZE = 4096;
const MAX_DAILY_CLIENT_VERSIONS = 32;
export function mergeRegisters(sketches) {
  const merged = Buffer.alloc(SIZE);
  for (const sketch of sketches) {
    if (!sketch || sketch.length !== SIZE) throw new Error("Invalid cardinality sketch");
    for (let i = 0; i < SIZE; i++) merged[i] = Math.max(merged[i], sketch[i]);
  }
  return merged;
}
export function addRegister(existing, digest) {
  const bytes = Buffer.from(digest, "hex");
  const registers = existing ? Buffer.from(existing) : Buffer.alloc(SIZE);
  const index = (bytes[0] << 4) | (bytes[1] >> 4);
  let rank = 1;
  for (let bit = 12; bit < 256; bit++) {
    if (bytes[Math.floor(bit / 8)] & (1 << (7 - (bit % 8)))) break;
    rank++;
  }
  const changed = rank > registers[index];
  if (changed) registers[index] = rank;
  return { registers, changed };
}
export function estimate(registers) {
  if (!registers) return 0;
  let sum = 0,
    zeros = 0;
  for (const rank of registers) {
    sum += 2 ** -rank;
    if (rank === 0) zeros++;
  }
  let n = ((0.7213 / (1 + 1.079 / SIZE)) * SIZE * SIZE) / sum;
  if (n <= 2.5 * SIZE && zeros) n = SIZE * Math.log(SIZE / zeros);
  return Math.round(n);
}

export function addClientVersion(
  db: DatabaseSync,
  day: string,
  platform: string,
  reported: string | string[] | undefined,
  client: string,
) {
  // Build metadata can vary across binaries of the same release.
  const version = typeof reported === "string" && reported.length <= 64 && semver.valid(reported);
  if (!version) return;
  const previous = db
    .prepare(
      "SELECT registers FROM client_version_sketches WHERE day=? AND platform=? AND version=?",
    )
    .get(day, platform, version);
  if (!previous) {
    const { count } = db
      .prepare("SELECT count(*) AS count FROM client_version_sketches WHERE day=? AND platform=?")
      .get(day, platform) as { count: number };
    // A version is client-reported. Bound new sketches while keeping existing
    // version and overall installation counts available for later reports.
    if (count >= MAX_DAILY_CLIENT_VERSIONS) return;
  }
  const { changed, registers } = addRegister(previous?.registers, client);
  if (changed)
    db.prepare(
      "INSERT INTO client_version_sketches VALUES(?,?,?,?) ON CONFLICT(day,platform,version) DO UPDATE SET registers=excluded.registers",
    ).run(day, platform, version, registers);
}

export function clientVersionDistribution(
  db: DatabaseSync,
  since: string,
  until: string,
  platform: string,
  total: number,
) {
  const groups = new Map<string, Buffer>();
  const covered = Buffer.alloc(SIZE);
  const allPlatforms = platform === "all";
  const rows = db
    .prepare(
      "SELECT version,registers FROM client_version_sketches WHERE day BETWEEN ? AND ?" +
        (allPlatforms ? "" : " AND platform=?"),
    )
    .iterate(since, until, ...(allPlatforms ? [] : [platform]));
  for (const row of rows) {
    const version = row.version as string;
    const registers = row.registers as Uint8Array;
    let group = groups.get(version);
    if (!group) {
      group = Buffer.alloc(SIZE);
      groups.set(version, group);
    }
    for (let index = 0; index < SIZE; index++) {
      group[index] = Math.max(group[index], registers[index]);
      covered[index] = Math.max(covered[index], registers[index]);
    }
  }
  return {
    rows: [...groups]
      .map(([version, registers]) => ({ version, activeInstallations: estimate(registers) }))
      .sort(
        (a, b) =>
          b.activeInstallations - a.activeInstallations || semver.rcompare(a.version, b.version),
      ),
    unreported: Math.max(0, total - estimate(covered)),
  };
}
