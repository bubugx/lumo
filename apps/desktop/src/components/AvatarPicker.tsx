import { t as translate } from "../lib/i18n";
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
  label = translate("头像", "Avatar"),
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
        title: translate("选择{0}", "Select {0}", label),
        filters: [
          { name: translate("图片", "Image"), extensions: ["png", "jpg", "jpeg", "webp", "gif"] },
        ],
      });
      if (!path || Array.isArray(path)) return;
      const image = await call<Attachment>("import_attachment_path", { path });
      if (image.size > 5 * 1024 * 1024)
        throw Error(translate("头像图片不能超过 5 MB", "Avatar image cannot exceed 5 MB."));
      if (!image.preview) throw Error(translate("无法读取头像图片", "Could not read image"));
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
          aria-label={translate("上传{0}", "Upload {0}", label)}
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
            {busy
              ? translate("正在处理…", "Processing...")
              : translate("上传头像", "Upload the header")}
          </UiButton>
          <p>{translate("也可以选择一个内置头像", "You can also select an internal header")}</p>
          <div className="avatar-presets">
            {avatarPresets.map((p) => (
              <UiButton
                type="button"
                key={p.id}
                aria-label={translate("选择{0}头像", "Select {0} Image", p.label)}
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
