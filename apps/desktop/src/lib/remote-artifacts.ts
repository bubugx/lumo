import { call } from "./bridge";
import { portableHTML } from "./portable-html";
import { messageFileLinks, runMessageArtifacts, sameArtifactPath } from "./message-artifacts";
import { deliverySegments } from "./sessions";
import { readTranscriptBlock } from "./transcript-text";
import type { Message, Session } from "./types";

const links = new WeakMap<Message, Promise<string[]>>();
function fileLinks(message: Message) {
  let result = links.get(message);
  if (!result) {
    result = Promise.all(
      message.blocks
        .filter((block) => block.type === "text")
        .map((block) =>
          readTranscriptBlock(block).catch(() => {
            if (links.get(message) === result) links.delete(message);
            return block;
          }),
        ),
    ).then((blocks) => messageFileLinks({ ...message, blocks }));
    links.set(message, result);
  }
  return result;
}

export async function linkedArtifactPaths(session: Session, message?: Message) {
  if (message?.role !== "assistant") return [];
  const segments = deliverySegments(message, session);
  return (await Promise.all((segments?.at(-1) === message ? segments : [message]).map(fileLinks)))
    .flat()
    .filter(
      (path) => !/^[\\/]{2}/.test(path) && (!/^[a-z]+:/i.test(path) || /^[a-z]:[\\/]/i.test(path)),
    );
}

export async function sessionArtifactPath(
  session: Session,
  cwd: string,
  messageId: unknown,
  path: string,
): Promise<string | undefined> {
  if (typeof messageId !== "string") return;
  const message = session.messages.find((item) => item.id === messageId);
  if (message?.role !== "assistant") return;
  const link = (await linkedArtifactPaths(session, message)).find((link) =>
    sameArtifactPath(link, path, cwd),
  );
  if (link) return link;
  if (!message.runId) return;
  const runDirectory = `/.lumo/sessions/${session.id}/artifacts/${message.runId}/`;
  if (!path.replaceAll("\\", "/").includes(runDirectory)) return;
  const files = await call<{ path: string }[]>("list_session_artifacts", {
    cwd,
    sessionId: session.id,
    runId: message.runId,
    paths: [],
  });
  return files.find((file) => sameArtifactPath(file.path, path, cwd))?.path;
}

export function outsideWorkspace(error: unknown) {
  return (error instanceof Error ? error.message : error) === "路径超出了已选择的工作区";
}

export async function readRemoteArtifactPage<T>(
  session: Session,
  cwd: string,
  path: string,
  messageId: unknown,
  options: { offset: unknown; text: boolean; maxBytes?: number },
) {
  const args = { cwd, path, ...options };
  try {
    return await call<T>("read_preview_page", { ...args, workspaceOnly: true });
  } catch (error) {
    if (!outsideWorkspace(error)) throw error;
    const deliveredPath = await sessionArtifactPath(session, cwd, messageId, path);
    if (!deliveredPath) throw error;
    return call<T>("read_preview_page", {
      ...args,
      path: deliveredPath,
      workspaceOnly: false,
      linkedArtifact: true,
    });
  }
}

// Read only explicitly delivered/changed files from this message, never a phone-supplied workspace path.
export class RemoteArtifacts {
  private files = new Map<
    string,
    { expires: number; value: Promise<{ data: string; bytes: number }> }
  >();
  reset() {
    this.files.clear();
  }
  async page(
    session: Session,
    cwd: string,
    messageId: string,
    path: string,
    offset: number,
    format?: unknown,
  ) {
    const message = session.messages.find((m) => m.id === messageId);
    if (
      !message ||
      message.role !== "assistant" ||
      !(
        (await sessionArtifactPath(session, cwd, messageId, path)) ||
        runMessageArtifacts(message, session, cwd)?.some((file) => file.path === path) ||
        message.fileChanges?.some(
          (file) => file.path === path && !["D", "deleted", "removed"].includes(file.status),
        )
      )
    )
      throw Error("此文件不属于当前消息产物");
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error("产物范围无效");
    if (format === "text" || format === "binary" || format === "metadata") {
      const page = await readRemoteArtifactPage<{
        data: string;
        bytes: number;
        revision?: string;
        nextOffset: number | null;
      }>(session, cwd, path, messageId, { offset, text: format === "text" });
      return format === "metadata" ? { bytes: page.bytes } : page;
    }
    const key = JSON.stringify([session.id, messageId, cwd, path]);
    for (const [key, file] of this.files) if (file.expires < Date.now()) this.files.delete(key);
    let cached = this.files.get(key);
    if (!cached) {
      if (this.files.size >= 3) this.files.delete(this.files.keys().next().value!);
      const value = call<{ data: string; bytes: number }>("read_workspace_asset", {
        cwd,
        path,
      }).then(
        (file) =>
          /\.html?$/i.test(path)
            ? portableHTML(
                cwd,
                path,
                new TextDecoder().decode(Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0))),
              )
            : file,
        async (error) => {
          if (!outsideWorkspace(error)) throw error;
          const deliveredPath = await sessionArtifactPath(session, cwd, messageId, path);
          if (!deliveredPath) throw error;
          return call<{ data: string; bytes: number }>("read_workspace_asset", {
            cwd,
            path: deliveredPath,
            linkedArtifact: true,
          });
        },
      );
      cached = { expires: Date.now() + 60000, value };
      this.files.set(key, cached);
      value.catch(() => {
        if (this.files.get(key)?.value === value) this.files.delete(key);
      });
    }
    const file = await cached.value;
    if (offset > file.data.length) throw Error("产物范围无效");
    const end = Math.min(file.data.length, offset + 196608);
    return {
      data: file.data.slice(offset, end),
      bytes: file.bytes,
      nextOffset: end < file.data.length ? end : null,
    };
  }
}
