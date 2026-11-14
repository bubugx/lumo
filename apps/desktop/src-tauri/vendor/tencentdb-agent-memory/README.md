# TencentDB Agent Memory adaptation

Upstream: https://github.com/TencentCloud/tencentdb-agent-memory
Reviewed package version: 0.3.6, retrieved 2026-11-10. MIT license: docs/third-party/tencentdb-agent-memory-LICENSE.txt.

Lumo reuses the L1 extraction system prompt from src/core/prompts/l1-extraction.ts, ports reciprocal rank fusion (k=60) from src/core/store/search-utils.ts, and adopts L0/L1/L2/L3 progressive disclosure. Host-specific OpenClaw/Hermes code and Node native dependencies are not shipped. Lumo's native adapter uses its existing SQLite, model protocol gateway and optional local embeddings. The prompts are treated as data and model output is validated before persistence.

Differences: evidence-constrained extraction, explicit project/global scope, deletion tombstones, pinned retention, bounded recall, no automatic raw tool-log injection, and no mandatory cloud service. L3 is a traceable projection of accepted user preference/instruction facts, not an ungrounded generated profile.
