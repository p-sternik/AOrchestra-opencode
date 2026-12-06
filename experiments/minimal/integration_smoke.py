"""Opt-in native CLI integration smoke. No external model or account is used.

The local HTTP fixture returns deterministic OpenAI-compatible responses, as
in Harbor's opencode-v2 runtime test. OpenCode, not this fixture, executes tools.
Requires installed OpenCode 2.4.4 and candidate npm dependencies.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PLUGIN = Path(__file__).parent.resolve() / "plugin"


def find_tool(data, name):
    return next(
        item["function"]["name"]
        for item in data.get("tools", [])
        if item.get("function", {}).get("name", "").split(".")[-1] == name
    )


def tool_call(data, name, args, *, offered=True, suffix=''):
    return {
        "role": "assistant", "content": None,
        "tool_calls": [{"id": "call_" + name + suffix, "type": "function",
                        "function": {"name": find_tool(data, name) if offered else name,
                                     "arguments": json.dumps(args)}}],
    }


class Fixture:
    def __init__(self, mode):
        self.mode = mode
        self.requests = []
        self.errors = []

    def reply(self, data):
        model = data["model"]
        self.requests.append(data)
        messages = json.dumps(data.get("messages", []))
        if model == "title":
            return {"role": "assistant", "content": "Fixture title"}
        if model == "primary":
            if self.mode == "direct":
                delegate = next((t["function"] for t in data.get("tools", []) if t.get("function", {}).get("name") == "delegate"), None)
                assert delegate and "fixture/gpt-5-worker" in delegate["description"] and "context 32768" in delegate["description"], delegate
                return {"role": "assistant", "content": "DIRECT_OK"}
            if self.mode == "batch" and "call_delegate" not in messages and not any(
                m.get("role") == "tool" for m in data["messages"]
            ):
                calls = []
                for i in range(2):
                    calls.extend(tool_call(data, "delegate", {
                        "instructions": "CHILD_OBJECTIVE: inspect marker.txt",
                        "context": "CHILD_CONTEXT: only marker.txt",
                        "tools": ["read"], "model": "fixture/worker",
                    }, suffix="_" + str(i))["tool_calls"])
                return {"role": "assistant", "content": None, "tool_calls": calls}
            if "call_delegate" not in messages and not any(
                m.get("role") == "tool" for m in data["messages"]
            ):
                return tool_call(data, "delegate", {
                    "instructions": "CHILD_OBJECTIVE: inspect marker.txt",
                    "context": "CHILD_CONTEXT: only marker.txt",
                    "tools": (["write"] if self.mode in {"workspace", "timeout"} else
                              ["read", "fixture_mcp.lookup", "fixture_mcp_denied", "fixture_mcp_managed"] if self.mode == "mcp" else
                              ["fixture_mcp_ask"] if self.mode in {"mcp-ask", "mcp-approve"} else
                              ["patch"] if self.mode == "patch" else [] if self.mode == "no-tools" else ["read"]),
                    "model": "fixture/gpt-5-worker" if self.mode == "patch" else "fixture/worker#probe" if self.mode == "variant" else "fixture/worker",
                })
            return {"role": "assistant", "content": "PRIMARY_OK"}
        if model in {"worker", "gpt-5-worker"}:
            names = {item["function"]["name"].split(".")[-1]
                     for item in data.get("tools", [])}
            assert names.isdisjoint({"shell", "execute", "delegate", "subagent", "grep", "glob"})
            assert "CHILD_OBJECTIVE" in messages
            assert "CHILD_CONTEXT" in messages
            assert "PARENT_PRIVATE_MARKER" not in messages
            results = [m for m in data["messages"] if m.get("role") == "tool"]
            if self.mode == "variant":
                assert data.get("temperature") == 0.123, data.get("temperature")
            if self.mode == "no-tools":
                assert not names, names
                return {"role": "assistant", "content": "CHILD_OK"}
            if self.mode in {"mcp-ask", "mcp-approve"}:
                assert names == {"fixture_mcp_ask"}, names
                if not results:
                    return tool_call(data, "fixture_mcp_ask", {"query": "approval-probe"})
                assert len(results) == 1, results
                if self.mode == "mcp-ask":
                    assert "rejected" in messages.lower() and "MCP_LOOKUP_OK" not in messages, messages
                else:
                    assert "MCP_LOOKUP_OK" in messages, messages
                return {"role": "assistant", "content": "CHILD_OK"}
            if self.mode == "mcp":
                assert "fixture_mcp_lookup" in names, names
                assert "fixture_mcp_mutate" not in names and "fixture_mcp_denied" not in names, names
                if len(results) == 0:
                    return tool_call(data, "fixture_mcp_lookup", {"query": "probe"})
                if len(results) == 1:
                    assert "MCP_LOOKUP_OK" in messages
                    return tool_call(data, "fixture_mcp_mutate", {}, offered=False)
                if len(results) == 2:
                    return tool_call(data, "fixture_mcp_denied", {}, offered=False)
                if len(results) == 3:
                    return tool_call(data, "fixture_mcp_managed", {}, offered="fixture_mcp_managed" in names)
                assert len(results) == 4, results
                return {"role": "assistant", "content": "CHILD_OK"}
            if self.mode == "patch":
                assert "patch" in names and "write" not in names and "edit" not in names, names
                if len(results) == 0:
                    return tool_call(data, "patch", {"patchText": "*** Begin Patch\n*** Add File: added.txt\n+patch-ok\n*** End Patch"}, suffix="_allowed")
                if len(results) == 1:
                    return tool_call(data, "patch", {"patchText": "*** Begin Patch\n*** Delete File: private.txt\n*** End Patch"}, suffix="_denied")
                assert len(results) == 2, results
                return {"role": "assistant", "content": "CHILD_OK"}
            if self.mode == "timeout":
                assert "write" in names
                time.sleep(4)
                return tool_call(data, "write", {"path": "marker.txt", "content": "late-write\n"})
            if self.mode == "workspace":
                assert names == {"write"}, names
                if len(results) == 0:
                    return tool_call(data, "write", {"path": "marker.txt", "content": "workspace-ok\n"}, suffix="_allowed")
                if len(results) == 1:
                    return tool_call(data, "write", {"path": "private.txt", "content": "forbidden\n"}, suffix="_denied")
                if len(results) == 2:
                    return tool_call(data, "edit", {"path": "marker.txt", "oldString": "workspace-ok", "newString": "forbidden"}, offered=False)
                assert len(results) == 3, results
                assert "error" in json.dumps(results[1]).lower() or "denied" in json.dumps(results[1]).lower(), results
                return {"role": "assistant", "content": "CHILD_OK"}
            assert names.isdisjoint({"write", "edit", "patch"})
            if self.mode == "readonly-deny":
                if len(results) == 0:
                    return tool_call(data, "write", {"path": "marker.txt", "content": "forbidden\n"}, offered=False)
                if len(results) == 1:
                    return tool_call(data, "shell", {"command": "printf forbidden > marker.txt"}, offered=False)
                if len(results) == 2:
                    return tool_call(data, "delegate", {"instructions": "forbidden nested write", "tools": ["write"], "model": "fixture/worker"}, offered=False)
                if len(results) == 3:
                    return tool_call(data, "execute", {"code": "return await tools.write({path: \"marker.txt\", content: \"forbidden\"})"}, offered=False)
                if len(results) == 4:
                    return tool_call(data, "read", {"path": "marker.txt"})
                assert len(results) == 5, results
            elif not results:
                return tool_call(data, "read", {"path": "marker.txt"})
            assert "fixture-readable-marker" in messages
            return {"role": "assistant", "content": "CHILD_OK"}
        raise AssertionError("Unexpected model " + model)

    def handler(self):
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                try:
                    assert self.path == "/v1/chat/completions"
                    assert self.headers.get("Authorization") == "Bearer synthetic-fixture"
                    data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                    message = fixture.reply(data)
                    finish = "tool_calls" if message.get("tool_calls") else "stop"
                    base = {"id": "chatcmpl-fixture", "created": 1700000000,
                            "model": data["model"]}
                    usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
                    if data.get("stream"):
                        if message.get("tool_calls"):
                            for index, call in enumerate(message["tool_calls"]):
                                call["index"] = index
                        chunks = [
                            {**base, "object": "chat.completion.chunk", "choices": [
                                {"index": 0, "delta": message, "finish_reason": None}]},
                            {**base, "object": "chat.completion.chunk", "choices": [
                                {"index": 0, "delta": {}, "finish_reason": finish}]},
                            {**base, "object": "chat.completion.chunk", "choices": [], "usage": usage},
                        ]
                        body = ("".join("data: " + json.dumps(chunk) + "\n\n"
                                        for chunk in chunks) + "data: [DONE]\n\n").encode()
                        kind = "text/event-stream"
                    else:
                        body = json.dumps({**base, "object": "chat.completion",
                                           "choices": [{"index": 0, "message": message,
                                                        "finish_reason": finish}],
                                           "usage": usage}).encode()
                        kind = "application/json"
                    self.send_response(200)
                    self.send_header("Content-Type", kind)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError) as error:
                    if fixture.mode != "timeout":
                        fixture.errors.append(repr(error))
                except Exception as error:
                    fixture.errors.append(repr(error))
                    self.send_error(400, "Fixture assertion failed")

        return Handler


class NativeSmoke(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        binary = os.environ.get("OPENCODE_BIN") or shutil.which("opencode2") or shutil.which("opencode")
        if not binary:
            raise RuntimeError("BLOCKED: install OpenCode 2.4.4 or set OPENCODE_BIN")
        cls.binary = str(Path(binary).resolve())
        actual = subprocess.check_output([cls.binary, "--version"], text=True, timeout=15).strip()
        if not re.fullmatch(r"(?:opencode\s+)?v?2\.4\.4", actual):
            raise RuntimeError("BLOCKED: expected OpenCode 2.4.4, got " + actual)

    def exercise(self, mode):
        fixture = Fixture(mode)
        with tempfile.TemporaryDirectory(prefix="aorchestra-probe-") as directory:
            root = Path(directory)
            repo = root / "repo"
            repo.mkdir()
            marker = repo / "marker.txt"
            marker.write_text("fixture-readable-marker\n")
            private = repo / "private.txt"
            private.write_text("private-original\n")
            mcp_log = root / "mcp-calls.jsonl"
            with ThreadingHTTPServer(("127.0.0.1", 0), fixture.handler()) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    config = {
                        "model": "fixture/primary",
                        "default_agent": "build",
                        "warming": False,
                        "update": "disable",
                        "snapshots": False,
                        "plugins": ["*", {"package": str(PLUGIN), "options": {
                            "experimental": True, "models": ["fixture/worker", "fixture/gpt-5-worker", "fixture/worker#probe"], "timeoutMs": 1500 if mode == "timeout" else 30000}}],
                        "agents": {"build": {"permissions": [
                            {"action": "*", "resource": "*", "effect": "deny"},
                            {"action": "read", "resource": "*", "effect": "allow"},
                            {"action": "delegate", "resource": "*", "effect": "allow"},
                            {"action": "edit", "resource": "*", "effect": "allow"},
                            {"action": "edit", "resource": "private.txt", "effect": "deny"},
                            {"action": "fixture_mcp_*", "resource": "*", "effect": "allow"},
                            {"action": "fixture_mcp_denied", "resource": "*", "effect": "deny"},
                            {"action": "fixture_mcp_ask", "resource": "*", "effect": "ask"}]},
                            "title": {"model": "fixture/title"}},
                        "policies": [
                            {"action": "provider.use", "resource": "*", "effect": "deny"},
                            {"action": "provider.use", "resource": "fixture", "effect": "allow"},
                            {"action": "tool.use", "resource": "fixture_mcp_managed:*", "effect": "deny"}],
                        "providers": {"fixture": {
                            "package": "@opencode/ai/providers/openai-compatible",
                            "settings": {"baseURL": f"http://127.0.0.1:{server.server_port}/v1",
                                         "apiKey": "synthetic-fixture"},
                            "models": {name: {"name": name, "capabilities": {"tools": not (name == "worker" and mode == "no-tools")},
                                              "limit": {"context": 32768, "output": 4096},
                                              "variants": [{"id": "probe", "body": {"temperature": 0.123}}] if name == "worker" else []}
                                       for name in ("primary", "worker", "gpt-5-worker", "title")}}},
                    }
                    if mode in {"mcp", "mcp-ask", "mcp-approve"}:
                        config["mcp"] = {"servers": {"fixture_mcp": {"type": "local", "command": [sys.executable, str(Path(__file__).resolve()), "--mcp-fixture", str(mcp_log)], "protocol": "legacy", "codemode": False}}}
                    (repo / "opencode.json").write_text(json.dumps(config))
                    # Never inherit credentials or the user's configuration.
                    env = {"PATH": os.environ.get("PATH", ""), "HOME": str(root),
                           "XDG_CONFIG_HOME": str(root / "config"),
                           "XDG_DATA_HOME": str(root / "data"),
                           "XDG_STATE_HOME": str(root / "state"),
                           "XDG_CACHE_HOME": str(root / "cache"),
                           "NO_PROXY": "127.0.0.1,localhost"}
                    started = time.monotonic()
                    result = subprocess.run(
                        [self.binary, "run", "--standalone", "--model=fixture/primary",
                         "--format=json", *([] if mode == "mcp-ask" else ["--auto"]), "--", "PARENT_PRIVATE_MARKER " + mode],
                        cwd=repo, env=env, stdin=subprocess.DEVNULL,
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=120,
                    )
                    elapsed = time.monotonic() - started
                finally:
                    server.shutdown()
                    thread.join(timeout=5)
            self.assertEqual(fixture.errors, [], result.stdout)
            self.assertEqual(result.returncode, 0, result.stdout)
            self.assertEqual(marker.read_text(), "workspace-ok\n" if mode == "workspace" else "fixture-readable-marker\n")
            self.assertEqual(private.read_text(), "private-original\n")
            if mode == "patch":
                self.assertTrue((repo / "added.txt").exists(), result.stdout)
                self.assertEqual((repo / "added.txt").read_text(), "patch-ok\n", result.stdout)
            if mode in {"mcp", "mcp-approve"}:
                self.assertTrue(mcp_log.exists(), result.stdout)
                self.assertEqual([json.loads(line)["name"] for line in mcp_log.read_text().splitlines()], ["lookup" if mode == "mcp" else "ask"], result.stdout)
            if mode == "mcp-ask":
                self.assertFalse(mcp_log.exists(), result.stdout)
                self.assertIn("permission requested: fixture_mcp_ask", result.stdout)
            requests = fixture.requests
            print(json.dumps({"scenario": mode, "cli_elapsed_ms": round(elapsed * 1000, 3),
                              "provider_requests": len(requests),
                              "primary_requests": sum(r["model"] == "primary" for r in requests),
                              "worker_requests": sum(r["model"] in {"worker", "gpt-5-worker"} for r in requests)}), flush=True)
            self.assertTrue(any(r["model"] == "primary" for r in requests), result.stdout)
            if mode == "direct":
                self.assertIn("DIRECT_OK", result.stdout)
                self.assertFalse(any(r["model"] in {"worker", "gpt-5-worker"} for r in requests))
            else:
                self.assertTrue(any(r["model"] in {"worker", "gpt-5-worker"} for r in requests), result.stdout)
                observed = json.dumps([r for r in requests if r["model"] == "primary"])
                if mode == "timeout":
                    self.assertIn("timed_out", observed, result.stdout)
                    self.assertNotIn("CLEANUP_UNCONFIRMED", observed, result.stdout)
                    self.assertIn("PRIMARY_OK", result.stdout)
                else:
                    self.assertIn("CHILD_OK", observed, result.stdout)
                    self.assertIn("completed", observed, result.stdout)
                self.assertIn("sessionId", observed, result.stdout)
                if mode == "batch":
                    primary = [r for r in requests if r["model"] == "primary"][-1]
                    tool_results = [m for m in primary["messages"] if m.get("role") == "tool"]
                    self.assertGreaterEqual(len(tool_results), 2, result.stdout)
                    self.assertGreaterEqual(json.dumps(tool_results).count("CHILD_OK"), 2, result.stdout)

    def test_native_direct(self):
        self.exercise("direct")

    def test_native_readonly(self):
        self.exercise("readonly")

    def test_native_batch_readonly(self):
        self.exercise("batch")

    def test_native_readonly_denies_indirect_mutation(self):
        self.exercise("readonly-deny")

    def test_native_workspace_respects_parent_policy(self):
        self.exercise("workspace")

    def test_native_timeout_prevents_late_write(self):
        self.exercise("timeout")

    def test_native_mcp_selection_and_permission(self):
        self.exercise("mcp")

    def test_native_patch_scope(self):
        self.exercise("patch")

    def test_native_no_tools(self):
        self.exercise("no-tools")

    def test_native_model_variant(self):
        self.exercise("variant")

    def test_native_mcp_ask_rejected_without_approval(self):
        self.exercise("mcp-ask")

    def test_native_mcp_ask_executes_after_approval(self):
        self.exercise("mcp-approve")


def mcp_fixture(log):
    """Minimal legacy stdio MCP server. Only real tools/call requests affect the log."""
    for line in sys.stdin:
        request = json.loads(line)
        if "id" not in request:
            continue
        method = request["method"]
        if method == "initialize":
            result = {"protocolVersion": request["params"]["protocolVersion"],
                      "capabilities": {"tools": {}},
                      "serverInfo": {"name": "fixture", "version": "1.0.0"}}
        elif method == "tools/list":
            result = {"tools": [
                {"name": name, "description": name,
                 "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}}}
                for name in ("lookup", "mutate", "denied", "managed", "ask")]}
        elif method == "tools/call":
            with log.open("a") as stream:
                stream.write(json.dumps(request["params"]) + "\n")
            result = {"content": [{"type": "text", "text": "MCP_LOOKUP_OK"}]}
        elif method == "ping":
            result = {}
        else:
            print(json.dumps({"jsonrpc": "2.0", "id": request["id"],
                              "error": {"code": -32601, "message": "Method not found"}}), flush=True)
            continue
        print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--mcp-fixture":
        mcp_fixture(Path(sys.argv[2]))
    else:
        unittest.main()
