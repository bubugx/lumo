# Lumo plugin developer guide

This guide describes version 1 of the Lumo desktop plugin API. In the desktop app, you can also open the developer guide offline from **Tools → Plugins → Developer docs**.

## 1. What plugins can do

| Capability | Entry or permission | Example |
| --- | --- | --- |
| Sidebar panel | `contributes.sidebar` | Project conventions, task drafts, or notes |
| Right tool panel | `contributes.tool` | Checklist or reference material beside a conversation |
| Background logic | Declare `entry` without a panel or `plugin.command` | React to knowledge updates after the workbench opens |
| Background agent tools | Declare `plugin.command` in `contributes.tools` | Start on demand using the source session’s authorization |
| Read project files | `workspace.read` | Read `AGENTS.md` or a project README |
| Write a chat draft | `composer.write` | Attach requirements, annotations, or screenshots for the user to send |
| System notifications | `notifications.send` | Report a completed sync or failed export |
| Message the Lumo assistant | `concierge.push` | Post a status card or wake the assistant with the user’s permission |
| Read Figma designs | `figma.*` | Open pages, nodes, and PNG or SVG exports |
| Persist plugin data | `storage.get` / `storage.set` | Save preferences, notes, and drafts |
| Search and maintain knowledge | `knowledge.*` | Import documents, folders, or sites, and run local text and embedding search |
| Run logic | JavaScript entry in an isolated WebView | Transform content or generate checklists |

Functions such as note taking, storage, and draft writing can work without a project. File reads require a linked project. The tool gateway can discover and invoke tools for rules, skills, MCP configuration, knowledge, roles, workflows, tasks, schedules, conversations, and other plugins. Browser, terminal, or computer tools that rely on a live agent run still require a valid source execution and authorization. The gateway exposes its discovered capabilities and does not expose raw credentials or arbitrary native IPC.

## 2. Create a plugin in five minutes

Create a folder with these files.

```text
my-focus-plugin/
├── lumo.plugin.json
├── panel.html
└── index.js
```

Save the manifest as `lumo.plugin.json`:

```json
{
  "apiVersion": 1,
  "id": "example.focus",
  "name": "My Focus panel",
  "version": "1.0.0",
  "description": "Turn a goal into an actionable task draft.",
  "permissions": ["composer.write", "storage"],
  "panel": "panel.html",
  "entry": "index.js",
  "contributes": {
    "sidebar": { "id": "focus", "label": "Focus panel" },
    "tool": { "id": "focus-tool", "label": "Focus" }
  }
}
```

Save the UI as `panel.html`:

```html
<h2>What would you like to accomplish?</h2>
<textarea id="goal" aria-label="Task goal" placeholder="Enter a specific goal"></textarea>
<button id="draft" type="button">Add to composer</button>
<p id="status" role="status"></p>
```

Save the entry script as `index.js`:

```js
const goal = document.getElementById('goal');
const status = document.getElementById('status');
const button = document.getElementById('draft');

lumo.invoke('storage.get', { key: 'draft' })
  .then(value => { if (typeof value === 'string') goal.value = value; })
  .catch(error => { status.textContent = error.message; });

button.addEventListener('click', async () => {
  if (!goal.value.trim()) {
    status.textContent = 'Enter a goal first.';
    return;
  }
  button.disabled = true;
  try {
    await lumo.invoke('storage.set', { key: 'draft', value: goal.value });
    await lumo.invoke('composer.write', {
      mode: 'append',
      text: `Please complete this goal: \n${goal.value}\n\nExplain the approach, then implement and verify it.`
    });
    status.textContent = 'Draft added to the composer. Review it before sending.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
```

1. Open **Tools → Plugins → Import plugin** and select the directory containing those files. Check the draft-writing and storage permissions in **Installed**, then enable the plugin.
2. Open a local, unarchived conversation. Enter some text in the composer and leave it unsent. Open the Focus panel from the sidebar or right toolbar.
3. Enter a goal in the panel and select **Add to composer**. The original draft should still be present, followed by the new task draft. The user decides when to send it.

If the plugin asks you to open a conversation first, return to the chat area and choose one before retrying. See `plugins/knowledge-studio` in the repository for a larger example with knowledge navigation, imports, hybrid search, references, an editor, and chat integration.

## 3. Manifest fields and validation

| Field | Type | Purpose |
| --- | --- | --- |
| `apiVersion` | Number | Must be `1` |
| `id` | String | Stable, unique identifier using ASCII letters, digits, `-`, and `.` |
| `name` | String | Display name in plugin lists |
| `version` | String | Plugin release version, preferably semantic versioning |
| `description` | String | User-facing explanation |
| `permissions` | String array | Capabilities the plugin uses, or `[]` for no host calls |
| `backgroundProcess` | Optional object | Platform keys mapped to executable paths in the package. Requires `process.background`. |
| `panel` | Optional string | Relative path to visible HTML |
| `entry` | Optional string | Relative path to JavaScript, required for background-only plugins |
| `icon` | Optional string | Relative path to an SVG, PNG, JPEG or WebP icon, up to 128 KiB |
| `minimumClientVersion` | Optional semantic version | Earliest host version required by this plugin |
| `contributes` | Optional object | `sidebar`, `tool`, `tools`, `composerReferences`, or `resourceNavigation` |

Declare at least `panel` or `entry`. Use relative package paths without directory traversal. Keep the ID stable when releasing updates.

## 4. Add sidebar and tool panels

Both `contributes.sidebar` and `contributes.tool` require `panel`. Each contribution uses an `id` of up to 80 characters from ASCII letters, digits, `-`, `_`, and `.`, and a non-empty `label` of up to 80 UTF-8 bytes.

```json
{
  "contributes": {
    "sidebar": {
      "id": "project-notes",
      "label": "Project notes",
      "description": "Read project notes in the main content area"
    },
    "tool": {
      "id": "notes-tool",
      "label": "Notes",
      "description": "Show notes beside a conversation"
    }
  }
}
```

The sidebar contribution opens a full content view. The tool contribution adds a tab to a conversation’s right pane. Declare either or both. Disabling the plugin removes contributions and stops its instances. The button in settings opens the sidebar contribution first, or the right pane if that is the only UI contribution.

For an invisible background plugin, omit both contributions and define logic in `entry`. The workbench starts enabled logic-only plugins after it loads. A `plugin.command` contribution starts on demand from the tool queue.

```json
{"apiVersion":1,"id":"example.logic","name":"Knowledge sync helper","version":"1.0.0","description":"Update the plugin cache when knowledge changes.","permissions":["knowledge.read","storage"],"entry":"index.js","icon":"assets/logo.svg"}
```

