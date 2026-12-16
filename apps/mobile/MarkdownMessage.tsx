import { MermaidDiagram } from "./MermaidDiagram";
import { isMermaid } from "@lumo/protocol/mermaid";
import { ArtifactTextLink } from "./ArtifactViewer";
import { visibleAssistantText } from "@lumo/protocol/message-text";
import React, { useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { lexer, type Token } from "marked";
import { palette as c } from "@lumo/design-tokens";

// Parse Markdown into native text and views. HTML is always plain text, never executed.
function inline(tokens: Token[] = []): React.ReactNode {
  return tokens.map((t, i) => {
    const token = t as any;
    if (t.type === "strong" || t.type === "em" || t.type === "del")
      return (
        <Text
          key={i}
          style={t.type === "strong" ? styles.strong : t.type === "em" ? styles.em : styles.del}
        >
          {inline(token.tokens)}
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
    return token.tokens ? inline(token.tokens) : token.text || token.raw || "";
  });
}
function blocks(tokens: Token[], depth = 0): React.ReactNode {
  if (depth > 12) return null;
  return tokens.map((t, i) => {
    const token = t as any;
    if (t.type === "space" || t.type === "def") return null;
    if (t.type === "list")
      return (
        <View key={i} style={styles.list}>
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
              <View style={styles.listBody}>{blocks(item.tokens, depth + 1)}</View>
            </View>
          ))}
        </View>
      );
    if (t.type === "code" && isMermaid(token.text, token.lang || ""))
      return <MermaidDiagram key={i} source={token.text} />;
    if (t.type === "code")
      return (
        <ScrollView key={i} horizontal style={styles.code}>
          <Text selectable style={styles.codeText}>
            {token.text}
          </Text>
        </ScrollView>
      );
    if (t.type === "blockquote")
      return (
        <View key={i} style={styles.quote}>
          {blocks(token.tokens, depth + 1)}
        </View>
      );
    if (t.type === "hr") return <View key={i} style={styles.hr} />;
    if (t.type === "table")
      return (
        <ScrollView key={i} horizontal>
          <View>
            {[token.header, ...token.rows].map((row: any[], r: number) => (
              <View key={r} style={styles.tableRow}>
                {row.map((cell, k) => (
                  <Text key={k} selectable style={[styles.cell, r === 0 && styles.strong]}>
                    {inline(cell.tokens)}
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
        {token.tokens ? inline(token.tokens) : token.text || token.raw}
      </Text>
    );
  });
}
export function MarkdownMessage({
  text,
  assistant = false,
}: {
  text: string;
  assistant?: boolean;
}) {
  const tokens = useMemo(
    () => lexer(assistant ? visibleAssistantText(text) : text),
    [text, assistant],
  );
  return <View style={styles.root}>{blocks(tokens)}</View>;
}
const styles = StyleSheet.create({
  root: { gap: 10, flexShrink: 1 },
  paragraph: { fontSize: 16, lineHeight: 25, color: c.text },
  strong: { fontWeight: "600" },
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
