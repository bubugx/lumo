import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";

const placements = ["model", "agent", "skill"];
const protocols = ["responses", "anthropic", "openai", "auto"];
const placementLabels = { model: "模型", agent: "Agent", skill: "Skill" };
const visibleLimitKey = (placement: string) => `recommendations.${placement}.visible_limit`;
const defaultVisibleLimit = 2;
const fail = (message: string, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });

type Row = {
  id: number;
  placement: string;
  title: string;
  description: string;
  url: string;
  position: number;
  enabled: number;
  model_setup: string | null;
  logo_url: string | null;
};
type Actor = Record<string, unknown>;
type RequestData = {
  Body: Record<string, unknown>;
  Querystring: Record<string, string>;
};

function httpsUrl(value: unknown) {
  const url =
    typeof value === "string" && value.length <= 2048 && URL.canParse(value)
      ? new URL(value)
      : null;
  return url?.protocol === "https:" && !url.username && !url.password ? url : null;
}

function modelSetupJson(value: unknown) {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail("接入配置格式无效");
  const { endpoints, docsUrl } = value as { endpoints?: unknown; docsUrl?: unknown };
  if (!endpoints || typeof endpoints !== "object" || Array.isArray(endpoints))
    throw fail("请填写至少一个接入地址");
  const urls = Object.entries(endpoints).map(([protocol, address]) => {
    const url = httpsUrl(address);
    if (!protocols.includes(protocol) || !url || url.search || url.hash)
      throw fail("接入地址需使用 HTTPS，且不能包含查询参数或片段");
    return [protocol, url.href];
  });
  if (!urls.length) throw fail("请填写至少一个接入地址");
  const docs = docsUrl ? httpsUrl(docsUrl) : null;
  if (docsUrl && !docs) throw fail("请填写有效的 HTTPS 文档链接");
  return JSON.stringify({ endpoints: Object.fromEntries(urls), docsUrl: docs?.href });
}

