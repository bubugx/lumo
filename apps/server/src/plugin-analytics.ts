import type { DatabaseSync } from "node:sqlite";
import { addRegister, estimate, mergeRegisters } from "./analytics.ts";

export const pluginUsageSchema = {
  type: "array",
  maxItems: 20,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "opens", "tool_completed", "tool_failed"],
    properties: {
      id: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9.-]{0,159}$" },
      opens: { type: "integer", minimum: 0, maximum: 100 },
      tool_completed: { type: "integer", minimum: 0, maximum: 100 },
      tool_failed: { type: "integer", minimum: 0, maximum: 100 },
    },
  },
};

// Called inside the same receipt transaction as the application counters.
export function addPluginUsage(
  db: DatabaseSync,
  rows,
  day: string,
  platform: string,
  client: string,
  time: number,
) {
  for (const row of rows) {
    if (!(row.opens + row.tool_completed + row.tool_failed)) continue;
    db.prepare(
      `INSERT INTO plugin_daily_stats VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(day,plugin,platform) DO UPDATE SET opens=opens+excluded.opens,
      tool_completed=tool_completed+excluded.tool_completed,tool_failed=tool_failed+excluded.tool_failed,
      last_used_at=MAX(last_used_at,excluded.last_used_at)`,
    ).run(day, row.id, platform, row.opens, row.tool_completed, row.tool_failed, time);
    const stored = db
      .prepare(
        "SELECT registers FROM plugin_daily_sketches WHERE day=? AND plugin=? AND platform=?",
      )
      .get(day, row.id, platform);
    const { registers, changed } = addRegister(stored?.registers, client);
    if (changed)
      db.prepare(
        `INSERT INTO plugin_daily_sketches VALUES(?,?,?,?)
      ON CONFLICT(day,plugin,platform) DO UPDATE SET registers=excluded.registers`,
      ).run(day, row.id, platform, registers);
    db.prepare("INSERT OR IGNORE INTO meta VALUES('plugin_telemetry_first_received',?)").run(
      String(time),
    );
  }
}

export function pluginAnalytics(
  db: DatabaseSync,
  since: string,
  until: string,
  platform: string,
  pluginId = "",
) {
  const rows = db
    .prepare(
      `SELECT day,plugin,platform,opens,tool_completed,tool_failed,last_used_at FROM plugin_daily_stats
    WHERE day>=? AND day<=? AND (?='all' OR platform=?) ORDER BY day`,
    )
    .all(since, until, platform, platform);
  const sketches = db
    .prepare(
      `SELECT day,plugin,registers FROM plugin_daily_sketches
    WHERE day>=? AND day<=? AND (?='all' OR platform=?)`,
    )
    .all(since, until, platform, platform);
  // Group once: daily and per-plugin estimates must not rescan the entire
  // period for every chart point or plugin in the catalog.
  const group = (entries, key: string) => {
    const groups = new Map<string, typeof entries>();
    for (const row of entries) {
      const value = String(row[key]);
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value)!.push(row);
    }
    return groups;
  };
  const byPlugin = group(rows, "plugin");
  const sketchesByPlugin = group(sketches, "plugin");
  const selected = (row) => !pluginId || row.plugin === pluginId;
  const selectedRows = rows.filter(selected);
  const selectedSketches = sketches.filter(selected);
  const byDay = group(selectedRows, "day");
  const sketchesByDay = group(selectedSketches, "day");
  const total = (selectedRows, selectedSketches) => ({
    opens: selectedRows.reduce((n, row) => n + Number(row.opens), 0),
    toolCompleted: selectedRows.reduce((n, row) => n + Number(row.tool_completed), 0),
    toolFailed: selectedRows.reduce((n, row) => n + Number(row.tool_failed), 0),
    activeInstallations: estimate(mergeRegisters(selectedSketches.map((row) => row.registers))),
    lastUsedAt:
      selectedRows.reduce((latest, row) => Math.max(latest, Number(row.last_used_at)), 0) || null,
  });
  const catalog = db
    .prepare(
      `SELECT p.id,p.package_name,
    (SELECT manifest FROM releases r WHERE r.plugin_id=p.id ORDER BY r.created DESC LIMIT 1) AS manifest
    FROM plugins p`,
    )
    .all();
  const metadata = new Map(catalog.map((row) => [String(row.id), row]));
  const ids = new Set([
    ...catalog.map((row) => String(row.id)),
    ...rows.map((row) => String(row.plugin)),
  ]);
  const items = [...ids]
    .map((id) => {
      const meta = metadata.get(id);
      const manifest = meta?.manifest ? JSON.parse(String(meta.manifest)) : {};
      const totals = total(byPlugin.get(id) || [], sketchesByPlugin.get(id) || []);
      return { id, name: manifest.name || id, packageName: meta?.package_name || "", ...totals };
    })
    .sort(
      (a, b) =>
        b.opens + b.toolCompleted + b.toolFailed - (a.opens + a.toolCompleted + a.toolFailed) ||
        a.id.localeCompare(b.id),
    );
  const length = Math.round((Date.parse(until) - Date.parse(since)) / 86400000) + 1;
  return {
    items,
    summary: total(selectedRows, selectedSketches),
    selectedPlugin: pluginId || null,
    daily: Array.from({ length }, (_, index) => {
      const day = new Date(Date.parse(since) + index * 86400000).toISOString().slice(0, 10);
      return { day, ...total(byDay.get(day) || [], sketchesByDay.get(day) || []) };
    }),
    firstReportAt:
      Number(
        db.prepare("SELECT value FROM meta WHERE key='plugin_telemetry_first_received'").get()
          ?.value,
      ) || null,
    range: { since, until, days: length, platform },
  };
}
