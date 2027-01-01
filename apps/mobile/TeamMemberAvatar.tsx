import { useState } from "react";
import { Image, Text, View } from "react-native";
import { teamAvatarFallback } from "@lumo/design-tokens";
import { createThemedStyles } from "./mobile-theme";

export function TeamMemberAvatar({
  name,
  avatar,
  size,
}: {
  name: string;
  avatar?: string | null;
  size: number;
}) {
  const styles = useStyles();
  const [failedAvatar, setFailedAvatar] = useState<string>();
  const dimensions = { width: size, height: size };
  const showImage = !!avatar && failedAvatar !== avatar;
  const fallback = teamAvatarFallback(name);
  return (
    <View
      aria-hidden
      style={[
        styles.avatar,
        dimensions,
        { borderRadius: size / 2 },
        !showImage && { backgroundColor: fallback.backgroundColor },
      ]}
    >
      {showImage ? (
        <Image
          source={{ uri: `data:image/jpeg;base64,${avatar}` }}
          onError={() => setFailedAvatar(avatar)}
          style={dimensions}
        />
      ) : (
        <Text
          style={[styles.initial, { color: fallback.color, fontSize: Math.round(size * 0.46) }]}
        >
          {fallback.initial}
        </Text>
      )}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  avatar: {
    flexShrink: 0,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.brandSoft,
  },
  initial: { fontWeight: "600" },
}));