function optionalHttpsUrl(value: unknown) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const url = httpsUrl(value);
  if (!url) throw fail("Logo 链接需使用有效的 HTTPS 地址");
  return url.href;
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function registerRecommendations(
  app: FastifyInstance,
  {
    db,
    user,
    mutation,
    audit,
  }: {
    db: DatabaseSync;
    user: (request: FastifyRequest, admin: boolean) => Actor;
    mutation: (request: FastifyRequest) => void;
    audit: (actor: Actor, action: string, target: string) => void;
  },
) {
  const list = db.prepare("SELECT * FROM recommendations ORDER BY placement,position,id");
  const listPlacement = db.prepare(
    "SELECT * FROM recommendations WHERE placement=? ORDER BY position,id",
  );
  const listEnabled = db.prepare(
    "SELECT * FROM recommendations WHERE placement=? AND enabled=1 ORDER BY position,id",
  );
  const lookup = db.prepare("SELECT * FROM recommendations WHERE id=?");
  const readLimit = db.prepare("SELECT value FROM meta WHERE key=?");
  const visibleLimit = (placement: string) =>
    Number(readLimit.get(visibleLimitKey(placement))?.value ?? defaultVisibleLimit);
  const adminList = () => ({
    items: (list.all() as Row[]).map(({ model_setup, logo_url, ...item }) => ({
      ...item,
      modelSetup: model_setup ? JSON.parse(model_setup) : null,
      logoUrl: logo_url,
    })),
    visibleLimit: visibleLimit("model"),
    visibleLimits: Object.fromEntries(
      placements.map((placement) => [placement, visibleLimit(placement)]),
    ),
  });

  function change(request: FastifyRequest, update: (actor: Actor) => void) {
    mutation(request);
    const actor = user(request, true);
    db.exec("BEGIN IMMEDIATE");
    try {
      update(actor);
      const result = adminList();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  app.get<RequestData>("/v1/recommendations", async (request) => {
    const { placement } = request.query;
    if (!placements.includes(placement)) throw fail("推荐位置无效");
    return {
      items: (listEnabled.all(placement) as Row[]).map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        url: row.url,
        ...(row.logo_url && { logoUrl: row.logo_url }),
        ...(placement === "model" && {
          modelSetup: row.model_setup ? JSON.parse(row.model_setup) : null,
        }),
      })),
      visibleLimit: visibleLimit(placement),
    };
  });
  app.get("/v1/admin/recommendations", async (request) => {
    user(request, true);
    return adminList();
  });
  app.post<RequestData>("/v1/admin/recommendations", async (request) =>
    change(request, (actor) => {
      const {
        id,
        placement,
        title,
        description,
        url,
        position,
        enabled,
        remove,
        modelSetup,
        logoUrl,
      } = request.body ?? {};
      if (id !== undefined && (!integer(id) || !id)) throw fail("推荐编号无效");
      const previous = lookup.get(typeof id === "number" ? id : -1) as Row | undefined;
      if ((id !== undefined || remove === true) && !previous) throw fail("推荐已删除，请刷新", 404);
      if (remove === true) {
        db.prepare("DELETE FROM recommendations WHERE id=?").run(previous.id);
        audit(actor, "recommendation_deleted", previous.title);
        return;
      }
      if (
        typeof placement !== "string" ||
        !placements.includes(placement) ||
        (enabled !== undefined && typeof enabled !== "boolean") ||
        (position !== undefined && (!integer(position) || position > 99999))
      )
        throw fail("请检查推荐分类、状态和排序");
      if (
        typeof title !== "string" ||
        !title.trim() ||
        title.length > 48 ||
        typeof description !== "string" ||
        description.length > 240
      )
        throw fail("名称限 48 字，说明限 240 字");
      const link = httpsUrl(url);
      if (!link) throw fail("请填写有效的 HTTPS 供应商链接");
      const isEnabled = typeof enabled === "boolean" ? enabled : Boolean(previous?.enabled);
      const setup =
        placement === "model"
          ? modelSetup === undefined
            ? (previous?.model_setup ?? null)
            : modelSetupJson(modelSetup)
          : null;
      const configuredLogo = optionalHttpsUrl(logoUrl);
      const logo =
        placement === "model"
          ? configuredLogo === undefined
            ? (previous?.logo_url ?? null)
            : configuredLogo
          : null;
      const order =
        typeof position === "number"
          ? position
          : previous?.placement === placement
            ? previous.position
            : Number(
                db
                  .prepare(
                    "SELECT COALESCE(MAX(position),0) AS last FROM recommendations WHERE placement=?",
                  )
                  .get(placement)?.last,
              ) + 1;
      db.prepare(
        `INSERT INTO recommendations(id,placement,title,description,url,position,enabled,model_setup,logo_url)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET placement=excluded.placement,title=excluded.title,
           description=excluded.description,url=excluded.url,position=excluded.position,
           enabled=excluded.enabled,model_setup=excluded.model_setup,logo_url=excluded.logo_url`,
      ).run(
        typeof id === "number" ? id : null,
        placement,
        title.trim(),
        description.trim(),
        link.href,
        order,
        Number(isEnabled),
        setup,
        logo,
      );
      audit(
        actor,
        id ? "recommendation_updated" : "recommendation_created",
        `${placement} / ${title.trim()}（${isEnabled ? "启用" : "停用"}）`,
      );
    }),
  );
  app.post<RequestData>("/v1/admin/recommendations/state", async (request) =>
    change(request, (actor) => {
      const { id, enabled } = request.body ?? {};
      if (!integer(id) || !id || typeof enabled !== "boolean") throw fail("推荐状态无效");
      const item = lookup.get(id) as Row | undefined;
      if (!item) throw fail("推荐已删除，请刷新", 404);
      if (item.enabled === Number(enabled)) return;
      db.prepare("UPDATE recommendations SET enabled=? WHERE id=?").run(Number(enabled), id);
      audit(
        actor,
        "recommendation_updated",
        `${item.placement} / ${item.title}（${enabled ? "启用" : "停用"}）`,
      );
    }),
  );
  app.post<RequestData>("/v1/admin/recommendations/visibility", async (request) =>
    change(request, (actor) => {
      const { placement = "model", visibleLimit: limit } = request.body ?? {};
      if (typeof placement !== "string" || !placements.includes(placement))
        throw fail("推荐位置无效");
      if (!integer(limit)) throw fail("默认展示数量需为非负整数");
      db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)").run(
        visibleLimitKey(placement),
        String(limit),
      );
      audit(
        actor,
        "recommendation_limit_updated",
        `${placementLabels[placement]} / 默认展示 ${limit} 条`,
      );
    }),
  );
  app.post<RequestData>("/v1/admin/recommendations/order", async (request) =>
    change(request, (actor) => {
      const { id, targetId, expectedOrder, neighborId, direction } = request.body ?? {};
      if (!integer(id) || !id) throw fail("排序请求无效");
      const item = lookup.get(id) as Row | undefined;
      if (!item) throw fail("推荐已删除，请刷新", 404);
      const rows = listPlacement.all(item.placement) as Row[];
      const index = rows.findIndex((row) => row.id === id);
      let destination: number;
      if (targetId !== undefined) {
        if (!integer(targetId) || !targetId || !Array.isArray(expectedOrder))
          throw fail("排序请求无效");
        destination = rows.findIndex((row) => row.id === targetId);
        if (
          destination < 0 ||
          expectedOrder.length !== rows.length ||
          rows.some((row, i) => row.id !== expectedOrder[i])
        )
          throw fail("顺序已变更，请刷新后重试", 409);
      } else {
        if (!integer(neighborId) || !neighborId || (direction !== "up" && direction !== "down"))
          throw fail("排序请求无效");
        destination = index + (direction === "up" ? -1 : 1);
        if (rows[destination]?.id !== neighborId) throw fail("顺序已变更，请刷新后重试", 409);
      }
      if (destination === index) return;
      rows.splice(index, 1);
      rows.splice(destination, 0, item);
      const rank = db.prepare("UPDATE recommendations SET position=? WHERE id=?");
      rows.forEach((row, i) => rank.run(i + 1, row.id));
      audit(
        actor,
        "recommendation_reordered",
        `${item.placement} / ${item.title}（第 ${destination + 1} 位）`,
      );
    }),
  );
}
