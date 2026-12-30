import React, { useLayoutEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { mentionMatches, type MentionCandidate } from "@lumo/ui/mention-suggestions";
import { composerToken } from "./composer-catalog";
import { Pressable } from "./MobileControls";
import { ComposerAttachment, ComposerDock, ComposerInput, ComposerSend } from "./MobileComposer";
import Ionicons from "./MobileIcon";
import { localize } from "./mobile-copy";
import { useMobileTheme } from "./mobile-theme";
import { useMobileStyles } from "./mobile-styles";
import { editTeamText, replaceTeamText, type MobileTeamDraft } from "./team-chat";

type Point = { x: number; y: number };
type Selection = { start: number; end: number };

function webAnchor(input: HTMLTextAreaElement, start: number): Point {
  const style = getComputedStyle(input);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed",
    top: "0",
    left: "0",
    visibility: "hidden",
    width: input.clientWidth + "px",
    boxSizing: "border-box",
    font: style.font,
    letterSpacing: style.letterSpacing,
    padding: style.padding,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    tabSize: style.tabSize,
  });
  const span = document.createElement("span");
  span.textContent = input.value[start];
  mirror.append(input.value.slice(0, start), span, input.value.slice(start + 1) + "\u200b");
  document.body.append(mirror);
  const { right, top } = span.getBoundingClientRect();
  mirror.remove();
  return { x: right, y: top - input.scrollTop };
}

