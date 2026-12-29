import { Image, View, type ImageSourcePropType } from "react-native";
import { agentLogoFile } from "@lumo/protocol/agent-brand";
import Ionicons from "./MobileIcon";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";

const logos: Record<string, ImageSourcePropType> = {
  "antigravity.png": require("../desktop/public/agent-logos/antigravity.png"),
  "claude.png": require("../desktop/public/agent-logos/claude.png"),
  "cline.png": require("../desktop/public/agent-logos/cline.png"),
  "codebuddy.png": require("../desktop/public/agent-logos/codebuddy.png"),
  "codex.png": require("../desktop/public/agent-logos/codex.png"),
  "cursor.png": require("../desktop/public/agent-logos/cursor.png"),
  "deveco.png": require("../desktop/public/agent-logos/deveco.png"),
  "dsh.png": require("../desktop/public/agent-logos/dsh.png"),
  "gemini.png": require("../desktop/public/agent-logos/gemini.png"),
  "hermes.png": require("../desktop/public/agent-logos/hermes.png"),
  "kimi.png": require("../desktop/public/agent-logos/kimi.png"),
  "kiro.png": require("../desktop/public/agent-logos/kiro.png"),
  "omp.png": require("../desktop/public/agent-logos/omp.png"),
  "openclaude.png": require("../desktop/public/agent-logos/openclaude.png"),
  "opencode.png": require("../desktop/public/agent-logos/opencode.png"),
  "pi.png": require("../desktop/public/agent-logos/pi.png"),
  "pi-roam.png": require("../desktop/public/agent-logos/pi-roam.png"),
  "qwen.png": require("../desktop/public/agent-logos/qwen.png"),
  "zcode.png": require("../desktop/public/agent-logos/zcode.png"),
};

export function AgentMark({ agentId, size = 28 }: { agentId?: string; size?: number }) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const filename = agentLogoFile(agentId);
  const logo = filename ? logos[filename] : undefined;
  if (logo) {
    return (
      <Image
        testID="mobile-agent-logo"
        source={logo}
        accessible={false}
        aria-hidden
        resizeMode="contain"
        style={{
          width: size,
          height: size,
          borderRadius: agentId === "pi-roam" ? 0 : size * 0.15,
          backgroundColor: agentId === "pi" ? "#fff" : undefined,
        }}
      />
    );
  }
  return (
    <View
      testID="mobile-agent-fallback"
      accessible={false}
      aria-hidden
      style={[styles.messageAvatar, { width: size, height: size, borderRadius: size * 0.32 }]}
    >
      <Ionicons name="sparkles-outline" size={Math.round(size * 0.57)} color={colors.accent} />
    </View>
  );
}
