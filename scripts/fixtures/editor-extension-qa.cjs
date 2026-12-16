const vscode = require("vscode");
const fs = require("node:fs/promises");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const execFile = require("node:util").promisify(require("node:child_process").execFile);

exports.activate = async function (context) {
  const config = require("./qa.json");
  const report = async (check, detail = {}) => {
    await fetch(config.endpoint + "/plugin", {
      method: "POST",
      body: JSON.stringify({ check, pid: process.pid, ...detail }),
    });
  };
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const marker = path.join(root, ".qa-extensions-installed");
  const finished = path.join(root, ".qa-extensions-tested");
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const exists = (file) =>
    fs.access(file).then(
      () => true,
      () => false,
    );
  let pollingUi = false;
  const uiTimer = setInterval(async () => {
    if (pollingUi) return;
    pollingUi = true;
    try {
      const command = await fetch(config.endpoint + "/ui").then((response) => response.json());
      if (!command) return;
      let result;
      switch (command.action) {
        case "notifications":
          await vscode.commands.executeCommand("notifications.clearAll");
          void vscode.window.showWarningMessage(
            "任务出现错误。请查看输出结果，了解详细信息。",
            "查看输出",
          );
          void vscode.window.showInformationMessage(
            "此文件夹包含工作区文件“liteapp.code-workspace”。是否打开它？有关工作区文件的说明，请查看帮助。",
            "打开工作区",
          );
          result = { opened: true };
          break;
        case "notification-center":
          await vscode.commands.executeCommand("notifications.showList");
          result = { opened: true };
          break;
        case "diff-inspect": {
          const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
          if (!(input instanceof vscode.TabInputTextDiff)) throw Error("Expected a diff editor");
          const [original, modified] = await Promise.all([
            vscode.workspace.openTextDocument(input.original),
            vscode.workspace.openTextDocument(input.modified),
          ]);
          result = {
            original: original.getText(),
            modified: modified.getText(),
            originalScheme: input.original.scheme,
            modifiedScheme: input.modified.scheme,
            dirty: modified.isDirty,
          };
          break;
        }
        case "hover": {
          const editor = vscode.window.activeTextEditor;
          const provider = vscode.languages.registerHoverProvider("plaintext", {
            provideHover() {
              return new vscode.Hover(
                new vscode.MarkdownString(
                  "## 编辑器悬浮说明\n\n" +
                    "完整的悬浮内容应保持可见，并且可以滚动查看。\n\n".repeat(80),
                ),
              );
            },
          });
          context.subscriptions.push(provider);
          await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
          editor.selection = new vscode.Selection(0, 4, 0, 4);
          editor.revealRange(new vscode.Range(0, 0, 0, 0), vscode.TextEditorRevealType.AtTop);
          await vscode.commands.executeCommand("editor.action.showHover", { focus: true });
          result = { opened: true };
          break;
        }
        case "keyboard-focus":
        case "keyboard-edit": {
          const editor = vscode.window.activeTextEditor;
          await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
          const end = editor.document.positionAt(editor.document.getText().length);
          editor.selection = new vscode.Selection(end, end);
          const before = editor.document.getText();
          if (command.action === "keyboard-focus") {
            result = { before };
            break;
          }
          await editor.edit((edit) => edit.insert(end, "\n// keyboard undo QA\n"), {
            undoStopBefore: true,
            undoStopAfter: true,
          });
          result = { before, after: editor.document.getText(), dirty: editor.document.isDirty };
          break;
        }
        case "undo":
        case "redo":
          await vscode.commands.executeCommand(command.action);
          result = { text: vscode.window.activeTextEditor.document.getText() };
          break;
        case "completion": {
          const editor = vscode.window.activeTextEditor;
          const completion = await vscode.commands.executeCommand(
            "vscode.executeCompletionItemProvider",
            editor.document.uri,
            new vscode.Position(0, 0),
          );
          result = {
            labels: (completion?.items || []).map((item) =>
              typeof item.label === "string" ? item.label : item.label.label,
            ),
          };
          break;
        }
        case "detail":
        case "changelog":
        case "own-detail":
          await vscode.commands.executeCommand(
            "extension.open",
            command.action === "own-detail" ? "lumo.extension-runtime-qa" : "Vue.volar",
            command.action === "changelog" ? "changelog" : "readme",
          );
          result = {
            tabs: vscode.window.tabGroups.all.flatMap((group) =>
              group.tabs.map((tab) => tab.label),
            ),
          };
          break;
        case "inspect": {
          const editor = vscode.window.activeTextEditor;
          result = {
            modernUI: vscode.workspace.getConfiguration("workbench").get("experimental.modernUI"),
            layoutControl: vscode.workspace
              .getConfiguration("workbench")
              .get("layoutControl.enabled"),
            text: editor.document.getText(),
            dirty: editor.document.isDirty,
            path: editor.document.uri.fsPath,
            autoSave: vscode.workspace.getConfiguration("files").get("autoSave"),
            colorTheme: vscode.workspace.getConfiguration("workbench").get("colorTheme"),
            colorKind: vscode.window.activeColorTheme.kind,
            selection: { anchor: editor.selection.anchor, active: editor.selection.active },
            selectedText: editor.document.getText(editor.selection),
            topLine: editor.visibleRanges[0]?.start.line + 1,
            diff:
              vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof
              vscode.TabInputTextDiff,
          };
          break;
        }
        case "disk-refresh": {
          const editor = vscode.window.activeTextEditor;
          const document = editor.document;
          const selection = editor.selection;
          const topLine = editor.visibleRanges[0]?.start.line;
          const next = document.getText() + "\n// background disk refresh\n";
          await fs.writeFile(document.uri.fsPath, next);
          for (let i = 0; i < 100 && document.getText() !== next; i++) await wait(50);
          if (document.getText() !== next) throw Error("Native file watcher did not refresh text");
          result = {
            sameDocument: vscode.window.activeTextEditor === editor && editor.document === document,
            selectionPreserved: editor.selection.isEqual(selection),
            scrollPreserved: editor.visibleRanges[0]?.start.line === topLine,
            dirty: document.isDirty,
          };
          break;
        }
        case "search":
          await vscode.commands.executeCommand("workbench.action.findInFiles", {
            query: "Lumo extension host",
            isRegex: false,
          });
          result = { opened: true };
          break;
        case "open-next":
          await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, "src/App.vue")), {
            preview: false,
          });
          result = { opened: true };
          break;
        case "menu":
          await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
          await vscode.commands.executeCommand("editor.action.showContextMenu");
          result = { language: vscode.env.language };
          break;
        case "dismiss":
          await vscode.commands.executeCommand("closeReferenceSearch");
          await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
          result = { closed: true };
          break;
        case "collapse":
          await vscode.commands.executeCommand("lumo.editor.collapseSidebar");
          result = { collapsed: true };
          break;
        case "empty":
          await vscode.commands.executeCommand("workbench.action.closeAllEditors");
          result = { closed: true };
          break;
        case "reference": {
          const editor = vscode.window.activeTextEditor;
          editor.selection = new vscode.Selection(0, 0, 0, 15);
          const selection = editor.document.getText(editor.selection);
          await vscode.commands.executeCommand("lumo.editor.addSelectionToChat");
          await vscode.commands.executeCommand("lumo.editor.addFileToChat");
          result = { selection };
          break;
        }
        case "draft": {
          const editor = vscode.window.activeTextEditor;
          const edit = new vscode.WorkspaceEdit();
          edit.insert(editor.document.uri, new vscode.Position(0, 0), "// warm host draft\n");
          await vscode.workspace.applyEdit(edit);
          result = { dirty: editor.document.isDirty };
          break;
        }
        default:
          throw Error("Unknown UI fixture action");
      }
      await fetch(config.endpoint + "/ui-result", {
        method: "POST",
        body: JSON.stringify({ nonce: command.nonce, result }),
      });
    } catch (error) {
      await fetch(config.endpoint + "/ui-result", {
        method: "POST",
        body: JSON.stringify({ error: String(error) }),
      }).catch(() => {});
    } finally {
      pollingUi = false;
    }
  }, 100);
  context.subscriptions.push({ dispose: () => clearInterval(uiTimer) });
  try {
    await report("extension-host", { parent: process.ppid, root });
    if (config.uiOnly) return;
    if (!(await exists(marker))) {
      for (const id of [
        "Vue.volar",
        "llvm-vs-code-extensions.vscode-clangd",
        "rust-lang.rust-analyzer",
      ]) {
        await report("installing", { id });
        const environment = { ...process.env };
        delete environment.CODE_SERVER_PARENT_PID;
        delete environment.VSCODE_IPC_HOOK_CLI;
        await execFile(
          process.execPath,
          [
            path.join(config.runtime, "out/node/entry.js"),
            "--user-data-dir",
            config.profile,
            "--extensions-dir",
            path.dirname(context.extensionPath),
            "--config",
            path.join(config.profile, "config.yaml"),
            "--install-extension",
            id,
            "--disable-telemetry",
            "--disable-update-check",
          ],
          { env: environment, timeout: 240000, maxBuffer: 1024 * 1024 },
        );
        await report("installed", { id });
      }
      await fs.writeFile(marker, "installed");
      await report("restart-for-extensions");
      return;
    }
    if (await exists(finished)) {
      const document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(root, "src/App.vue")),
      );
      await vscode.window.showTextDocument(document);
      await wait(1000);
      await report("restored-editor-state", {
        document: document.uri.toString(),
        active: vscode.window.activeTextEditor?.document.uri.toString(),
        visible: vscode.window.visibleTextEditors.map((editor) => editor.document.uri.toString()),
      });
      if (!document.getText().includes("Lumo unsaved recovery"))
        throw Error("Unsaved editor buffer was not recovered");
      await document.save();
      await report("restored-after-fault", { unsavedRecovered: true });
      return;
    }
    for (const id of [
      "Vue.volar",
      "llvm-vs-code-extensions.vscode-clangd",
      "rust-lang.rust-analyzer",
    ]) {
      if (!vscode.extensions.getExtension(id)) throw Error("Extension not retained: " + id);
    }
    const uri = vscode.Uri.file(path.join(root, "src/App.vue"));
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);
    const position = document.positionAt(document.getText().indexOf("item.\n") + 5);
    let labels = [];
    for (let attempt = 0; attempt < 90; attempt++) {
      const completion = await vscode.commands.executeCommand(
        "vscode.executeCompletionItemProvider",
        uri,
        position,
      );
      labels = (completion?.items || []).map((item) =>
        typeof item.label === "string" ? item.label : item.label.label,
      );
      if (labels.includes("title") && labels.includes("count")) break;
      await wait(1000);
    }
    if (!labels.includes("title") || !labels.includes("count"))
      throw Error("Vue semantic completions missing: " + labels.slice(0, 20));
    await report("vue-completions", {
      items: labels.slice(0, 30),
      active: vscode.extensions.getExtension("Vue.volar").isActive,
    });
    for (const [file, expected, id, check] of [
      [
        "src/main.cpp",
        ["count", "enabled"],
        "llvm-vs-code-extensions.vscode-clangd",
        "cpp-completions",
      ],
      ["src/lib.rs", ["count", "title"], "rust-lang.rust-analyzer", "rust-completions"],
    ]) {
      const target = vscode.Uri.file(path.join(root, file));
      const doc = await vscode.workspace.openTextDocument(target);
      await vscode.window.showTextDocument(doc);
      const position = doc.positionAt(doc.getText().indexOf("item.") + 5);
      let items = [],
        details = [];
      for (let attempt = 0; attempt < 90; attempt++) {
        const completion = await vscode.commands.executeCommand(
          "vscode.executeCompletionItemProvider",
          target,
          position,
        );
        items = (completion?.items || []).map((item) =>
          typeof item.label === "string" ? item.label : item.label.label,
        );
        details = (completion?.items || []).map((item) => ({
          label: typeof item.label === "string" ? item.label : item.label.label,
          kind: item.kind,
          detail: item.detail,
        }));
        if (
          expected.every((name) =>
            details.some(
              (item) =>
                item.label.trim() === name &&
                [vscode.CompletionItemKind.Field, vscode.CompletionItemKind.Property].includes(
                  item.kind,
                ),
            ),
          )
        )
          break;
        await wait(1000);
      }
      if (
        !expected.every((name) =>
          details.some(
            (item) =>
              item.label.trim() === name &&
              [vscode.CompletionItemKind.Field, vscode.CompletionItemKind.Property].includes(
                item.kind,
              ),
          ),
        )
      )
        throw Error(check + " semantic fields missing: " + JSON.stringify(details.slice(0, 20)));
      await report(check, {
        items: details.slice(0, 30),
        active: vscode.extensions.getExtension(id).isActive,
      });
    }
    await vscode.window.showTextDocument(document);
    const samples = [];
    for (let index = 0; index < 60; index++) {
      const start = performance.now();
      const edit = new vscode.WorkspaceEdit();
      edit.insert(uri, new vscode.Position(0, 0), index % 2 ? "\n" : " ");
      if (!(await vscode.workspace.applyEdit(edit))) throw Error("Edit refused");
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    await document.save();
    const searchStart = performance.now();
    const files = await vscode.workspace.findFiles("**/*.vue", "**/node_modules/**", 100);
    await vscode.commands.executeCommand("workbench.action.findInFiles", {
      query: "Counter",
    });
    await report("editing-and-search", {
      editP50: samples[30],
      editP95: samples[57],
      editMax: samples[59],
      searchMs: performance.now() - searchStart,
      matches: files.length,
    });
    if (samples[57] > 250 || files.length < 2) throw Error("Editor/search regression");
    const installed = vscode.extensions.all
      .filter((extension) =>
        ["Vue.volar", "llvm-vs-code-extensions.vscode-clangd", "rust-lang.rust-analyzer"].includes(
          extension.id,
        ),
      )
      .map((extension) => ({ id: extension.id, active: extension.isActive }));
    await fs.writeFile(finished, "passed");
    const unsaved = new vscode.WorkspaceEdit();
    unsaved.insert(uri, new vscode.Position(0, 0), "<!-- Lumo unsaved recovery -->\n");
    await vscode.workspace.applyEdit(unsaved);
    await wait(2000);
    await report("checks-finished", { installed });
    const timer = setInterval(async () => {
      const command = await fetch(config.endpoint + "/hang")
        .then((response) => response.json())
        .catch(() => false);
      if (!command) return;
      clearInterval(timer);
      await report("hang-started");
      // This deliberately blocks the complete Node extension host, never Lumo.
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        // Deliberately simulate an unresponsive extension host for the recovery check.
      }
    }, 1000);
    context.subscriptions.push({ dispose: () => clearInterval(timer) });
  } catch (error) {
    await report("failed", { error: String(error.stack || error) });
  }
};
