import { refreshComputerTeam, teamCall, useTeamComputer } from "../lib/computer-teams";
import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { teamAvatarFallback } from "@lumo/design-tokens";
import { Button, Input, MessageFeedback } from "@lumo/ui";
import { ImagePlus } from "lucide-react";
import type { CollaborationProfile } from "@lumo/protocol/team-collaboration";
import { errorText } from "../lib/bridge";
import { t } from "../lib/i18n";
import { refreshCollaboration } from "../lib/team-collaboration";
import { Modal } from "./Modal";
import "./TeamCollaboration.less";

export function TeamMemberAvatar({ name, avatar }: CollaborationProfile) {
  const fallback = avatar ? undefined : teamAvatarFallback(name);
  return (
    <span
      className="team-management-avatar"
      aria-hidden="true"
      style={fallback && { backgroundColor: fallback.backgroundColor, color: fallback.color }}
    >
      {avatar ? (
        <img src={`data:image/jpeg;base64,${avatar}`} alt="" width={30} height={30} />
      ) : (
        fallback?.initial
      )}
    </span>
  );
}

async function prepareAvatar(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8_000_000) {
    throw new Error(
      t("请选择 8 MB 以内的 JPG、PNG 或 WebP 图片。", "Choose a JPG, PNG or WebP under 8 MB."),
    );
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error(t("无法处理头像图片。", "Could not process the avatar."));
    const size = Math.min(bitmap.width, bitmap.height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, 64, 64);
    context.drawImage(
      bitmap,
      (bitmap.width - size) / 2,
      (bitmap.height - size) / 2,
      size,
      size,
      0,
      0,
      64,
      64,
    );
    const jpeg = canvas.toDataURL("image/jpeg", 0.75).slice("data:image/jpeg;base64,".length);
    if (jpeg.length > 4096)
      return canvas.toDataURL("image/jpeg", 0.46).slice("data:image/jpeg;base64,".length);
    return jpeg;
  } finally {
    bitmap.close();
  }
}

export function TeamMemberProfile({
  profile,
  onClose,
}: {
  profile: CollaborationProfile;
  onClose: () => void;
}) {
  const deviceId = useTeamComputer();
  const [name, setName] = useState(profile.name);
  const [avatar, setAvatar] = useState(profile.avatar ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  async function select(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      setAvatar(await prepareAvatar(file));
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setError("");
    setBusy(true);
    try {
      await teamCall(deviceId, "team_collaboration_set_profile", {
        profile: { name: name.trim(), avatar },
      });
      await (deviceId ? refreshComputerTeam(deviceId) : refreshCollaboration());
      onClose();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t("编辑我的团队身份", "Edit my team profile")}
      className="team-collaboration-modal"
      onClose={() => !busy && onClose()}
    >
      <form onSubmit={(event) => void save(event)}>
        <p className="team-management-profile-help">
          {t(
            "显示名称和头像会同步到你加入的所有团队。",
            "Your display name and avatar sync to all your teams.",
          )}
        </p>
        <label className="team-collaboration-field">
          <span>{t("显示名称", "Display name")}</span>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            required
          />
        </label>
        <div className="team-management-profile-avatar">
          <TeamMemberAvatar name={name} avatar={avatar} />
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => void select(event)}
            hidden
          />
          <Button
            type="button"
            className="secondary"
            onClick={() => fileInput.current?.click()}
            disabled={busy}
          >
            <ImagePlus size={16} aria-hidden="true" />
            {avatar ? t("更换头像", "Change avatar") : t("选择头像", "Choose avatar")}
          </Button>
        </div>
        <MessageFeedback>{error}</MessageFeedback>
        <div className="modal-actions">
          <Button type="button" onClick={onClose} disabled={busy}>
            {t("取消", "Cancel")}
          </Button>
          <Button type="submit" className="primary" loading={busy} disabled={!name.trim()}>
            {t("保存", "Save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
