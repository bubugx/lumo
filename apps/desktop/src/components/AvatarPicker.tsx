import { Button as UiButton, Input as UiInput, MessageFeedback } from "@lumo/ui";
import { useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Avatar, avatarPresets, avatarFromFile, avatarFromSource } from "./Avatar";
import { call, desktop, errorText } from "../lib/bridge";
import type { Attachment } from "../lib/types";

export function AvatarPicker({
  value,
  name,
  onChange,
  label = "头像",
}: {
  value?: string;
  name: string;
  onChange: (v: string) => void;
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const upload = async (file?: File) => {
    if (!desktop && !file) {
      input.current?.click();
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (file) {
        onChange(await avatarFromFile(file));
        return;
      }
      const path = await open({
        title: `选择${label}`,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
      });
      if (!path || Array.isArray(path)) return;
      const image = await call<Attachment>("import_attachment_path", { path });
      if (image.size > 5 * 1024 * 1024) throw Error("头像图片不能超过 5 MB");
      if (!image.preview) throw Error("无法读取头像图片");
      onChange(await avatarFromSource(image.preview));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="role-avatar-editor">
        <UiButton
          type="button"
          className="avatar-upload-preview"
          aria-label={`上传${label}`}
          disabled={busy}
          loading={busy}
          onClick={() => void upload()}
        >
          <Avatar avatar={value} name={name || label} size={58} />
        </UiButton>
        <div>
          <UiButton
            type="button"
            className="small-button"
            disabled={busy}
            loading={busy}
            onClick={() => void upload()}
          >
            {busy ? "正在处理…" : "上传头像"}
          </UiButton>
          <p>也可以选择一个内置头像</p>
          <div className="avatar-presets">
            {avatarPresets.map((p) => (
              <UiButton
                type="button"
                key={p.id}
                aria-label={`选择${p.label}头像`}
                aria-pressed={value === `preset:${p.id}`}
                onClick={() => onChange(`preset:${p.id}`)}
              >
                <Avatar avatar={`preset:${p.id}`} name={p.label} size={29} />
              </UiButton>
            ))}
          </div>
        </div>
        <UiInput
          ref={input}
          hidden
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={(e) => {
            if (e.target.files?.[0]) void upload(e.target.files[0]);
            e.target.value = "";
          }}
        />
      </div>
      {error && <MessageFeedback>{error}</MessageFeedback>}
    </>
  );
}
