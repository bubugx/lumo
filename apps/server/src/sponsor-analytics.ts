import { createHmac } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import { addRegister, estimate, mergeRegisters } from "./analytics.ts";

const sources = ["desktop", "web"] as const;
const actions = ["setup", "website", "docs"] as const;
type Source = (typeof sources)[number];
type Action = (typeof actions)[number];
type Click = {
  source: Source;
  action: Action;
  entryId: number;
  visitorId: string;
  eventId: string;
};
type Row = {
  day: string;
  source: Source;
  entryId: number;
  action: Action;
  name: string;
  clicks: number;
  registers: Uint8Array;
};
type Totals = ReturnType<typeof totals>;
const date = (time: number) => new Date(time).toISOString().slice(0, 10);
const dayMs = 86_400_000;
const token = { type: "string", pattern: "^[a-zA-Z0-9_-]{20,80}$" };
const fail = (message: string, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });

function totals() {
  return { clicks: 0, setup: 0, website: 0, docs: 0, sketches: [] as Uint8Array[] };
}

function add(total: Totals, row: Row) {
  total.clicks += row.clicks;
  total[row.action] += row.clicks;
  total.sketches.push(row.registers);
}

function serialize({ sketches, ...counts }: Totals) {
  return { ...counts, visitors: sketches.length ? estimate(mergeRegisters(sketches)) : 0 };
}

export function registerSponsorAnalytics(
  app: FastifyInstance,
  {
    db,
    user,
    mutation,
    secret,
  }: {
    db: DatabaseSync;
    user: (request: FastifyRequest, admin: boolean) => unknown;
    mutation: (request: FastifyRequest) => void;
    secret: string;
  },
) {
  const model = db.prepare(
    "SELECT title AS name FROM recommendations WHERE id=? AND placement='model' AND enabled=1",
  );
  const sponsor = db.prepare("SELECT name FROM sponsors WHERE id=? AND enabled=1 AND url<>''");
  const lookup = db.prepare(
    "SELECT registers FROM sponsor_daily_clicks WHERE day=? AND source=? AND entry_id=? AND action=?",
  );
  const save = db.prepare(`
    INSERT INTO sponsor_daily_clicks(day,source,entry_id,action,name,clicks,registers)
    VALUES(?,?,?,?,?,1,?)
    ON CONFLICT(day,source,entry_id,action) DO UPDATE
    SET name=excluded.name,clicks=clicks+1,registers=excluded.registers
  `);
  const receipt = db.prepare(
    "INSERT INTO telemetry_receipts(hash,created) VALUES(?,?) ON CONFLICT(hash) DO NOTHING",
  );
  const read = db.prepare(`
    SELECT c.day,c.source,c.entry_id AS entryId,c.action,c.clicks,c.registers,
           COALESCE(r.title,s.name,c.name) AS name
    FROM sponsor_daily_clicks c
    LEFT JOIN recommendations r ON c.source='desktop' AND r.id=c.entry_id
    LEFT JOIN sponsors s ON c.source='web' AND s.id=c.entry_id
    WHERE c.day BETWEEN ? AND ? AND (?='all' OR c.source=?) AND (?='all' OR c.action=?)
    ORDER BY c.day DESC
  `);

  app.post<{ Body: Click }>(
    "/v1/sponsors/clicks",
    {
      bodyLimit: 1024,
      schema: {
        body: {
          type: "object",
          required: ["source", "action", "entryId", "visitorId", "eventId"],
          additionalProperties: false,
          properties: {
            source: { type: "string", enum: sources },
            action: { type: "string", enum: actions },
            entryId: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
            visitorId: token,
            eventId: token,
          },
        },
      },
    },
    async (request, reply) => {
      const { source, action, entryId, visitorId, eventId } = request.body;
      if (source === "web" || request.headers.origin) mutation(request);
      if (source === "web" && action !== "website") throw fail("官网仅支持外链点击上报");
      const now = Date.now();
      const day = date(now);
      const digest = createHmac("sha256", secret)
        .update(JSON.stringify(["sponsor-visitor", source, visitorId]))
        .digest("hex");
      const receiptHash = createHmac("sha256", secret)
        .update(JSON.stringify(["sponsor-click", source, visitorId, eventId]))
        .digest("hex");

      db.exec("BEGIN IMMEDIATE");
      try {
        if (receipt.run(receiptHash, now).changes) {
          const target = (source === "desktop" ? model : sponsor).get(entryId);
          if (!target) throw fail("赞助条目当前不可用", 404);
          const existing = lookup.get(day, source, entryId, action);
          const { registers } = addRegister(existing?.registers, digest);
          save.run(day, source, entryId, action, target.name, registers);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return reply.code(202).send({ ok: true });
    },
  );

  app.get<{ Querystring: { days?: string; source?: string; action?: string } }>(
    "/v1/admin/analytics/sponsors",
    async (request) => {
      user(request, true);
      const { source = "all", action = "all" } = request.query;
      if (source !== "all" && !sources.some((value) => value === source))
        throw fail("点击来源筛选无效");
      if (action !== "all" && !actions.some((value) => value === action))
        throw fail("点击操作筛选无效");
      const days = Math.min(365, Math.max(1, Math.floor(Number(request.query.days) || 30)));
      const until = date(Date.now());
      const start = Date.parse(until) - (days - 1) * dayMs;
      const since = date(start);
      const summary = totals();
      const daily = new Map(
        Array.from({ length: days }, (_, index) => [date(start + index * dayMs), totals()]),
      );
      const items = new Map<
        string,
        { entryId: number; source: Source; name: string; total: Totals }
      >();
      for (const row of read.iterate(
        since,
        until,
        source,
        source,
        action,
        action,
      ) as Iterable<Row>) {
        add(summary, row);
        add(daily.get(row.day)!, row);
        const key = `${row.source}/${row.entryId}`;
        const item = items.get(key) ?? {
          entryId: row.entryId,
          source: row.source,
          name: row.name,
          total: totals(),
        };
        add(item.total, row);
        items.set(key, item);
      }
      return {
        range: { since, until, days, source, action },
        summary: serialize(summary),
        daily: Array.from(daily, ([day, total]) => ({ day, ...serialize(total) })),
        items: Array.from(items.values(), ({ total, ...item }) => ({
          ...item,
          ...serialize(total),
        })).sort((a, b) => b.clicks - a.clicks || a.name.localeCompare(b.name, "zh-CN")),
      };
    },
  );
}
