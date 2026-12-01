import { call } from "./bridge";
import { portableHTML } from "./portable-html";
import { messageArtifacts, runMessageArtifacts } from "./message-artifacts";
import type { Session } from "./types";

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
        messageArtifacts(message).some((file) => file.path === path) ||
        runMessageArtifacts(message, session, cwd)?.some((file) => file.path === path) ||
        message.fileChanges?.some(
          (file) =>
            file.path === path &&
            !["D", "deleted", "removed"].includes(file.status),
        )
      )
    )
      throw Error("此文件不属于当前消息产物");
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw Error("产物范围无效");
    if (format === "text" || format === "binary" || format === "metadata") {
      const page = await call<{ data: string; bytes: number; revision?: string; nextOffset: number | null }>(
        "read_preview_page", { cwd, path, offset, workspaceOnly: true, text: format === "text" },
      );
      return format === "metadata" ? { bytes: page.bytes } : page;
    }
    const key = JSON.stringify([session.id, messageId, cwd, path]);
    for (const [key, file] of this.files)
      if (file.expires < Date.now()) this.files.delete(key);
    let cached = this.files.get(key);
    if (!cached) {
      if (this.files.size >= 3)
        this.files.delete(this.files.keys().next().value!);
      const value = call<{ data: string; bytes: number }>(
        "read_workspace_asset",
        { cwd, path },
      ).then((file) =>
        /\.html?$/i.test(path)
          ? portableHTML(
              cwd,
              path,
              new TextDecoder().decode(
                Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0)),
              ),
            )
          : file,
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
