import { t as translate } from "../lib/i18n";
import { Bot, Code2, Compass, Palette, Search, ShieldCheck, Sparkles } from "lucide-react";
export const avatarPresets = [
  {
    id: "compass",
    get label() {
      return translate("规划", "Planning");
    },
    icon: Compass,
    color: "#e9edf5",
    ink: "#7181a0",
  },
  {
    id: "code",
    get label() {
      return translate("开发", "Development");
    },
    icon: Code2,
    color: "#e8efec",
    ink: "#728c80",
  },
  {
    id: "palette",
    get label() {
      return translate("设计", "Design");
    },
    icon: Palette,
    color: "#f0eaf3",
    ink: "#9781a5",
  },
  {
    id: "search",
    get label() {
      return translate("研究", "Research");
    },
    icon: Search,
    color: "#f3eee5",
    ink: "#a08d6e",
  },
  {
    id: "shield",
    get label() {
      return translate("审阅", "Review");
    },
    icon: ShieldCheck,
    color: "#e8eef1",
    ink: "#788e9c",
  },
  {
    id: "sparkles",
    get label() {
      return translate("助手", "Assistant");
    },
    icon: Sparkles,
    color: "#eeebf7",
    ink: "#9387b2",
  },
];
export function Avatar({
  avatar,
  name,
  size = 30,
}: {
  avatar?: string;
  name: string;
  size?: number;
}) {
  const preset =
    avatarPresets.find((p) => avatar === `preset:${p.id}`) ||
    avatarPresets[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % avatarPresets.length];
  const Icon = preset?.icon || Bot;
  return (
    <span
      className="identity-avatar"
      style={{
        width: size,
        height: size,
        background: preset.color,
        color: preset.ink,
      }}
    >
      {avatar && /^data:image\/(png|jpeg|webp);base64,/.test(avatar) ? (
        <img src={avatar} alt={translate("{0}的头像", "The header of {0}", name)} />
      ) : (
        <Icon size={Math.round(size * 0.53)} strokeWidth={1.65} aria-hidden="true" />
      )}
    </span>
  );
}
export async function avatarFromFile(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024)
    throw Error(translate("头像图片不能超过 5 MB", "Avatar image cannot exceed 5 MB."));
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type))
    throw Error(
      translate(
        "请选择 PNG、JPEG、WebP 或 GIF 图片",
        "Select an image: PNG, JPEG, WebP, or GIF.",
      ),
    );
  const url = URL.createObjectURL(file);
  try {
    return await avatarFromSource(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function avatarFromSource(source: string): Promise<string> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const edge = Math.min(image.naturalWidth, image.naturalHeight);
  canvas
    .getContext("2d")!
    .drawImage(
      image,
      (image.naturalWidth - edge) / 2,
      (image.naturalHeight - edge) / 2,
      edge,
      edge,
      0,
      0,
      128,
      128,
    );
  return canvas.toDataURL("image/png");
}
