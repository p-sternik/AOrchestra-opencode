# Native validation gate

Date: 2026-12-03. OpenCode release: v2.4.4, commit 5b84793faccfc258d866080ae3d9bdc3586c6ae9. Existing package pins: 2.0.26.

Status: **blocked**. The execution environment has Node 22.16.0 and TypeScript but no Bun, OpenCode or Docker; DNS resolution for GitHub and npm failed. No actual provider authentication or model inference was available. Static TypeScript package validation, native probes, integration tests, benchmark and formatting are not claimed passed. Do not publish or merge as production code.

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

The native checks above are a protocol, not an implemented passing integration suite. Do not treat them as equivalent to deterministic integration tests.
