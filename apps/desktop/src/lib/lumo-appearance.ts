import { isLumoAppearanceImage } from "@lumo/protocol/lumo";
import jellyfish from "../../assets/lumo-concierge-icon.png?inline";
import ghost from "../../assets/concierge/ghost.png?inline";
import egg from "../../assets/concierge/egg.png?inline";
import sprout from "../../assets/concierge/sprout.png?inline";
import robot from "../../assets/concierge/robot.png?inline";
import jellyfishMotion from "../../assets/concierge/jellyfish.webp";
import ghostMotion from "../../assets/concierge/ghost.webp";
import eggMotion from "../../assets/concierge/egg.webp";
import sproutMotion from "../../assets/concierge/sprout.webp";
import robotMotion from "../../assets/concierge/robot.webp";
import { t } from "./i18n";

export const lumoAppearances = [
  {
    id: "jellyfish",
    get label() {
      return t("水母", "Jellyfish");
    },
    image: jellyfish,
    motion: jellyfishMotion,
  },
  {
    id: "ghost",
    get label() {
      return t("小幽灵", "Little ghost");
    },
    image: ghost,
    motion: ghostMotion,
  },
  {
    id: "egg",
    get label() {
      return t("蛋仔", "Egg");
    },
    image: egg,
    motion: eggMotion,
  },
  {
    id: "sprout",
    get label() {
      return t("芽芽", "Sprout");
    },
    image: sprout,
    motion: sproutMotion,
  },
  {
    id: "robot",
    get label() {
      return t("小机器人", "Little robot");
    },
    image: robot,
    motion: robotMotion,
  },
] as const;

export const defaultLumoAppearance = lumoAppearances[0].id;

export { isLumoAppearanceImage as isCustomLumoAppearance };

export function normalizeLumoAppearance(value: unknown): string {
  return (
    lumoAppearances.find((item) => item.id === value)?.id ??
    (isLumoAppearanceImage(value) ? value : defaultLumoAppearance)
  );
}

export function lumoAppearanceMedia(value: unknown): { image: string; motion?: string } {
  if (isLumoAppearanceImage(value)) return { image: value };
  return lumoAppearances.find((item) => item.id === value) ?? lumoAppearances[0];
}