The `icon` must be in the package. The host renders it as an image and falls back to a puzzle icon if it cannot display it. A transparent 24×24 SVG works in either theme. Remember to add the asset to the npm `files` allowlist. Knowledge Space uses `icon: "icon.svg"` for both panels and its plugin card.

## 5. Call host APIs

Calls return promises. Omitted arguments default to `{}`. The API is available when `entry` runs. Panel scripts can access the loaded DOM. Catch rejected promises to show useful errors in a panel or log errors from a background instance.

```js
const result = await window.lumo.invoke(method, args);
```

| Method | Arguments | Result | Permission |
| --- | --- | --- | --- |
| `workspace.read` | `{path}` | UTF-8 text | `workspace.read` |
| `composer.write` | `{text, mode?, files?}` | `{ok: true}` | `composer.write` |
| `tasks.propose` | `{idempotencyKey, draft, stage?, evidence?, projectRequired?, requiredParameters?, clarificationRequired?, clarificationNote?}` | Task ID, state, and stage | `tasks.propose` |
| `notifications.send` | `{title, text}` | `null` once the desktop host accepts it | `notifications.send` |
| `concierge.push` | `{idempotencyKey, mode, text, title?, sourceRef?, workspaceIds?, desktopNotify?}` | `{sessionId, messageId, mode, runId?, deduplicated, status}` | `concierge.push` |
| `storage.get` | `{key}` | JSON value or `null` | `storage` |
| `storage.set` | `{key, value}` | `{ok: true}` | `storage` |
| `knowledge.list` | `{}` | Shared knowledge collections | `knowledge.read` |
| `knowledge.search` | `{paths, query}` | `{results, mode, notice}` | `knowledge.read` |
| `knowledge.pickSources` | `{directory?}` | Paths selected by the user | `knowledge.write` |
| `knowledge.save` | `{name, sources, path?}` | Created or updated collection | `knowledge.write` |
| `context.read` | `{}` | `{sessionId, sessionName, surface}` | `session.read` |

The knowledge change event indicates a change to the resource list. Use the returned function to unsubscribe. Background instances can subscribe. Reads still require authorization. Additions, edits, removals, and rescans in Lumo emit events. Refresh the host to discover external disk changes. The next workspace read after a project switch uses the new project.

```js
const unsubscribe = lumo.on('knowledge.changed', async () => {
  const collections = await lumo.invoke('knowledge.list');
  // Refresh the list and preserve the draft being edited.
});
```

`context.read` supplies the current session’s identity, name, and surface. With `session.read`, an interactive panel can also read public information about the current role-based run via `collaboration.snapshot`.

### Run a bundled background program

Add `process.background` to the manifest's permissions and map each supported platform to its packaged executable. Use `macos-aarch64`, `macos-x86_64`, `linux-aarch64`, or `linux-x86_64`. Keep the existing `entry` or `panel`. Each program should be self-contained and run in the foreground so Lumo can manage its process group.

```json
{
  "permissions": ["process.background"],
  "backgroundProcess": { "macos-aarch64": "bin/worker-macos-arm64" }
}
```

Enable the plugin and select **Allow background process** in its permissions. This permission is off by default. The program runs outside the Lumo sandbox with your operating-system account's access.

Use the SDK's `backgroundProcess.start()`, `status()`, `stop()`, and `write(text)`, or the matching `process.start`, `process.status`, `process.stop`, and `process.write` methods on `lumo.invoke`. Starting a running program returns its existing status. Write passes up to 16 KiB to standard input per call. Status returns `state`, `pid`, `exitCode`, `outputBase64`, and `outputOffset`. The output contains the last 64 KiB of combined standard output and standard error, along with its starting byte offset. `LUMO_PLUGIN_DATA_DIR` is the plugin's persistent data directory.

The program continues when the plugin panel closes or the main window is hidden. Lumo stops the process group when you revoke the permission, disable or remove the plugin, switch the enabled plugin version, or quit Lumo normally. The API is available to plugin panels and standalone logic plugins on supported desktop clients.

#### Call Lumo from the background program

The executable inherits a private bidirectional file descriptor identified by the `LUMO_PLUGIN_RPC_FD` environment variable. Send UTF-8 JSON followed by a newline and read one JSON reply per request. Standard input, output, and error remain available for your own protocol and logs.

```json
{"id":1,"method":"storage.get","args":{"key":"cursor"}}
```

The reply carries the same `id` with either `result` or `error`. Requests are limited to 64 KiB and replies to 1 MiB. Each background process can run one `agent.run` at a time. Badge and other requests can continue while it runs, so match replies by `id`.

The channel supports `storage.get/set/list/delete/batch/stats`, `notifications.send`, `concierge.push`, and `tools.search/load/read/call/graph`. Each method uses its existing manifest permission and parameter format. For `tools.read` and `tools.call`, keep the same `commandId` when checking or retrying an operation.

Lumo binds the plugin identity and any active session at launch. A program launched without a session can still use plugin storage, notifications, concierge push, and global tools such as `project_list`. Tools that require a session, a selected reference, or an active Agent run retain those requirements.

#### Run an Agent without opening a chat

Declare `agent.run`. Use `agent.list` to discover configured Codex and Claude Code agents, their accounts, and saved model profile IDs. Call `agent.run` with an `agentId` and `prompt`. Pass either `profileId` for a saved custom model profile or `nativeModel` for a model supported by the Agent. An optional `providerInstanceId` selects a configured account.

```json
{"id":2,"method":"agent.run","args":{"agentId":"codex","profileId":"hy4-profile-id","prompt":"Analyze these diagnostic details."}}
```

The result contains `runId`, `agentId`, `model`, and `text`. It does not create or switch a chat. A request can include `workspaceId` with the `workspace.read` permission for read-only Codex diagnostics in a registered project. Otherwise the Agent runs in a temporary directory. Codex file tools can read only the approved directory and required system files. Lumo checks the active permission profile before sending the task, so update Codex if it cannot confirm the profile. Stopping the owning process cancels an in-progress Agent request.

### Update your sidebar badge

Declare `contributes.sidebar` and the `sidebar.badge` permission. Call `sidebar.setBadge(count)` in the SDK, `lumo.invoke("sidebar.setBadge", { count })` from JavaScript, or send the same method and arguments over the background process channel.

A count of zero clears the badge. One shows a dot, and larger counts show the number up to `99+`. Each plugin can update only its own entry, including while its panel is closed.

### Submit a task inbox proposal

