import type { FastifyInstance, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";

type Entry = {
  id: number;
  kind: "sponsor" | "supporter";
  name: string;
  description: string;
  url: string;
  imageUrl: string;
  position: number;
  enabled: number;
};
type Actor = Record<string, unknown>;
const fail = (message: string, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });

function optionalLink(value: unknown, label: string) {
  if (typeof value === "string" && !value.trim()) return "";
  if (typeof value === "string" && value.length <= 2048 && URL.canParse(value)) {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  }
  throw fail(`请填写有效的 HTTPS ${label}`);
}

export function registerSponsors(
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
  const columns = "id,kind,name,description,url,image_url AS imageUrl,position,enabled";
  const list = db.prepare(`SELECT ${columns} FROM sponsors ORDER BY kind,position,id`);
  const published = db.prepare(
    `SELECT ${columns} FROM sponsors WHERE enabled=1 ORDER BY position,id`,
  );
  const get = db.prepare("SELECT name FROM sponsors WHERE id=?");
  const removeEntry = db.prepare("DELETE FROM sponsors WHERE id=?");
  const save =
    db.prepare(`INSERT INTO sponsors(id,kind,name,description,url,image_url,position,enabled)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,name=excluded.name,
    description=excluded.description,url=excluded.url,image_url=excluded.image_url,
    position=excluded.position,enabled=excluded.enabled`);
  const adminList = () => ({
    entries: (list.all() as Entry[]).map((entry) => ({
      ...entry,
      enabled: Boolean(entry.enabled),
    })),
  });

  app.get("/v1/sponsors", async () => {
    const entries = (published.all() as Entry[]).map(
      ({ kind, id, name, description, url, imageUrl }) => ({
        kind,
        id,
        name,
        description,
        url,
        imageUrl,
      }),
    );
    return {
      sponsors: entries.filter((entry) => entry.kind === "sponsor"),
      supporters: entries.filter((entry) => entry.kind === "supporter"),
    };
  });
  app.get("/v1/admin/sponsors", async (request) => {
    user(request, true);
    return adminList();
  });
  app.post<{ Body: Partial<Omit<Entry, "enabled">> & { enabled?: boolean; remove?: boolean } }>(
    "/v1/admin/sponsors",
    async (request) => {
      mutation(request);
      const actor = user(request, true);
      const {
        id,
        kind,
        name,
        description = "",
        url = "",
        imageUrl = "",
        position,
        enabled,
        remove,
      } = request.body ?? {};
      if ((id !== undefined || remove === true) && (!Number.isSafeInteger(id) || id < 1))
        throw fail("赞助条目编号无效");
      db.exec("BEGIN IMMEDIATE");
      try {
        const previous =
          id === undefined ? undefined : (get.get(id) as { name: string } | undefined);
        if (id !== undefined && !previous) throw fail("该条目已删除，请刷新", 404);
        if (remove === true) {
          removeEntry.run(id);
          audit(actor, "sponsor_deleted", previous.name);
        } else {
          if (
            (kind !== "sponsor" && kind !== "supporter") ||
            typeof enabled !== "boolean" ||
            !Number.isSafeInteger(position) ||
            position < 0 ||
            position > 99999
          )
            throw fail("请检查分类、展示状态和排序值（0–99999）");
          if (
            typeof name !== "string" ||
            !name.trim() ||
            name.length > 60 ||
            typeof description !== "string" ||
            description.length > 240
          )
            throw fail("名称限 60 字，说明限 240 字");
          save.run(
            id ?? null,
            kind,
            name.trim(),
            description.trim(),
            optionalLink(url, "网站链接"),
            optionalLink(imageUrl, "图片地址"),
            position,
            Number(enabled),
          );
          audit(actor, id === undefined ? "sponsor_created" : "sponsor_updated", name.trim());
        }
        const result = adminList();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  );
}
