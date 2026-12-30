import type { ComponentProps, ReactNode } from "react";
import { Text, View } from "react-native";
import { Pressable } from "./MobileControls";
import Ionicons from "./MobileIcon";
import { useMobileStyles } from "./mobile-styles";
import { useMobileTheme } from "./mobile-theme";

type HeaderAction = {
  icon: ComponentProps<typeof Ionicons>["name"];
  label: string;
  onPress: () => void;
  disabled?: boolean;
  expanded?: boolean;
};

export function MobileHeaderButton({ icon, label, onPress, disabled, expanded }: HeaderAction) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded, disabled }}
      aria-expanded={expanded}
      disabled={disabled}
      onPress={onPress}
      style={styles.iconButton}
    >
      <Ionicons name={icon} size={19} color={colors.text} />
    </Pressable>
  );
}

export function MobilePageHeader({
  title,
  leading,
  subtitle,
  actions,
}: {
  title: string;
  leading: HeaderAction;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  const styles = useMobileStyles();
  return (
    <View testID="mobile-page-header" style={styles.header}>
      <MobileHeaderButton {...leading} />
      <View style={styles.headerContext}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.chatTitle}>
          {title}
        </Text>
        {subtitle}
      </View>
      {actions}
    </View>
  );
}