Declare `tasks.propose` and ask the user to enable the plugin. The `draft` requires `title` and `instruction` and can include `agentId`, `workspaceId`, and `parameters`. The host records the plugin source. Tools executing via `plugin.command` need write authorization for the current call.

| Initial stage | Requirements |
| --- | --- |
| `clarify` | Needs user clarification. Use `clarificationNote` for a specific question. |
| `ready` | Has an executor, a project when `projectRequired` is true, all `requiredParameters`, and no outstanding clarification. The user confirms the start. |
| `running` | Records work underway externally. Include progress or justification as `evidence`. |
| `review` | Records an existing deliverable. Include the result or evidence for the user to review. |
| `done` | Records completed work. Include evidence. |

If you omit `stage`, the host records `state: "pending"` and uses `clarify` for missing execution details or requested clarification, otherwise `ready`. Use the receipt’s `stage` to display the board column. The host retains submission evidence for running, review, and done. Proposals are separate from Lumo execution sessions. Desktop and mobile users can submit results for externally running tasks or accept results from the inbox. Acceptance is recorded separately.

```js
const task = await lumo.invoke('tasks.propose', {
  idempotencyKey: 'sync-report-123',
  draft: {
    title: 'Review the sync report',
    instruction: 'Check how failures were classified and resolved.',
  },
  stage: 'review',
  evidence: 'Checked 24 sync records and reviewed three timeouts.',
});
console.log(task.id, task.stage); // Initial stage is review
```

Use one stable `idempotencyKey` per proposal. Retrying identical content returns the current state of the original task. Reusing the key for changed content returns an error.

### Send desktop system notifications

Declare `notifications.send`. These two files make a logic-only example. Import it via **Tools → Plugins → Import plugin**, verify the permission, and enable it.

```json
{
  "apiVersion": 1,
  "id": "example.notify",
  "name": "Notification example",
  "version": "1.0.0",
  "description": "Send a system notification when the background instance starts.",
  "permissions": ["notifications.send"],
  "entry": "index.js"
}
```

```js
window.lumo.invoke('notifications.send', {
  title: 'Background instance started',
  text: 'This notification comes from a Lumo background plugin.'
}).catch(error => console.error(error.message));
```

Panels can call the same method after an operation, and background tools require write authorization. With the SDK, call `notifications.send({title, text})`.

Both fields are required, and the title must contain text after trimming. The host uses “Plugin name · Title” and limits the combined title to 1,024 UTF-8 bytes. Input text is limited to 64 KiB and display text to 500 UTF-8 bytes, truncated on a character boundary with an ellipsis. Delivery goes to the desktop’s notification center. The operating system controls banner display. This API requires a desktop client version that supports the permission.

### Message or wake the Lumo assistant

Declare `concierge.push`. Use `mode: "notify"` to append a plugin-attributed status card to the assistant session without running a model. Use `mode: "wake"` to queue an event for the assistant. Waking requires an explicit opt-in in **Settings → Lumo assistant**. Turning it off, disabling the plugin, or revoking its permission removes queued wakes before execution.

```js
const receipt = await window.lumo.invoke('concierge.push', {
  idempotencyKey: 'wecom-msg-20261222-001',
  mode: 'notify',
  title: 'New WeCom request',
  text: 'New product request: **improve CSV export performance**.',
  sourceRef: {
    label: 'Open the original thread',
    url: 'https://example.com/threads/001',
  },
  desktopNotify: true,
});
console.log(receipt.sessionId, receipt.messageId, receipt.deduplicated);
```

The SDK also exposes `concierge.push(request)`. The idempotency key is required and scoped to the plugin. Exact retries return the original receipt with `deduplicated: true`. A conflicting retry fails. Keep `title` within 160 characters and `text` within 32 KiB. Source URLs must use HTTP or HTTPS. The host permits ten notifications or three wakes per minute per plugin. Only request relevant workspaces with `workspaceIds`, treat event text as data, and use `sourceRef` to point to the original event. Check the receipt for `status` and optional `runId`; acceptance alone does not indicate completed work.

## 6. Read files in the current project

```js
try {
  const text = await lumo.invoke('workspace.read', { path: 'AGENTS.md' });
  document.getElementById('result').textContent = text;
} catch (error) {
  document.getElementById('result').textContent = error.message;
}
```

The path is relative to the currently linked, registered project. The plugin must remain enabled. The host normalizes paths and rejects references or symlinks that leave the project. The text limit is 2 MiB. For missing projects, missing files, or invalid paths, show the error and give the user a way to choose a project or retry. Render file text using `textContent`.

## 7. Write to the chat composer

```js
await lumo.invoke('composer.write', {
  text: 'Investigate the failing tests in this project. Explain the causes and propose a fix.'
});
```

The host writes a draft for the user to edit and send. The limit is 50,000 JavaScript characters per call. The default mode replaces text. Add `mode: "append"` to preserve the existing draft. Invoke this from an explicit user action and allow the user to choose their agent and permissions before sending.

From 0.1.14, `files` accepts up to eight attachments totaling at most 18 MiB. Pass a `name` and Base64 `data` without the data URL prefix. The host copies the files into the local conversation. It rejects delivery if the session changes or the plugin is disabled during the write. Draft and history contents are outside the API. Keep credentials out of attachments.

```js
await lumo.invoke('composer.write', {
  text: 'Implement the UI from the design annotations.',
  mode: 'append',
  files: [{ name: 'design-annotations.json', data: encodedJson }]
});
```

## 8. Store plugin data

```js
await lumo.invoke('storage.set', {
  key: 'preferences',
  value: { language: 'en', compact: true }
});
const preferences = await lumo.invoke('storage.get', { key: 'preferences' });
```

The host separates data by plugin ID and collection in the `plugin_records` table of `~/.lumo/host-runtime/host.sqlite`. Keys are limited to 500 bytes, each JSON value to 1 MiB, and common records to 8 MiB per plugin. Writes enforce quotas transactionally. Pass JSON-serializable values. `null` is a stored value, and `delete` removes the key.

Use `storage.list/delete/batch/stats` for listing, removal, transactional updates, and usage. Legacy JSON and WebView values can migrate, with old files kept for backup. Installed instances with the same plugin ID share storage on a client, while their memory and DOM are independent. Provide a reload action if a panel needs to refresh from storage. A restart or uninstall leaves stored data in place. Use dedicated credential storage instead of regular plugin preferences.

## 9. Layout, themes, and accessibility

| CSS variable | Purpose |
| --- | --- |
| `--surface` | Panel background |
| `--soft` | Secondary background |
| `--text` | Body text |
| `--muted` | Supporting text |
| `--border` | Borders |
| `--accent` | Accent color |
| `--on-accent` | Text on the accent |

