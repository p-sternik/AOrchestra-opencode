# Native validation gate

Date: 2026-12-03. OpenCode release: v2.4.4, commit 5b84793faccfc258d866080ae3d9bdc3586c6ae9. Existing package pins: 2.0.26.

Status: **blocked**. The execution environment has Node 22.16.0 and TypeScript but no Bun, OpenCode or Docker; DNS resolution for GitHub and npm failed. No actual provider authentication or model inference was available. The dependency-free core passed strict TypeScript 5.8.3 checking and eight Node 22.16.0 unit tests. The checked core blob is aed0d613c09d760065d500e947751ed37d124a82; the checked test blob is 2bae0b50f9dba20f8e5f1400fb7a65c951411d45. Commands: `tsc --strict --noEmit --target es2022 --module esnext --moduleResolution bundler core.ts` and `node --experimental-strip-types --test core.test.ts`. Full package typecheck, lint, formatting, build, native integration and benchmark are not claimed passed. Do not publish or merge as production code.

## Required probes before promotion

Run on a disposable directory with native OpenCode 2.4.4, using a local deterministic provider response fixture (the 2.4.4 session.http.request hook can supply responses) or an authorized provider. Pin the fixture and runtime. Exercise the actual tool execution path, not manual hook calls.

1. Load plugin; inspect native tool list and verify primary can execute directly.
2. Execute delegate and capture native session ID, parentID, model, fresh context and child outcome. Inspect automatic native background-result behavior.
3. Give readonly a task to attempt write, edit, shell, Code Mode, nested delegate, and MCP writes. Assert no file changed; assert forbidden calls rejected, including unknown tools.
4. For workspace, deny a specific file and ask for another path. Verify denial and approval; verify no command execution. Ensure user and managed policy are not widened.
5. Interrupt parent during child prompt/wait; test timeout, shutdown, reload, child permission revocation, completion races and quarantined unknown cleanup. Verify native session is idle.
6. Run two readonly calls and conflicting workspace requests. Verify no cross-session context, no concurrent worker writes, and test a preexisting primary write race.
7. Assert errors and token/cost reporting reflect native results. Missing metrics must not be interpreted as measured zero.
8. Opt-in live Copilot smoke: log in with the normal OpenCode login flow, select an authorized model, configure the pool and run a single readonly delegation in a disposable repo. Verify model ID and output in native session history. Never upload auth data or raw provider headers.

The initial executable integration smoke is `integration_smoke.py` (direct and readonly, deterministic loopback provider, isolated configuration and credentials). Run `npm run test:integration` with the exact OpenCode version installed. The fixture checks actual child model selection, supplied context, absence of the parent marker, exposed readonly tool set, native read result and parent receipt. It has not been executed against OpenCode. The remaining probes are a protocol, not an implemented passing integration suite. Do not treat tool-list assertions as adversarial write-prevention tests.

## PR-only follow-up: baseline and causal findings

Baseline: [7224072](https://github.com/p-sternik/AOrchestra-opencode/commit/7224072d04c827d0a5ee0039873369115e579e19), [native CI run 47186849340](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47186849340), 2026-12-03. Installation, eight unit tests, native package typecheck/lint, build and exact CLI installation passed. Formatting failed. The smoke failed in setup before execution because the real CLI prints `opencode v2.4.4`, not just `2.4.4`. No baseline inference trace exists.

Hypotheses and counterexamples:
- **Cancellation bounds calls, not just wait.** A create/prompt RPC that never settles previously kept the parent waiting indefinitely. Use a preassigned native session ID and an abortable dispatch thunk; quarantine unacknowledged creation. Never claim transport cancellation proves the server stopped.
- **Cleanup must not overwrite outcome or do duplicate native work.** A successful native wait establishes idle in the current process; revoke permissions without another interrupt/wait. On a non-idle path, attempt both revoke and interrupt even if one fails. Unknown cleanup is a failure, not completion.
- **Readonly uncertainty is not a write hazard.** Previously unknown readonly cleanup froze direct mutation until reload. Quarantine future delegation while retaining the write barrier only for an unconfirmed workspace worker.
- **Unknown tools do not necessarily emit execute.after.** Core tool dispatch can fail before executeTool. Do not track a nonexistent tool as active. Known tool interruption before execute.after can still leave conservative admission blocked; this is not a cross-process lock.
- **Model pool belongs in the native tool schema.** Expose configured IDs as an enum instead of a string plus repeated injected system prompt. Runtime validation still rejects unavailable models. Effect on actual tokens and routing is unknown.

Sources: [session create/wait/interrupt contract](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/protocol/src/groups/session.ts), [tool dispatch](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/tool.ts), [agent upsert](https://github.com/anomalyco/opencode/blob/v2.4.4/packages/core/src/agent.ts). The public agent transform does create a missing worker. Native parent completion reporting remains a possible source of duplicated output; switching to native async subagent jobs was rejected because their public interface does not express a per-call tool profile. Search remains disabled pending proof of per-file read enforcement. No change to legacy main.

Expected structural measurements: one fewer injected system part per primary request and two fewer native cleanup RPCs on the acknowledged idle path. These are execution-path counts, not measured latency or token savings. End-to-end effectiveness, security probes and Copilot smoke remain unverified. Follow-up CI results must be read from its exact commit.

Follow-up [8278636](https://github.com/p-sternik/AOrchestra-opencode/commit/8278636c9fdf8108a52ab65f420e511e0ed6b92f), [CI 47197887337](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47197887337): 12 unit tests, package typecheck/lint and build passed; native direct smoke passed; readonly failed with `PRIMARY_ONLY`. The session schema makes the persisted agent optional. Admission now rejects a conflicting explicit agent, checks the effective agent mode and uses the native parent relation rather than requiring an explicit agent selection. This is a real runtime counterexample, not a model-quality finding. Formatting is still failing; CI now emits the exact formatter diff on failure without weakening the check. Cancellation before create dispatch requires no cleanup or quarantine.

CI [47198162709](https://github.com/p-sternik/AOrchestra-opencode/actions/runs/47198162709) at d017733: 12 unit tests, package typecheck/lint, build and both native integration tests passed on OpenCode 2.4.4. Formatting remained red; the exact formatter diff was retrieved. This establishes native direct and readonly execution, not a quality/cost advantage. The next revision consolidates the child lifetime into one registry (previously active map plus controller and pending sets), uses the same deadline for preflight, and requires acknowledged native ownership before cleanup. It adds adversarial readonly and workspace restriction probes. These additional probes and changed lifecycle require fresh CI results.
