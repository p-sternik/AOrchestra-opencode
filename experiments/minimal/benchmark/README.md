# Comparative experiment (not executed)

Use Harbor's existing OpenCode adapter and Terminal-Bench or SWE-bench deterministic verifier. Do not implement a runner. Source reviewed at Harbor commit [683ebdced2e5fa57d249f654efa07551e39f1267](https://github.com/harbor-framework/harbor/tree/683ebdced2e5fa57d249f654efa07551e39f1267). The separate `opencode-v2` adapter installs `@opencode/cli@VERSION`, accepts `version` and `opencode_config`, uses isolated XDG paths and supports OpenAI-compatible authorized endpoints. It does not establish a Copilot OAuth handoff; do not copy credentials into benchmark artifacts.

Baseline smoke command (requires an authorized provider and a selected dataset task):

```sh
harbor run -d terminal-bench@2.0 -a opencode-v2 --ak version=2.4.4 -m "$PRIMARY_MODEL" -t "$TASK" -n 1
```

Plugin injection into the task container still requires a verified package/mount mechanism; the host-local path will not work inside Harbor's isolated environment.

A: native OpenCode, no plugin. B: the previously validated fixed-profile PR #32 revision [4de7a48](https://github.com/p-sternik/AOrchestra-opencode/commit/4de7a48a02a2e1081ba62845d03e0de6036198dd), same primary and model pool. C: the dynamic tool selection revision, same primary and model pool. D: C with native worker Code Mode, only after the permission and lifecycle gates permit it; currently blocked. For an isolated composition comparison, restrict C to the tool capabilities that B had; separately report a capability-expansion experiment with MCP and patch. Keep workspace edits and tool permissions comparable between B and C; if shell or search is unavailable in C, report the mismatch or restrict B likewise. Use the same task prompt, initial state, runtime, budgets, environment and verifier. Select 10–15 tasks before viewing results; use separate development tasks. Run each configuration on each task and repeat unstable results. Keep verifier inaccessible to agent.

Collect paired task success, regressions, elapsed time, input/output/cache tokens, model usage, failed tool calls, delegation counts and native cost if comparable. Copilot premium request consumption must be measured independently; API dollar estimates are not equivalent. Report setup and prompt overhead separately. No efficacy claim until actual results.

Blocked: no Harbor runtime, Docker, provider credentials or executable adapter verification. This document is a protocol, not a reproducible pinned runner configuration; select dataset version, task IDs and adapter revision only after the native gate passes. No benchmark was run.

## Deterministic performance evidence

CI compares pure selection and permission functions against the pinned 1bbdbef revision; the p95 is a percentile of batch means, not individual request tail latency. Native smoke additionally logs CLI elapsed milliseconds and provider request counts by role for each scenario. This includes process startup and synthetic provider work; it is not a real-model cost or latency comparison. The two-read batch scenario checks both results reach the primary, not actual execution overlap. Establish overlap from native lifecycle traces before making concurrency claims.