```html
<style>
  .hint { color: var(--muted); line-height: 1.7; }
  .card { border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
</style>
```

The host applies basic styles for body, button, and textarea, and synchronizes its theme after load. Use the theme variables for all modes. Support narrow panels, accessible names, keyboard use, and focus states. Internal host messages and tokens are outside the plugin API.

From 0.1.14, use `surface.changed` to stop polling or drawing when the panel is hidden and resume when needed. Logic-only instances receive `visible: false`.

```js
lumo.on('surface.changed', ({ visible }) => {
  // Sync while visible so background requests do not use the quota.
});
```

## 10. Use React, TypeScript, or another framework

Mount the component from `panel.html`. Bundle JavaScript and dependencies into a single regular script (such as IIFE), set it as `entry`, inline CSS and small assets in the panel, and bundle framework dependencies instead of loading them from a CDN.

```ts
export {};
declare global {
  interface Window {
    lumo: {
      invoke<T = unknown>(method: string, args?: Record<string, unknown>): Promise<T>;
    };
  }
}
```

The host inlines the entry as a regular script. It does not resolve runtime ESM imports, npm dependencies, relative asset URLs, or `fetch('./file')` from the project source directory. Bundle Vite output that uses split chunks into one script before importing.

## 11. Lifecycle and isolation

Imported plugins start disabled. The desktop host gives each instance a separate native WebView, storage context, and loopback endpoint. The main workbench does not execute plugin scripts. Use `scripts/verify-plugin-isolation-native.mjs` to check macOS process separation and resilience to isolated failures. Verify Windows and Linux on those platforms. Browser preview uses separate MessagePorts and relies on the browser for process placement.

The plugin document runs inside an opaque-origin iframe with `sandbox="allow-scripts allow-forms allow-downloads"`. The initial handshake hands off a dedicated MessagePort. The trusted container sends messages through that instance’s local WebSocket. The native layer validates origin, endpoint, size, rate, and concurrency before dispatching by permission. Plugins have no direct Tauri API, workbench DOM, model credentials, or access to other plugins’ storage.

Each instance allows up to 16 pending requests, 64 inbound messages or 16 MiB of inbound traffic a second, and 9 MiB per message. The heartbeat is once per second. The host stops an instance after 12 seconds without a heartbeat, and connection setup times out after 15 seconds. Use the reload action after a fault. The host keeps accepted writes and task receipts without replaying them. The operating system, CPU, total memory, and privileged services remain shared.

| Instance | Startup | Lifetime |
| --- | --- | --- |
| Sidebar or tool panel | User opens it | Panel-owned. Up to six recently opened sidebar instances may be retained. |
| Logic-only background | After the workbench first renders | Hidden WebView until disabled or removed |
| Background agent tool | Authorized `plugin.command` call | Independent hidden WebView retained for later calls |

Closing the main window hides it. Background instances can continue. Quitting stops them and retains original receipts for verification after restart. The desktop host schedules tasks. Hidden native panels receive `surface.changed` and can pause drawing. Eviction, removal, disable, or unmount closes views and channels.

Local blob/data downloads can be exported to the system downloads directory with unique prefixes. External navigation, pop-ups, and direct network downloads are outside the plugin container. Call `preventDefault()` on local forms and use the SDK. CSP restricts external scripts, network access, and form submission. The marketplace verifies npm SHA-512 integrity and manifest consistency. Review the publisher, package contents, and declared permissions during installation.

## 12. Troubleshooting

| Problem | Check |
| --- | --- |
| Import fails | Select the folder containing `lumo.plugin.json`; check JSON, API version, ID, paths, and permissions. |
| An entry is missing | Enable the plugin, then check `contributes`, `panel`, and the entry label. |
| UI shows, but buttons do nothing | Verify the entry filename and classic script bundle. Catch and display errors. |
| A permission is missing | Add the required permission to the manifest and reimport and enable the plugin. |
| The client does not support a permission | Open **Settings → App update** and upgrade to a compatible version. |
| System notification accepted without a banner | Check the system notification center and Lumo’s notification and focus settings. |
| A tool’s notification call lacks write access | Check the `readOnly` declaration and authorization for this call, including write access to a scoped reference when required. |
| No workspace | Link the current chat to a registered project and retry. |
| Source edits have no effect | Reimport and enable the saved directory. Imports are snapshots. |
| Controls are hard to read in dark mode | Use the host’s theme variables and verify hover, disabled, and focus states. |
| Two panels disagree | Store drafts by plugin ID and give each instance a reload action. |
| Relative assets or modules fail | Inline assets and bundle a single classic entry script. |
| Storage rejects a write | Check JSON serialization and byte limits or the plugin quota. |

For local development, run `pnpm run desktop` and inspect the WebView console in an approved development environment. Show readable errors to plugin users.

## 13. Verify and release

- Check initial import, enable, disable, re-enable, and declared permissions.
- Verify sidebar and tool entries land in the expected locations, and check icon loading. Exercise pure logic instances without visible entries.
- Test authorized background tools with the panel closed. Use a real desktop to test notification delivery.
- Check light and dark themes, narrow toolbars, keyboard navigation, and focus.
- Verify missing projects and files, empty and long inputs, and storage errors.
- Exercise explicit draft writes and check persistence after a restart with more than one instance.

Use **Import plugin** during development and npm plus the marketplace for distribution. Desktop installers do not bundle marketplace plugins. Keep dependencies, credentials, private project data, and caches out of the release package.

## 14. Working example: Knowledge Space

See `plugins/knowledge-studio` for navigation, import, local retrieval, reference material, and a chat workflow.

```js
const collections = await lumo.invoke('knowledge.list');
const { results, mode, notice } = await lumo.invoke('knowledge.search', {
  paths: collections.map(item => item.path),
  query: 'How do I investigate sign-in failures?'
});
```

```js
const paths = await lumo.invoke('knowledge.pickSources', { directory: false });
if (paths.length) {
  const collection = await lumo.invoke('knowledge.save', {
    name: 'Product materials',
    sources: [{ kind: 'files', paths }]
  });
}
```

`knowledge.list` returns registered shared and project collections with name, path, and sources. `knowledge.search` accepts only those registered paths, limits each query to 500 characters, and returns up to eight results. Scores rank results. Check the actual excerpts for relevance.

`knowledge.save` supports `files`, `directory`, `website`, and `text` sources. File or directory authorization comes from the current run’s host picker or the collection’s existing sources. The host imports a website using `url` and `maxPages` (1–100). Use `text` for plain text. Pass an existing `path` when updating a collection. Provide real progress and prevent duplicate submissions while indexing is running.

