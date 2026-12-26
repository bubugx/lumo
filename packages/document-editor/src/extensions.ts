import { t as translate } from "./locale.ts";
import { Node, mergeAttributes, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyleKit } from "@tiptap/extension-text-style";
import Highlight from "@tiptap/extension-highlight";
import Superscript from "@tiptap/extension-superscript";
import Subscript from "@tiptap/extension-subscript";
import { safeUrl } from "./model.ts";
const invoke = (method: string, args?: Record<string, unknown>) => window.lumo.invoke(method, args);
export const RoleMention = Node.create({
  name: "roleMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ id: { default: "" }, label: { default: "" } }),
  parseHTML: () => [
    {
      tag: "span[data-role-id]",
      getAttrs: (el) => ({
        id: el.dataset.roleId,
        label: el.textContent.replace(/^@/, ""),
      }),
    },
  ],
  renderHTML: ({ node }) => [
    "span",
    { "data-role-id": node.attrs.id, class: "lde-role" },
    "@" + node.attrs.label,
  ],
  renderText: ({ node }) => "@" + node.attrs.label,
  renderMarkdown: (node) => `@[${node.attrs.label}](role:${node.attrs.id})`,
});
export const Media = Node.create({
  name: "media",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    assetId: { default: null },
    src: { default: null },
    mime: { default: "image/png" },
    name: { default: "" },
    width: { default: "100%" },
    caption: { default: "" },
  }),
  parseHTML: () => [{ tag: "figure[data-lumo-media]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "figure",
    mergeAttributes(HTMLAttributes, {
      "data-lumo-media": "",
      class: "lde-media",
    }),
    ["span", {}, HTMLAttributes.name || translate("媒体", "Media")],
  ],
  renderMarkdown: (node) =>
    `[${node.attrs.caption || node.attrs.name || translate("媒体", "Media")}](lumo-asset:${node.attrs.assetId || ""})`,
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("figure");
      dom.className = "lde-media";
      dom.contentEditable = "false";
      let disposed = false,
        objectUrl;
      const media = document.createElement(node.attrs.mime.startsWith("video/") ? "video" : "img");
      if (media instanceof HTMLVideoElement) {
        media.controls = true;
        media.preload = "metadata";
      } else {
        media.loading = "lazy";
      }
      media.style.width = node.attrs.width;
      dom.append(media);
      const caption = document.createElement("figcaption");
      const originalCaption = () => node.attrs.caption || node.attrs.name;
      let captionCopy = originalCaption;
      let importButton: HTMLButtonElement | undefined;
      function localize() {
        media.setAttribute(
          "aria-label",
          node.attrs.name || translate("文档媒体", "Document media"),
        );
        if (media instanceof HTMLImageElement)
          media.alt = node.attrs.name || translate("图片", "Image");
        caption.textContent = captionCopy();
        if (importButton)
          importButton.textContent = translate("导入并显示网络媒体", "Import and display media");
      }
      function setCaption(copy: () => string) {
        captionCopy = copy;
        caption.textContent = copy();
      }
      dom.append(caption);
      media.onerror = () => {
        if (!disposed)
          setCaption(() =>
            translate(
              "媒体无法解码，请检查文件格式或换用兼容的图片/视频。",
              "Could not decode this media. Check the file type or use a compatible image or video.",
            ),
          );
      };
      if (node.attrs.assetId) {
        setCaption(() => translate("加载媒体…", "Loading media…"));
        invoke("editor.asset", { action: "read", id: node.attrs.assetId })
          .then((value) => {
            if (disposed) return;
            const bytes = Uint8Array.from(atob(value.data), (c) => c.charCodeAt(0));
            objectUrl = URL.createObjectURL(new Blob([bytes], { type: value.mime }));
            media.src = objectUrl;
            setCaption(originalCaption);
          })
          .catch((e) => {
            if (!disposed)
              setCaption(() => translate("媒体不可用：", "Media unavailable: ") + e.message);
          });
      } else if (safeUrl(node.attrs.src, true)) {
        media.hidden = true;
        const button = document.createElement("button");
        button.type = "button";
        importButton = button;
        button.onclick = async () => {
          button.disabled = true;
          try {
            const value = await invoke("editor.asset", {
              action: "import",
              url: node.attrs.src,
              name: node.attrs.name,
            });
            if (disposed) return;
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(getPos(), undefined, {
                ...node.attrs,
                assetId: value.id,
                mime: value.mime,
                src: null,
              }),
            );
          } catch (e) {
            if (!disposed) setCaption(() => e.message);
            button.disabled = false;
          }
        };
        dom.prepend(button);
      } else setCaption(() => translate("媒体地址不可用", "Media address unavailable"));
      localize();
      window.addEventListener("lumo:language-change", localize);
      return {
        dom,
        destroy() {
          disposed = true;
          window.removeEventListener("lumo:language-change", localize);
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        },
      };
    };
  },
});
export const Image = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    src: { default: "" },
    alt: { default: "" },
    title: { default: null },
  }),
  parseHTML: () => [
    {
      tag: "img[src]",
      getAttrs: (el: HTMLImageElement) =>
        safeUrl(el.getAttribute("src"), true) ? { src: el.src, alt: el.alt } : false,
    },
  ],
  parseMarkdown: (token, helpers) =>
    helpers.createNode("image", {
      src: token.href,
      title: token.title,
      alt: token.text,
    }),
  renderMarkdown: (node) => `![${node.attrs.alt || ""}](${safeUrl(node.attrs.src, true) || ""})`,
  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement("figure"),
        button = document.createElement("button"),
        label = document.createElement("figcaption");
      dom.className = "lde-media";
      dom.contentEditable = "false";
      button.type = "button";
      let failure = "";
      function localize() {
        button.textContent = translate("导入并显示图片", "Import and display image");
        label.textContent = failure || node.attrs.alt || translate("网络图片", "Online image");
      }
      localize();
      window.addEventListener("lumo:language-change", localize);
      let disposed = false;
      button.onclick = async () => {
        button.disabled = true;
        try {
          const value = await invoke("editor.asset", {
            action: "import",
            url: node.attrs.src,
            name: node.attrs.alt,
          });
          if (!disposed)
            editor.view.dispatch(
              editor.state.tr.replaceWith(
                getPos(),
                getPos() + node.nodeSize,
                editor.schema.nodes.media.create({
                  assetId: value.id,
                  mime: value.mime,
                  name: value.name,
                }),
              ),
            );
        } catch (e) {
          if (!disposed) {
            failure = e.message;
            localize();
          }
          button.disabled = false;
        }
      };
      dom.append(button, label);
      return {
        dom,
        destroy() {
          disposed = true;
          window.removeEventListener("lumo:language-change", localize);
        },
      };
    };
  },
  renderHTML: ({ HTMLAttributes }) => [
    "img",
    {
      ...HTMLAttributes,
      src: safeUrl(HTMLAttributes.src, true) || "",
      loading: "lazy",
    },
  ],
});
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ tone: { default: "info" } }),
  parseHTML: () => [{ tag: "aside[data-callout]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "aside",
    mergeAttributes(HTMLAttributes, {
      "data-callout": "",
      class: "lde-callout",
    }),
    0,
  ],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content || [], "\n\n"),
});
export const Columns = Node.create({
  name: "columns",
  group: "block",
  content: "column{2,3}",
  defining: true,
  parseHTML: () => [{ tag: "div[data-columns]" }],
  renderHTML: () => ["div", { "data-columns": "", class: "lde-columns" }, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content || [], "\n\n"),
});
export const Column = Node.create({
  name: "column",
  content: "block+",
  isolating: true,
  parseHTML: () => [{ tag: "div[data-column]" }],
  renderHTML: () => ["div", { "data-column": "" }, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content || [], "\n\n"),
});
export const Toggle = Node.create({
  name: "toggleBlock",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ summary: { default: translate("展开内容", "Expand content") } }),
  parseHTML: () => [{ tag: "section[data-toggle]" }],
  renderHTML: ({ node }) => [
    "section",
    { "data-toggle": "", class: "lde-toggle" },
    ["strong", {}, node.attrs.summary],
    ["div", {}, 0],
  ],
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("details");
      dom.className = "lde-toggle";
      dom.open = true;
      const summary = document.createElement("summary");
      summary.textContent = node.attrs.summary;
      summary.contentEditable = "false";
      const contentDOM = document.createElement("div");
      dom.append(summary, contentDOM);
      return {
        dom,
        contentDOM,
        stopEvent: (event) => event.target === summary,
        ignoreMutation: (mutation) => mutation.type === "attributes" && mutation.target === dom,
      };
    };
  },
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content || [], "\n\n"),
});
export function documentExtensions({
  placeholder = () =>
    translate(
      "输入内容，/ 插入模块，@ 关注角色…",
      "Start typing. Use / to insert a block and @ to mention a role.",
    ),
  extensions = [],
}: { placeholder?: string | (() => string); extensions?: Extensions } = {}) {
  return [
    StarterKit.configure({
      link: {
        openOnClick: false,
        HTMLAttributes: { rel: "noopener noreferrer" },
        isAllowedUri: (url) => !!safeUrl(url),
      },
    }),
    Placeholder.configure({ placeholder }),
    Markdown,
    TableKit.configure({ table: { resizable: false } }),
    TaskList,
    TaskItem.configure({ nested: true, HTMLAttributes: { "data-type": "taskItem" } }),
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    TextStyleKit,
    Highlight.configure({ multicolor: true }),
    Superscript,
    Subscript,
    RoleMention,
    Media,
    Image,
    Callout,
    Columns,
    Column,
    Toggle,
    ...extensions,
  ];
}
