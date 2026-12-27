import { lumoAppearanceMedia } from "../lib/lumo-appearance";

export function LumoAppearanceImage({
  appearance,
  className,
}: {
  appearance?: string;
  className?: string;
}) {
  const { image, motion } = lumoAppearanceMedia(appearance);
  const fallback = <img className={className} src={image} alt="" draggable={false} />;
  if (!motion) return fallback;

  return (
    <picture style={{ display: "contents" }}>
      {/* Keep the source out of flex layout when the picture uses display: contents. */}
      <source
        hidden
        media="(prefers-reduced-motion: no-preference)"
        type="image/webp"
        srcSet={motion}
      />
      {fallback}
    </picture>
  );
}
