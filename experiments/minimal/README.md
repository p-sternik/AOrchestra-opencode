# Minimal AOrchestra experiment for OpenCode 2.4.4

**Experimental, not production-ready.** This candidate is the focus of PR #32. Eleven deterministic native integration scenarios and 16 unit tests passed against OpenCode 2.4.4. See [validation evidence and remaining gates](VALIDATION.md) before installing on a real repository.

The candidate uses one optional tool, one generic hidden worker, explicit I/C/T/M, native sessions, the provider catalog, and native permissions. It deliberately omits task ledgers, mandatory verification workflows, routing tiers, automatic retries, update checks, telemetry services and extra model calls.

## Setup

In this directory run `npm install` using Node 22 and Bun (as in the main repository). Use OpenCode **2.4.4**. In a disposable project's OpenCode configuration, add a plugin entry with the absolute path to this directory's `plugin` folder:

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/experiments/minimal/plugin",
      "options": {
        "experimental": true,
        "models": ["provider/model-a", "provider/model-b"]
      }
    }
  ]
}
```

Replace the example IDs with models listed by your authenticated OpenCode installation. Configure GitHub Copilot using native OpenCode login, then select actual authorized `github-copilot/...` IDs. No credentials are read or copied by the plugin. Do not load the legacy harness simultaneously. Use the normal native primary agent. The existing repo configuration is intentionally unchanged.

`experimental: true` explicitly acknowledges the remaining validation gates. `models` is a unique pool of one to ten provider/model IDs. `timeoutMs` defaults to 300000 and accepts 1000–900000. Model references can include an explicit native `#variant`, validated against the catalog. For multiple choices the delegate description includes native context/output limits and compatible editing tools. OpenCode 2.4.4 exposes `patch` for GPT-5+ and `edit`/`write` for other models; incompatible combinations are rejected before creating a child. No pricing or model rankings are embedded.

## Delegate

```json
{
  "instructions": "Trace the retry failure and report file locations and a proposed fix. Do not edit.",
  "context": "Start with src/retry.ts and its tests.",
  "tools": ["read"],
  "model": "provider/model-a"
}
```

Direct work is the default. The model pool is exposed once in the tool schema, not duplicated in system instructions. The parent owns verification. Native session success is not semantic success.

## Permissions and limits

The worker starts with deny-all. Its session policy projects the parent's ordered agent and session rules onto permitted actions, preserving resource restrictions; action wildcards are expanded only against the selected exact actions using the pinned OpenCode matching semantics. Native permission evaluation still applies. `tools` is an exact list of native registry IDs or native qualified MCP names (`server.tool`); an empty list means no tools. The worker may select `read`, `edit`, `write`, `patch` and tools from connected MCP servers. The native `edit` action covers edit/write/patch; the execution hook restricts the individual selected leaf. MCP uses its native tool action with resource `*`; server-side authorization must enforce argument-level restrictions. MCP is treated as potentially mutating, never trusted based on a read-only annotation. Shell, grep, glob, Code Mode and nested delegation remain excluded from workers pending safe native enforcement. Use those capabilities in the primary instead. The parent performs tests, commands and independent native Code Mode batches when available. Worker Code Mode is not enabled.

Two read-only or tool-less workers may run; any edit or MCP selection is exclusive within this plugin instance. The tool hooks reject new non-read primary calls during delegation and reject admission while tracked non-read primary calls are active. This does not isolate separate processes, externally modified tools, long-running work that survives tool completion or other OpenCode instances. Treat the runtime and installed plugins as trusted. Do not run workspace work concurrently with external writers. The native session is retained, permissions are revoked on cleanup, and unknown cleanup quarantines further delegation until reload. The caller bounds preflight, create, prompt, progress, wait and result retrieval. Native admission may still settle after cancellation; caller-supplied session identity, worker revocation and quarantine protect against assuming cleanup succeeded. A read-only cleanup failure quarantines delegation without freezing direct work. A mutating or MCP cleanup failure retains the mutation barrier. Cancellation of remote MCP calls cannot imply rollback; a failed remote run is quarantined. Parent policy changes during a child are not proven to propagate. Automatic native child-to-parent completion reporting may duplicate the structured tool result; verify this before promotion.

## Verification

`npm run test`, `npm run typecheck`, `npm run format:check`, `npm run build`. Run the deterministic native integration suite with `npm run test:integration` after installing the pinned CLI. Verified results and the remaining native and Copilot probes are in [VALIDATION.md](VALIDATION.md). Benchmark protocol: [benchmark/README.md](benchmark/README.md). No model-based experiment has run.

## Evidence

- OpenCode [changelog](https://opencode.ai/changelog), [server API](https://opencode.ai/docs/build/plugins/server), [v2.4.4 source](https://github.com/anomalyco/opencode/tree/v2.4.4).
- Source inspected: core session creation, permission policy, tool execution hooks, native read/edit tool actions, protocol session create/metadata and plugin package exports.
- AOrchestra [paper](https://arxiv.org/html/2602.03786v2), [reference delegate](https://github.com/FoundationAgents/AOrchestra/blob/14a1a2051d6b03c479b706f8f555a60b8419e3b5/aorchestra/tools/delegate.py). The paper's orchestrator delegates exclusively; optional delegation is an intentional adaptation to OpenCode. The reference summary model is intentionally removed.
