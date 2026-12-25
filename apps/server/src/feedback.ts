import { randomUUID } from "node:crypto";
const MiB = 1024 * 1024;
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const string = (maxLength) => ({ type: "string", maxLength });
const object = (properties, required = Object.keys(properties)) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const statuses = ["open", "investigating", "resolved"];
export function registerFeedback(app, { db, user, mutation, audit }) {
  db.exec(`CREATE TABLE IF NOT EXISTS feedback (
    id TEXT PRIMARY KEY, description TEXT NOT NULL, version TEXT NOT NULL, platform TEXT NOT NULL,
    created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', notes TEXT NOT NULL DEFAULT '',
    updated INTEGER NOT NULL, logs TEXT NOT NULL, log_start INTEGER NOT NULL, log_end INTEGER NOT NULL,
    log_truncated INTEGER NOT NULL, bytes INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS feedback_created ON feedback(created DESC);
    CREATE TABLE IF NOT EXISTS feedback_images (
    id TEXT PRIMARY KEY, feedback_id TEXT NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
    name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS feedback_images_parent ON feedback_images(feedback_id);`);
  const sweep = () =>
    db.prepare("DELETE FROM feedback WHERE created<?").run(Date.now() - 90 * 86400000);
  sweep();
  const timer = setInterval(sweep, 3600000);
  timer.unref();
  app.addHook("onClose", async () => clearInterval(timer));
  const image = object({
    name: string(160),
    mime: { enum: ["image/png", "image/jpeg", "image/webp"] },
    data: string(2800000),
  });
  const schema = object(
    {
      id: { type: "string", format: "uuid" },
      description: { type: "string" },
      version: { type: "string", pattern: "^[0-9A-Za-z.+_-]{1,40}$" },
      platform: { enum: ["macos", "windows", "linux", "web"] },
      logs: object({
        text: string(512 * 1024),
        start: { type: "integer", minimum: 0 },
        end: { type: "integer", minimum: 0 },
        truncated: { type: "boolean" },
      }),
      images: { type: "array", maxItems: 5, items: image },
    },
    ["id", "version", "platform", "logs", "images"],
  );
  app.post(
    "/v1/feedback",
    {
      bodyLimit: 8 * MiB,
      schema: { body: schema },
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
    },
    async (request, reply) => {
      if (request.headers["x-lumo-client"] !== "desktop") throw fail("缺少客户端标识", 403);
      const b = request.body;
      const description = b.description ?? "";
      if (
        b.logs.start > b.logs.end ||
        b.logs.end > Date.now() + 60000 ||
        b.logs.end - b.logs.start > 7 * 86400000
      )
        throw fail("日志时间范围无效（最多 7 天）");
      if (Buffer.byteLength(b.logs.text) > 512 * 1024) throw fail("日志超过 512 KiB");
      const images = b.images.map((i) => {
        if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(i.data))
          throw fail("图片编码无效");
        const data = Buffer.from(i.data, "base64");
        if (data.length < 12 || data.length > 2 * MiB) throw fail("每张图片需小于 2 MiB");
        const valid =
          i.mime === "image/png"
            ? data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
            : i.mime === "image/jpeg"
              ? data[0] === 255 && data[1] === 216 && data[2] === 255
              : data.subarray(0, 4).toString() === "RIFF" &&
                data.subarray(8, 12).toString() === "WEBP";
        if (!valid) throw fail("图片内容与类型不符");
        return {
          ...i,
          // eslint-disable-next-line no-control-regex -- Remove control characters from uploaded filenames.
          name: i.name.replace(/[\x00-\x1f/\\]/g, "_") || "screenshot",
          data,
        };
      });
      const bytes =
        Buffer.byteLength(description) +
        Buffer.byteLength(b.logs.text) +
        images.reduce((n, i) => n + i.data.length, 0);
      if (bytes > 5 * MiB) throw fail("反馈内容合计不能超过 5 MiB");
      const existing = db.prepare("SELECT id FROM feedback WHERE id=?").get(b.id);
      if (existing) return reply.code(202).send({ id: b.id }); // Safe retry; never return stored issue content.
      // Even a feedback record with no content takes space for its UUID.
      if (
        db.prepare("SELECT COALESCE(SUM(bytes+length(id)),0) AS total FROM feedback").get().total +
          bytes +
          Buffer.byteLength(b.id) >
        512 * MiB
      )
        throw fail("反馈存储暂满，请稍后重试", 503);
      db.exec("BEGIN IMMEDIATE");
      try {
        const now = Date.now();
        db.prepare(
          "INSERT INTO feedback(id,description,version,platform,created,updated,logs,log_start,log_end,log_truncated,bytes) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        ).run(
          b.id,
          description.trim(),
          b.version,
          b.platform,
          now,
          now,
          b.logs.text,
          b.logs.start,
          b.logs.end,
          +b.logs.truncated,
          bytes,
        );
        for (const i of images)
          db.prepare("INSERT INTO feedback_images VALUES(?,?,?,?,?)").run(
            randomUUID(),
            b.id,
            i.name,
            i.mime,
            i.data,
          );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return reply.code(202).send({ id: b.id });
    },
  );
  app.get(
    "/v1/admin/feedback",
    {
      schema: {
        querystring: object(
          {
            status: { enum: ["all", ...statuses], default: "all" },
            offset: { type: "string", pattern: "^\\d{1,8}$", default: "0" },
            page: { type: "string", pattern: "^[1-9]\\d{0,7}$" },
            pageSize: { type: "string", pattern: "^(?:[1-9]\\d?|100)$", default: "25" },
          },
          [],
        ),
      },
    },
    async (request) => {
      user(request, true);
      const {
        status = "all",
        offset = "0",
        page: requestedPage,
        pageSize: requestedSize = "25",
      } = request.query;
      const where = status === "all" ? "" : " WHERE status=?";
      const args = status === "all" ? [] : [status];
      const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM feedback${where}`).get(...args).n);
      const pageSize = Number(requestedSize);
      const page = Math.min(Number(requestedPage), Math.ceil(total / pageSize) || 1);
      return {
        issues: db
          .prepare(
            `SELECT id,substr(description,1,120) AS summary,version,platform,created,status,updated,bytes FROM feedback${where} ORDER BY created DESC,id LIMIT ? OFFSET ?`,
          )
          .all(...args, pageSize, requestedPage ? (page - 1) * pageSize : Number(offset)),
        total,
        ...(requestedPage && { page, pageSize }),
        retentionDays: 90,
      };
    },
  );
  function issue(request) {
    user(request, true);
    const row = db.prepare("SELECT * FROM feedback WHERE id=?").get(request.params.id);
    if (!row) throw fail("反馈不存在或已超过保存期限", 404);
    return row;
  }
  app.get("/v1/admin/feedback/:id", async (request) => {
    const row = issue(request);
    const images = db
      .prepare("SELECT id,name,mime,length(data) AS bytes FROM feedback_images WHERE feedback_id=?")
      .all(row.id);
    const { logs, ...metadata } = row;
    return { issue: { ...metadata, logs, images } };
  });
  app.get("/v1/admin/feedback/:id/images/:image", async (request, reply) => {
    issue(request);
    const image = db
      .prepare("SELECT mime,data FROM feedback_images WHERE id=? AND feedback_id=?")
      .get(request.params.image, request.params.id);
    if (!image) throw fail("图片不存在", 404);
    return reply.type(image.mime).send(Buffer.from(image.data));
  });
  app.patch(
    "/v1/admin/feedback/:id",
    {
      schema: {
        body: object({ status: { enum: statuses }, notes: string(10000) }),
      },
    },
    async (request) => {
      mutation(request);
      issue(request);
      const { status, notes } = request.body;
      db.prepare("UPDATE feedback SET status=?,notes=?,updated=? WHERE id=?").run(
        status,
        notes,
        Date.now(),
        request.params.id,
      );
      audit(user(request, true), "feedback_update", request.params.id);
      return { ok: true };
    },
  );
  app.delete("/v1/admin/feedback/:id", async (request) => {
    mutation(request);
    issue(request);
    db.prepare("DELETE FROM feedback WHERE id=?").run(request.params.id);
    audit(user(request, true), "feedback_delete", request.params.id);
    return { ok: true };
  });
}
