import { message, confirmAction, mountControls, createId, emptyMarkup } from "@lumo/ui/dom";
import { uiText as t } from "@lumo/ui/locale";
import { icon } from "./icons.ts";
import { createMarkdownEditor } from "./editor.ts";
(() => {
  mountControls();
  const $ = (selector) => document.querySelector(selector);
  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  const encodedCopy = (chinese: string, english: string) => esc(JSON.stringify([chinese, english]));
  const copy = (chinese: string, english: string) =>
    `<span data-copy-text="${encodedCopy(chinese, english)}">${esc(t(chinese, english))}</span>`;
  const copyAttribute = (name: "aria-label" | "placeholder", chinese: string, english: string) =>
    `${name}="${esc(t(chinese, english))}" data-copy-${name}="${encodedCopy(chinese, english)}"`;
  const count = (n: number, chinese: string, singular: string, plural: string) =>
    copy(`${n} ${chinese}`, `${n} ${n === 1 ? singular : plural}`);
  const emptyMessages = {
    library: {
      icon: "book" as const,
      title: ["知识空间，等你来点亮", "Start your knowledge space"] as const,
      description: [
        "添加第一份文档，从这里开始积累。",
        "Import your first document to get started.",
      ] as const,
      action: { id: "empty-import", label: ["导入知识", "Import knowledge"] as const },
    },
    notes: {
      icon: "note" as const,
      title: ["暂无笔记", "No notes yet"] as const,
      description: [
        "记录想法，或从检索结果收集资料。",
        "Capture an idea or collect material from search results.",
      ] as const,
      action: undefined,
    },
    search: {
      icon: "search" as const,
      title: ["没有找到相关内容", "No matching content"] as const,
      description: [
        "试试其他关键词，或添加更多资料。",
        "Try a different search or import more material.",
      ] as const,
      action: undefined,
    },
  };
  function empty(key: keyof typeof emptyMessages) {
    const { icon, title, description, action } = emptyMessages[key];
    return `<div data-empty-copy="${key}">${emptyMarkup({
      icon,
      title: t(title[0], title[1]),
      description: t(description[0], description[1]),
      action: action && { id: action.id, label: t(action.label[0], action.label[1]) },
    })}</div>`;
  }
  const invoke = (method: string, args: Record<string, unknown> = {}) =>
    window.lumo.invoke(method, args);
  let resources: any[] = [],
    notes: any[] = [],
    selected = "",
    page = "home",
    source = "files",
    paths: any[] = [],
    editing = null,
    dirty = false,
    searchResults: any[] = [],
    editor,
    draftTimer,
    draftQueue = Promise.resolve(),
    resourceSnapshot = null;
  const info = (r) => {
    try {
      return JSON.parse(r.content);
    } catch {
      return { documents: 1, chunks: 0, sources: [] };
    }
  };
  function toast(text: string, type: Parameters<typeof message>[1] = "success") {
    message(text, type);
  }
  async function leave() {
    return (
      !dirty ||
      (await confirmAction(
        t(
          "笔记尚未保存，要放弃更改并离开吗？",
          "This note has unsaved changes. Discard them and leave?",
        ),
        {
          title: t("离开笔记", "Leave note"),
          confirmText: t("放弃更改", "Discard changes"),
        },
      ))
    );
  }
  function nav() {
    document
      .querySelectorAll<HTMLElement>("[data-nav]")
      .forEach((b) => b.classList.toggle("active", page === b.dataset.nav && !selected));
    $("#collections").innerHTML = resources
      .map(
        (r) =>
          `<button data-collection="${esc(r.id)}" class="${r.id === selected ? "active" : ""}">${icon("book")}<span>${esc(r.name)}</span><small>${info(r).documents || 0}</small></button>`,
      )
      .join("");
  }
  function searchBox() {
    return `<form class="search" id="search-form">${icon("search", 20)}<input id="query" ${copyAttribute("aria-label", "检索知识", "Search knowledge")} maxlength="500" ${copyAttribute("placeholder", "检索知识", "Search knowledge")} required /><button class="button" type="submit">${copy("检索", "Search")}</button></form><div id="search-output"></div>`;
  }
  function heading(current = resources.find((r) => r.id === selected)) {
    $("#page-title").textContent = current
      ? current.name
      : page === "notes"
        ? t("研究笔记", "Research notes")
        : t("我的知识空间", "My knowledge space");
    $("#page-description").innerHTML = current
      ? `${count(info(current).documents || 0, "份文档", "document", "documents")} · ${count(info(current).chunks || 0, "个片段", "passage", "passages")}`
      : "";
    $("#page-description").hidden = !current;
  }
  function render() {
    editor?.destroy();
    editor = null;
    nav();
    const current = resources.find((r) => r.id === selected);
    heading(current);
    const target: HTMLElement = $("#content");
    target.dataset.view = page === "notes" && !editing ? "notes-list" : "";
    if (page === "notes") {
      if (editing) {
        const previousSave = new Date(editing.updated);
        const saveStatus = dirty
          ? copy("已恢复未保存的草稿", "Unsaved draft restored")
          : editing.updated
            ? copy(
                `上次保存 ${previousSave.toLocaleString("zh-CN")}`,
                `Last saved ${previousSave.toLocaleString("en")}`,
              )
            : copy("尚未保存", "Not saved yet");
        target.innerHTML = `<div class="note-editor"><input id="note-title" ${copyAttribute("aria-label", "笔记标题", "Note title")} maxlength="100" value="${esc(editing.title)}" ${copyAttribute("placeholder", "未命名笔记", "Untitled note")}/><div id="markdown-editor"></div><footer><span id="save-status">${saveStatus}</span><div class="actions"><button class="button secondary" id="back-notes">${copy("返回笔记", "Back to notes")}</button><button class="button secondary" id="delete-note">${copy("删除", "Delete")}</button><button class="button secondary" id="send-note">${copy("交给 Agent", "Send to agent")}</button><button class="button" id="save-note">${copy("保存", "Save")}</button></div></footer></div>`;
        editor = createMarkdownEditor({
          parent: $("#markdown-editor"),
          value: editing.body,
          document: editing.document,
          onChange: (body, document) => {
            editing.body = body;
            editing.document = document;
            markDirty();
          },
          onSave: saveNote,
        });
        $("#note-title").oninput = () => {
          editing.title = $("#note-title").value;
          markDirty();
        };
        $("#save-note").onclick = saveNote;
        $("#back-notes").onclick = async () => {
          if (!(await leave())) return;
          editing = null;
          dirty = false;
          clearDraft();
          render();
        };
        $("#send-note").onclick = async () => {
          try {
            await invoke("composer.write", {
              text: `${t("请基于这份研究笔记继续工作：", "Please continue working from this research note:")}\n\n# ${editing.title}\n\n${editing.body}`,
            });
            toast(t("已添加到对话草稿", "Added to the conversation draft"));
          } catch (e) {
            toast(e.message, "error");
          }
        };
        $("#delete-note").onclick = async () => {
          if (
            !(await confirmAction(
              t("删除后无法恢复这份笔记。", "Deleting this note is permanent."),
              {
                title: t("删除笔记", "Delete note"),
                confirmText: t("删除", "Delete"),
                danger: true,
              },
            ))
          )
            return;
          try {
            const remaining = notes.filter((n) => n.id !== editing.id);
            await invoke("storage.set", { key: "notes", value: remaining });
            notes = remaining;
            editing = null;
            dirty = false;
            clearDraft();
            render();
          } catch (e) {
            toast(e.message, "error");
          }
        };
      } else {
        target.innerHTML = `<div class="section-label">${count(notes.length, "份笔记", "note", "notes")}<button class="button" id="new-note">${icon("plus", 16)} ${copy("新建笔记", "New note")}</button></div><div class="grid">${notes.map((n) => `<article class="card" tabindex="0" role="button" data-note="${esc(n.id)}"><div class="card-icon">${icon("notebook", 25)}</div><h3>${n.title ? esc(n.title) : copy("未命名笔记", "Untitled note")}</h3><p>${esc(n.body.slice(0, 90))}</p><footer>${copy(new Date(n.updated).toLocaleDateString("zh-CN"), new Date(n.updated).toLocaleDateString("en"))}</footer></article>`).join("")}</div>${notes.length ? "" : empty("notes")}`;
        $("#new-note").onclick = () => newNote();
        target.querySelectorAll<HTMLElement>("[data-note]").forEach((el) => {
          const open = () => {
            editing = { ...notes.find((n) => n.id === el.dataset.note) };
            render();
          };
          el.onclick = open;
          el.onkeydown = (e) => {
            if (e.key === "Enter") open();
          };
        });
      }
      return;
    }
    target.innerHTML =
      searchBox() +
      `<div id="library-content">${
        current
          ? `<div class="section-label">${copy("资料来源", "Sources")}<button class="button secondary" id="reindex">${copy("重新解析", "Reindex")}</button></div>${(
              info(current).sources || []
            )
              .flatMap((s) =>
                s.kind === "files" || s.kind === "directory"
                  ? (s.paths || []).map((p) => ({
                      name: esc(p.split("/").pop()),
                      detail: esc(p),
                      kind: s.kind,
                    }))
                  : [
                      {
                        name: s.kind === "website" ? esc(s.url) : copy("文本资料", "Text source"),
                        detail:
                          s.kind === "text"
                            ? esc(s.text?.slice(0, 100))
                            : copy("站点文档", "Website page"),
                        kind: s.kind,
                      },
                    ],
              )
              .map(
                (d) =>
                  `<div class="doc-row"><span class="index">${icon(d.kind === "website" ? "globe" : d.kind === "directory" ? "folder" : "file", 18)}</span><span>${d.name}<small>${d.detail}</small></span></div>`,
              )
              .join("")}`
          : `<div class="section-label">${copy(`共享知识库 · ${resources.length}`, `Shared knowledge bases · ${resources.length}`)}</div><div class="grid">${resources.map((r) => `<article class="card" tabindex="0" role="button" data-card="${esc(r.id)}"><div class="card-icon">${icon("book", 26)}</div><h3>${esc(r.name)}</h3><p>${count(info(r).sources?.length || 1, "组资料来源", "source", "sources")}</p><footer>${count(info(r).documents || 0, "份文档", "document", "documents")} &nbsp;·&nbsp; ${count(info(r).chunks || 0, "个片段", "passage", "passages")}</footer></article>`).join("")}</div>${resources.length ? "" : empty("library")}`
      }</div>`;
    $("#search-form").onsubmit = search;
    $("#empty-import")?.addEventListener("click", showImport);
    target.querySelectorAll<HTMLElement>("[data-card]").forEach((el) => {
      const open = () => {
        selected = el.dataset.card;
        render();
      };
      el.onclick = open;
      el.onkeydown = (e) => {
        if (e.key === "Enter") open();
      };
    });
    if ($("#reindex"))
      $("#reindex").onclick = async () => {
        const b = $("#reindex");
        b.disabled = true;
        b.innerHTML = copy("解析中…", "Indexing…");
        try {
          await invoke("knowledge.save", {
            name: current.name,
            path: current.path,
            sources: info(current).sources,
          });
          await load();
          toast(t("索引已刷新", "Index refreshed"));
        } catch (e) {
          toast(e.message, "error");
        } finally {
          b.disabled = false;
        }
      };
  }
  async function refreshResources() {
    const next = await invoke("knowledge.list");
    const snapshot = JSON.stringify(next);
    if (snapshot === resourceSnapshot) return;
    resources = next;
    resourceSnapshot = snapshot;
    if (selected && !resources.some((r) => r.id === selected)) selected = "";
    if (editor || $("#query")?.value || $("#import-dialog").open) {
      nav();
      return;
    }
    render();
  }
  async function load() {
    try {
      const [library, savedNotes, draft] = await Promise.all([
        invoke("knowledge.list"),
        invoke("storage.get", { key: "notes" }),
        invoke("storage.get", { key: "note-draft" }),
      ]);
      resources = library;
      resourceSnapshot = JSON.stringify(library);
      notes = Array.isArray(savedNotes) ? savedNotes : [];
      if (
        draft &&
        typeof draft.id === "string" &&
        typeof draft.title === "string" &&
        typeof draft.body === "string"
      ) {
        page = "notes";
        selected = "";
        editing = draft;
        dirty = true;
      }
      render();
    } catch (e) {
      resourceSnapshot = null;
      $("#content").innerHTML =
        `<div class="empty">${esc(e.message)}<br>${copy("请在插件设置检查知识库和存储权限。", "Check knowledge and storage permissions in plugin settings.")}</div>`;
    }
  }
  function writeDraft(value) {
    draftQueue = draftQueue
      .catch(() => {})
      .then(() => invoke("storage.set", { key: "note-draft", value }));
    return draftQueue;
  }
  function clearDraft() {
    clearTimeout(draftTimer);
    void writeDraft(null).catch((e) => toast(e.message, "error"));
  }
  function markDirty() {
    dirty = true;
    $("#save-status").innerHTML = copy("有未保存的更改", "Unsaved changes");
    clearTimeout(draftTimer);
    const draft: Record<string, any> = { ...editing };
    draftTimer = setTimeout(() => {
      void writeDraft(draft).catch((e) =>
        toast(t("草稿保存失败：", "Could not save draft: ") + e.message, "error"),
      );
    }, 400);
  }

  async function search(event) {
    event.preventDefault();
    const query = $("#query").value.trim();
    if (!query) return;
    const button = event.currentTarget.querySelector("button");
    button.disabled = true;
    button.innerHTML = copy("查找中…", "Searching…");
    $("#search-output").innerHTML =
      `<div class="empty">${copy("正在查找相关片段…", "Searching for relevant passages…")}</div>`;
    try {
      const response = await invoke("knowledge.search", {
        paths: resources.filter((r) => !selected || r.id === selected).map((r) => r.path),
        query,
      });
      searchResults = response.results;
      $("#library-content").hidden = true;
      $("#search-output").innerHTML =
        `<div class="section-label">${copy(`找到 ${searchResults.length} 个片段`, `Found ${searchResults.length} ${searchResults.length === 1 ? "passage" : "passages"}`)}${response.mode === "hybrid" ? copy("全文 + 语义", "Keyword and semantic search") : copy("全文检索", "Keyword search")}</div>${response.notice ? `<p class="tip">${esc(response.notice)}</p>` : ""}${searchResults.map((hit, i) => `<article class="hit"><div class="hit-head"><span class="index">${i + 1}</span><strong>${esc(hit.title)}</strong><span class="chip">${hit.retrieval.includes("semantic") ? copy("语义", "Semantic") : copy("全文", "Keyword")}</span></div><p>${esc(hit.text)}</p><div class="hit-meta"><span class="source" title="${esc(hit.source)}">${esc(hit.source)}</span><button data-cite="${i}">${copy("收集到笔记", "Save to note")} ${icon("arrow", 14)}</button><button data-compose="${i}">${copy("添加到对话", "Add to chat")}</button></div></article>`).join("")}${searchResults.length ? "" : empty("search")}`;
      document.querySelectorAll<HTMLElement>("[data-cite]").forEach(
        (b) =>
          (b.onclick = () => {
            const h = searchResults[Number(b.dataset.cite)];
            newNote(
              t(`关于 ${query} 的笔记`, `Notes on ${query}`),
              `> ${h.text}\n\n${t("来源：", "Source: ")}${h.title}\n${h.source}\n${t("片段：", "Passage: ")}${h.id}\n\n${t("我的思考：", "My notes:")}\n`,
            );
          }),
      );
      document.querySelectorAll<HTMLElement>("[data-compose]").forEach(
        (b) =>
          (b.onclick = async () => {
            const h = searchResults[Number(b.dataset.compose)];
            try {
              await invoke("composer.write", {
                text: `${t("请结合以下知识片段，回答：", "Use this passage to answer: ")}${query}\n\n${h.text}\n\n${t(`来源：${h.title}（${h.source}）\n片段编号：${h.id}`, `Source: ${h.title} (${h.source})\nPassage ID: ${h.id}`)}`,
              });
              toast(t("引用已添加到对话草稿", "Reference added to the conversation draft"));
            } catch (e) {
              toast(e.message, "error");
            }
          }),
      );
    } catch (e) {
      $("#search-output").innerHTML = "";
      $("#library-content").hidden = false;
      toast(e.message, "error");
    } finally {
      button.disabled = false;
      button.innerHTML = copy("检索", "Search");
    }
  }
  async function newNote(title = "", body = "") {
    if (!(await leave())) return;
    page = "notes";
    selected = "";
    editing = { id: createId(), title, body, updated: 0 };
    dirty = !!body;
    if (body) markDirtyAfterRender();
    else render();
  }
  function markDirtyAfterRender() {
    render();
    markDirty();
  }
  async function saveNote() {
    if (!editing) return;
    const title = editing.title.trim();
    const next: Record<string, any> = {
      ...editing,
      title: title || t("未命名笔记", "Untitled note"),
      updated: Date.now(),
    };
    if (next.body.length > 200000)
      return toast(t("笔记不能超过 20 万字", "Notes must be 200,000 characters or fewer."));
    const updated: any[] = [next, ...notes.filter((n) => n.id !== next.id)];
    const button = $("#save-note");
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.innerHTML = icon("refresh", 14) + copy("保存中…", "Saving…");
    button.querySelector("svg").classList.add("lumo-button-spinner");
    try {
      await invoke("storage.set", { key: "notes", value: updated });
      notes = updated;
      if (editing?.id === next.id && editing.body === next.body && editing.title.trim() === title) {
        editing = next;
        dirty = false;
        clearDraft();
        $("#note-title").value = next.title;
        $("#save-status").innerHTML = copy("已保存到本地", "Saved on this computer");
      }
      toast(t("笔记已保存", "Note saved"));
    } catch (e) {
      toast(e.message, "error");
    } finally {
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      button.innerHTML = copy("保存", "Save");
    }
  }

  function sourceEditor() {
    document
      .querySelectorAll<HTMLElement>("[data-source]")
      .forEach((b) => b.setAttribute("aria-selected", String(b.dataset.source === source)));
    $("#source-editor").innerHTML =
      source === "website"
        ? `<label>${copy("站点地址", "Website URL")}<input id="source-url" type="url" required placeholder="https://docs.example.com" /></label>`
        : source === "text"
          ? `<label>${copy("内容", "Content")}<textarea id="source-text" required ${copyAttribute("placeholder", "粘贴文档内容…", "Paste your content…")}></textarea></label>`
          : `<label>${source === "directory" ? copy("文档目录", "Folder") : copy("文档文件", "Documents")}<button type="button" class="button secondary" id="pick-files">${source === "directory" ? copy("选择目录", "Choose folder") : copy("选择文档", "Choose documents")}</button></label><p class="source-preview" id="paths">${paths.length ? paths.map(esc).join("<br>") : copy("支持 Markdown、PDF、Word、HTML、文本等文档。", "Supports Markdown, PDF, Word, HTML, and plain text.")}</p>`;
    if ($("#pick-files"))
      $("#pick-files").onclick = async () => {
        try {
          paths = await invoke("knowledge.pickSources", { directory: source === "directory" });
          $("#paths").textContent = paths.join("\n");
          if (!$("#import-name").value && paths[0])
            $("#import-name").value = paths[0]
              .split("/")
              .pop()
              .replace(/\.[^.]+$/, "");
        } catch (e) {
          toast(e.message, "error");
        }
      };
  }
  function showImport() {
    paths = [];
    $("#import-name").value = "";
    $("#import-error").textContent = "";
    source = "files";
    sourceEditor();
    $("#import-dialog").showModal();
  }
  const staticCopy = [
    [".brand strong", "知识空间", "Knowledge Space"],
    [".nav-label > span", "知识库", "Knowledge bases"],
    ["#nav-add", "添加知识库", "Add knowledge base", "title"],
    ["#import-dialog", "添加到知识空间", "Add to Knowledge Space", "aria-label"],
    ["#import-dialog h2", "添加到知识空间", "Add to Knowledge Space"],
    ["#close-import", "关闭窗口", "Close dialog", "aria-label"],
    ["#import-name-label", "名称", "Name"],
    ["#import-name", "例如：产品设计资料", "Example: Product design documents", "placeholder"],
    ["#import-form [role=tablist]", "知识来源", "Source type", "aria-label"],
    ["[data-source=files]", "文档", "Documents"],
    ["[data-source=directory]", "目录", "Folder"],
    ["[data-source=website]", "网页", "Website"],
    ["[data-source=text]", "文本", "Text"],
    ["#cancel-import", "取消", "Cancel"],
  ] as const;
  function localizeSurface() {
    for (const [selector, chinese, english, attribute] of staticCopy) {
      const element = $(selector);
      if (attribute) element.setAttribute(attribute, t(chinese, english));
      else element.textContent = t(chinese, english);
    }
    heading();
    for (const attribute of ["text", "aria-label", "placeholder"] as const) {
      document.querySelectorAll<HTMLElement>(`[data-copy-${attribute}]`).forEach((element) => {
        const [chinese, english] = JSON.parse(element.getAttribute(`data-copy-${attribute}`));
        if (attribute === "text") element.textContent = t(chinese, english);
        else element.setAttribute(attribute, t(chinese, english));
      });
    }
    document.querySelectorAll<HTMLElement>("[data-empty-copy]").forEach((element) => {
      const { title, description, action } =
        emptyMessages[element.dataset.emptyCopy as keyof typeof emptyMessages];
      element.querySelector(".lumo-empty-title").textContent = t(title[0], title[1]);
      element.querySelector(".lumo-empty-description").textContent = t(
        description[0],
        description[1],
      );
      if (action) element.querySelector("button").textContent = t(action.label[0], action.label[1]);
    });
  }
  document.querySelector("[data-nav=home]").innerHTML =
    icon("library") + copy("我的知识空间", "My knowledge space");
  document.querySelector("[data-nav=notes]").innerHTML =
    icon("notebook") + copy("研究笔记", "Research notes");
  $("#refresh").innerHTML = icon("refresh", 15) + copy("刷新", "Refresh");
  $("#add").innerHTML = icon("plus", 16) + copy("导入知识", "Import knowledge");
  $("#nav-add").innerHTML = icon("plus", 17);
  $("#close-import").innerHTML = icon("close", 16);
  $("#submit-import").innerHTML = copy("导入并解析", "Import and index");
  localizeSurface();
  window.addEventListener("lumo:language-change", localizeSurface);
  $("#add").onclick = $("#nav-add").onclick = showImport;
  $("#cancel-import").onclick = $("#close-import").onclick = () => $("#import-dialog").close();
  document.querySelectorAll<HTMLElement>("[data-source]").forEach(
    (b) =>
      (b.onclick = () => {
        source = b.dataset.source;
        paths = [];
        sourceEditor();
      }),
  );
  $("#import-form").onsubmit = async (e) => {
    e.preventDefault();
    if (!(await leave())) return;
    $("#import-error").textContent = "";
    const data: Record<string, any> = { kind: source };
    if (source === "files" || source === "directory") {
      if (!paths.length) {
        toast(t("请先选择文档或目录", "Choose a document or folder first."), "warning");
        return;
      }
      data.paths = paths;
    } else if (source === "website") {
      data.url = $("#source-url").value;
      data.maxPages = 20;
    } else data.text = $("#source-text").value;
    const b = $("#submit-import");
    b.disabled = true;
    b.setAttribute("aria-busy", "true");
    b.innerHTML = icon("refresh", 14) + copy("正在解析…", "Indexing…");
    b.querySelector("svg").classList.add("lumo-button-spinner");
    try {
      const r = await invoke("knowledge.save", { name: $("#import-name").value, sources: [data] });
      clearTimeout(draftTimer);
      await writeDraft(null);
      editing = null;
      dirty = false;
      selected = r.id;
      page = "home";
      $("#import-dialog").close();
      await load();
      toast(t("资料已解析并添加到知识空间", "Sources indexed and added to your knowledge space"));
    } catch (error) {
      toast(error.message, "error");
    } finally {
      b.disabled = false;
      b.setAttribute("aria-busy", "false");
      b.innerHTML = copy("导入并解析", "Import and index");
    }
  };
  $("#refresh").onclick = async () => {
    const button = $("#refresh");
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.querySelector("svg")?.classList.add("lumo-button-spinner");
    try {
      await refreshResources();
    } catch (e) {
      toast(e.message, "error");
    } finally {
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      button.querySelector("svg")?.classList.remove("lumo-button-spinner");
    }
  };
  window.lumo.on("knowledge.changed", () => {
    void refreshResources().catch((e) => toast(e.message, "error"));
  });
  window.addEventListener("focus", () => {
    void refreshResources().catch((e) => toast(e.message, "error"));
  });
  document.querySelectorAll<HTMLElement>("[data-nav]").forEach(
    (b) =>
      (b.onclick = async () => {
        if (!(await leave())) return;
        dirty = false;
        clearDraft();
        page = b.dataset.nav;
        selected = "";
        editing = null;
        render();
      }),
  );
  $("#collections").onclick = async (e) => {
    const button = e.target.closest("[data-collection]");
    if (button && (await leave())) {
      dirty = false;
      clearDraft();
      page = "home";
      selected = button.dataset.collection;
      render();
    }
  };
  document.addEventListener("keydown", (e) => {
    if (editing && !e.defaultPrevented && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void saveNote();
    }
  });
  void load();
})();
