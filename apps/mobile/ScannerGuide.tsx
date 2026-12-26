import { localize } from "./mobile-copy";
import { StyleSheet, Text, View, useWindowDimensions } from "react-native";

export default function ScannerGuide() {
  const { width, height } = useWindowDimensions();
  const size = Math.min(width - 72, height * 0.34, 280);
  return (
    <View
      pointerEvents="none"
      accessibilityLabel={localize("二维码定位框", "QR code frame")}
      style={StyleSheet.absoluteFill}
    >
      <View style={{ height: Math.max(50, height * 0.2), backgroundColor: "#0008" }} />
      <View style={{ height: size, flexDirection: "row" }}>
        <View style={{ flex: 1, backgroundColor: "#0008" }} />
        <View
          style={{
            width: size,
            height: size,
            borderWidth: 1,
            borderColor: "#ffffff60",
          }}
        >
          {[styles.topLeft, styles.topRight, styles.bottomLeft, styles.bottomRight].map(
            (corner, i) => (
              <View key={i} style={[styles.corner, corner]} />
            ),
          )}
          <View
            style={{
              position: "absolute",
              top: "50%",
              left: 8,
              right: 8,
              height: 2,
              backgroundColor: "#8ee1bb",
            }}
          />
        </View>
        <View style={{ flex: 1, backgroundColor: "#0008" }} />
      </View>
      <View
        style={{
          flex: 1,
          backgroundColor: "#0008",
          alignItems: "center",
          paddingTop: 20,
          paddingHorizontal: 16,
        }}
      >
        <Text style={{ color: "white", fontSize: 15, textAlign: "center" }}>
          {localize("将电脑上的二维码放入框内", "Fit the computer's QR code inside the frame")}
        </Text>
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  corner: {
    position: "absolute",
    width: 24,
    height: 24,
    borderColor: "#8ee1bb",
  },
  topLeft: { top: -2, left: -2, borderTopWidth: 4, borderLeftWidth: 4 },
  topRight: { top: -2, right: -2, borderTopWidth: 4, borderRightWidth: 4 },
  bottomLeft: {
    bottom: -2,
    left: -2,
    borderBottomWidth: 4,
    borderLeftWidth: 4,
  },
  bottomRight: {
    bottom: -2,
    right: -2,
    borderBottomWidth: 4,
    borderRightWidth: 4,
  },
});
