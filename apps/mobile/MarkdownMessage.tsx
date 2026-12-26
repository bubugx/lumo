import { localize } from "./mobile-copy";
import { MermaidDiagram } from "./MermaidDiagram";
import { isMermaid } from "@lumo/protocol/mermaid";
import { ArtifactTextLink } from "./ArtifactViewer";
import { splitMessageMentions, visibleAssistantText } from "@lumo/protocol/message-text";
import { parseLumoLink, type LumoLinkTarget } from "@lumo/protocol/lumo-links";
import React, { createContext, useContext, useMemo } from "react";
import { Platform, ScrollView, StyleSheet, Text, View, type TextStyle } from "react-native";
import { lexer, Parser, walkTokens, type Token } from "marked";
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

export function markdownExcerpt(text: string) {
  const parser = new Parser();
  const parts: string[] = [];
  walkTokens(lexer(text), (token) => {
    if (
      (token.type === "paragraph" || token.type === "heading" || token.type === "text") &&
      token.tokens?.length
    )
      parts.push(parser.parseInline(token.tokens, parser.textRenderer));
    else if (token.type === "code") parts.push(token.text);
  });
  return (parts.join(" ") || text).replace(/\s+/g, " ").trim();
}

export type LumoLinkActions = {
  canOpen: (target: LumoLinkTarget) => boolean;
  open: (target: LumoLinkTarget) => void;
};

export const LumoLinkNavigation = createContext<LumoLinkActions | undefined>(undefined);

function MarkdownLink({ href, children }: { href: string; children: React.ReactNode }) {
  const navigation = useContext(LumoLinkNavigation);
  if (!/^lumo:/i.test(href)) return <ArtifactTextLink href={href}>{children}</ArtifactTextLink>;
  const target = parseLumoLink(href);
  return target && navigation?.canOpen(target) ? (
    <Text accessibilityRole="link" style={styles.appLink} onPress={() => navigation.open(target)}>
      {children}
    </Text>
  ) : (
    <Text>{children}</Text>
  );
}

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
    if (t.type === "image") return token.text || localize("图片", "Image");
    if (t.type === "link")
      return (
        <MarkdownLink key={i} href={token.href}>
          {inline(token.tokens)}
        </MarkdownLink>
      );
    if (token.tokens) return inline(token.tokens, mentionNames);
    const text = token.text || token.raw || "";
    return mentionNames === undefined
      ? text
      : splitMessageMentions(text, mentionNames).map((part, index) =>
          part.mention ? (
            <Text
              key={`${i}:${index}`}
              accessibilityLabel={localize("内容引用：{1}", "Content reference: {1}", part.mention)}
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
  compact = false,
): React.ReactNode {
  if (depth > 12) return null;
  return tokens.map((t, i) => {
    const token = t as any;
    if (t.type === "space" || t.type === "def") return null;
    const nativeID = readingId ? `conversation-reading-${readingId}-${i}` : undefined;
    if (t.type === "list")
      return (
        <View key={i} nativeID={nativeID} style={[styles.list, compact && styles.compactList]}>
          {token.items.map((item: any, n: number) => (
            <View key={n} style={styles.listRow}>
              <Text
                style={[styles.bullet, compact && styles.compactBullet]}
                {...(Platform.OS === "web" ? { dataSet: { shareExclude: "" } } : {})}
              >
                {token.ordered
                  ? `${Number(token.start || 1) + n}.`
                  : item.task
                    ? item.checked
                      ? "☑"
                      : "☐"
                    : "•"}
              </Text>
              <View style={[styles.listBody, compact && styles.compactList]}>
                {blocks(item.tokens, depth + 1, mentionNames, undefined, compact)}
              </View>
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
        <View key={i} nativeID={nativeID} style={[styles.quote, compact && styles.compactQuote]}>
          {blocks(token.tokens, depth + 1, mentionNames, undefined, compact)}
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
          compact && styles.compactText,
          t.type === "heading" && {
            fontSize: compact ? 15 : token.depth === 1 ? 22 : 18,
            fontWeight: "600",
            lineHeight: compact ? 21 : 30,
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
  compact = false,
}: {
  text: string;
  assistant?: boolean;
  mentionNames?: readonly string[];
  readingId?: string;
  compact?: boolean;
}) {
  const tokens = useMemo(
    () => lexer(assistant ? visibleAssistantText(text) : text),
    [text, assistant],
  );
  return (
    <View
      {...(Platform.OS === "web" ? { dataSet: { messageBody: "" } } : {})}
      style={[styles.root, compact && styles.compact]}
    >
      {blocks(tokens, 0, mentionNames, Platform.OS === "web" ? readingId : undefined, compact)}
    </View>
  );
}
const styles = StyleSheet.create({
  root: { gap: 10, flexShrink: 1 },
  paragraph: { fontSize: 16, lineHeight: 25, color: c.text },
  compact: { gap: 6 },
  compactText: { fontSize: 15, lineHeight: 23, includeFontPadding: false },
  compactList: { gap: 3 },
  compactBullet: { fontSize: 15, lineHeight: 23, minWidth: 12 },
  compactQuote: { paddingLeft: 8, gap: 4 },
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
  appLink: { color: c.brand, textDecorationLine: "underline" },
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
