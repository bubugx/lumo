import { MermaidDiagram } from "./MermaidDiagram";
import { isMermaid } from "@lumo/protocol/mermaid";
import { ArtifactTextLink } from "./ArtifactViewer";
import { splitMessageMentions, visibleAssistantText } from "@lumo/protocol/message-text";
import React, { useMemo } from "react";
import { Platform, ScrollView, StyleSheet, Text, View, type TextStyle } from "react-native";
import { lexer, type Token } from "marked";
import { palette as c } from "@lumo/design-tokens";

const mentionFlow =
  Platform.OS === "web"
    ? ({
        display: "inline-block",
        maxWidth: "100%",
        overflowWrap: "anywhere",
        verticalAlign: "baseline",
      } as unknown as TextStyle)
    : undefined;

// Parse Markdown into native text and views. HTML is always plain text, never executed.
function inline(tokens: Token[] = [], mentionNames?: readonly string[]): React.ReactNode {
  return tokens.map((t, i) => {
    const token = t as any;
    if (t.type === "strong" || t.type === "em" || t.type === "del")
      return (
        <Text
          key={i}
          style={t.type === "strong" ? styles.strong : t.type === "em" ? styles.em : styles.del}
        >
          {inline(token.tokens, mentionNames)}
        </Text>
      );
    if (t.type === "codespan")
      return (
        <Text key={i} style={styles.inlineCode}>
          {token.text}
        </Text>
      );
    if (t.type === "br") return "\n";
    if (t.type === "image") return token.text || "图片";
    if (t.type === "link")
      return (
        <ArtifactTextLink key={i} href={token.href}>
          {inline(token.tokens)}
        </ArtifactTextLink>
      );
    if (token.tokens) return inline(token.tokens, mentionNames);
    const text = token.text || token.raw || "";
    return mentionNames === undefined
      ? text
      : splitMessageMentions(text, mentionNames).map((part, index) =>
          part.mention ? (
            <Text
              key={`${i}:${index}`}
              accessibilityLabel={`内容引用：${part.mention}`}
              style={[styles.mention, mentionFlow]}
            >
              {part.text}
            </Text>
          ) : (
            part.text
          ),
        );
  });
}
function blocks(
  tokens: Token[],
  depth = 0,
  mentionNames?: readonly string[],
  readingId?: string,
): React.ReactNode {
  if (depth > 12) return null;
  return tokens.map((t, i) => {
    const token = t as any;
    if (t.type === "space" || t.type === "def") return null;
    const nativeID = readingId ? `conversation-reading-${readingId}-${i}` : undefined;
    if (t.type === "list")
      return (
        <View key={i} nativeID={nativeID} style={styles.list}>
          {token.items.map((item: any, n: number) => (
            <View key={n} style={styles.listRow}>
              <Text style={styles.bullet}>
                {token.ordered
                  ? `${Number(token.start || 1) + n}.`
                  : item.task
                    ? item.checked
                      ? "☑"
                      : "☐"
                    : "•"}
              </Text>
              <View style={styles.listBody}>{blocks(item.tokens, depth + 1, mentionNames)}</View>
            </View>
          ))}
        </View>
      );
    if (t.type === "code" && isMermaid(token.text, token.lang || ""))
      return nativeID ? (
        <View key={i} nativeID={nativeID}>
          <MermaidDiagram source={token.text} />
        </View>
      ) : (
        <MermaidDiagram key={i} source={token.text} />
      );
    if (t.type === "code")
      return (
        <ScrollView key={i} nativeID={nativeID} horizontal style={styles.code}>
          <Text selectable style={styles.codeText}>
            {token.text}
          </Text>
        </ScrollView>
      );
    if (t.type === "blockquote")
      return (
        <View key={i} nativeID={nativeID} style={styles.quote}>
          {blocks(token.tokens, depth + 1, mentionNames)}
        </View>
      );
    if (t.type === "hr") return <View key={i} nativeID={nativeID} style={styles.hr} />;
    if (t.type === "table")
      return (
        <ScrollView key={i} nativeID={nativeID} horizontal>
          <View>
            {[token.header, ...token.rows].map((row: any[], r: number) => (
              <View key={r} style={styles.tableRow}>
                {row.map((cell, k) => (
                  <Text key={k} selectable style={[styles.cell, r === 0 && styles.strong]}>
                    {inline(cell.tokens, mentionNames)}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      );
    return (
      <Text
        key={i}
        nativeID={nativeID}
        selectable
        style={[
          styles.paragraph,
          t.type === "heading" && {
            fontSize: token.depth === 1 ? 22 : 18,
            fontWeight: "600",
            lineHeight: 30,
          },
        ]}
      >
        {token.tokens ? inline(token.tokens, mentionNames) : token.text || token.raw}
      </Text>
    );
  });
}
export function MarkdownMessage({
  text,
  assistant = false,
  mentionNames,
  readingId,
}: {
  text: string;
  assistant?: boolean;
  mentionNames?: readonly string[];
  readingId?: string;
}) {
  const tokens = useMemo(
    () => lexer(assistant ? visibleAssistantText(text) : text),
    [text, assistant],
  );
  return (
    <View style={styles.root}>
      {blocks(tokens, 0, mentionNames, Platform.OS === "web" ? readingId : undefined)}
    </View>
  );
}
const styles = StyleSheet.create({
  root: { gap: 10, flexShrink: 1 },
  paragraph: { fontSize: 16, lineHeight: 25, color: c.text },
  strong: { fontWeight: "600" },
  mention: {
    color: c.brand,
    backgroundColor: `${c.brand}0a`,
    borderColor: `${c.brand}2e`,
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "400",
  },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through" },
  inlineCode: {
    fontFamily: "monospace",
    fontSize: 13,
    backgroundColor: c.rail,
    color: c.text,
  },
  link: { color: c.brand },
  list: { gap: 10 },
  listRow: { flexDirection: "row", gap: 8 },
  bullet: { fontSize: 16, lineHeight: 25, color: c.secondary, minWidth: 18 },
  listBody: { flex: 1, gap: 8 },
  code: { backgroundColor: c.rail, borderRadius: 10, padding: 14 },
  codeText: {
    fontFamily: "monospace",
    fontSize: 13,
    lineHeight: 22,
    color: c.text,
  },
  quote: {
    borderLeftWidth: 3,
    borderLeftColor: c.border,
    paddingLeft: 14,
    gap: 8,
  },
  hr: { height: 1, backgroundColor: c.border, marginVertical: 6 },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderColor: c.border,
  },
  cell: {
    width: 150,
    padding: 10,
    fontSize: 13,
    lineHeight: 22,
    color: c.text,
  },
});