## 15. Package, publish, and update with npm

Plugins are distributed through the official public npm registry. Lumo’s service records publisher, manifest, version, digest, review, and official listing status. A publisher account is required to submit plugins. Desktop, mobile, and marketplace users can use the apps and install plugins without signing in.

Copy the publisher ID from the publisher console into `package.json`.

```json
{
  "name": "@your-name/lumo-knowledge",
  "version": "1.0.0",
  "files": ["lumo.plugin.json", "panel.html", "index.js", "README.md"],
  "lumo": {
    "publisherId": "publisher-id-from-the-console",
    "manifest": {
      "apiVersion": 1,
      "id": "your-name.knowledge",
      "name": "My knowledge plugin",
      "version": "1.0.0",
      "description": "Knowledge search and notes",
      "permissions": ["knowledge.read", "storage"],
      "panel": "panel.html",
      "entry": "index.js"
    }
  }
}
```

The packaged `lumo.plugin.json` must exactly match `lumo.manifest`. The manifest, package, and submitted versions must agree.

1. Verify the local import and inspect `pnpm pack --dry-run`.
2. Run `pnpm publish --access public`.
3. Submit the exact package name and version in the [publisher console](/console).
4. Lumo verifies registry metadata, ownership, integrity, the packaged manifest, and file limits. Releases cannot be overwritten.
5. Approved versions appear in the catalog. A reviewer can mark an official plugin. Rejected and withdrawn versions are omitted from the public index.
6. In the desktop marketplace, users review permissions before downloading. Lumo downloads over official npm HTTPS and skips lifecycle scripts.

Package limits are 12 MiB compressed, 32 MiB unpacked, and 2,000 entries. `lumo.plugin.json` and `package.json` are each limited to 64 KiB, the panel and script to 2 MiB each, and the icon to 128 KiB. Use relative regular-file paths. Installed packages live at `~/.lumo/plugins/<id>/`, and reinstalling the same ID keeps plugin data. Updates require a user check and confirmation. Private registry configuration, payment, phased release, and offline rollback are not available.

## 16. Shared SDK and repository development

The repository uses pnpm workspaces. The desktop, site, server, admin, and mobile apps are under `apps/`. `packages/plugin-sdk` provides typed host calls.

```ts
import { knowledge, composer } from '@lumo/plugin-sdk';
const collections = await knowledge.list();
const response = await knowledge.search(collections.map(item => item.path), 'Release process');
await composer.write(response.results.map(hit => hit.text).join('\n'));
```

Use the workspace dependency when developing in the repository. Bundle the SDK and framework into the plugin’s IIFE. External plugins can call `window.lumo.invoke` directly or bundle the SDK from the repository source.

## Build Knowledge Space locally

```bash
pnpm install --frozen-lockfile
pnpm --filter @lumo-app/knowledge-studio run build
pnpm --filter @lumo-app/knowledge-studio run test
```

The build bundles TypeScript and styles into `plugins/knowledge-studio/index.js` and `panel.html`. Import that directory in the desktop client and enable it. Check the archive before publishing; prepack rebuilds the files.

```bash
pnpm -C plugins/knowledge-studio pack --dry-run
```

The editor in `src/editor.ts` uses `@lumo/document-editor` and bundles Marked and DOMPurify for legacy Markdown imports. Saves keep rich-text JSON and compatible Markdown. New shared knowledge collections go to `~/.lumo/knowledge/` with the same index agents use. Notes and drafts use private plugin storage with a 200,000-character limit and autosave after roughly 400 ms. Notes are user-managed content. Send a note to the composer or import it as a knowledge document to use it with an agent.

## Execution analytics service (Lumo 0.1.11)

The execution analytics plugin uses a JavaScript Web Worker inside the client WebView. It does not start a separate language process.

- `execution.read` allows `execution.catalog` to list redacted Lumo sessions and `execution.journals` and `execution.journal.read` to page through execution metadata.
- `execution.history` allows read-only access to supported tool history through `execution.history.roots/list/read/table`.
- `execution.projects` lists registered projects and allows `execution.project.status/grant/revoke/read/write` to manage access to supported project conventions and configuration. A write must include the current `expectedHash`.
- `storage` stores the plugin’s settings, backup information, and repair history.

The host checks enabled state and permissions on all calls. Log reads are limited to 512 KiB. Configuration writes check project authorization, paths, symlinks, and hashes, and replace files atomically. The history API reads only allowlisted tables and does not execute arbitrary SQL or shell commands. The plugin parses and analyzes data and composes suggestions in JavaScript. Replace legacy plugins with their JavaScript releases because external runtime manifests are no longer supported.

## Figma design bridge

`plugins/figma` is the Design plugin. It adds a right-pane tool and declares agent tools and composer references. The host communicates with the official Figma API. Grant `figma.read` for these methods.

| Method | Arguments | Result |
| --- | --- | --- |
| `figma.status` | `{}` | `{connected, name}`, without the token |
| `figma.connect` | `{token}` | Verify the account and save the connection locally |
| `figma.disconnect` | `{}` | Remove the local connection for this plugin |
| `figma.file` | `{fileKey}` | File information, pages, and top-level layers at depth 2 |
| `figma.nodes` | `{fileKey, ids, version?}` | 1–12 nodes and their descendants |
| `figma.render` | `{fileKey, nodeId, format?, version?}` | Base64 `data`, MIME type, node ID, and format |
| `figma.renders` | `{fileKey, ids, format?, version?}` | Results for 1–12 nodes as `{images, errors}`, keyed by node ID |

The preview defaults to PNG and also supports SVG. Personal access tokens require `current_user:read` and `file_content:read`. An account needs permission to view the file, even for public share links. The host stores tokens in per-plugin local credential files with directory and file modes 0700 and 0600. These credentials stay out of plugin preferences, conversations, and servers.

The host contacts only the official API and allowed Figma image sources, rejects redirects, and downloads images without the API token. Limits are 12 MiB for design JSON and 8 MiB for PNG or SVG. Respect the retry time reported for rate limits.

Select pages and layers, preview them, and add annotations in the Design panel. Sending a reference to the conversation appends a scoped reference and an instruction draft. Nodes, images, and full annotations are fetched on demand. Node data preserves variable bindings and complex properties. A preview does not guarantee a production-ready recreation. The plugin refreshes file structure on explicit sync, and reuses cache when switching pages. The host caches by credential for an hour or a day for pinned versions. It respects `Retry-After` for HTTP 429 and labels retained snapshots as cached.

