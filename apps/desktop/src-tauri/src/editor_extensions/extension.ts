import * as vscode from "vscode";
import * as path from "node:path";

export function activate(context: vscode.ExtensionContext) {
  const endpoint = process.env.LUMO_EDITOR_BRIDGE;
  if (!endpoint) return;
  let stopped = false,
    reporting,
    previous = "";
  const commands = new AbortController();
  let applying = false,
    hostCommand = null;
  let managementTabs: Set<vscode.Tab>;
  let managerOpen = false,
    searchOpen = false;
  let gitLensSidebarOpen = false;
  let lastTextUri: vscode.Uri;
  let terminalSpace: vscode.OutputChannel | undefined;
  let terminalReserved = false;
  const fixedSidebar = process.platform === "darwin";
  let panelPosition: string | undefined;
  let sidebarPosition = "right";
  let stateReports = Promise.resolve();
  const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs);
  const comparisons = new Map<string, string>();
  let comparisonRevision = 0;
  const comparison = (file: string, content: string) => {
    for (const [source, text] of comparisons)
      if (text === content && vscode.Uri.parse(source).path === file)
        return vscode.Uri.parse(source);
    const uri = vscode.Uri.from({
      scheme: "lumo-comparison",
      path: file,
      query: String(++comparisonRevision),
    });
    comparisons.set(uri.toString(), content);
    while (comparisons.size > 32) comparisons.delete(comparisons.keys().next().value!);
    return uri;
  };
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("lumo-comparison", {
      provideTextDocumentContent: (uri) => comparisons.get(uri.toString()) || "",
    }),
  );
  const activeUri = () => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return input instanceof vscode.TabInputText
      ? input.uri
      : input instanceof vscode.TabInputTextDiff
        ? input.modified
        : input instanceof vscode.TabInputCustom
          ? input.uri
          : undefined;
  };
  const send = async (route, value) => {
    const response = await fetch(endpoint + route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error("Lumo editor connection closed");
  };
  const relative = (uri: vscode.Uri) => {
    if (uri?.scheme !== "file") return null;
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!folder) return null;
    const value = path.relative(folder, uri.fsPath);
    return value && !value.startsWith(".." + path.sep) && value !== ".." && !path.isAbsolute(value)
      ? value.replaceAll(path.sep, "/")
      : null;
  };
  const report = async (force = false) => {
    if (stopped) return;
    const state = {
      pid: process.pid,
      active: relative(activeUri()),
      dirty: vscode.workspace.textDocuments
        .filter((doc) => doc.isDirty)
        .map((doc) => relative(doc.uri))
        .filter(Boolean)
        .slice(0, 256),
      command: hostCommand,
      manager: managerOpen,
      search: searchOpen,
    };
    const serialized = JSON.stringify(state);
    if (!force && serialized === previous) return stateReports;
    previous = serialized;
    stateReports = stateReports.then(() => send("/state", state)).catch(() => {});
    await stateReports;
  };
  const changed = () => {
    if (!applying) hostCommand = null;
    clearTimeout(reporting);
    reporting = setTimeout(() => void report(), 120);
  };
  const executeAction = async ({
    action,
    args = {},
  }: {
    action: string;
    args?: {
      path?: string;
      paths?: string[];
      extensionId?: string;
      content?: string;
      original?: string;
      modified?: string;
      line?: number;
      discard?: boolean;
      query?: string;
      dark?: boolean;
      toggle?: boolean;
      refresh?: boolean;
      prepare?: boolean;
      visible?: boolean;
      side?: "left" | "right";
      sidebar?: boolean;
      panel?: { position: "left" | "right" | "bottom" };
      location?: {
        line: number;
        column: number;
        anchorLine: number;
        anchorColumn: number;
        topLine: number;
        focused: boolean;
      };
    };
  }) => {
    switch (action) {
      case "open": {
        if (args.original !== undefined) {
          const uri = vscode.Uri.file(args.path);
          let modified = args.modified !== undefined ? comparison(args.path, args.modified) : uri;
          if (args.modified === undefined) {
            const draft = vscode.workspace.textDocuments.find(
              (document) => document.uri.toString() === uri.toString() && document.isDirty,
            );
            if (!draft) {
              try {
                await vscode.workspace.fs.stat(uri);
                lastTextUri = uri;
              } catch (error) {
                if ((error as vscode.FileSystemError).code !== "FileNotFound") throw error;
                modified = comparison(args.path, "");
              }
            }
          }
          // Deleted files and historical snapshots have no working file to open first.
          await vscode.commands.executeCommand(
            "vscode.diff",
            comparison(args.path, args.original),
            modified,
            path.basename(args.path),
            { preview: false },
          );
          return { opened: true };
        }
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(args.path));
        lastTextUri = document.uri;
        if (
          args.content !== undefined &&
          !document.isDirty &&
          document.getText() !== args.content
        ) {
          const edit = new vscode.WorkspaceEdit();
          edit.replace(
            document.uri,
            new vscode.Range(
              document.positionAt(0),
              document.positionAt(document.getText().length),
            ),
            args.content,
          );
          await vscode.workspace.applyEdit(edit);
        }
        const editor = await vscode.window.showTextDocument(document, {
          preview: false,
          preserveFocus: args.refresh ? !args.location?.focused : false,
        });
        if (args.refresh && !document.isDirty)
          await vscode.commands.executeCommand("workbench.action.files.revert");
        if (args.location) {
          const position = (line: number, column: number) =>
            document.validatePosition(
              new vscode.Position(
                Math.max(0, Math.floor(line || 1) - 1),
                Math.max(0, Math.floor(column || 1) - 1),
              ),
            );
          const location = args.location;
          editor.selection = new vscode.Selection(
            position(location.anchorLine, location.anchorColumn),
            position(location.line, location.column),
          );
          const top = position(location.topLine, 1);
          // AtTop adds context lines; restore the actual viewport without moving the selection.
          await vscode.commands.executeCommand("scrollEditorTop");
          await vscode.commands.executeCommand("editorScroll", {
            to: "down",
            by: "line",
            value: top.line,
            revealCursor: false,
          });
        }
        if (args.line) {
          const position = document.validatePosition(
            new vscode.Position(Math.max(0, args.line - 1), 0),
          );
          editor.selection = new vscode.Selection(position, position);
          editor.revealRange(
            new vscode.Range(position, position),
            vscode.TextEditorRevealType.InCenter,
          );
        }
        return { opened: true };
      }
      case "close": {
        const uri = vscode.Uri.file(args.path);
        const tab = vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .find(
            (tab) =>
              (tab.input instanceof vscode.TabInputText ? tab.input.uri.toString() : undefined) ===
              uri.toString(),
          );
        if (!tab) return { closed: true };
        if (args.discard && tab.isDirty) {
          const doc = await vscode.workspace.openTextDocument(uri);
          await vscode.window.showTextDocument(doc, { preview: false });
          await vscode.commands.executeCommand("workbench.action.files.revert");
        }
        return { closed: await vscode.window.tabGroups.close(tab) };
      }
      case "save":
        return { saved: await vscode.workspace.saveAll(false) };
      case "preview":
        await vscode.commands.executeCommand(
          /\.(md|markdown)$/i.test(args.path) ? "markdown.showPreview" : "vscode.open",
          vscode.Uri.file(args.path),
        );
        return { opened: true };
      case "clear": {
        const keep = new Set(args.paths || []);
        await vscode.window.tabGroups.close(
          tabs().filter((tab) => {
            const input = tab.input;
            const uri =
              input instanceof vscode.TabInputText
                ? input.uri
                : input instanceof vscode.TabInputTextDiff
                  ? input.modified
                  : input instanceof vscode.TabInputCustom
                    ? input.uri
                    : undefined;
            return !tab.isDirty && !keep.has(relative(uri));
          }),
        );
        return {
          active: relative(activeUri()),
          dirty: vscode.workspace.textDocuments
            .filter((document) => document.isDirty)
            .map((document) => relative(document.uri))
            .filter(Boolean),
        };
      }
      case "extensions":
        gitLensSidebarOpen = false;
        managerOpen = true;
        searchOpen = false;
        if (!managementTabs) managementTabs = new Set(tabs());
        if (args.query !== undefined)
          await vscode.commands.executeCommand("workbench.extensions.search", args.query);
        else await vscode.commands.executeCommand("workbench.view.extensions");
        return { opened: true };
      case "gitlens": {
        const id = "eamodio.gitlens";
        const extension = vscode.extensions.getExtension(id);
        if (
          args.prepare &&
          (!fixedSidebar || !extension || gitLensSidebarOpen || managerOpen || searchOpen)
        )
          return { opened: false };
        const git = vscode.workspace.getConfiguration("git");
        // GitLens obtains the Git binary from VS Code's Git extension. Enable it in
        // Lumo's isolated editor profile before GitLens activates or is installed.
        if (git.inspect<boolean>("enabled")?.globalValue === false) {
          await git.update("enabled", true, vscode.ConfigurationTarget.Global);
        }
        if (!extension) {
          return executeAction({ action: "extensions", args: { query: `@id:${id}` } });
        }
        if (args.prepare) {
          // Slow extension activation must not block the editor's command loop.
          void extension.activate().then(undefined, () => {});
          return { opened: false };
        }
        const contributions = extension.packageJSON.contributes;
        const containers = contributions?.viewsContainers?.activitybar;
        const container = Array.isArray(containers)
          ? (containers.find((item) => item.id === "gitlens") ?? containers[0])
          : undefined;
        if (!managementTabs) managementTabs = new Set(tabs());
        if (container?.id) {
          await vscode.commands.executeCommand(`workbench.view.extension.${container.id}`);
          gitLensSidebarOpen = fixedSidebar;
        } else {
          await vscode.commands.executeCommand("gitlens.showGraph");
        }
        managerOpen = true;
        searchOpen = false;
        return { opened: true };
      }
      case "gitlensRefresh": {
        if (!vscode.extensions.getExtension("eamodio.gitlens")) {
          return executeAction({ action: "gitlens", args: {} });
        }
        const commands = await vscode.commands.getCommands(true);
        const refresh = commands.includes("gitlens.views.graph.refresh")
          ? "gitlens.views.graph.refresh"
          : "gitlens.graph.refresh";
        await vscode.commands.executeCommand(refresh);
        return { opened: true };
      }
      case "install":
        await vscode.commands.executeCommand(
          "workbench.extensions.installExtension",
          args.extensionId || vscode.Uri.file(args.path),
        );
        return { installed: true };
      case "uninstall":
        await vscode.commands.executeCommand(
          "workbench.extensions.uninstallExtension",
          args.extensionId,
        );
        if (args.extensionId === "eamodio.gitlens") gitLensSidebarOpen = false;
        return { uninstalled: true };
      case "search":
        if (args.toggle && searchOpen) return executeAction({ action: "editor" });
        gitLensSidebarOpen = false;
        searchOpen = true;
        managerOpen = false;
        if (args.query !== undefined)
          await vscode.commands.executeCommand("workbench.action.findInFiles", {
            query: args.query,
          });
        else await vscode.commands.executeCommand("workbench.view.search");
        return { opened: true };
      case "theme": {
        const config = vscode.workspace.getConfiguration("workbench");
        const current = config.get<string>("colorTheme");
        const defaults = vscode.extensions.getExtension("vscode.theme-defaults")?.packageJSON
          .contributes?.themes as { id?: string; label?: string; uiTheme?: string }[] | undefined;
        if (
          current &&
          !["Lumo Light", "Lumo Dark"].includes(current) &&
          !defaults?.some(
            (theme) =>
              ["vs", "vs-dark"].includes(theme.uiTheme || "") &&
              (theme.id === current || theme.label === current),
          )
        )
          return { updated: false };
        const theme = args.dark ? "Lumo Dark" : "Lumo Light";
        if (current !== theme)
          await config.update("colorTheme", theme, vscode.ConfigurationTarget.Global);
        return { updated: true };
      }
      case "dock":
      case "terminalLayout": {
        if (action === "dock") {
          if (args.side && args.side !== sidebarPosition) {
            await vscode.commands.executeCommand(
              args.side === "left"
                ? "workbench.action.moveSideBarLeft"
                : "workbench.action.moveSideBarRight",
            );
            sidebarPosition = args.side;
          }
          if (!args.sidebar) {
            gitLensSidebarOpen = false;
            await vscode.commands.executeCommand("workbench.action.closeSidebar");
          } else if (!managerOpen && !searchOpen && !gitLensSidebarOpen)
            await vscode.commands.executeCommand("workbench.view.explorer");
        }
        terminalReserved = action === "dock" ? !!args.panel : !!args.visible;
        if (terminalReserved) {
          if (!terminalSpace) {
            terminalSpace = vscode.window.createOutputChannel("Lumo 项目终端");
          }
          const position = args.panel?.position || "bottom";
          if (panelPosition !== position) {
            await vscode.commands.executeCommand(
              `workbench.action.positionPanel${position[0].toUpperCase() + position.slice(1)}`,
            );
            await vscode.commands.executeCommand("workbench.action.alignPanelCenter");
            panelPosition = position;
          }
          terminalSpace.show(true);
        } else {
          await vscode.commands.executeCommand("workbench.action.closePanel");
        }
        return { updated: true };
      }
      case "editor":
        managerOpen = false;
        searchOpen = false;
        if (!fixedSidebar) await vscode.commands.executeCommand("workbench.action.closeSidebar");
        if (!terminalReserved) await vscode.commands.executeCommand("workbench.action.closePanel");
        if (managementTabs) {
          const auxiliary = tabs().filter(
            (tab) => !managementTabs.has(tab) && !(tab.input instanceof vscode.TabInputText),
          );
          if (auxiliary.length) await vscode.window.tabGroups.close(auxiliary);
          managementTabs = undefined;
        }
        {
          const uri = args.path ? vscode.Uri.file(args.path) : lastTextUri;
          if (uri && activeUri()?.toString() !== uri.toString()) {
            const document = await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(document, { preview: false });
          }
        }
        return { opened: true };
      case "diagnostics":
        return {
          pid: process.pid,
          extensions: vscode.extensions.all.map((extension) => ({
            id: extension.id,
            active: extension.isActive,
            version: extension.packageJSON.version,
          })),
          diagnostics: vscode.languages
            .getDiagnostics()
            .slice(0, 100)
            .map(([uri, items]) => ({
              path: relative(uri),
              count: items.length,
            })),
        };
      default:
        throw Error("Unsupported editor action");
    }
  };
  const reference = async (selected) => {
    try {
      const editor = vscode.window.activeTextEditor;
      const file = relative(editor?.document.uri);
      if (!editor || !file) throw Error("请先打开当前项目中的代码文件");
      const selection = selected ? editor.document.getText(editor.selection) : "";
      if (selected && !selection.trim()) throw Error("请先选择要添加的代码");
      if (Buffer.byteLength(selection, "utf8") > 64 * 1024)
        throw Error("所选内容过长，请缩小选择范围");
      await send("/reference", { path: file, selection });
    } catch (error) {
      void vscode.window.showErrorMessage(String(error.message || error));
    }
  };
  const heartbeat = setInterval(() => void report(true), 2500);
  context.subscriptions.push(
    vscode.commands.registerCommand("lumo.editor.collapseSidebar", async () => {
      // Let Lumo commit the native sidebar and file-list replacement together.
      managerOpen = false;
      searchOpen = false;
      hostCommand = null;
      await report(true);
    }),
    vscode.commands.registerCommand("lumo.editor.addFileToChat", () => reference(false)),
    vscode.commands.registerCommand("lumo.editor.addSelectionToChat", () => reference(true)),
    vscode.window.onDidChangeActiveTextEditor(changed),
    vscode.window.tabGroups.onDidChangeTabs(changed),
    vscode.workspace.onDidChangeTextDocument(changed),
    vscode.workspace.onDidSaveTextDocument(changed),
    vscode.workspace.onDidCloseTextDocument(changed),
    {
      dispose() {
        stopped = true;
        commands.abort();
        terminalSpace?.dispose();
        clearInterval(heartbeat);
        clearTimeout(reporting);
      },
    },
  );
  void (async () => {
    const workbench = vscode.workspace.getConfiguration("workbench");
    // The embedded surface owns its frame; floating cards would move it after handoff.
    for (const key of ["experimental.modernUI", "layoutControl.enabled"])
      if (workbench.get(key) !== false)
        await workbench.update(key, false, vscode.ConfigurationTarget.Global);
    if (workbench.get("sideBar.location") !== "right")
      await vscode.commands.executeCommand("workbench.action.moveSideBarRight");
    await vscode.commands.executeCommand(
      fixedSidebar ? "workbench.view.explorer" : "workbench.action.closeSidebar",
    );
    await vscode.commands.executeCommand("workbench.action.closePanel");
    await report(true);
    while (!stopped) {
      try {
        const response = await fetch(endpoint + "/next", {
          signal: commands.signal,
        });
        if (!response.ok) break;
        const command = await response.json();
        if (!command) continue;
        let result, error;
        applying = true;
        hostCommand = command.id;
        try {
          result = await executeAction(command);
        } catch (reason) {
          error = String(reason.message || reason).slice(0, 2000);
        } finally {
          applying = false;
        }
        // Publish navigation before acknowledging it so a status read cannot restore its old file.
        await report();
        await send("/reply", { id: command.id, result, error });
      } catch {
        if (!stopped) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  })();
}
