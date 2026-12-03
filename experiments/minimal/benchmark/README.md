# Comparative experiment (not executed)

Use Harbor's existing OpenCode adapter and Terminal-Bench or SWE-bench deterministic verifier. Do not implement a runner. Inspect the adapter's pinned install mechanism, supported config injection and credentials first: https://github.com/harbor-framework/harbor.

A: native OpenCode, no plugin. B: native primary plus fixed readonly and implementation workers, same model pool. C: minimal candidate, same primary and model pool. Keep workspace edits and tool permissions comparable between B and C; if shell or search is unavailable in C, report the mismatch or restrict B likewise. Use the same task prompt, initial state, runtime, budgets, environment and verifier. Select 10–15 tasks before viewing results; use separate development tasks. Run each configuration on each task and repeat unstable results. Keep verifier inaccessible to agent.

Collect paired task success, regressions, elapsed time, input/output/cache tokens, model usage, failed tool calls, delegation counts and native cost if comparable. Copilot premium request consumption must be measured independently; API dollar estimates are not equivalent. Report setup and prompt overhead separately. No efficacy claim until actual results.

Blocked: no Harbor runtime, Docker, provider credentials or executable adapter verification. This document is a protocol, not a reproducible pinned runner configuration; select dataset version, task IDs and adapter revision only after the native gate passes. No benchmark was run.