## Design references and on-demand agent tools

An interactive panel can send a design context reference using `agent.attachContext`. Reference IDs identify a user-selected resource. The host attaches the reference to the current session so the agent can discover allowed tools rather than embedding the entire source tree in a prompt.

```js
const reference = await lumo.invoke('agent.attachContext', {
  label: 'To-do app / Home',
  scope: { fileKey, nodeId },
  dataKey: 'annotations:' + fileKey + ':' + nodeId
});
await lumo.invoke('composer.write', {
  mode: 'append',
  text: `Implement this page. Use the plugin tools to inspect design reference ${reference.id}.`
});
```

Use a user action to attach context to a draft. Preserve the access mode and origin of the reference.

```js
await lumo.invoke('agent.attachContext', {
  compose: true,
  label: 'App design / Sign-in button',
  scope: { fileKey: projectId, projectId, nodeId, access: 'write' },
  dataKey: 'studio:' + projectId
});
```

Attaching context requires `agent.tools` and an active conversation. A session can store up to 32 references. A Figma reference binds the plugin, file, node, and storage key; registering the same node again reuses its reference ID. One-step registration with `compose: true` requires `composer.write` and `design.read`, plus `design.write` for a write reference. The draft chip stays pending until the host records the grant. Failure removes the chip and shows a message. The message stores `design:<reference ID>` in `mentionIds`. Read navigation requests with `designReference.read`, and preserve unsaved changes when asked to navigate.

Measure selection-to-roundtrip and host chip paint or save with `lumo.design-reference.roundtrip`, `lumo.design-reference.chip-paint`, and `lumo.design-reference.persist` in the performance panel. Browser test timing is distinct from native disk timing.

`contributes.tools` accepts 1–16 entries with unique 1–48 character ASCII letter, digit, and underscore names, and non-empty descriptions up to 2,000 UTF-8 bytes. Methods can declare `plugin.command` or a host method.

| Method | Permission | Purpose |
| --- | --- | --- |
| `figma.nodes` | `figma.read` | Read authorized Figma nodes and descendants. |
| `figma.render` | `figma.read` | Read a preview of an authorized node. |
| `storage.get` | `storage` | Read the reference’s `dataKey`. |
| `design.document` | `design.read` | Read the linked local design and its revision. |
| `design.preview` | `design.read` | Render a linked page or node. |
| `design.edit` | `design.write` | Edit with a revision and command ID. |
| `design.history` | `design.write` | Undo or redo in the authorized project. |

The user’s selected resource and scope govern subsequent reads and writes. Use the host’s resource records to resolve a reference, then handle changes in permissions or revision in the panel. For a large document, read relevant pages or child nodes on demand. Report changed or unavailable resources and let the user choose another reference.

## Agent tool runtime

Declare a command in `contributes.tools` with a unique name, description, method, scope, read-only status, and input schema. A `plugin.command` tool is handled by the background entry. The gateway validates the input against the manifest and the runtime provides authorized session or reference context. Use a suitably narrow scope. Design edits still require a writable reference.

```json
{
  "name": "calculate",
  "method": "plugin.command",
  "scope": "session",
  "command": "calculate",
  "readOnly": true,
  "description": "Multiply the input by 2",
  "inputSchema": {
    "type": "object",
    "properties": { "value": { "type": "number" } },
    "required": ["value"],
    "additionalProperties": false
  }
}
```

```js
import { tools } from '@lumo/plugin-sdk';
if (tools.isRuntime) {
  tools.handle('calculate', async (input) => ({ value: input.value * 2 }));
}
```

Tool command names may use 1–80 ASCII letters, digits, and `._-`. `inputSchema` must be an object schema within 16,000 serialized UTF-8 bytes. Default reference scope requires a current session reference, and writes also require `scope.access: "write"`. Session scope accepts `{commandId, input}` from the active unarchived session. The host treats capabilities as writable unless `readOnly: true` is declared. Migrate the legacy `contributes.agentTools` declaration to `contributes.tools`.

Handlers receive `{scope, reference, sessionId, commandId}` alongside the validated input. In session scope, `reference` is empty and scope identifies the session, scope type, and access mode. Register a user-confirmed plugin resource with `agent.attachContext`, its label and data key, and `scope: {kind: "plugin", resourceId, access: "read"}` or an explicitly authorized write scope. API calls from tools still require each API’s permission.

Load tools only as needed. Register handlers before runtime readiness and keep handler results small and serializable. Support cancellation or stale-scope errors when the host revokes authorization. Use the effective tool-catalog result for current availability.

The `plugin_jobs` host table stores requests and results and replaces the older `plugin-tools.sqlite` store. Unclaimed requests expire after 45 seconds. Accepted requests without a receipt remain pending verification, and a matching retry returns the original result rather than executing again. Expired background runtimes reinitialize. Stopped processes or accepted operations may leave an unknown outcome. Results are limited to 8 MB. Completed receipts stay for up to seven days, with 1,000 stored records and uncertain ones retained for inspection.

Design persists edits through native `design.document/edit/history` and uses `export` for conversions. Native layout resolves flex layout, wrapping, alignment, sizing, gap, padding, size bounds, and positioning. `lastEdit` records source, command ID, revision, and changed nodes. Tool export returns Base64 up to 5 MB. Use the system save dialog for larger exports.

## Unified client storage (0.1.27)

Use versioned, named collections for records. The host supports `get`, `set`, `list`, `delete`, `batch`, and `stats`. Batch checks quotas and commits updates together. Lists use bounded pages. Each plugin can access only its own data. Namespace by purpose and keep sensitive or potentially large data in the appropriate host service.

```js
import {storage} from '@lumo/plugin-sdk';
const drafts = storage.collection('drafts');
await drafts.set('requirement-42', {title:'Shared task board', document:{type:'doc', content:[]}});
const draft = await drafts.get('requirement-42');
const page = await drafts.list({prefix:'requirement-', limit:50, offset:0, includeValues:true});
await storage.batch([
  {type:'set', collection:'notes', key:'review-42', value:{approved:true}},
  {type:'delete', collection:'drafts', key:'requirement-42'},
]);
const {records, bytes, quota} = await storage.stats();
```

List takes `{collection?, prefix?, offset?, limit?, includeValues?}` and returns `{items,total}` with pages of up to 100 records. Lists default to key, record ID, bytes, and update time. Request values explicitly. Batch is atomic across up to 100 writes or deletes. The default collection is `default`. Specialized requirements, design, and knowledge stores have separate limits. Legacy browser localStorage values migrate on read and are removed after a successful migration or a write or deletion that supersedes them.

