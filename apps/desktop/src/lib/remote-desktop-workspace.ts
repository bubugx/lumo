import { call } from "./bridge";
import { portableHTML } from "./portable-html";
import {
  linkedArtifactPaths,
  outsideWorkspace,
  readRemoteArtifactPage,
  sessionArtifactPath,
} from "./remote-artifacts";
import { sameArtifactPath } from "./message-artifacts";
import { syncPluginState } from "./plugin-state-sync";
import type { Hub } from "./hub-types";
import type { Session } from "./types";

/** Desktop file operations use the owning session's directory and native access checks. */
export class RemoteDesktopWorkspace {
  private cache = new Map<
    string,
    { at: number; value: Promise<{ data: string | null; revision: string }> }
  >();
  reset() {
    this.cache.clear();
  }

  async dispatch(
    hub: Hub,
    session: Session,
    command: unknown,
    input: unknown,
    authorized = () => true,
  ) {
    if (typeof command !== "string" || !input || typeof input !== "object" || Array.isArray(input))
      throw Error("文件操作无效");
    const args = input as Record<string, unknown>;
    const cwd =
      session.directory ||
      hub.workspaces.find((workspace) => workspace.id === session.workspaceId)?.path ||
      (await call<string>("session_directory", { id: session.id }));
    if (!cwd) throw Error("此会话缺少文件工作目录");
    if (command === "directory") return cwd;
    const offset = args.offset ?? 0;
    if (!Number.isSafeInteger(offset) || Number(offset) < 0) throw Error("文件读取位置无效");
    if (command === "attachment_page") {
      const attachment = session.messages
        .flatMap((message) => message.attachments || [])
        .find((file) => file.id === args.attachmentId);
      if (!attachment) throw Error("此附件不属于当前会话");
      await hub.save();
      return this.page(
        `${session.id}:attachment:${attachment.id}`,
        Number(offset),
        false,
        async () =>
          (
            await call<{ data: string }>("read_chat_attachment", {
              sessionId: session.id,
              attachmentId: attachment.id,
            })
          ).data,
      );
    }
    if (command === "git_changes")
      return call(command, {
        cwd,
        ...(args.fresh === true ? { fresh: true } : {}),
        ...(args.cachedOnly === true ? { cachedOnly: true } : {}),
      });
    if (command === "search_workspace_files") {
      if (typeof args.query !== "string" || args.query.length > 1000) throw Error("搜索内容无效");
      return call(command, { cwd, query: args.query });
    }
    if (command === "list_session_artifacts") {
      if (
        !Array.isArray(args.paths) ||
        !args.paths.every((path) => typeof path === "string") ||
        (args.runId != null && !session.messages.some((message) => message.runId === args.runId))
      )
        throw Error("产物请求无效");
      const message = session.messages.find(
        (item) =>
          item.id === args.artifactMessageId && (item.runId ?? null) === (args.runId ?? null),
      );
      const paths = args.paths as string[];
      const linkedPaths = (await linkedArtifactPaths(session, message)).filter((link) =>
        paths.some((path) => sameArtifactPath(link, path, cwd)),
      );
      return call(command, {
        cwd,
        sessionId: session.id,
        runId: args.runId ?? null,
        paths,
        ...(linkedPaths.length ? { linkedPaths } : {}),
      });
    }
    if (command === "list_workspace_files")
      return call(command, { cwd, path: typeof args.path === "string" ? args.path : "" });
    if (typeof args.path !== "string" || !args.path) throw Error("请选择文件");
    const path = args.path;
    if (command === "read_preview_page" || command === "read_preview_size") {
      const page = await readRemoteArtifactPage<{ bytes: number }>(
        session,
        cwd,
        path,
        args.artifactMessageId,
        {
          offset: command === "read_preview_size" ? 0 : offset,
          text: args.text === true,
          ...(command === "read_preview_size" && { maxBytes: 1 }),
          ...(command === "read_preview_page" &&
            args.text !== true &&
            typeof args.maxBytes === "number" &&
            Number.isSafeInteger(args.maxBytes) &&
            args.maxBytes > 0 && { maxBytes: args.maxBytes }),
        },
      );
      return command === "read_preview_size" ? page.bytes : page;
    }
    if (command === "file_preview_access" || command === "write_workspace_file") {
      if (session.archivedAt) throw Error("请先恢复归档会话");
      await syncPluginState(hub);
      if (!authorized()) throw Error("电脑授权已失效，请重新连接");
      if (command === "file_preview_access")
        return call(command, { cwd, path, sessionId: session.id });
      if (typeof args.content !== "string" || args.content.length > 4 * 1024 * 1024)
        throw Error("文件内容过大，请分段编辑");
      await call(command, { cwd, path, sessionId: session.id, content: args.content });
      this.reset();
      return { ok: true };
    }
    if (command === "git_file_original" || command === "portable_html") {
      // The native workspace check also rejects symlinks escaping this project.
      let deliveredPath: string | undefined;
      if (command === "portable_html") {
        try {
          await call("read_preview_page", {
            cwd,
            path,
            offset: 0,
            workspaceOnly: true,
            text: false,
            maxBytes: 1,
          });
        } catch (error) {
          if (!outsideWorkspace(error)) throw error;
          deliveredPath = await sessionArtifactPath(session, cwd, args.artifactMessageId, path);
          if (!deliveredPath) throw error;
        }
      }
      const key = JSON.stringify([session.id, command, path, args.artifactMessageId]);
      return this.page(key, Number(offset), true, async () => {
        if (command === "git_file_original")
          return call<string | null>(command, { cwd, path, workspaceOnly: true });
        if (deliveredPath)
          return call<string>("read_preview_file", {
            cwd,
            path: deliveredPath,
            linkedArtifact: true,
          });
        const html =
          typeof args.content === "string"
            ? args.content
            : await call<string>("read_workspace_file", { cwd, path });
        const file = await portableHTML(cwd, path, html);
        return new TextDecoder().decode(
          Uint8Array.from(atob(file.data), (character) => character.charCodeAt(0)),
        );
      });
    }
    if (command === "task_checkpoint_file") {
      if (
        typeof args.runId !== "string" ||
        !session.messages.some((message) => message.runId === args.runId)
      )
        throw Error("此执行不属于当前会话");
      return call(command, { sessionId: session.id, runId: args.runId, path });
    }
    throw Error("不支持的远程文件操作");
  }

