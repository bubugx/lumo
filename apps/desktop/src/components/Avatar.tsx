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
      return translate("助手", "Lumo Assistant");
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
        <img src={avatar} alt={translate("{0}的头像", "{0}'s avatar", name)} />
      ) : (
        <Icon size={Math.round(size * 0.53)} strokeWidth={1.65} aria-hidden="true" />
      )}
    </span>
  );
}
export async function avatarFromFile(
  file: File,
  fit: "cover" | "contain" = "cover",
): Promise<string> {
  if (file.size > 5 * 1024 * 1024)
    throw Error(translate("图片不能超过 5 MB", "The image can't exceed 5 MB."));
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type))
    throw Error(
      translate(
        "请选择 PNG、JPEG、WebP 或 GIF 图片",
        "Please select PNG, JPEG, WebP or GIF pictures",
      ),
    );
  const url = URL.createObjectURL(file);
  try {
    return await avatarFromSource(url, fit);
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function avatarFromSource(
  source: string,
  fit: "cover" | "contain" = "cover",
): Promise<string> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const edge = (fit === "contain" ? Math.max : Math.min)(image.naturalWidth, image.naturalHeight);
  const width = (image.naturalWidth * 128) / edge;
  const height = (image.naturalHeight * 128) / edge;
  canvas.getContext("2d")!.drawImage(image, (128 - width) / 2, (128 - height) / 2, width, height);
  return canvas.toDataURL("image/png");
}
