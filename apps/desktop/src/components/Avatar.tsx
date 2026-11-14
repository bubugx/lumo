import {
  Bot,
  Code2,
  Compass,
  Palette,
  Search,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
export const avatarPresets = [
  {
    id: "compass",
    label: "规划",
    icon: Compass,
    color: "#e9edf5",
    ink: "#7181a0",
  },
  { id: "code", label: "开发", icon: Code2, color: "#e8efec", ink: "#728c80" },
  {
    id: "palette",
    label: "设计",
    icon: Palette,
    color: "#f0eaf3",
    ink: "#9781a5",
  },
  {
    id: "search",
    label: "研究",
    icon: Search,
    color: "#f3eee5",
    ink: "#a08d6e",
  },
  {
    id: "shield",
    label: "审阅",
    icon: ShieldCheck,
    color: "#e8eef1",
    ink: "#788e9c",
  },
  {
    id: "sparkles",
    label: "助手",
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
    avatarPresets[
      [...name].reduce((n, c) => n + c.charCodeAt(0), 0) % avatarPresets.length
    ];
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
        <img src={avatar} alt={`${name}的头像`} />
      ) : (
        <Icon
          size={Math.round(size * 0.53)}
          strokeWidth={1.65}
          aria-hidden="true"
        />
      )}
    </span>
  );
}
export async function avatarFromFile(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024) throw Error("头像图片不能超过 5 MB");
  if (
    !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)
  )
    throw Error("请选择 PNG、JPEG、WebP 或 GIF 图片");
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
