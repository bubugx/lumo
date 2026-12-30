import type { TextInput } from "react-native";
import { ThemedTextInput } from "./MobileControls";
import { compactControl } from "./mobile-control-size";
import { connectionMessage, localize, mobileDeviceLabel } from "./mobile-copy";
import {
  useCallback,
  useEffect,
  useRef,
  useLayoutEffect,
  useState,
  type ComponentProps,
  type PointerEvent,
} from "react";
import {
  Dimensions,
  Image,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  positionedScrollCapability,
  remoteScreenTimeout,
  screenKeyLabel,
  screenKeys,
  type RemoteScreenInput,
  type RemoteWindowFrame,
} from "@lumo/protocol/remote-types";
import { displayName, screenWheelDelta, useRemoteWindow } from "@lumo/ui/remote-window";
import { connection } from "./connection";
import { canControlDesktop } from "./device-connections";
import Ionicons from "./MobileIcon";
import { useLayoutViewportHeight, useVisualViewport } from "./layout-viewport";

const tone = {
  stage: "#19191d",
  panel: "#28282e",
  border: "#51505a",
  text: "#f3f1f6",
  muted: "#c5c2cd",
  connected: "#9ad9b8",
};
type Point = { x: number; y: number };
type Mode = "drag" | "move" | "pan";
type ScreenIcon = ComponentProps<typeof Ionicons>["name"];
type RemoteTool = { label: string; icon: ScreenIcon; action: () => void };
type Buffer = {
  front: 0 | 1;
  visible?: RemoteWindowFrame;
  loading?: RemoteWindowFrame;
  skipped?: RemoteWindowFrame;
};
const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function ScreenButton({
  label,
  icon,
  onPress,
  disabled,
  expanded,
  selected,
  style,
  iconOnly,
}: {
  label: string;
  icon?: ScreenIcon;
  onPress: () => void;
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  style?: ViewStyle;
  iconOnly?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, expanded, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.controlPressed,
        disabled && styles.disabled,
      ]}
    >
      <View
        style={[styles.buttonFace, style, iconOnly && styles.iconFace, selected && styles.pressed]}
      >
        {icon && <Ionicons name={icon} size={19} color={tone.text} />}
        {!iconOnly && (
          <Text numberOfLines={1} style={styles.label}>
            {label}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

function RemoteToolWheel({
  tools,
  size,
  expanded,
  reduceMotion,
  disabled,
  rotated,
  onToggle,
  onSelect,
}: {
  tools: RemoteTool[];
  size: number;
  expanded: boolean;
  reduceMotion: boolean;
  disabled: boolean;
  rotated: boolean;
  onToggle: () => void;
  onSelect: (tool: RemoteTool) => void;
}) {
  const [mounted, setMounted] = useState(expanded);
  const progress = useRef(new Animated.Value(expanded ? 1 : 0)).current;
  const center = size / 2;
  const step = (2 * Math.PI) / tools.length;
  const innerRadius = 38;
  const iconRadius = (center + innerRadius) / 2;
  const selectSector = (event: GestureResponderEvent) => {
    if (disabled) return;
    let { locationX: x, locationY: y } = event.nativeEvent;
    if (Platform.OS === "web") {
      const box = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
      const { pageX, pageY } = event.nativeEvent;
      const screenX = pageX - box.left - globalThis.scrollX;
      const screenY = pageY - box.top - globalThis.scrollY;
      x = rotated ? screenY : screenX;
      y = rotated ? box.width - screenX : screenY;
    }
    const radius = Math.hypot(x - center, y - center);
    if (radius < innerRadius || radius > center) return;
    const clockwise = Math.atan2(x - center, center - y);
    const index = (Math.round(clockwise / step) + tools.length) % tools.length;
    onSelect(tools[index]);
  };

  useEffect(() => {
    let cancelled = false;
    progress.stopAnimation();
    if (expanded) setMounted(true);
    Animated.timing(progress, {
      toValue: expanded ? 1 : 0,
      duration: reduceMotion ? 0 : expanded ? 220 : 180,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished && !cancelled && !expanded) setMounted(false);
    });
    return () => {
      cancelled = true;
      progress.stopAnimation();
    };
  }, [expanded, progress, reduceMotion]);

  return (
    <View pointerEvents="box-none" style={[styles.wheel, { width: size, height: size }]}>
      {mounted && (
        <Animated.View
          pointerEvents={expanded ? "auto" : "none"}
          style={[StyleSheet.absoluteFill, { opacity: progress }]}
        >
          <Pressable
            accessible={false}
            tabIndex={-1}
            onPress={selectSector}
            style={[styles.wheelBand, { borderRadius: center }]}
          />
          {tools.map((tool, index) => {
            const angle = index * step;
            return (
              <View key={tool.icon} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
                <View
                  pointerEvents="none"
                  style={[
                    StyleSheet.absoluteFill,
                    { transform: [{ rotate: `${angle + step / 2}rad` }] },
                  ]}
                >
                  <View
                    style={[styles.wheelDivider, { left: center, height: center - innerRadius }]}
                  />
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={tool.label}
                  disabled={disabled || !expanded}
                  onPress={() => onSelect(tool)}
                  style={({ pressed }) => [
                    styles.wheelItem,
                    {
                      left: center + Math.sin(angle) * iconRadius - 33,
                      top: center - Math.cos(angle) * iconRadius - 23,
                    },
                    pressed && styles.pressed,
                    disabled && styles.disabled,
                  ]}
                >
                  <Ionicons name={tool.icon} size={19} color={tone.text} />
                  <Text style={styles.wheelLabel} numberOfLines={1}>
                    {tool.label}
                  </Text>
                </Pressable>
              </View>
            );
          })}
          <View
            testID="remote-wheel-center"
            pointerEvents="none"
            style={[
              styles.wheelCenter,
              {
                left: center - innerRadius,
                top: center - innerRadius,
                width: innerRadius * 2,
                height: innerRadius * 2,
                borderRadius: innerRadius,
              },
            ]}
          />
        </Animated.View>
      )}
      <ScreenButton
        label={
          expanded
            ? localize("收起远程工具", "Hide remote controls")
            : localize("展开远程工具", "Show remote controls")
        }
        icon={expanded ? "close" : "options-outline"}
        iconOnly
        expanded={expanded}
        style={styles.hub}
        onPress={onToggle}
      />
    </View>
  );
}

export function RemoteWindow({
  deviceId,
  reduceMotion,
  epoch,
  online,
  onClose,
}: {
  deviceId: string;
  reduceMotion: boolean;
  epoch?: number;
  online: boolean;
  onClose: () => void;
}) {
  const [retry, setRetry] = useState(0);
  const positionedScroll = connection
    .snapshotFor(deviceId)
    ?.snapshot.capabilities?.includes(positionedScrollCapability);
  const request = useCallback(
    (method: string, args?: Record<string, unknown>) => {
      const target = connection.snapshotFor(deviceId);
      if (
        !target ||
        target.connectionEpoch !== epoch ||
        (method !== "remote_screen_close" && !canControlDesktop(target))
      )
        return Promise.reject(
          Error(localize("当前远程连接已变化", "The remote connection changed")),
        );
      return connection.requestToDevice(deviceId, method, args, remoteScreenTimeout(method));
    },
    [deviceId, epoch],
  );
  const { frame, error, stale, busy, secureInput, input, onFrameError, selectDisplay } =
    useRemoteWindow(`${deviceId}:${retry}`, request, {
      online,
      positionedScroll,
      maxWidth: 960,
    });
  const [buffer, setBuffer] = useState<Buffer>({ front: 0 });
  useEffect(() => {
    if (secureInput) {
      setBuffer({ front: 0 });
      return;
    }
    if (!frame) {
      if (online && error) setBuffer({ front: 0 });
      return;
    }
    if (frame !== buffer.visible && frame !== buffer.skipped && !buffer.loading)
      setBuffer((previous) => ({ ...previous, loading: frame }));
  }, [frame, error, online, secureInput, buffer.visible, buffer.loading, buffer.skipped]);
  const [layout, setLayout] = useState({ width: 0, height: 0 });
  const [keyboard, setKeyboard] = useState(false);
  const [forcedLandscape, setForcedLandscape] = useState<boolean>();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { width, height } = layout.width ? layout : window;
  const visualViewport = useVisualViewport();
  // A short keyboard viewport can be wider than it is tall even in portrait.
  const layoutHeight = useLayoutViewportHeight(window.height);
  const physicalLandscape =
    Platform.OS === "web"
      ? width > layoutHeight
      : width > Math.max(height, Dimensions.get("screen").height);
  const landscape = forcedLandscape ?? physicalLandscape;
  const rotated = landscape !== physicalLandscape;
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [expanded, setExpanded] = useState(false);
  const [displayMenu, setDisplayMenu] = useState(false);
  const [text, setText] = useState("");
  const editor = useRef<TextInput>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [mode, setMode] = useState<Mode>();
  const visible = secureInput ? undefined : buffer.visible;
  const live =
    online &&
    !stale &&
    !!visible &&
    !!frame &&
    visible.id === frame.id &&
    visible.displayId === frame.displayId;
  const displays = frame?.displays ?? [];
  useEffect(() => {
    if (displays.length < 2) setDisplayMenu(false);
  }, [displays.length]);
  const viewport = useRef<View>(null);
  const wheelHandler = useRef<(event: WheelEvent) => void>(undefined);
  const wheelMotion = useRef({ delta: 0, at: 0 });
  const ratio = visible ? visible.width / visible.height : 16 / 9;
  const fitWidth = Math.max(1, Math.min(stage.width, stage.height * ratio));
  const imageWidth = fitWidth * zoom;
  const imageHeight = imageWidth / ratio;
  const panX = Math.max(0, (imageWidth - stage.width) / 2);
  const panY = Math.max(0, (imageHeight - stage.height) / 2);
  const left = (stage.width - imageWidth) / 2 + clamp(pan.x, panX);
  const top = (stage.height - imageHeight) / 2 + clamp(pan.y, panY);
  const toDesktop = ({ x, y }: Point) => {
    const point = { x: (x - left) / imageWidth, y: (y - top) / imageHeight };
    return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 ? point : undefined;
  };

  const gesture = useRef<{
    start: Point;
    time: number;
    frame: RemoteWindowFrame;
    pan: Point;
    double: boolean;
    scrollY?: number;
    didScroll?: boolean;
  }>(undefined);
  const tap = useRef<{ point: Point; timer: ReturnType<typeof setTimeout> }>(undefined);
  const cancelTap = () => {
    if (tap.current) clearTimeout(tap.current.timer);
    tap.current = undefined;
  };

  const begin = (start: Point) => {
    if ((!live && mode !== "pan") || !visible || !toDesktop(start) || busy || displayMenu) return;
    const double = !!tap.current && distance(tap.current.point, start) < 26;
    if (double) cancelTap();
    gesture.current = { start, time: Date.now(), frame: visible, pan, double };
  };
  const move = (point: Point) => {
    const active = gesture.current;
    if (!active) return;
    if (mode === "pan") {
      setPan({
        x: clamp(active.pan.x + point.x - active.start.x, panX),
        y: clamp(active.pan.y + point.y - active.start.y, panY),
      });
      return;
    }
    if (mode || !live) return;
    const from = toDesktop(active.start);
    if (!from) return;
    if (active.scrollY === undefined) {
      const delta = point.y - active.start.y;
      if (Math.abs(delta) < 8 || Math.abs(delta) < Math.abs(point.x - active.start.x)) return;
      cancelTap();
      active.scrollY = active.start.y;
    }
    const steps = Math.trunc((point.y - active.scrollY) / 32);
    if (!steps) return;
    active.scrollY += steps * 32;
    active.didScroll = true;
    void input({ kind: "scroll", delta: clamp(steps, 10), ...from }, visible);
  };
  const end = (point: Point) => {
    const active = gesture.current;
    if (active && !mode && live) move(point);
    gesture.current = undefined;
    if (active && mode === "pan") {
      setMode(undefined);
      return;
    }
    if (!active || !live) return;
    const from = toDesktop(active.start);
    const current = toDesktop(point);
    const moved = distance(active.start, point) > 12;
    if (mode === "drag" && from && current && moved) {
      void input({ kind: "drag", ...from, toX: current.x, toY: current.y }, active.frame);
      setMode(undefined);
      return;
    }
    if (mode === "drag") {
      setMode(undefined);
      return;
    }
    if (active.scrollY !== undefined || moved) {
      cancelTap();
      if (from && active.scrollY !== undefined && !active.didScroll && point.y !== active.start.y)
        void input(
          { kind: "scroll", delta: Math.sign(point.y - active.start.y), ...from },
          visible,
        );
      return;
    }
    if (!current) return;
    if (mode === "move" || Date.now() - active.time > 480) {
      cancelTap();
      void input({ kind: mode === "move" ? "move" : "right", ...current }, visible);
      setMode(undefined);
      return;
    }
    if (active.double) {
      void input({ kind: "double", ...current }, visible);
      return;
    }
    cancelTap();
    tap.current = {
      point,
      timer: setTimeout(() => {
        tap.current = undefined;
        void input({ kind: "click", ...current }, active.frame);
      }, 320),
    };
  };

  const webPoint = (event: { clientX: number; clientY: number }, target: HTMLElement): Point => {
    const box = target.getBoundingClientRect();
    return rotated
      ? { x: event.clientY - box.top, y: box.right - event.clientX }
      : { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const nativePoint = (touch: { locationX: number; locationY: number }): Point => ({
    x: touch.locationX,
    y: touch.locationY,
  });
  const pointers = useRef(new Map<number, Point>());
  const pinch = useRef<{ span: number; zoom: number; anchor: Point }>(undefined);
  const cancelGesture = () => {
    gesture.current = undefined;
    cancelTap();
  };
  const resetTouches = () => {
    pointers.current.clear();
    pinch.current = undefined;
    cancelGesture();
  };
  useLayoutEffect(
    () => resetTouches,
    [deviceId, epoch, stage.width, stage.height, live, visible?.displayId, rotated, keyboard, mode],
  );
  // Once the second finger lands, this entire contact sequence is local.
  // Lifting either finger must not turn the other into a new mouse gesture.
  const pinchView = (a: Point, b: Point) => {
    cancelGesture();
    if (!visible || displayMenu) return;
    const span = distance(a, b);
    const x = (a.x + b.x - stage.width) / 2;
    const y = (a.y + b.y - stage.height) / 2;
    if (!pinch.current) {
      pinch.current = {
        span: Math.max(8, span),
        zoom,
        anchor: {
          x: (x - clamp(pan.x, panX)) / zoom,
          y: (y - clamp(pan.y, panY)) / zoom,
        },
      };
      return;
    }
    const start = pinch.current;
    const scale = Math.max(1, Math.min(4, (start.zoom * span) / start.span));
    const nextWidth = fitWidth * scale;
    setZoom(scale);
    setPan({
      x: clamp(x - start.anchor.x * scale, Math.max(0, (nextWidth - stage.width) / 2)),
      y: clamp(y - start.anchor.y * scale, Math.max(0, (nextWidth / ratio - stage.height) / 2)),
    });
  };
  const trackMultiple = (points: Point[]) => {
    if (points.length === 2) pinchView(points[0], points[1]);
    else if (points.length > 2) {
      cancelGesture();
      pinch.current = undefined;
    }
  };
  useLayoutEffect(() => {
    wheelHandler.current = (event) => {
      const delta = screenWheelDelta(event, wheelMotion.current);
      if (!delta || !live || busy || displayMenu || pinch.current) return;
      const from = toDesktop(webPoint(event, event.currentTarget as HTMLElement));
      if (from) void input({ kind: "scroll", delta, ...from }, visible);
    };
  });
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = viewport.current as unknown as HTMLElement;
    const wheel = (event: WheelEvent) => wheelHandler.current?.(event);
    const preventPinch = (event: Event) => event.preventDefault();
    node.addEventListener("wheel", wheel, { passive: false });
    node.addEventListener("gesturestart", preventPinch, { passive: false });
    node.addEventListener("gesturechange", preventPinch, { passive: false });
    return () => {
      node.removeEventListener("wheel", wheel);
      node.removeEventListener("gesturestart", preventPinch);
      node.removeEventListener("gesturechange", preventPinch);
    };
  }, []);
  const releasePointer = (event: PointerEvent<HTMLElement>, cancelled: boolean) => {
    if (!pointers.current.delete(event.pointerId)) return;
    if (cancelled) cancelGesture();
    if (pointers.current.size) {
      pinch.current = undefined;
      return;
    }
    if (!cancelled && gesture.current) end(webPoint(event, event.currentTarget));
    pinch.current = undefined;
  };
  const gestures =
    Platform.OS === "web"
      ? ({
          onPointerDown: (event: PointerEvent<HTMLElement>) => {
            if (event.button !== 0 || !visible) return;
            const point = webPoint(event, event.currentTarget);
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            pointers.current.set(event.pointerId, point);
            if (pointers.current.size === 1 && event.isPrimary) begin(point);
            else trackMultiple([...pointers.current.values()]);
          },
          onPointerMove: (event: PointerEvent<HTMLElement>) => {
            if (!pointers.current.has(event.pointerId)) return;
            const point = webPoint(event, event.currentTarget);
            pointers.current.set(event.pointerId, point);
            if (pointers.current.size === 1) move(point);
            else trackMultiple([...pointers.current.values()]);
          },
          onPointerUp: (event: PointerEvent<HTMLElement>) => releasePointer(event, false),
          onPointerCancel: (event: PointerEvent<HTMLElement>) => releasePointer(event, true),
          onLostPointerCapture: (event: PointerEvent<HTMLElement>) => releasePointer(event, true),
          onContextMenu: (event: { preventDefault: () => void }) => event.preventDefault(),
        } as unknown as ComponentProps<typeof View>)
      : {
          onStartShouldSetResponder: () => live || mode === "pan",
          onResponderGrant: (event: GestureResponderEvent) => {
            if (event.nativeEvent.touches.length === 1) begin(nativePoint(event.nativeEvent));
          },
          onResponderStart: (event: GestureResponderEvent) => {
            if (event.nativeEvent.touches.length > 1)
              trackMultiple(event.nativeEvent.touches.map(nativePoint));
          },
          onResponderMove: (event: GestureResponderEvent) => {
            const { touches } = event.nativeEvent;
            if (touches.length === 1) move(nativePoint(touches[0]));
            else trackMultiple(touches.map(nativePoint));
          },
          onResponderEnd: () => {
            pinch.current = undefined;
          },
          onResponderRelease: (event: GestureResponderEvent) => end(nativePoint(event.nativeEvent)),
          onResponderTerminate: resetTouches,
        };
  const status = !online
    ? localize("连接恢复中", "Reconnecting")
    : secureInput
      ? localize("安全输入保护中", "Secure input in use")
      : !frame && error
        ? localize("画面中断", "Display interrupted")
        : !visible
          ? localize("正在连接", "Connecting")
          : stale
            ? localize("等待画面更新", "Waiting for display update")
            : busy
              ? localize("操作中…", "Working…")
              : mode === "drag"
                ? localize("按住滑动以拖动", "Press and slide to drag")
                : mode === "move"
                  ? localize("轻点移动指针", "Tap to move pointer")
                  : mode === "pan"
                    ? localize("滑动平移画面", "Swipe to pan")
                    : zoom > 1
                      ? localize("双指平移 · 捏合缩小", "Pan with two fingers · Pinch to zoom out")
                      : localize(
                          "轻点单击 · 上下滑动滚动",
                          "Tap to click · Swipe up or down to scroll",
                        );
  const device = connection.state.devices?.find((item) => item.id === deviceId);
  const deviceName = device ? mobileDeviceLabel(device) : localize("远程电脑", "Remote computer");
  const tools: RemoteTool[] = [
    {
      label: zoom > 1 ? localize("适应屏幕", "Fit to screen") : localize("放大", "Zoom in"),
      icon: zoom > 1 ? "contract-outline" : "expand-outline",
      action: () => {
        setZoom(zoom > 1 ? 1 : 1.8);
        setPan({ x: 0, y: 0 });
        setMode(undefined);
      },
    },
    {
      label: localize("拖动", "Drag"),
      icon: "hand-left-outline",
      action: () => setMode(mode === "drag" ? undefined : "drag"),
    },
    {
      label: localize("移动鼠标", "Move pointer"),
      icon: "navigate-outline",
      action: () => setMode(mode === "move" ? undefined : "move"),
    },
    {
      label: localize("键盘", "Keyboard"),
      icon: "keypad-outline",
      action: () => {
        setMode(undefined);
        setKeyboard(true);
      },
    },
  ];
  if (zoom > 1)
    tools.splice(1, 0, {
      label:
        mode === "pan" ? localize("操作桌面", "Control desktop") : localize("平移画面", "Pan view"),
      icon: "move-outline",
      action: () => setMode(mode === "pan" ? undefined : "pan"),
    });
  const wheelSize = Math.min(224, Math.max(166, Math.min(width, height) - 80));
  const sendText = async () => {
    if (!text || !live || busy) return;
    if (await input({ kind: "text", text }, visible))
      setText((draft) => (draft === text ? "" : draft));
  };
  const frameLayers = ([0, 1] as const).map((slot) => {
    const showing = slot === buffer.front;
    const item = showing ? visible : buffer.loading;
    return item?.image ? (
      <Image
        key={slot}
        source={{ uri: item.image }}
        accessibilityLabel={showing ? localize("远程电脑桌面", "Remote desktop") : undefined}
        accessibilityElementsHidden={!showing}
        aria-hidden={!showing}
        fadeDuration={0}
        onLoad={() => {
          if (!showing)
            setBuffer((previous) =>
              previous.loading === item ? { front: slot, visible: item } : previous,
            );
        }}
        onError={() => {
          if (!showing) {
            onFrameError(item);
            setBuffer((previous) =>
              previous.loading === item
                ? { ...previous, loading: undefined, skipped: item }
                : previous,
            );
          }
        }}
        style={{
          position: "absolute",
          left,
          top,
          width: imageWidth,
          height: imageHeight,
          opacity: showing ? 1 : 0,
        }}
        resizeMode="stretch"
      />
    ) : null;
  });

  return (
    <KeyboardAvoidingView
      accessibilityViewIsModal
      behavior={Platform.OS === "web" ? undefined : "padding"}
      style={[
        styles.root,
        visualViewport &&
          keyboard &&
          !reduceMotion &&
          ({
            transitionProperty: "height, top",
            transitionDuration: "160ms",
            transitionTimingFunction: "ease-out",
          } as ViewStyle),
        visualViewport && {
          position: "absolute",
          top: visualViewport.top,
          width: "100%",
          height: visualViewport.height,
          flex: 0,
        },
      ]}
    >
      <View style={styles.screenArea} onLayout={(event) => setLayout(event.nativeEvent.layout)}>
        <View
          style={[
            styles.surface,
            rotated && {
              width: height,
              height: width,
              left: (width - height) / 2,
              top: (height - width) / 2,
              transform: [{ rotate: "90deg" }],
            },
            {
              paddingTop: rotated ? insets.right : insets.top,
              paddingBottom: keyboard ? 0 : rotated ? insets.left : insets.bottom,
              paddingLeft: rotated ? insets.top : insets.left,
              paddingRight: rotated ? insets.bottom : insets.right,
            },
          ]}
        >
          <View style={styles.header}>
            <View style={[styles.dot, live && { backgroundColor: tone.connected }]} />
            <View style={styles.device}>
              <Text numberOfLines={1} style={styles.deviceName}>
                {deviceName}
              </Text>
              <Text numberOfLines={1} accessibilityLiveRegion="polite" style={styles.status}>
                {status}
              </Text>
            </View>
            {displays.length > 1 && (
              <ScreenButton
                label={localize("切换显示器", "Switch display")}
                icon="desktop-outline"
                iconOnly
                disabled={!live || busy}
                expanded={displayMenu}
                onPress={() => {
                  cancelGesture();
                  setExpanded(false);
                  setDisplayMenu(!displayMenu);
                }}
              />
            )}
            <ScreenButton
              label={landscape ? localize("竖屏", "Portrait") : localize("横屏", "Landscape")}
              icon={landscape ? "phone-portrait-outline" : "phone-landscape-outline"}
              iconOnly
              onPress={() => {
                setForcedLandscape(!landscape);
                setPan({ x: 0, y: 0 });
                setMode(undefined);
                setDisplayMenu(false);
              }}
            />
            <ScreenButton
              label={localize("退出全屏", "Exit full screen")}
              icon="close"
              iconOnly
              onPress={onClose}
            />
          </View>
          <View
            {...gestures}
            ref={viewport}
            testID="remote-desktop-surface"
            onLayout={(event) => setStage(event.nativeEvent.layout)}
            style={[
              styles.viewport,
              landscape &&
                !keyboard && [styles.landscapeViewport, { marginRight: wheelSize / 2 + 30 }],
              Platform.OS === "web" && ({ touchAction: "none" } as ViewStyle),
            ]}
          >
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              {!secureInput && frameLayers}
            </View>
            {!visible && (
              <View style={styles.empty}>
                <Text style={styles.feedback} accessibilityRole={error ? "alert" : undefined}>
                  {secureInput
                    ? localize(
                        "被控 Mac 结束安全输入后，桌面会自动恢复。",
                        "The desktop will automatically resume when the remote Mac leaves secure input.",
                      )
                    : error ||
                      (online
                        ? localize("正在连接电脑桌面…", "Connecting to the desktop…")
                        : localize("正在重新连接电脑…", "Reconnecting to the computer…"))}
                </Text>
                {online && error && !frame && (
                  <ScreenButton
                    label={localize("重新打开画面", "Reopen the display")}
                    onPress={() => setRetry(retry + 1)}
                  />
                )}
              </View>
            )}
          </View>
          {displayMenu && (
            <View style={styles.displayPicker}>
              <Pressable
                accessible={false}
                tabIndex={-1}
                style={[
                  StyleSheet.absoluteFill,
                  { top: 50 + (rotated ? insets.right : insets.top) },
                ]}
                onPress={() => setDisplayMenu(false)}
              />
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={[styles.displayPanel, { top: 50 + (rotated ? insets.right : insets.top) }]}
              >
                {displays.map(({ id, primary }, index) => (
                  <ScreenButton
                    key={id}
                    label={displayName(index, primary)}
                    icon={id === frame?.displayId ? "checkmark" : "desktop-outline"}
                    selected={id === frame?.displayId}
                    onPress={() => {
                      setDisplayMenu(false);
                      if (id === frame?.displayId) return;
                      setMode(undefined);
                      setPan({ x: 0, y: 0 });
                      setZoom(1);
                      selectDisplay(id);
                    }}
                    style={styles.displayOption}
                  />
                ))}
              </ScrollView>
            </View>
          )}
          {error && visible && !stale && (
            <Text style={styles.feedback} accessibilityRole="alert">
              {connectionMessage(error)}
            </Text>
          )}
          {!keyboard && (
            <>
              {!landscape && <View style={styles.footer} />}
              <View
                pointerEvents="box-none"
                style={[
                  styles.wheelDock,
                  landscape
                    ? {
                        top: "50%",
                        marginTop: -wheelSize / 2,
                        right: 10 + (rotated ? insets.bottom : insets.right),
                      }
                    : { alignSelf: "center", bottom: 10 + (rotated ? insets.left : insets.bottom) },
                ]}
              >
                <RemoteToolWheel
                  tools={tools}
                  size={wheelSize}
                  reduceMotion={reduceMotion}
                  expanded={expanded}
                  disabled={!live}
                  rotated={rotated}
                  onToggle={() => setExpanded(!expanded)}
                  onSelect={(tool) => {
                    tool.action();
                    setExpanded(false);
                  }}
                />
              </View>
            </>
          )}
        </View>
      </View>
      {keyboard && (
        <View
          style={[
            styles.keyboard,
            {
              paddingBottom: 6 + insets.bottom,
              paddingLeft: 10 + insets.left,
              paddingRight: 10 + insets.right,
            },
          ]}
        >
          <View style={styles.inputRow}>
            <View style={styles.inputField}>
              <View pointerEvents="none" style={styles.inputFace} />
              <ThemedTextInput
                variant="inline"
                ref={editor}
                value={text}
                onChangeText={setText}
                maxLength={256}
                autoFocus
                returnKeyType="send"
                enablesReturnKeyAutomatically
                submitBehavior="submit"
                blurOnSubmit={Platform.OS === "web" ? false : undefined}
                underlineColorAndroid="transparent"
                editable={live}
                accessibilityLabel={localize("发送到电脑的文字", "Text to send to the computer")}
                placeholder={localize("发送到电脑的文字", "Text to send to the computer")}
                placeholderTextColor={tone.muted}
                style={[
                  styles.input,
                  Platform.OS === "web" &&
                    ({
                      outlineStyle: "none",
                      outlineWidth: 0,
                      boxShadow: "none",
                    } as unknown as ViewStyle),
                ]}
                autoComplete="off"
                autoCorrect={false}
                onSubmitEditing={() => void sendText()}
              />
            </View>
            <ScreenButton
              label={localize("关闭键盘", "Close keyboard")}
              icon="close"
              iconOnly
              onPress={() => setKeyboard(false)}
            />
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="always"
            style={styles.keyStrip}
            contentContainerStyle={styles.keys}
          >
            {(Object.keys(screenKeys) as (keyof typeof screenKeys)[]).map((key) => (
              <ScreenButton
                key={key}
                label={screenKeyLabel(key, localize)}
                style={styles.shortcut}
                disabled={!live || busy}
                onPress={() => {
                  editor.current?.focus();
                  void input({ kind: "key", key }, visible);
                }}
              />
            ))}
          </ScrollView>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: tone.stage, overflow: "hidden" },
  screenArea: { flex: 1, minHeight: 0, overflow: "hidden" },
  surface: { position: "absolute", width: "100%", height: "100%", backgroundColor: tone.stage },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 50,
  },
  device: { flex: 1, minWidth: 0 },
  deviceName: { color: tone.text, fontSize: 14, fontWeight: "600" },
  status: { color: tone.muted, fontSize: 12 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: tone.muted },
  button: {
    minHeight: compactControl.targetSize,
    minWidth: compactControl.targetSize,
    justifyContent: "center",
  },
  buttonFace: {
    ...compactControl.face,
    paddingVertical: 6,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  iconFace: { paddingHorizontal: 0, minWidth: compactControl.face.minHeight },
  displayPicker: { ...StyleSheet.absoluteFillObject, zIndex: 2 },
  displayPanel: {
    position: "absolute",
    right: 12,
    width: 168,
    maxHeight: "65%",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: tone.border,
    backgroundColor: tone.panel,
    padding: 4,
  },
  displayOption: { justifyContent: "flex-start" },
  label: { ...compactControl.label, color: tone.text },
  pressed: { backgroundColor: tone.border },
  controlPressed: { opacity: 0.65 },
  disabled: { opacity: 0.45 },
  viewport: { flex: 1, overflow: "hidden", marginHorizontal: 8 },
  landscapeViewport: { marginLeft: 42, marginBottom: 8 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
  feedback: { color: tone.muted, fontSize: 14, textAlign: "center", padding: 10 },
  footer: { height: 72 },
  wheelDock: { position: "absolute", zIndex: 1 },
  wheel: { alignItems: "center", justifyContent: "center" },
  wheelBand: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: tone.panel,
    borderWidth: 1,
    borderColor: tone.border,
  },
  wheelDivider: { position: "absolute", top: 0, width: 1, backgroundColor: tone.border },
  wheelCenter: {
    position: "absolute",
    backgroundColor: tone.stage,
    borderWidth: 1,
    borderColor: tone.border,
  },
  hub: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: tone.panel,
    borderWidth: 1,
    borderColor: tone.border,
  },
  wheelItem: {
    position: "absolute",
    width: 66,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    borderRadius: 9,
  },
  wheelLabel: { color: tone.text, fontSize: 11 },
  keyboard: { backgroundColor: tone.panel, paddingTop: 10, gap: 6 },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  inputField: { flex: 1, minWidth: 0 },
  inputFace: {
    ...StyleSheet.absoluteFillObject,
    top: compactControl.inset,
    bottom: compactControl.inset,
    borderRadius: compactControl.face.borderRadius,
    backgroundColor: tone.stage,
  },
  input: {
    position: "relative",
    paddingHorizontal: compactControl.face.paddingHorizontal,
    color: tone.text,
  },
  keyStrip: { flexGrow: 0, flexShrink: 0 },
  keys: { alignItems: "center", gap: 4 },
  shortcut: { flexShrink: 0 },
});
