import { historyDetails } from "./details.mjs";
import { decodeDatabase } from "./databases.mjs";
import { buildSession } from "./builder.mjs";
import { parseHistory, jsonRows } from "./parsers.mjs";
import { stats, health } from "./facts.mjs";
import { FixStore } from "./fixes.mjs";
import { sha, now, uuid } from "./util.mjs";
const decode = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
export class AnalysisService {
  constructor(invoke, onProgress = () => {}) {
    this.invoke = invoke;
    this.onProgress = onProgress;
    this.scanProgress = { indexed: 0, total: 0 };
    this.fixes = new FixStore(invoke);
    this.cache = new Map();
    this.maps = [];
    this.buildCache = new Map();
    this.mapHashes = new WeakMap();
    this.hasSnapshot = false;
    this.revision = 0;
    this.details = new Map();
    this.projects = [];
    this.config = { source: "lumo", pathMode: "relative", titles: true };
    this.scanAt = 0;
    this.writeTail = Promise.resolve();
  }
  async init() {
    const saved = await this.invoke("storage.get", {
      key: "analysis-settings",
    });
    if (saved) this.config = { ...this.config, ...saved };
    this.config.key ||= uuid();
  }
  async buildMap(records, options) {
    const { pathMode, key, projects, id, title, approximate, source, requestsKnown } = options;
    const fingerprint = await sha(JSON.stringify([{ pathMode, key, projects, id, title, approximate, source, requestsKnown }, records]));
    const cached = this.buildCache.get(options.id);
    if (cached?.fingerprint === fingerprint) return cached.map;
    const map = await buildSession(records, options);
    this.buildCache.set(options.id, { fingerprint, map });
    return map;
  }
  async mapHash(map) {
    if (!this.mapHashes.has(map)) this.mapHashes.set(map, await sha(JSON.stringify(map)));
    return this.mapHashes.get(map);
  }
  async read(method, args, meta) {
    const cacheKey = method + JSON.stringify(args);
    const old = this.cache.get(cacheKey);
    if (old && old.size === meta.size && old.modified === meta.modified)
      return old.rows;
    if (meta.size > 16 * 1024 * 1024)
      throw Error("历史文件超过 16 MiB，未载入");
    const decoder = new TextDecoder();
    let text = "",
      offset = 0;
    do {
      const part = await this.invoke(method, {
        ...args,
        offset,
        limit: 512 * 1024,
      });
      text += decoder.decode(decode(part.bytes), { stream: true });
      if (part.nextOffset <= offset) break;
      offset = part.nextOffset;
    } while (offset < meta.size);
    text += decoder.decode();
    const rows = jsonRows(text);
    this.cache.set(cacheKey, { ...meta, rows });
    return rows;
  }
  async scan(force = false) {
    if (this.scanning) return this.scanning;
    if (!force && Date.now() - this.scanAt < 3000) return;
    this.scanning = this.performScan().finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }
  async performScan() {
    const initialRevision = this.revision;
    this.scanProgress = { indexed: 0, total: 0 };
    const maps = [],
      errors = [];
    const projects = await this.invoke("execution.projects");
    for (const project of projects)
      if (projects.filter((p) => p.name === project.name).length > 1)
        project.name += " · " + (await sha(project.path)).slice(0, 6);
    // Grant checks share the client's storage lock and are only needed for
    // health/fix controls. They must not block session lists or statistics.
    this.projects = projects.map((project) => ({ ...project, granted: false }));
    if (this.config.source !== "cli") {
      const catalog = await this.invoke("execution.catalog");
      const sessions = new Map((catalog.sessions || []).map((s) => [s.id, s]));
      const precise = new Map();
      const journals = await this.invoke("execution.journals");
      const readJournals = async files => {
        let nextJournal = 0;
        await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
          while (nextJournal < files.length) {
            const file = files[nextJournal++];
          try {
            const rows = await this.read("execution.journal.read", { path: file.name }, file);
            for (const r of rows) if (r.sessionId && sessions.has(r.sessionId)) {
              if (!precise.has(r.sessionId)) precise.set(r.sessionId, []);
              precise.get(r.sessionId).push(r);
            }
          } catch (e) { errors.push(String(e)); }
          }
        }));
      };
      // Older hosts omit the journal owner; retain that compatibility path.
      // Current hosts let each session finish without waiting on every file.
      await readJournals(journals.filter(file => !file.sessionId));
      const ordered = [...sessions.values()].sort((a,b) => (b.created || b.records?.[0]?.at || 0) - (a.created || a.records?.[0]?.at || 0));
      this.scanProgress = { indexed: 0, total: ordered.length };
      for (const s of ordered) {
        await readJournals(journals.filter(file => file.sessionId === s.id));
        const exact = (precise.get(s.id) || []).sort((a, b) => a.at - b.at || (a.seq || 0) - (b.seq || 0) || String(a.runId).localeCompare(String(b.runId)));
        const runs = new Set(exact.map((r) => r.runId));
        const fallback = (s.records || []).filter((r) => !runs.has(r.runId));
        try {
          maps.push(
            await this.buildMap([...exact, ...fallback], {
              ...this.config,
              projects,
              id: "lumo:" + s.id,
              title: this.config.titles ? s.title : null,
              approximate: fallback.length > 0,
            }),
          );
          this.scanProgress.indexed++;
          this.publishMap(maps[maps.length - 1]);
          // Let the worker answer list/status requests between sessions.
          await new Promise(resolve => setTimeout(resolve, 0));
        } catch (e) {
          errors.push(String(e));
        }
      }
    }
    if (this.config.source !== "lumo") {
      let seen = 0,
        bytes = 0;
      const walk = async (root, path = "", depth = 0) => {
        if (depth > 12 || seen >= 5000) return;
        const list = await this.invoke("execution.history.list", {
          root: root.id,
          path,
        });
        for (const entry of list) {
          if (++seen > 5000) break;
          const relative = path ? path + "/" + entry.name : entry.name;
          if (entry.directory) {
            if (
              depth === 0 &&
              root.agent === "cursor" &&
              ![
                "chats",
                "projects",
                "acp-sessions",
                "agent-transcripts",
              ].includes(entry.name)
            )
              continue;
            if (
              depth === 0 &&
              root.agent === "opencode" &&
              entry.name !== "storage"
            )
              continue;
            if (root.agent === "cursor-ide") continue;
            await walk(root, relative, depth + 1);
            continue;
          }
          if (["store.db", "opencode.db", "state.vscdb"].includes(entry.name)) {
            try {
              for (const decoded of await decodeDatabase(
                this.invoke,
                root.id,
                relative,
                root.agent,
              )) {
                const id =
                  "cli:" +
                  root.agent +
                  ":" +
                  (await sha(relative + ":" + decoded.id)).slice(0, 20);
                const parsed = parseHistory(JSON.stringify(decoded.records), {
                  agent: root.agent,
                  id,
                  modified: entry.modified,
                });
                if (parsed) {
                  for (const r of parsed.records)
                    if (r.kind === "start" && !r.cwd) r.cwd = decoded.cwd || "";
                  maps.push(
                    await this.buildMap(parsed.records, {
                      ...this.config,
                      projects,
                      id,
                      title: this.config.titles
                        ? decoded.title || parsed.title
                        : null,
                      source: "cli",
                      approximate: true,
                      requestsKnown: parsed.requestsKnown,
                    }),
                  );
                  this.scanProgress.total++;
                  this.scanProgress.indexed++;
                  this.publishMap(maps[maps.length - 1]);
                  await new Promise(resolve => setTimeout(resolve, 0));
                }
              }
            } catch (e) {
              errors.push(String(e));
            }
            continue;
          }
          if (
            root.agent === "cursor" &&
            depth === 0 &&
            ![
              "chats",
              "projects",
              "acp-sessions",
              "agent-transcripts",
            ].includes(entry.name)
          )
            continue;
          if (
            !/\.(jsonl|json|log)$/.test(entry.name) ||
            entry.size > 16 * 1024 * 1024
          )
            continue;
          if ((bytes += entry.size) > 128 * 1024 * 1024) {
            errors.push("工具历史达到本次扫描大小上限");
            return;
          }
          try {
            let rows = await this.read(
              "execution.history.read",
              { root: root.id, path: relative },
              entry,
            );
            const id =
              "cli:" + root.agent + ":" + (await sha(relative)).slice(0, 20);
            if (root.agent === "kiro" && entry.name === "messages.jsonl") {
              try {
                const headerPath = relative.replace(
                  /messages\.jsonl$/,
                  "session.json",
                );
                const header = await this.invoke("execution.history.read", {
                  root: root.id,
                  path: headerPath,
                  offset: 0,
                  limit: 65536,
                });
                rows = [
                  {
                    type: "kiro_session",
                    ...JSON.parse(
                      new TextDecoder().decode(decode(header.bytes)),
                    ),
                  },
                  ...rows,
                ];
              } catch {}
            }
            this.details.set(id, historyDetails(rows));
            const parsed = parseHistory(JSON.stringify(rows), {
              agent: root.agent,
              id,
              modified: entry.modified,
            });
            if (parsed) {
              maps.push(
                await this.buildMap(parsed.records, {
                  ...this.config,
                  projects,
                  id,
                  title: this.config.titles ? parsed.title : null,
                  source: "cli",
                  requestsKnown: parsed.requestsKnown,
                }),
              );
              this.scanProgress.total++;
              this.scanProgress.indexed++;
              this.publishMap(maps[maps.length - 1]);
              await new Promise(resolve => setTimeout(resolve, 0));
            }
          } catch (e) {
            errors.push(String(e));
          }
        }
      };
      for (const root of await this.invoke("execution.history.roots"))
        await walk(root);
    }
    const liveIds = new Set(maps.map((m) => m.session.id));
    for (const id of this.details.keys())
      if (!liveIds.has(id)) this.details.delete(id);
    for (const id of this.buildCache.keys()) if (!liveIds.has(id)) this.buildCache.delete(id);
    const sorted = maps.sort((a, b) => b.session.startedAt.localeCompare(a.session.startedAt));
    if (sorted.length !== this.maps.length || sorted.some((map, i) => map !== this.maps[i])) this.revision++;
    this.maps = sorted;
    this.hasSnapshot = true;
    this.config.error = [...new Set(errors)].slice(0, 3).join("；");
    this.scanAt = Date.now();
    if (this.revision !== initialRevision)
      this.onProgress({ ...this.scanProgress, revision: this.revision, complete: true });
  }
  publishMap(map) {
    const previous = this.maps.find(m => m.session.id === map.session.id);
    if (previous !== map) {
      this.maps = [...this.maps.filter(m => m.session.id !== map.session.id), map].sort((a,b) => b.session.startedAt.localeCompare(a.session.startedAt));
      this.revision++;
      this.onProgress({ ...this.scanProgress, revision: this.revision });
    }
    this.hasSnapshot = true;
  }
  filtered(q) {
    return this.maps.filter(
      (m) =>
        (!q.get("from") || m.session.startedAt.slice(0, 10) >= q.get("from")) &&
        (!q.get("to") || m.session.startedAt.slice(0, 10) <= q.get("to")),
    );
  }
  async refreshProjectStatus() {
    return Promise.all(this.projects.map(async (project) => {
      const status = await this.invoke("execution.project.status", { root: project.path });
      return { ...project, granted: !!status?.granted };
    }));
  }
  async report(q) {
    const [data, projects] = await Promise.all([this.fixes.load(), this.refreshProjectStatus()]);
    return health(
      this.filtered(q),
      projects,
      data.entries
        .filter((e) => e.state === "applied")
        .map((e) => ({ id: e.id, fixId: e.fixId, file: e.file, kind: e.kind })),
    );
  }
  async autotune() {
    const [data, projects] = await Promise.all([this.fixes.load(), this.refreshProjectStatus()]);
    return {
      when: "manual",
      lastRun: data.lastRun || null,
      hookInstalled: false,
      repos: projects.map((p) => ({
        name: p.name,
        root: p.path,
        granted: p.granted,
        enabled: !!data.repos[p.name]?.enabled,
        claudeMd: data.repos[p.name]?.shared ? "allow" : "ask",
      })),
      pending: data.pending,
      log: data.log.slice(-100).reverse(),
      active: data.entries
        .filter((e) => e.state === "applied")
        .map((e) => {
          const current = this.maps.filter(
            (m) =>
              m.repos.some((r) => r.name === e.repo) &&
              !e.sessionIds?.includes(m.session.id),
          );
          const report = health(current);
          return {
            ...e,
            current: current.length >= 15 ? report.score : null,
            sessionsSince: current.length,
            metric: { name: "运行健康评分" },
          };
        }),
    };
  }
  async evaluateEffects() {
    const data = await this.fixes.load();
    for (const entry of data.entries.filter(
      (e) =>
        e.state === "applied" &&
        e.source === "autotune" &&
        e.baseline != null &&
        !e.evaluated,
    )) {
      const following = this.maps.filter(
        (m) =>
          m.repos.some((r) => r.name === entry.repo) &&
          !entry.sessionIds?.includes(m.session.id) &&
          m.session.outcome !== "incomplete",
      );
      if (following.length < 15) continue;
      const score = health(following).score;
      if (score != null && score < entry.baseline - 5) {
        await this.fixes.undo(entry.id);
        const latest = await this.fixes.load();
        latest.log.push({
          at: now(),
          kind: "rollback",
          title: entry.title,
          repo: entry.repo,
          detail:
            "后续至少 15 个会话的健康评分下降超过 5 分，已撤销自动应用的约定",
        });
        await this.fixes.save(latest);
      } else {
        const latest = await this.fixes.load();
        const record = latest.entries.find((e) => e.id === entry.id);
        if (record) record.evaluated = true;
        await this.fixes.save(latest);
      }
    }
  }
  request(path, method = "GET", body = {}) {
    if (method !== "POST") return this.handle(path, method, body);
    const result = this.writeTail.then(() => this.handle(path, method, body));
    this.writeTail = result.catch(() => {});
    return result;
  }
  async handle(path, method = "GET", body = {}) {
    const u = new URL(path, "https://plugin.invalid"),
      q = u.searchParams,
      p = u.pathname;
    // Settings/account reads need no execution scan. Warm reads use the last
    // complete snapshot while a shared background refresh builds the next one.
    if (!["/api/lumo/config", "/api/account"].includes(p)) {
      if ((!this.hasSnapshot && !["/api/status", "/api/sessions"].includes(p)) || method !== "GET") await this.scan();
      else void this.scan().catch((error) => { this.config.error = String(error.message || error); });
    }
    if (p === "/api/status")
      return {
        available: true,
        mapCount: this.maps.length,
        latestSessionDate: this.maps[0]?.session.startedAt.slice(0, 10) || null,
        scanning: !!this.scanning,
        revision: this.revision,
        ...this.scanProgress,
      };
    if (p === "/api/lumo/config") {
      if (method === "POST") {
        if (body.source && !["lumo", "cli", "all"].includes(body.source))
          throw Error("无效的会话来源");
        if (
          body.pathMode &&
          !["relative", "dirs_only", "hashed"].includes(body.pathMode)
        )
          throw Error("无效的隐私模式");
        if (this.scanning) await this.scanning;
        for (const k of ["source", "pathMode", "titles"])
          if (k in body) this.config[k] = body[k];
        await this.invoke("storage.set", {
          key: "analysis-settings",
          value: this.config,
        });
        this.hasSnapshot = false;
        this.maps = [];
        this.revision++;
        await this.scan(true);
      }
      const { key, ...config } = this.config;
      return config;
    }
    if (p === "/api/sessions") {
      let list = this.filtered(q);
      const search = q.get("search")?.toLowerCase();
      if (search)
        list = list.filter((m) =>
          JSON.stringify([
            m.session.title,
            m.session.agentTool,
            m.repos,
            m.files,
            m.events.map((e) => [e.tool, e.verb]),
          ])
            .toLowerCase()
            .includes(search),
        );
      const start = Math.max(0, Number(q.get("cursor")) || 0),
        size = Math.min(100, Math.max(1, Number(q.get("pageSize")) || 30));
      return {
        sessions: list.slice(start, start + size).map((m) => ({
          sessionId: m.session.id,
          sessionTitle: m.session.title,
          sessionDate: m.session.startedAt.slice(0, 10),
          startedAt: m.session.startedAt,
          endedAt: new Date(
            Date.parse(m.session.startedAt) + m.session.durationMs,
          ).toISOString(),
          durationMs: m.session.durationMs,
          agentTool: m.session.agentTool,
          models: m.session.models,
          repos: m.repos.map((r) => r.name),
          ...m.totals,
        })),
        hasMore: start + size < list.length,
        nextCursor: start + size < list.length ? String(start + size) : null,
      };
    }
    if (p === "/api/map")
      return {
        maps: await Promise.all(
          q
            .getAll("session_id")
            .slice(0, 20)
            .map(async (id) => {
              const m = this.maps.find((m) => m.session.id === id);
              return m
                ? {
                    sessionId: id,
                    url: "/api/map-doc?id=" + encodeURIComponent(id),
                    contentHash: await this.mapHash(m),
                    schemaVersion: 1,
                    bytesGz: null,
                  }
                : { sessionId: id, status: "not_found" };
            }),
        ),
      };
    if (p === "/api/map-doc" || p === "/api/lumo/export") {
      const m = this.maps.find((m) => m.session.id === q.get("id"));
      if (!m) throw Error("未找到会话");
      return m;
    }
    if (p === "/api/stats") return stats(this.filtered(q));
    if (p === "/api/health") return this.report(q);
    if (p === "/api/prompt-images")
      return {
        turns: (this.details.get(q.get("id"))?.images || []).map((t) => ({
          ...t,
          images: t.images.map(({ _data, ...image }) => ({
            ...image,
            ...(_data
              ? { dataUrl: `data:${_data.mediaType};base64,${_data.base64}` }
              : {}),
          })),
        })),
      };
    if (p === "/api/prompt-image") {
      const image = this.details
        .get(q.get("id"))
        ?.images.find((t) => t.turn === Number(q.get("turn")))
        ?.images.find((i) => i.i === Number(q.get("i")))?._data;
      if (!image) throw Error("图片不可用或未记录");
      return image;
    }
    if (p === "/api/hook-detail") {
      const detail = this.details.get(q.get("id"))?.hooks.get(q.get("uuid"));
      if (!detail) throw Error("该会话未记录钩子错误详情");
      return detail;
    }
    if (p === "/api/account") return { status: "skipped", enabled: false };
    if (p === "/api/repos") {
      const project = this.projects.find((p) => p.name === body.repo);
      if (!project) throw Error("未找到项目");
      if (!["grant", "revoke"].includes(body.action))
        throw Error("不支持的项目操作");
      return this.invoke("execution.project." + body.action, {
        root: project.path,
      });
    }
    if (p === "/api/fix-preview" || p === "/api/fix") {
      if (body.action === "undo") return this.fixes.undo(body.entry);
      const report = await this.report(q),
        fix = report.fixes.find((f) => f.id === (body.fix || q.get("fix")));
      if (!fix) throw Error("建议已改变，请刷新分析结果");
      const action = fix.actions[Number(body.i ?? q.get("i") ?? 0)];
      if (!action) throw Error("修复操作无效");
      const project = this.projects.find((p) => p.name === fix.repo);
      if (p === "/api/fix-preview")
        return this.fixes.preview(project.path, action, fix.id);
      if (body.action !== "apply" || !body.hash)
        throw Error("请先预览并确认修复");
      return this.fixes.apply(project.path, fix, action, body.hash);
    }
    if (p === "/api/autotune") {
      if (method === "POST") {
        const data = await this.fixes.load();
        const project = this.projects.find((p) => p.name === body.repo);
        if (["enable", "disable", "shared"].includes(body.action)) {
          if (!project?.granted) throw Error("请先授权项目");
          data.repos[body.repo] ??= {};
          if (body.action === "shared")
            data.repos[body.repo].shared = !!body.value;
          else data.repos[body.repo].enabled = body.action === "enable";
          await this.fixes.save(data);
        } else if (["dismiss", "never"].includes(body.action)) {
          data.pending = data.pending.filter((p) => p.fixId !== body.fixId);
          if (body.action === "never") data.never.push(body.fixId);
          await this.fixes.save(data);
        } else if (body.action === "run") {
          await this.evaluateEffects();
          const report = await this.report(q);
          for (const fix of report.fixes) {
            if (
              !data.repos[fix.repo]?.enabled ||
              data.never.includes(fix.id) ||
              data.entries.some(
                (e) => e.fixId === fix.id && e.state === "applied",
              )
            )
              continue;
            const action = fix.actions[0];
            if (action.kind === "claude_md" && action.file !== "CLAUDE.md") {
              const project = this.projects.find((p) => p.name === fix.repo);
              await this.fixes.apply(
                project.path,
                fix,
                action,
                null,
                "autotune",
                health(
                  this.maps.filter((m) =>
                    m.repos.some((r) => r.name === fix.repo),
                  ),
                ).score,
                this.maps.map((m) => m.session.id),
              );
            } else if (!data.pending.some((p) => p.fixId === fix.id))
              data.pending.push({
                fixId: fix.id,
                title: fix.title,
                repo: fix.repo,
                pattern: fix.pattern,
                points: fix.points,
                action,
              });
          }
          const fresh = await this.fixes.load();
          fresh.pending = data.pending;
          fresh.lastRun = now();
          await this.fixes.save(fresh);
        } else if (body.action === "approve") {
          const pending = data.pending.find((p) => p.fixId === body.fixId);
          if (!pending) throw Error("待审批建议不存在");
          const project = this.projects.find((p) => p.name === pending.repo);
          await this.fixes.apply(
            project.path,
            { id: pending.fixId, ...pending },
            pending.action,
            null,
            "approved",
          );
          const fresh = await this.fixes.load();
          fresh.pending = fresh.pending.filter((p) => p.fixId !== body.fixId);
          await this.fixes.save(fresh);
        } else throw Error("不支持的自动调优操作");
      }
      return this.autotune();
    }
    throw Error("不支持的分析接口");
  }
}
