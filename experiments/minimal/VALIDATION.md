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
