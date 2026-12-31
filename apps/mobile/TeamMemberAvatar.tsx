import { useState } from "react";
import { Image, Text, View } from "react-native";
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
  return (
    <View aria-hidden style={[styles.avatar, dimensions, { borderRadius: size / 2 }]}>
      {avatar && failedAvatar !== avatar ? (
        <Image
          source={{ uri: `data:image/jpeg;base64,${avatar}` }}
          onError={() => setFailedAvatar(avatar)}
          style={dimensions}
        />
      ) : (
        <Text style={[styles.initial, { fontSize: Math.round(size * 0.46) }]}>
          {Array.from(name.trim())[0]?.toUpperCase() || "?"}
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
  initial: { fontWeight: "600", color: colors.text },
}));
