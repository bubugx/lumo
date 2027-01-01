import type { ComponentProps, ReactNode } from "react";
import { Text, View } from "react-native";
import Ionicons from "./MobileIcon";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";

export function MobileEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ComponentProps<typeof Ionicons>["name"];
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  const s = useStyles();
  const { colors } = useMobileTheme();
  return (
    <View style={s.root} testID="mobile-empty-state">
      <View style={s.icon} aria-hidden>
        <Ionicons name={icon} size={22} color={colors.secondary} />
      </View>
      <Text accessibilityRole="header" style={s.title}>
        {title}
      </Text>
      {!!description && <Text style={s.description}>{description}</Text>}
      {action}
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  root: {
    flexGrow: 1,
    minHeight: 160,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 24,
    gap: 8,
  },
  icon: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: colors.brandSoft,
    marginBottom: 4,
  },
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    color: colors.text,
    textAlign: "center",
  },
  description: {
    maxWidth: 280,
    fontSize: 13,
    lineHeight: 19,
    color: colors.secondary,
    textAlign: "center",
  },
}));
