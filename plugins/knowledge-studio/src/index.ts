import { message, confirmAction, mountControls, createId, emptyMarkup } from "@lumo/ui/dom";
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
      (await confirmAction("笔记尚未保存，要放弃更改并离开吗？", {
        title: "离开笔记",
        confirmText: "放弃更改",
      }))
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
    return `<form class="search" id="search-form">${icon("search", 20)}<input id="query" aria-label="检索知识" maxlength="500" placeholder="检索知识" required /><button class="button" type="submit">检索</button></form><div id="search-output"></div>`;
  }
  function render() {
    editor?.destroy();
    editor = null;
    nav();
    const current = resources.find((r) => r.id === selected);
    $("#page-title").textContent = current
      ? current.name
      : page === "notes"
        ? "研究笔记"
        : "我的知识空间";
    $("#page-description").textContent = current
      ? `${info(current).documents || 0} 份文档 · ${info(current).chunks || 0} 个片段`
      : "";
    $("#page-description").hidden = !current;
    const target: HTMLElement = $("#content");
    target.dataset.view = page === "notes" && !editing ? "notes-list" : "";
    if (page === "notes") {
      if (editing) {
        target.innerHTML = `<div class="note-editor"><input id="note-title" aria-label="笔记标题" maxlength="100" value="${esc(editing.title)}" placeholder="未命名笔记"/><div id="markdown-editor"></div><footer><span id="save-status">${dirty ? "已恢复未保存的草稿" : editing.updated ? "上次保存 " + new Date(editing.updated).toLocaleString() : "尚未保存"}</span><div class="actions"><button class="button secondary" id="back-notes">返回笔记</button><button class="button secondary" id="delete-note">删除</button><button class="button secondary" id="send-note">交给 Agent</button><button class="button" id="save-note">保存</button></div></footer></div>`;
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
              text: `请基于这份研究笔记继续工作：\n\n# ${editing.title}\n\n${editing.body}`,
            });
            toast("已添加到对话草稿");
          } catch (e) {
            toast(e.message, "error");
          }
        };
        $("#delete-note").onclick = async () => {
          if (
            !(await confirmAction("删除后无法恢复这份笔记。", {
              title: "删除笔记",
              confirmText: "删除",
              danger: true,
            }))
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
        target.innerHTML = `<div class="section-label"><span>${notes.length} 份笔记</span><button class="button" id="new-note">${icon("plus", 16)} 新建笔记</button></div><div class="grid">${notes.map((n) => `<article class="card" tabindex="0" role="button" data-note="${esc(n.id)}"><div class="card-icon">${icon("notebook", 25)}</div><h3>${esc(n.title || "未命名笔记")}</h3><p>${esc(n.body.slice(0, 90))}</p><footer>${new Date(n.updated).toLocaleDateString()}</footer></article>`).join("")}</div>${notes.length ? "" : emptyMarkup({ icon: "note", title: "暂无笔记", description: "记录想法，或从检索结果收集资料。" })}`;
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
          ? `<div class="section-label"><span>资料来源</span><button class="button secondary" id="reindex">重新解析</button></div>${(
              info(current).sources || []
            )
              .flatMap((s) =>
                s.kind === "files" || s.kind === "directory"
                  ? (s.paths || []).map((p) => ({
                      name: p.split("/").pop(),
                      detail: p,
                      kind: s.kind,
                    }))
                  : [
                      {
                        name: s.kind === "website" ? s.url : "文本资料",
                        detail: s.kind === "text" ? s.text?.slice(0, 100) : "站点文档",
                        kind: s.kind,
                      },
                    ],
              )
              .map(
                (d) =>
                  `<div class="doc-row"><span class="index">${icon(d.kind === "website" ? "globe" : d.kind === "directory" ? "folder" : "file", 18)}</span><span>${esc(d.name)}<small>${esc(d.detail)}</small></span></div>`,
              )
              .join("")}`
          : `<div class="section-label"><span>共享知识库 · ${resources.length}</span></div><div class="grid">${resources.map((r) => `<article class="card" tabindex="0" role="button" data-card="${esc(r.id)}"><div class="card-icon">${icon("book", 26)}</div><h3>${esc(r.name)}</h3><p>${info(r).sources?.length || 1} 组资料来源</p><footer>${info(r).documents || 0} 份文档 &nbsp;·&nbsp; ${info(r).chunks || 0} 个片段</footer></article>`).join("")}</div>${resources.length ? "" : emptyMarkup({ icon: "book", title: "知识空间，等你来点亮", description: "添加第一份文档，从这里开始积累。", action: { id: "empty-import", label: "导入知识" } })}`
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
        b.textContent = "解析中…";
        try {
          await invoke("knowledge.save", {
            name: current.name,
            path: current.path,
            sources: info(current).sources,
          });
          await load();
          toast("索引已刷新");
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
        `<div class="empty">${esc(e.message)}<br>请在插件设置检查知识库和存储权限。</div>`;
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
    $("#save-status").textContent = "有未保存的更改";
    clearTimeout(draftTimer);
    const draft: Record<string, any> = { ...editing };
    draftTimer = setTimeout(() => {
      void writeDraft(draft).catch((e) => toast("草稿保存失败：" + e.message, "error"));
    }, 400);
  }

  async function search(event) {
    event.preventDefault();
    const query = $("#query").value.trim();
    if (!query) return;
    const button = event.currentTarget.querySelector("button");
    button.disabled = true;
    button.textContent = "查找中…";
    $("#search-output").innerHTML = '<div class="empty">正在查找相关片段…</div>';
    try {
      const response = await invoke("knowledge.search", {
        paths: resources.filter((r) => !selected || r.id === selected).map((r) => r.path),
        query,
      });
      searchResults = response.results;
      $("#library-content").hidden = true;
      $("#search-output").innerHTML =
        `<div class="section-label"><span>找到 ${searchResults.length} 个片段</span><span>${response.mode === "hybrid" ? "全文 + 语义" : "全文检索"}</span></div>${response.notice ? `<p class="tip">${esc(response.notice)}</p>` : ""}${searchResults.map((hit, i) => `<article class="hit"><div class="hit-head"><span class="index">${i + 1}</span><strong>${esc(hit.title)}</strong><span class="chip">${hit.retrieval.includes("semantic") ? "语义" : "全文"}</span></div><p>${esc(hit.text)}</p><div class="hit-meta"><span class="source" title="${esc(hit.source)}">${esc(hit.source)}</span><button data-cite="${i}">收集到笔记 ${icon("arrow", 14)}</button><button data-compose="${i}">添加到对话</button></div></article>`).join("")}${searchResults.length ? "" : emptyMarkup({ icon: "search", title: "没有找到相关内容", description: "试试其他关键词，或添加更多资料。" })}`;
      document.querySelectorAll<HTMLElement>("[data-cite]").forEach(
        (b) =>
          (b.onclick = () => {
            const h = searchResults[Number(b.dataset.cite)];
            newNote(
              `关于 ${query} 的笔记`,
              `> ${h.text}\n\n来源：${h.title}\n${h.source}\n片段：${h.id}\n\n我的思考：\n`,
            );
          }),
      );
      document.querySelectorAll<HTMLElement>("[data-compose]").forEach(
        (b) =>
          (b.onclick = async () => {
            const h = searchResults[Number(b.dataset.compose)];
            try {
              await invoke("composer.write", {
                text: `请结合以下知识片段，回答：${query}\n\n${h.text}\n\n来源：${h.title}（${h.source}）\n片段编号：${h.id}`,
              });
              toast("引用已添加到对话草稿");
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
      button.textContent = "检索";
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
    const next: Record<string, any> = {
      ...editing,
      title: editing.title.trim() || "未命名笔记",
      updated: Date.now(),
    };
    if (next.body.length > 200000) return toast("笔记不能超过 20 万字");
    const updated: any[] = [next, ...notes.filter((n) => n.id !== next.id)];
    const button = $("#save-note");
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.innerHTML = icon("refresh", 14) + "保存中…";
    button.querySelector("svg").classList.add("lumo-button-spinner");
    try {
      await invoke("storage.set", { key: "notes", value: updated });
      notes = updated;
      if (
        editing?.id === next.id &&
        editing.body === next.body &&
        (editing.title.trim() || "未命名笔记") === next.title
      ) {
        editing = next;
        dirty = false;
        clearDraft();
        $("#note-title").value = next.title;
        $("#save-status").textContent = "已保存到本地";
      }
      toast("笔记已保存");
    } catch (e) {
      toast(e.message, "error");
    } finally {
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      button.textContent = "保存";
    }
  }

  function sourceEditor() {
    document
      .querySelectorAll<HTMLElement>("[data-source]")
      .forEach((b) => b.setAttribute("aria-selected", String(b.dataset.source === source)));
    $("#source-editor").innerHTML =
      source === "website"
        ? '<label>站点地址<input id="source-url" type="url" required placeholder="https://docs.example.com" /></label>'
        : source === "text"
          ? '<label>内容<textarea id="source-text" required placeholder="粘贴文档内容…"></textarea></label>'
          : `<label>${source === "directory" ? "文档目录" : "文档文件"}<button type="button" class="button secondary" id="pick-files">${source === "directory" ? "选择目录" : "选择文档"}</button></label><p class="source-preview" id="paths">${paths.length ? paths.map(esc).join("<br>") : "支持 Markdown、PDF、Word、HTML、文本等文档。"}</p>`;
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
  document.querySelector("[data-nav=home]").innerHTML =
    icon("library") + "<span>我的知识空间</span>";
  document.querySelector("[data-nav=notes]").innerHTML = icon("notebook") + "<span>研究笔记</span>";
  $("#refresh").innerHTML = icon("refresh", 15) + "<span>刷新</span>";
  $("#add").innerHTML = icon("plus", 16) + "<span>导入知识</span>";
  $("#nav-add").innerHTML = icon("plus", 17);
  $("#close-import").innerHTML = icon("close", 16);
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
        toast("请先选择文档或目录", "warning");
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
    b.innerHTML = icon("refresh", 14) + "正在解析…";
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
      toast("资料已解析并添加到知识空间");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      b.disabled = false;
      b.setAttribute("aria-busy", "false");
      b.textContent = "导入并解析";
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