Legacy updates are transactional and save their migration receipts, retaining backups. The host can read and write records for old hashed keys even if their original names are unknown. Such list entries can have `key: null` and a `recordId`. The next write backfills the name. A deleted migrated record does not reappear from the old files.

Media, exports, and knowledge source lists remain in client resource directories. Network caches can be cleaned. System-keychain Figma credentials remain in the keychain. Plugin package updates leave the host database intact. Back up newly created data before reverting the client and avoid editing the same data from mixed versions at once.

## Requirements Workspace API (0.1.27)

Use `requirements.read` and `requirements.write`. Add `session.read` for the current conversation and `storage` for draft persistence. `context.read` returns the current session ID, name, and surface. Context switches emit `context.changed`, and completed UI changes emit `requirements.changed`. The right tool opens a linked requirement. The sidebar provides a paginated workspace across records.

The methods are `requirements.list/get/bound/create/edit/comment/resolve/status/bind/archive`. Panels and agents share a database transaction path. Use a unique `commandId` and the current `expectedRevision` for writes, except that create does not require a revision. Retries with the same command are idempotent. Comments can reference a UTF-16 range `{from,to,quote}` and `documentRevision`, reply via `parentId`, specify work type with `kind`, and link execution or an artifact via `runId` and `artifact`. Status changes require a note and follow adjacent workflow stages or explicit rework. Activity stays in history.

