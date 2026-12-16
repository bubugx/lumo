What this change does: Lumo imports readable Agent history as independent local conversations. Users can search and open the imported messages, then continue the task through Lumo's current context preparation flow.

This second review, completed on 2026-12-16 in Asia/Shanghai, found the issues below and fixed them. It replaces the earlier report that found no blocking issue. The scope is the history import feature and its connected code, not unrelated work in the same checkout. The expected load is one desktop user, batches of up to 100 sessions, and other Lumo tasks running at the same time.

**Must fix:** All findings in this group are fixed.

1. **An abandoned Pi branch could edit the active conversation** (`apps/desktop/src-tauri/src/agent_history/parse.rs`)
   - **What this is:** Pi stores branches and later context edits in an append-only log.
   - **Problem:** An edit was applied while reading the log, before selecting the active branch. An edit on an abandoned branch could replace a shared ancestor's answer in the imported active conversation.
   - **Fix:** Keep bounded edit records, select the branch, then apply only edits on that branch. The regression test checks both an abandoned edit and a kept edit.
   - **If we skip it:** Lumo can continue a task using content from the wrong branch.

2. **ACP history could include another session's messages** (`apps/desktop/src-tauri/src/engine_history.rs`)
   - **What this is:** ACP Agents replay history through session update notifications when a session is loaded.
   - **Problem:** The capture accepted updates without checking their session ID. It also accepted a load response that named a different session.
   - **Fix:** Capture only the requested session and reject a conflicting load response. Two tests use a real local child process to exercise both cases.
   - **If we skip it:** Unrelated conversation content can appear in the imported task and its next model context.

3. **Old OpenCode history could read outside its store** (`apps/desktop/src-tauri/src/agent_history/files.rs`)
   - **What this is:** The old file layout uses session and message IDs to find child JSON files.
   - **Problem:** An ID such as `../../outside`, or a linked child directory, could make the importer read unrelated local JSON files.
   - **Fix:** Require a single normal path component and reject linked store directories. A regression test covers both path traversal and a linked directory.
   - **If we skip it:** A crafted history file can cause unrelated local data to be copied into a conversation and later sent as context.

4. **Codex rollback events were ignored** (`apps/desktop/src-tauri/src/agent_history/parse.rs`)
   - **What this is:** Older Codex rollouts can retain an event that removes the last user turns.
   - **Problem:** The importer skipped all such events and kept the abandoned turns.
   - **Fix:** Track explicit user-turn boundaries and remove the rolled-back suffix. Reject records whose rollback boundary cannot be confirmed. A test checks removal, retry, and unique message IDs.
   - **If we skip it:** A continued task can use questions and answers that the user already removed.

**Should fix:** All findings in this group are fixed.

5. **Some readers had no total input bound** (`apps/desktop/src-tauri/src/agent_history/files.rs`, `apps/desktop/src-tauri/src/engine_history.rs`)
   - **What this is:** Old OpenCode sessions span many files, and protocol lists can span many pages.
   - **Problem:** A limit on each individual file or on page count still allowed the combined read to retain too much data.
   - **Fix:** Share a 64 MiB and 50,000-entry budget across legacy files. Bound protocol lists to 64 MiB and 10,000 entries. Tests check exhausted shared budgets and an oversized protocol page.
   - **If we skip it:** Large or malformed histories can consume excessive memory before normal transcript limits apply.

6. **OpenCode content order and message times could change** (`apps/desktop/src-tauri/src/agent_history/files.rs`, `apps/desktop/src-tauri/src/agent_history/databases.rs`, `apps/desktop/src-tauri/src/agent_history/parse.rs`)
   - **What this is:** OpenCode stores ordered content parts in separate files or database rows, with message times in metadata.
   - **Problem:** Legacy parts used filesystem enumeration order. Database decoding could discard the row's message time, and nested file timestamps were not read.
   - **Fix:** Sort legacy filenames and preserve database and nested message times. Tests check part order and distinct timestamps.
   - **If we skip it:** Imported messages can display content in the wrong order and show incorrect times.

7. **A malformed DSH user event could panic** (`apps/desktop/src-tauri/src/agent_history/parse.rs`)
   - **What this is:** DSH user events wrap a message object in a data field.
   - **Problem:** The parser wrote a role into that value without checking that it was an object. A string value caused a parser panic instead of a normal read error.
   - **Fix:** Validate the object before assigning the role. A regression test checks malformed input.
   - **If we skip it:** One malformed source can abort the import worker and return an internal task error.

8. **A parser fix could not repair an earlier import** (`apps/desktop/src-tauri/src/agent_history.rs`)
   - **What this is:** Import receipts prevent the same source revision from creating duplicate conversations.
   - **Problem:** The receipt did not include the conversion version. An unchanged source still matched its old receipt after a parser fix, so the user could not import a corrected copy.
   - **Fix:** Include the conversion version in both receipt and session identities. A test creates a legacy receipt, imports a corrected new copy, checks that the old copy survives, and checks that another retry is skipped.
   - **If we skip it:** Users who imported an affected history remain stuck with the earlier conversion despite upgrading the code.

Four new regression cases were run against the previous implementation and failed: the Pi branch edit, OpenCode path traversal, foreign ACP notifications, and a conflicting ACP load response. After the fixes, 50 history and context tests passed. A separate engine regression run passed 40 tests; 10 tests that require real accounts or model calls remain ignored.

The earlier frontend checks passed 27 session/history tests, TypeScript, and the production build. The functional fixes change Rust import code and the local protocol test peer. Later UI refinements adjust spacing, show only installed Agents, and explain project destination labels. Native automation passed again for all 17 source samples, ACP/Codex/ZCode history, import receipts, persistence, unchanged source bytes, and continuation with imported context. It also checks the installed-only picker, clearing old history when no Agent is installed, and project names with directory descriptions. The ACP peer sends an unrelated session's update during each load to verify the filter. Application build and launch checks are recorded in the companion QA report.

The latest full desktop TypeScript check, frontend production bundle, native automation, and macOS application bundle all passed. The feature review does not certify unrelated changes elsewhere in the checkout.

Verdict: Ship.

Not checked: Every vendor's real account and CLI version, private or cloud-only history, full attachment migration, native runtime restoration, background or bidirectional sync, and Windows/Linux UI behavior. The native automation uses format samples and local protocol peers. Offline Codex rollbacks without explicit user-turn markers are rejected, not guessed.
