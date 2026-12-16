---
name: find-skills
description: Discover and install skills from online skill repositories and the open skills.sh ecosystem. Use when users ask to find, install, or extend capabilities with a skill, or when their task calls for a missing reusable skill.
---

# Find Skills

Adapted from [Vercel's open source find-skills](https://github.com/vercel-labs/skills/tree/main/skills/find-skills), under the MIT license. The complete original skill is in [references/upstream-SKILL.md](references/upstream-SKILL.md); the pinned revision is in [UPSTREAM.json](UPSTREAM.json).

This skill discovers skills in **online repositories**, using the same skills.sh index as `npx skills find`. In Lumo, use the native `skills` tools for discovery and installation. They preserve complete packages in the Lumo shared resource directory.

## Discover a skill

Identify the domain and task, then search `skills` with `lumo_tools.tools_search` and load the needed tools with `tools_load`.

Use `tools_read` to call `skills_search`, for example:

```json
{"query":"react performance","limit":5}
```

Choose specific search terms; translate Chinese task descriptions into useful English ecosystem keywords when appropriate. Try related keywords if necessary. Search results include the repository, skill name, and source link. The main index includes community repositories. If skills.sh is unavailable, results explicitly identify a narrower fallback that reads the public GitHub catalogs of Vercel, Anthropic, and OpenAI. A connection failure is not evidence that no skill exists.

Inspect a relevant candidate with `skills_inspect` using its `source` and `skill`; pass `path` when supplied by a fallback result. This reads the actual SKILL.md and package file list at a resolved commit, along with the repository's stars and license. Judge suitability from the contents and dependencies, using popularity and repository reputation as supporting evidence. Do not claim unreported install counts, trust, or capabilities.

## Install and use

If the user asks to find and install, or has authorized installing suitable skills for their task, continue directly through inspection and installation. A request only to compare or recommend skills does not authorize installing them. Report progress while searching and downloading.

Use `tools_call` to call `skills_install` with the inspected `source`, `skill`, `path`, and exact `commit`:

```json
{"source":"anthropics/skills","skill":"frontend-design","path":"skills/frontend-design","commit":"<commit returned by skills_inspect>","scope":"project"}
```

The default scope is the current project: `.lumo/skills/<name>/SKILL.md`. Use `scope: "global"` only when the user requests global installation; that uses the Lumo shared library returned in the receipt. Keep scripts, references, assets, and package dependencies together. Follow an explicitly requested destination if one is given; the native installer supports the two Lumo scopes, so use another available installer with an explicit destination for other paths.

Lumo's native installer reuses identical packages and keeps changed or conflicting packages separate. It does not execute downloaded scripts. Read the returned SKILL.md and only the supporting resources needed for the task, then continue the user's original work. Report the actual installed path and source. A successful download alone does not establish that external runtimes, credentials, or services required by that skill are ready.

## CLI compatibility

Outside Lumo, the upstream workflow uses `npx skills find <query>` and `npx skills add <owner/repo@skill>`. In Lumo, use the native tools above: the upstream `-g` installation defaults target other agents' directories. Do not run the upstream global install command with an implicit destination.

If no suitable skill is found, report the search coverage and continue the authorized task with the available capabilities. Skill discovery should support the user's task; ordinary questions that need no additional skill can be answered directly.
