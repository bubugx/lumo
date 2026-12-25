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
  Image,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  positionedScrollCapability,
  remoteScreenTimeout,
  screenKeys,
  type RemoteScreenInput,
  type RemoteWindowFrame,
} from "@lumo/protocol/remote-types";
import { displayName, screenWheelDelta, useRemoteWindow } from "@lumo/ui/remote-window";
import { connection } from "./connection";
import { canControlDesktop } from "./device-connections";
import Ionicons from "./MobileIcon";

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
        style,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      {icon && <Ionicons name={icon} size={19} color={tone.text} />}
      {!iconOnly && (
        <Text numberOfLines={1} style={styles.label}>
          {label}
        </Text>
      )}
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
            pointerEvents="none"
            style={[
              styles.wheelCenter,
              { width: innerRadius * 2, height: innerRadius * 2, borderRadius: innerRadius },
            ]}
          />
        </Animated.View>
      )}
      <ScreenButton
        label={expanded ? "收起远程工具" : "展开远程工具"}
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
        return Promise.reject(Error("当前远程连接已变化"));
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
  const [forcedLandscape, setForcedLandscape] = useState<boolean>();
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { width, height } = layout.width ? layout : window;
  const physicalLandscape = width > height;
  const landscape = forcedLandscape ?? physicalLandscape;
  const rotated = landscape !== physicalLandscape;
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [expanded, setExpanded] = useState(false);
  const [displayMenu, setDisplayMenu] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [text, setText] = useState("");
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
  const imageWidth = Math.max(1, Math.min(stage.width, stage.height * ratio)) * zoom;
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
    pointer?: number;
    scrollY?: number;
    didScroll?: boolean;
  }>(undefined);
  const tap = useRef<{ point: Point; timer: ReturnType<typeof setTimeout> }>(undefined);
  const cancelTap = () => {
    if (tap.current) clearTimeout(tap.current.timer);
    tap.current = undefined;
  };
  useLayoutEffect(
    () => () => {
      gesture.current = undefined;
      cancelTap();
    },
    [deviceId, epoch, live, rotated, mode, visible?.displayId],
  );
  const begin = (start: Point, pointer?: number) => {
    if ((!live && mode !== "pan") || !visible || !toDesktop(start) || busy || displayMenu) return;
    const double = !!tap.current && distance(tap.current.point, start) < 26;
    if (double) cancelTap();
    gesture.current = { start, time: Date.now(), frame: visible, pan, double, pointer };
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
  const nativePoint = (event: GestureResponderEvent): Point => ({
    x: event.nativeEvent.locationX,
    y: event.nativeEvent.locationY,
  });
  useLayoutEffect(() => {
    wheelHandler.current = (event) => {
      const delta = screenWheelDelta(event, wheelMotion.current);
      if (!delta || !live || busy || displayMenu) return;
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
  const cancelGesture = () => {
    gesture.current = undefined;
    cancelTap();
  };
  const gestures =
    Platform.OS === "web"
      ? ({
          onPointerDown: (event: PointerEvent<HTMLElement>) => {
            if (!event.isPrimary) {
              cancelGesture();
              return;
            }
            if (event.button !== 0) return;
            begin(webPoint(event, event.currentTarget), event.pointerId);
            if (gesture.current) {
              event.preventDefault();
              event.currentTarget.setPointerCapture?.(event.pointerId);
            }
          },
          onPointerMove: (event: PointerEvent<HTMLElement>) => {
            if (gesture.current?.pointer === event.pointerId)
              move(webPoint(event, event.currentTarget));
          },
          onPointerUp: (event: PointerEvent<HTMLElement>) => {
            if (gesture.current?.pointer === event.pointerId)
              end(webPoint(event, event.currentTarget));
          },
          onPointerCancel: cancelGesture,
          onLostPointerCapture: () => {
            if (gesture.current) cancelGesture();
          },
          onContextMenu: (event: { preventDefault: () => void }) => event.preventDefault(),
        } as unknown as ComponentProps<typeof View>)
      : {
          onStartShouldSetResponder: () => live || mode === "pan",
          onResponderGrant: (event: GestureResponderEvent) => {
            if (event.nativeEvent.touches.length === 1) begin(nativePoint(event));
          },
          onResponderStart: (event: GestureResponderEvent) => {
            if (event.nativeEvent.touches.length > 1) cancelGesture();
          },
          onResponderMove: (event: GestureResponderEvent) => move(nativePoint(event)),
          onResponderRelease: (event: GestureResponderEvent) => end(nativePoint(event)),
          onResponderTerminate: cancelGesture,
        };
  const status = !online
    ? "连接恢复中"
    : secureInput
      ? "安全输入保护中"
      : !frame && error
        ? "画面中断"
        : !visible
          ? "正在连接"
          : stale
            ? "等待画面更新"
            : busy
              ? "操作中…"
              : mode === "drag"
                ? "按住滑动以拖动"
                : mode === "move"
                  ? "轻点移动指针"
                  : mode === "pan"
                    ? "滑动平移画面"
                    : "轻点单击 · 上下滑动滚动";
  const deviceName =
    connection.state.devices?.find((item) => item.id === deviceId)?.name || "远程电脑";
  const tools: RemoteTool[] = [
    {
      label: zoom > 1 ? "适应屏幕" : "放大",
      icon: zoom > 1 ? "contract-outline" : "expand-outline",
      action: () => {
        setZoom(zoom > 1 ? 1 : 1.8);
        setPan({ x: 0, y: 0 });
        setMode(undefined);
      },
    },
    {
      label: "拖动",
      icon: "hand-left-outline",
      action: () => setMode(mode === "drag" ? undefined : "drag"),
    },
    {
      label: "移动鼠标",
      icon: "navigate-outline",
      action: () => setMode(mode === "move" ? undefined : "move"),
    },
    {
      label: "键盘",
      icon: "keypad-outline",
      action: () => {
        setMode(undefined);
        setKeyboard(!keyboard);
      },
    },
  ];
  if (zoom > 1)
    tools.splice(1, 0, {
      label: mode === "pan" ? "操作桌面" : "平移画面",
      icon: "move-outline",
      action: () => setMode(mode === "pan" ? undefined : "pan"),
    });
  const wheelSize = Math.min(224, Math.max(166, Math.min(width, height) - 80));
  const sendText = async () => {
    if (text && (await input({ kind: "text", text }, visible))) setText("");
  };
  const frameLayers = ([0, 1] as const).map((slot) => {
    const showing = slot === buffer.front;
    const item = showing ? visible : buffer.loading;
    return item?.image ? (
      <Image
        key={slot}
        source={{ uri: item.image }}
        accessibilityLabel={showing ? "远程电脑桌面" : undefined}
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
      behavior={Platform.OS === "ios" ? "height" : undefined}
      onLayout={(event) => setLayout(event.nativeEvent.layout)}
      style={styles.root}
    >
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
            paddingBottom: rotated ? insets.left : insets.bottom,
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
              label="切换显示器"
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
            label={landscape ? "竖屏" : "横屏"}
            icon={landscape ? "phone-portrait-outline" : "phone-landscape-outline"}
            iconOnly
            onPress={() => {
              setForcedLandscape(!landscape);
              setPan({ x: 0, y: 0 });
              setMode(undefined);
              setDisplayMenu(false);
            }}
          />
          <ScreenButton label="退出全屏" icon="close" iconOnly onPress={onClose} />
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
                  ? "被控 Mac 结束安全输入后，桌面会自动恢复。"
                  : error || (online ? "正在连接电脑桌面…" : "正在重新连接电脑…")}
              </Text>
              {online && error && !frame && (
                <ScreenButton label="重新打开画面" onPress={() => setRetry(retry + 1)} />
              )}
            </View>
          )}
        </View>
        {displayMenu && (
          <View style={styles.displayPicker}>
            <Pressable
              accessible={false}
              tabIndex={-1}
              style={[StyleSheet.absoluteFill, { top: 50 + (rotated ? insets.right : insets.top) }]}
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
            {error}
          </Text>
        )}
        {keyboard ? (
          <View
            style={[
              styles.keyboard,
              landscape && { maxHeight: Math.max(100, (rotated ? width : height) * 0.46) },
            ]}
          >
            <View style={styles.inputRow}>
              <TextInput
                value={text}
                onChangeText={setText}
                maxLength={256}
                editable={live && !busy}
                accessibilityLabel="发送到电脑的文字"
                placeholder="发送到电脑的文字"
                placeholderTextColor={tone.muted}
                style={styles.input}
                autoComplete="off"
                autoCorrect={false}
                onSubmitEditing={() => void sendText()}
              />
              <ScreenButton
                label="发送文字"
                icon="send-outline"
                iconOnly
                disabled={!text || !live || busy}
                onPress={() => void sendText()}
              />
              <ScreenButton
                label="关闭键盘"
                icon="close"
                iconOnly
                onPress={() => setKeyboard(false)}
              />
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.keys}>
              {Object.entries(screenKeys).map(([key, label]) => (
                <ScreenButton
                  key={key}
                  label={label}
                  disabled={!live || busy}
                  onPress={() =>
                    void input({ kind: "key", key: key as keyof typeof screenKeys }, visible)
                  }
                />
              ))}
            </ScrollView>
          </View>
        ) : (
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
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: tone.stage, overflow: "hidden" },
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
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 8,
    borderRadius: 10,
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    justifyContent: "center",
  },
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
  label: { color: tone.text, fontSize: 14 },
  pressed: { backgroundColor: tone.border },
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
  keyboard: { backgroundColor: tone.panel, maxHeight: 208, paddingHorizontal: 8, paddingBottom: 6 },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 40,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: tone.stage,
    color: tone.text,
    fontSize: 16,
  },
  keys: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
});
