import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { createThemedStyles } from "./mobile-theme";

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
  return (
    <View style={[s.bar, { marginHorizontal: -pageInset }]}>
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
}));
