# Validation

Runtime: OpenCode 2.4.4 ([source revision](https://github.com/anomalyco/opencode/tree/v2.4.4)). Scope: the minimal candidate in PR #32, not the legacy harness.

## Verified baseline and follow-up

- [7224072 / baseline CI](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47186849340): eight unit tests, package typecheck/lint and build passed; native smoke stopped before execution because the CLI prints `opencode v2.4.4`, not just `2.4.4`. Formatting failed.
- [8278636 / CI](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47197887337): 12 unit tests passed; native direct execution passed; readonly delegation failed with `PRIMARY_ONLY`. OpenCode's default primary can execute without a persisted session agent.
- [d017733 / CI](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47198162709): both native direct and readonly scenarios passed.
- [cc1d8df / CI](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47198846911): four native scenarios passed, including unauthorized write/shell/nested-delegation attempts and workspace permission enforcement.
- [c976df0 / CI](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47199263844): 12 unit tests, typecheck, lint, formatting, build and five native integration tests passed. Native tests took 10.520 seconds in this CI run; this is test-suite duration, not a task-performance benchmark.

The final native tests use a deterministic loopback provider, actual OpenCode sessions and tools, and isolated configuration. No paid inference or Copilot credentials were used. The runtime evidence establishes the tested mechanics, not task quality.

## Causal findings and invariants

- **Session ownership:** a caller-supplied ID exists before native creation. Verify parent, worker and selected model before prompting; recover ownership before cleanup if creation was not acknowledged. Do not mutate an unrelated session.
- **Primary identity:** a missing persisted agent is valid. Reject nested sessions, a conflicting explicit agent, hidden agents and subagent-mode callers. Verify the effective native agent.
- **Bounded lifetime:** one deadline covers preflight, create, prompt, wait and result retrieval. Dispatch thunks prevent starting operations after cancellation. A single registry owns admitted runs. Cleanup has separate bounded calls; transport cancellation alone does not prove the server stopped.
- **Completion:** only a native terminal outcome and nonempty assistant output can produce completed status. Runtime completion is not semantic verification. Confirmed idle sessions need permission revocation, not a redundant interrupt/wait.
- **Permissions:** project the parent's native ordered policy onto the allowed actions. The fixed-profile baseline rejected unknown action wildcards; the dynamic iteration projects native wildcard matches onto selected exact actions. Runtime hooks restrict the worker to the selected tools and never elevate deny or ask. Tested attempts to write from readonly, run shell or delegate recursively did not mutate the fixture. The workspace probe wrote an allowed file and could not write a denied file.
- **Uncertain cleanup:** unknown readonly cleanup quarantines further delegation without freezing direct work; unknown workspace cleanup retains the mutation barrier. Unconfirmed creation must not be reported as safe.
- **Concurrent work:** the admission logic allows at most two readers or one writer. Direct mutation barriers cover tracked foreground calls in the same instance, not external processes or detached native background jobs. A missing tool can fail before execute.after; do not retain its call ID. Interruption of a known tool can still conservatively block new admission.
- **Model selection:** the configured pool appears in the native tool schema instead of a duplicated system instruction. The native catalog is checked before delegation, including chat/tool capabilities. No separate routing inference.

Source evidence: [session create/wait/interrupt](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/protocol/src/groups/session.ts), [tool dispatch](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/tool.ts), [agent upsert](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/agent.ts), [permission policy](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/permission/policy.ts).

## Complexity and efficiency

The successful path removes two cleanup RPCs and one extra injected system part per primary request. Three lifetime registries become one. These are counts from the execution path, not measured savings in tokens or latency. Production source grew because admission, cancellation and ownership checks were previously incomplete; no production dependencies, configuration fields, permanent roles or additional model calls were added.

## Remaining promotion gates

- Actual parent interruption, shutdown/reload, delayed creation, and concurrent native execution probes beyond the tested timeout and core admission tests.
- Broader adversarial MCP/Code Mode tests beyond the selected, denied, approval-required and indirect execute cases tested below. Native grep/glob and shell remain disabled for workers until safe enforcement is demonstrated.
- Background native work and cross-process mutations are outside the current barrier. Parent policy changes during a live child and automatic native background-result duplication need verification.
- Opt-in GitHub Copilot OAuth smoke using the user's normal OpenCode login and authorized models.
- Harbor A/B/C benchmark with pinned tasks and verifier, comparable model budgets and paired results. No efficacy, real cost or token-saving claim is supported yet.

Run `npm run test`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build` and `npm run test:integration` in this directory with the pinned CLI installed.

The candidate remains experimental. Do not publish or merge as production-ready on the basis of these tests alone.

## Dynamic tools iteration

Candidate changes: replace the public fixed profile with an exact native tool list, including empty selection. Project the parent's ordered wildcard rules onto selected actions, preserving resource patterns and native permission evaluation. Admit MCP only through the registered namespace of a connected native server. Treat all MCP calls as potentially mutating, and retain uncertainty on failed remote execution. Support native model variants and tool-less models. Direct tool execution is the initial MCP path: deny worker execute so OpenCode exposes eligible MCP leaves directly. No new dependency or configuration field.

New native probes: no-tool worker, one selected native write leaf (not edit even though both share a permission), patch permission scope, selected MCP lookup, attempted unselected MCP mutation, selected but denied MCP tool. The MCP fixture records actual server invocations. These are proposed checks until the exact commit CI is observed. Shell/search and Code Mode remain restricted because native permission actions and background/agent extension semantics require separate safety evidence.

First iteration CI ([47202346601](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47202346601)): 15 unit tests, typecheck/lint and build passed; native tests exposed a regression from comparing implicit native model variants against an unspecified requested variant. Match explicit variants only; native defaults remain native. Apply the exact formatter diff and rerun all native probes.

Second iteration CI ([47202830219](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47202830219)): all static checks passed and seven of eight native tests passed. The MCP fixture received only the selected permitted lookup; native OpenCode refused the unselected mutation and selected explicitly denied tool. Patch failed because OpenCode [model tool policy](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/tool/model-policy.ts) exposes patch to GPT-5+ and edit/write to other models. The next revision tests patch with a compatible fixture model and checks model/tool compatibility before creating a session. It also checks native managed policy, a tool-less model and explicit model variants. Native model-catalog metadata is projected into the delegate description for multi-model pools; no additional routing inference is introduced.

Third iteration CI ([47203407258](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47203407258)): 16 unit tests, typecheck/lint, build and nine native scenarios passed, including compatible GPT patch, managed MCP denial, native catalog hints, tool-less model and explicit variant (the fixture observed the configured request temperature). Formatting failed and its exact diff is applied. New MCP ask/approve probes run native CLI with and without automatic approval and inspect the server's actual call log. The readonly attack also attempts native execute. The native source for Code Mode shows agent() is guarded by subagent permission, but llm() can make extra model calls outside the worker model pool; full Code Mode jobs can detach. Thus worker execute remains denied, not merely hidden. Shell and grep/glob remain primary-only: native command execution is not a filesystem sandbox and search authorizes the pattern, not each file. No custom router, sandbox, search engine or script runtime is introduced.

Fourth iteration CI ([47203985507](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47203985507), commit `6baf062`): all 16 unit tests and 11 native integration scenarios passed, including typecheck, lint, formatting and build. Native MCP `ask` denied without approval and executed with approval; the server call log establishes the distinction. The readonly probe also attempted Code Mode execution without obtaining write access. Native integration suite duration was 22.209 seconds; this is not an efficacy benchmark. No live Copilot provider, real MCP service credentials or Harbor benchmark were used.

## Core optimization evidence

CI [47651171481](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47651171481), candidate c8e04a4 versus pinned 1bbdbef: selection of 32 tools from 1,000 entries improved median batch-mean latency from 3.000 ms to 0.171 ms (17.56x); from 10,000 entries, 30.253 ms to 1.749 ms (17.30x). Projection of 32 actions improved from 3.581 ms to 0.257 ms (13.92x). Single-tool small catalogs regressed slightly (100 entries: 9.88 to 10.94 microseconds). CI [47651317652](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47651317652) confirmed the five-tool indexed path (1.88–2.94x across tested sizes), and all native integration and core tests passed, but typecheck/build failed on the test listener mock and formatting failed. These measurements do not establish end-to-end delegation speedup. The next revision fixes static checks and avoids alias normalization when the requested name cannot match the namespace. No live provider inference was performed.