export function TeamChatComposer({
  draft,
  update,
  reply,
  choices,
  disabled,
  busy,
  aboveRoom,
  onFiles,
  onSend,
}: {
  draft: MobileTeamDraft;
  update: (draft: MobileTeamDraft) => void;
  reply?: string;
  choices: MentionCandidate[];
  disabled: boolean;
  busy: boolean;
  aboveRoom: number;
  onFiles: () => void;
  onSend: () => void;
}) {
  const { colors } = useMobileTheme();
  const styles = useMobileStyles();
  const { padding, fontSize, lineHeight, minHeight, maxHeight } = styles.composerInput;
  const editor = useRef<TextInput>(null);
  const previousReply = useRef(draft.replyTo);
  const selection = useRef<Selection>({ start: draft.text.length, end: draft.text.length });
  const [caret, setCaret] = useState(selection.current.end);
  const [pendingSelection, setPendingSelection] = useState<Selection>();
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<number>();
  const [inputSize, setInputSize] = useState({ width: 0, height: 0 });
  const [line, setLine] = useState({ x: 0, y: 0, width: 0 });
  const [dockY, setDockY] = useState<number>();
  const [anchor, setAnchor] = useState<Point>();
  const [scrollTop, setScrollTop] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);
  const token = focused && !disabled ? composerToken(draft.text, caret) : null;
  const typedReference =
    token?.trigger === "@" && !draft.references.some((ref) => ref.start === token.start)
      ? token
      : undefined;
  const active = typedReference?.start === dismissed ? undefined : typedReference;
  const start = active?.start;
  const matches = active ? choices.filter((item) => mentionMatches(item, active.query)) : [];
  const [limit, setLimit] = useState(16);

  useLayoutEffect(() => {
    if (draft.replyTo && draft.replyTo !== previousReply.current) editor.current?.focus();
    previousReply.current = draft.replyTo;
  }, [draft.replyTo]);
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const input = editor.current as unknown as HTMLTextAreaElement | null;
    if (!input) return;
    const previous = input.style.height;
    input.style.height = "0px";
    const height = input.scrollHeight;
    input.style.height = previous;
    setContentHeight(height);
  }, [draft.text, inputSize.width]);
  useLayoutEffect(() => {
    if (start === undefined || Platform.OS !== "web") return;
    const input = editor.current as unknown as HTMLTextAreaElement | null;
    if (!input) return;
    const measure = () => setAnchor(webAnchor(input, start));
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setDismissed(start);
    };
    measure();
    input.addEventListener("scroll", measure);
    document.addEventListener("keydown", close, true);
    return () => {
      input.removeEventListener("scroll", measure);
      document.removeEventListener("keydown", close, true);
    };
  }, [start, inputSize, draft.text]);
  useLayoutEffect(() => {
    setLimit(16);
  }, [start, active?.query]);
  useLayoutEffect(() => {
    if (pendingSelection) setPendingSelection(undefined);
  }, [pendingSelection]);

  function placeCaret(next: number) {
    selection.current = { start: next, end: next };
    setCaret(next);
    editor.current?.focus();
    setPendingSelection(selection.current);
    if (Platform.OS === "web")
      (editor.current as unknown as HTMLTextAreaElement | null)?.setSelectionRange(next, next);
  }
  function insertTrigger() {
    if (typedReference) {
      setDismissed(active?.start);
      return;
    }
    const { start, end } = selection.current;
    const insertion = start && !/\s/u.test(draft.text[start - 1]) ? " @" : "@";
    setDismissed(undefined);
    setFocused(true);
    update(replaceTeamText(draft, start, end, insertion));
    placeCaret(start + insertion.length);
  }
  function selectReference(item: MentionCandidate) {
    if (!active) return;
    const label = item.name.replace(/[\r\n]/g, " ");
    const display = "@" + label;
    const next = replaceTeamText(draft, active.start, active.end, display + " ");
    next.references.push({
      id: item.id,
      name: label,
      start: active.start,
      end: active.start + display.length,
    });
    update(next);
    placeCaret(active.start + display.length + 1);
  }

  const anchorY = (anchor?.y ?? -1) - (Platform.OS === "web" ? 0 : scrollTop);
  const menuWidth = Math.min(340, line.width);
  const menuLeft = Math.max(0, Math.min(anchor?.x ?? 0, line.width - menuWidth));
  const menuHeight = Math.max(0, Math.min(280, aboveRoom + line.y + anchorY - 10));
  const native = Platform.OS !== "web";
  const show = !!active && anchorY >= 0 && anchorY < inputSize.height && menuHeight >= 44;
  const keepFocus: React.ComponentProps<typeof Pressable>["onPointerDown"] =
    Platform.OS === "web" ? (event) => event.preventDefault() : undefined;
  const menu = show && (
    <View
      testID="mobile-team-chat-suggestions"
      accessibilityLabel={localize("群聊引用建议", "Team chat references")}
      style={[
        s.menu,
        {
          bottom: native ? 0 : inputSize.height - anchorY + 6,
          left: native ? 0 : menuLeft,
          width: menuWidth,
          maxHeight: menuHeight,
          backgroundColor: colors.surface,
          borderColor: colors.border,
        },
      ]}
    >
      <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled>
        <View style={[s.menuHeader, { borderColor: colors.border }]}>
          <Text style={styles.smallMuted}>{localize("引用内容", "Reference content")}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={localize("关闭输入建议", "Close input suggestions")}
            onPointerDown={keepFocus}
            onPress={() => setDismissed(start)}
            style={styles.iconButton}
          >
            <Ionicons name="close" size={17} color={colors.secondary} />
          </Pressable>
        </View>
        {matches.slice(0, limit).map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            onPointerDown={keepFocus}
            onPress={() => selectReference(item)}
            style={[s.option, { borderColor: colors.border }]}
          >
            <Text numberOfLines={1} style={{ color: colors.text, flex: 1 }}>
              {item.name}
            </Text>
            {!!item.description && (
              <Text numberOfLines={1} style={{ color: colors.muted, maxWidth: "38%" }}>
                {item.description}
              </Text>
            )}
          </Pressable>
        ))}
        {!matches.length && (
          <Text style={{ color: colors.muted, padding: 12 }}>
            {localize("没有匹配的引用", "No matching references")}
          </Text>
        )}
        {matches.length > limit && (
          <Pressable
            accessibilityRole="button"
            onPress={() => setLimit(limit + 16)}
            onPointerDown={keepFocus}
            style={s.option}
          >
            <Text style={{ color: colors.accent }}>{localize("显示更多", "Show more")}</Text>
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
  return (
    <>
      <ComposerDock
        testID="mobile-team-chat-composer"
        onLayout={native ? ({ nativeEvent }) => setDockY(nativeEvent.layout.y) : undefined}
      >
        <View style={styles.chatComposer}>
          <View style={styles.composerContext}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("添加群附件", "Attach team file")}
              disabled={disabled}
              onPointerDown={keepFocus}
              onPress={onFiles}
              style={[styles.iconButton, styles.composerShortcut]}
            >
              <Ionicons name="attach-outline" size={19} color={colors.accent} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("提及或引用", "Mention or reference")}
              disabled={disabled}
              onPointerDown={keepFocus}
              onPress={insertTrigger}
              style={[styles.iconButton, styles.composerShortcut]}
            >
              <Ionicons name="at-outline" size={17} color={colors.secondary} />
            </Pressable>
          </View>
          {!!draft.files.length && (
            <ScrollView
              horizontal
              style={{ flexGrow: 0 }}
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.composerFiles}
            >
              {draft.files.map((file, index) => (
                <ComposerAttachment
                  key={index}
                  name={file.name}
                  disabled={busy}
                  onRemove={() =>
                    update({ ...draft, files: draft.files.filter((_, i) => i !== index) })
                  }
                />
              ))}
            </ScrollView>
          )}
          {draft.replyTo && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={localize("取消回复", "Remove reply")}
              disabled={busy}
              onPointerDown={keepFocus}
              onPress={() => update({ ...draft, replyTo: undefined })}
              style={styles.lumoReplyReference}
            >
              <Ionicons name="arrow-undo-outline" size={15} color={colors.secondary} />
              <Text numberOfLines={1} style={[styles.smallMuted, { flex: 1 }]}>
                {reply || localize("回复群消息", "Reply to message")}
              </Text>
              <Ionicons name="close" size={15} color={colors.muted} />
            </Pressable>
          )}
          <View
            style={styles.composerLine}
            onLayout={({
              nativeEvent: {
                layout: { x, y, width },
              },
            }) => setLine({ x, y, width })}
          >
            <View style={s.field}>
              <ComposerInput
                ref={editor}
                testID="mobile-team-chat-input"
                accessibilityLabel={localize("群聊消息", "Team message")}
                placeholder={localize("发送群消息", "Send a team message")}
                editable={!disabled}
                textBreakStrategy="simple"
                value={draft.text}
                maxLength={4000}
                selection={pendingSelection}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onSelectionChange={({ nativeEvent }) => {
                  selection.current = nativeEvent.selection;
                  setCaret(nativeEvent.selection.end);
                }}
                onChangeText={(text) => {
                  if (text === draft.text) return;
                  const before = selection.current;
                  setDismissed(undefined);
                  const textarea =
                    Platform.OS === "web"
                      ? (editor.current as unknown as HTMLTextAreaElement | null)
                      : null;
                  if (textarea) {
                    selection.current = {
                      start: textarea.selectionStart,
                      end: textarea.selectionEnd,
                    };
                    setCaret(textarea.selectionEnd);
                  } else {
                    setCaret(
                      Math.max(
                        0,
                        Math.min(text.length, before.end + text.length - draft.text.length),
                      ),
                    );
                  }
                  update(editTeamText(draft, text, before));
                }}
                onKeyPress={({ nativeEvent }) => {
                  if (nativeEvent.key === "Escape") setDismissed(start);
                }}
                onLayout={({
                  nativeEvent: {
                    layout: { width, height },
                  },
                }) => setInputSize({ width, height })}
                onScroll={({ nativeEvent }) => {
                  if (Platform.OS !== "web") setScrollTop(nativeEvent.contentOffset.y);
                }}
                onContentSizeChange={({ nativeEvent }) => {
                  if (Platform.OS !== "web") setContentHeight(nativeEvent.contentSize.height);
                }}
                style={{
                  flex: 0,
                  width: "100%",
                  textAlignVertical: "top",
                  includeFontPadding: false,
                  height: Math.max(minHeight, Math.min(maxHeight, contentHeight)),
                }}
              />
              {Platform.OS !== "web" && start !== undefined && inputSize.width > 2 * padding && (
                <Text
                  key={draft.text.slice(0, start + 1)}
                  accessible={false}
                  importantForAccessibility="no"
                  pointerEvents="none"
                  textBreakStrategy="simple"
                  onTextLayout={({ nativeEvent: { lines } }) => {
                    const line = lines.at(-1);
                    if (line)
                      setAnchor({
                        x: padding + line.x + line.width,
                        y: padding + line.y,
                      });
                  }}
                  style={[
                    { fontSize, lineHeight, includeFontPadding: false },
                    {
                      position: "absolute",
                      top: padding,
                      left: padding,
                      width: inputSize.width - 2 * padding,
                      opacity: 0,
                    },
                  ]}
                >
                  {draft.text.slice(0, start + 1)}
                </Text>
              )}
              {!native && menu}
            </View>
            <ComposerSend
              label={localize("发送群消息", "Send team message")}
              disabled={disabled || (!draft.text.trim() && !draft.files.length)}
              pending={busy}
              onPointerDown={keepFocus}
              onPress={onSend}
            />
          </View>
        </View>
      </ComposerDock>
      {native && menu && dockY !== undefined && (
        <View
          pointerEvents="box-none"
          style={[
            s.nativeMenu,
            {
              // Keep the popup within a touchable parent while anchoring it to the input line.
              top: dockY + line.y + anchorY - 6 - menuHeight,
              left: line.x + menuLeft,
              height: menuHeight,
              width: menuWidth,
            },
          ]}
        >
          {menu}
        </View>
      )}
    </>
  );
}

const s = StyleSheet.create({
  field: { flex: 1, minWidth: 0, zIndex: 2 },
  nativeMenu: { position: "absolute", zIndex: 3 },
  menu: {
    position: "absolute",
    zIndex: 3,
    borderWidth: 1,
    borderRadius: 13,
    overflow: "hidden",
    elevation: 8,
    boxShadow: "0 6px 22px #0003",
  },
  menuHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  option: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
