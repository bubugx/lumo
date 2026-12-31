import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { createThemedStyles, useMobileTheme } from "./mobile-theme";

export function MobileTaskFooter({
  pageInset,
  contentStyle,
  children,
}: {
  pageInset: number;
  contentStyle: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const s = useStyles();
  const { colors } = useMobileTheme();
  return (
    <View style={[s.bar, { marginHorizontal: -pageInset }]}>
      <LinearGradient
        pointerEvents="none"
        colors={["#00000000", colors.subtleScrim]}
        style={s.shadow}
      />
      <View style={[contentStyle, { marginHorizontal: pageInset }]}>{children}</View>
    </View>
  );
}

const useStyles = createThemedStyles(({ colors }) => ({
  bar: {
    flexShrink: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
  shadow: {
    position: "absolute",
    left: 0,
    right: 0,
    top: -6 - StyleSheet.hairlineWidth,
    height: 6,
  },
}));