`contributes.tools` exposes agent tools through the catalog without preloading requirement documents. Each use checks the plugin’s state, permissions, and session. The manifest’s schema governs validation. See the [Requirements Workspace manifest](https://github.com/bubugx/lumo/blob/main/plugins/requirements/lumo.plugin.json).

### Link requirements to sessions and projects (0.1.29)

`requirements.targets` requires read and session permissions. It returns eligible session IDs, names, and workspace IDs plus project IDs and names. It does not expose messages or paths. Removed or archived targets cannot gain links.

For create, pass `sessionIds` and `projectIds`. Empty arrays create an independent requirement. If omitted, creating from a conversation defaults to its current session. `get` returns `associations`. `bind` atomically replaces a requirement’s links when both arrays are supplied. Empty arrays clear links. Passing only ID, revision, and command associates the current session. `unbind: true` removes only that direct link. `selectOnly: true` chooses an existing association for default display.

`bound` returns the preferred requirement and a summary list of unarchived direct and project links. The right panel lets users switch and retain their preferred item. Legacy links migrate with receipts and do not reappear after unlinking. Unlinking retains the conversation, project, document, and discussion. Revisions, idempotency, and transactions still apply.

## Collaboration visualization API

With `session.read`, an interactive panel can call `collaboration.snapshot` for the active role conversation. It returns `null` in an ordinary chat or without a current conversation. Version 2 provides `{version, availableRoleCount, session, roles, run, activities, messages, resources}` and preserves version 1 fields.

- `availableRoleCount` is the catalog size. `roles` contains actual participants and their IDs, names, and colors.
- `run.selectionMode = "auto"` represents automatic role selection. Older sessions without it keep their original membership meaning.
- `run.context` describes the shared record policy and count, and `run.tasks[].contextSources` records the context actually supplied at dispatch. Tool activity may show further recall. Later outputs do not become earlier inputs.
- `run.planning` provides `kind`, `complexity`, `brief`, `reason`, and `reviewerId`. `run.coordinatorId` identifies the coordinator. Use task stages and states to render actual progress.
- Tasks contain role, title, stage, state, dependencies, handoff sources, wait reason, and message ID. Display omitted relationships when counts exceed the bounded arrays. A handoff input is distinct from a scheduling dependency.
- Use recorded timeline events to calculate running time and render playback. Stop at the selected event’s time. Older sessions can use message `time` and `finishedAt` when available. Mark unknown values and avoid showing current planning or future completions in a past frame.
- `run.requirements` is the acceptance checklist. `run.review.checks` carries evidence. Message `health` describes actual waits and reconnects. Effective model, provider, and reasoning settings appear only when the CLI supplied them.

Messages contain public execution text, role and mention identity, task identity, times, and tool names and status. Private prompts, thinking, credentials, parameters, and full tool output are outside the API. The host checks current permissions on every read and rejects calls from background tools.

From 0.1.47, `resources` describes real linked plugin artifacts, with `key/pluginId/pluginName/kind/id/title` and applicable requirement numbers, status, revisions, updates, and association. The list follows current session or project links, design references and ownership, and session deployment records. It drops archived or unauthorized entries. It carries metadata rather than body, layer tree, scripts, output, or credentials. During replay, label resources as current.

Interactive panels can open an exact source with `collaboration.openResource({key})`. The host checks the current session and grant, and the target plugin declares `contributes.resourceNavigation: true`. If this capability is absent, report the required update. In the target, read `resource.read` on mount and on `resource.changed`. The result carries the session resource and `focusRevision` or `null`. Use the corresponding requirements, design, or deployment read permission. Discard obsolete asynchronous loads and preserve unsaved changes. Resource navigation opens a source without changing its business data.

Respond to `collaboration.changed` with coalesced refreshes. Pause playback or rendering when hidden. Describe the access to current conversation execution text alongside `session.read` at installation.

Role agents can load the separate `team_context` MCP module to search and read shared records, with at most eight hits or 6,000 Unicode characters per page. It returns `revision`, `fingerprint`, and `nextOffset`. A workflow revision can change with status updates. Use the fingerprint to detect content changes. Available records include objective, roles, brief, history, requirements, tasks, artifacts, outcomes, and guidance. The host uses the current execution’s session and team and rejects reads with ended execution credentials.

The host’s `team_collaboration` tool module handles assignments between teammates. With team collaboration enabled, Lumo Assistant and agents running a bound team task can use the module within their respective access scopes. A panel’s `session.read` permission provides access to a conversation snapshot. See [Team task management and assignment (Beta)](https://lumo.org.cn/docs/guide/team-tasks).

## Shared document editing (client 0.1.30+)

Requirements and Knowledge Space share `@lumo/document-editor`. React embeds `useDocumentEditor` and `DocumentEditor`. DOM plugins can call `mountDocumentEditor`. Persist complete rich-text JSON. Markdown works for old imports and compatible exports. Use stable role IDs for comment tags in `RoleInput`.

| Method | Permission | Behavior |
| --- | --- | --- |
| `editor.context` | `editor.ai` | Model and role IDs, display names, and defaults without keys or chat content |
| `editor.assist` | `editor.ai` | User-initiated selection or document assistance, with up to six history items and 100,000 characters of reference |
| `editor.asset` | `storage` | Put, read, or import isolated image or video assets, capped at 24 MB per file and 512 MB per plugin |
| `composer.write` | `composer.write` | Write text and validated mentions to the current draft for user confirmation |

Preview AI suggestions before applying them. Stale edits are rejected when the document changes. Delegate agent tool work through the main conversation. Public HTTP(S) media imports validate addresses and redirects. In the sandbox, the editor uses data or blob media and stores asset IDs in documents.

Requirement reads include workflow, tags, assignees, planned and actual dates, and anchored mentions. Chat references allow an agent to look up authorized content on demand. The editor supports workflows with 2–20 states and explicit `terminal` flags, with transitions checked by the host.

## First render and troubleshooting

The host shows when a plugin opens and reads data. It presents content after initial host requests and the panel’s first render. After eight seconds it offers a wait explanation and reload. Script failures have a separate error state. The initial document inherits the theme, and plugins should report background loading they initiate themselves.

Read operations use live authorization and do not wait for a full session save. Write operations still synchronize authorization snapshots. `context.read` and `collaboration.snapshot` register lightweight metadata. Use `Promise.all` for independent initial reads. Stream-driven invalidations may be coalesced over 100 ms, excluding responses and ordered stream data.

Hosted plugin code loads on demand from the installation directory after validating enabled state and manifest. Original embedded code is kept for legacy or missing installs. Startup logs include `plugin_ready`, `plugin_first_request`, and `startup_*` timings with no body or parameters. Check `scripts/verify-client-startup.mjs` and `scripts/verify-plugin-panels-native.mjs` for native verification.

Conversation startup limits initial message and tool rendering. Earlier items can be expanded at the top, and memory source jumps reveal the target automatically. Full history remains available for save, retry, and rollback. Test startup feedback separately from actual content readiness. Use `node scripts/verify-plugin-startup.mjs` for delayed host operations, concurrent reads, write deduplication, and retry. Set `LUMO_QA_WEBKIT=1` for WebKit. Use `scripts/verify-plugin-loading.mjs` for native integration.

### Composer references

Declare user-searchable reference sources under `contributes.composerReferences` with `id`, `label`, and `source: "storage"`. Declare `storage` permission. The source ID starts with a letter or digit, allows letters, digits, dots, hyphens, and underscores, and is limited to 64 bytes.

For example, declare `{"id": "briefs", "label": "Project briefs", "source": "storage"}` and publish records with the SDK.

```js
const briefs = storage.collection("composer.briefs");
await briefs.set("release-plan", {
  title: "Release plan",
  description: "Release date, participants, and acceptance steps",
  text: "The full brief",
});
```

The host searches by entry ID, title, and description. It reads the latest text when the user sends the message, up to eight references and 20,000 characters per item, marking truncation. Update the same ID to revise a brief and delete it to remove the result. Requirements and Design use native data sources. From a user action, `composer.write("", {mode: "append", references: [{sourceId: "briefs", itemId: "release-plan"}]})` can add a plugin reference to the current draft with `composer.write` permission.

## Unified tool gateway for agents, the client, and plugins

The `@lumo/plugin-sdk` `tools` interface supports gateway consumers and providers. Agents use the four MCP entry points. A plugin can call `tools.search/load/read/call` against the same catalog, validation, and execution. The gateway registers plugin tools directly. The internal `tools.respond` sends receipts for claimed tasks.

Declare `tools.read` for tool discovery and reads. Declare `tools.call` and obtain user approval for writes. The permissions are opt-in and independent of `agent.tools`, which lets the plugin provide tools.

```ts
import { tools } from '@lumo/plugin-sdk';

await tools.search({ query: 'resources' });
await tools.load({ module: 'resources', tools: ['resource_list', 'resource_create'] });
const result = await tools.call({
  module: 'resources',
  tool: 'resource_create',
  commandId: 'create-review-skill-v1',
  arguments: {
    kind: 'skill', name: 'review-guide',
    content: '---\nname: review-guide\ndescription: Review changes\n---\nRead the connected code and verify the result.',
  },
});
if (result.isError) throw Error(result.content.filter(x => x.type === 'text').map(x => x.text).join('\n'));
```

Plugins without the SDK can use the same arguments with calls such as `lumo.invoke("tools.search", {query: "resources"})`. A load call can request up to eight tools. Each consumer can load up to 24 tools across four modules. A panel uses its current session and a background call uses its source session. Both are isolated by plugin and session, with background loading also isolated by source call. Read or call receipts use MCP fields such as `isError` and `content`.

For plugin `tools.read` and `tools.call`, provide an outer `commandId` of 1–160 UTF-8 bytes. If the called tool’s schema has its own `commandId`, provide that separately in `arguments`. If a write’s outcome is uncertain, check the affected resource and retain the original operation ID and arguments. Use `resources`, `roles`, `workflows`, `task_inbox`, `schedules`, and `sessions` for their respective host data. Creating a session leaves it idle and does not navigate the frontend. Find plugin-provided tools by their actual search results in `plugin:<installation ID>` modules.

`task_inbox_propose` inherits project and executor from the source session. Reuse `requestId` for the same proposal. Use the five task stages and provide evidence for running, review, and done. An execution session for a scheduled task may propose a clarification or ready task for user confirmation. Receipts include `id`, `state`, and `stage`.

To provide a regular tool for any authorized consumer, declare it in `contributes.tools`:

```json
{
  "name": "summarize",
  "description": "Summarize the supplied text",
  "method": "plugin.command",
  "scope": "session",
  "command": "summarize",
  "readOnly": true,
  "inputSchema": {
    "type": "object",
    "properties": { "text": { "type": "string", "maxLength": 20000 } },
    "required": ["text"],
    "additionalProperties": false
  }
}
```

Register the handler with `tools.handle('summarize', async (input, context) => ...)`. A read-only handler can delegate only reads. Keep specific resource permissions for reference-scoped tools. The host supplies session, source execution, trace ID, parent call, and read-only constraint. Repeated tool paths and chains deeper than eight are rejected. Host authorization ends when the source run, plugin enablement, or user authorization ends.

Use `tools.graph({traceId, offset: 0, limit: 50})` or agent tool `gateway_graph` to get `nodes`, `edges`, `items`, and `total` for the current session. Metadata includes consumers, tools, providers, parent IDs, results status, and timing. The private host database keeps metadata and receipts and evicts completed entries under a 30-day retention policy. Unresolved running records stay available for checks.

Separately configured third-party MCP servers keep their original transport and OAuth. The gateway does not expose those credentials. Plugin installation, activation, and UI layout are host management actions.