  private async page(
    key: string,
    offset: number,
    text: boolean,
    read: () => Promise<string | null>,
  ) {
    for (const [id, value] of this.cache) if (Date.now() - value.at > 10000) this.cache.delete(id);
    let cached = offset ? this.cache.get(key) : undefined;
    if (!cached) {
      if (this.cache.size >= 4) this.cache.delete(this.cache.keys().next().value!);
      cached = {
        at: Date.now(),
        value: read().then((data) => {
          let hash = 2166136261;
          for (let i = 0; i < (data?.length || 0); i++)
            hash = Math.imul(hash ^ data!.charCodeAt(i), 16777619);
          return { data, revision: `${data?.length || 0}:${hash >>> 0}` };
        }),
      };
      this.cache.set(key, cached);
      const value = cached.value;
      void value.catch(() => {
        if (this.cache.get(key)?.value === value) this.cache.delete(key);
      });
    }
    const { data: value, revision } = await cached.value;
    if (value === null) return { missing: true, data: "", bytes: 0, nextOffset: null };
    if (offset > value.length) throw Error("文件读取位置无效");
    const end = Math.min(value.length, offset + 196608);
    return {
      data: value.slice(offset, end),
      bytes: text ? value.length : Math.floor((value.length * 3) / 4),
      revision,
      nextOffset: end < value.length ? end : null,
    };
  }
}
