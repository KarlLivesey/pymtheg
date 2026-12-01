# SPDX-License-Identifier: MIT
"""Observe the pinned analyzer's LSP expansion response on the controls."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

out = Path(sys.argv[1]).resolve()
root = out / "project"
source = root / "probe/src/lib.rs"
lines = source.read_text().splitlines()
environment = dict(os.environ, CARGO_HOME=str(out / "cargo-home"),
                   CARGO_TARGET_DIR=str(out / "target"), CARGO_NET_OFFLINE="true")

with (out / "lsp.stderr").open("wb") as log:
    server = subprocess.Popen(
        ["rust-analyzer"], cwd=root, env=environment, stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=log,
    )

    def send(**message):
        data = json.dumps(dict(jsonrpc="2.0", **message)).encode()
        server.stdin.write(f"Content-Length: {len(data)}\r\n\r\n".encode() + data)
        server.stdin.flush()

    def read():
        headers = {}
        while True:
            line = server.stdout.readline()
            if not line:
                raise RuntimeError("analyzer closed its LSP stream")
            if line in (b"\r\n", b"\n"):
                break
            key, value = line.decode().split(":", 1)
            headers[key.lower()] = value.strip()
        return json.loads(server.stdout.read(int(headers["content-length"])))

    def wait_for(predicate):
        while True:
            message = read()
            if "method" in message and "id" in message:
                result = None
                if message["method"] == "workspace/configuration":
                    result = [None for _ in message["params"]["items"]]
                send(id=message["id"], result=result)
            elif predicate(message):
                return message

    def request(request_id, method, params=None):
        send(id=request_id, method=method, params=params)
        message = wait_for(lambda m: m.get("id") == request_id)
        if "error" in message:
            raise RuntimeError(f"{method} failed with code {message['error']['code']}")
        return message["result"]

    try:
        request(1, "initialize", {
            "processId": os.getpid(),
            "rootUri": root.as_uri(),
            "workspaceFolders": [{"uri": root.as_uri(), "name": "controls"}],
            "capabilities": {"experimental": {"serverStatusNotification": True}},
            "initializationOptions": {
                "cargo": {"allTargets": True},
                "procMacro": {"enable": True},
                "checkOnSave": False,
            },
        })
        send(method="initialized", params={})
        wait_for(lambda m: m.get("method") == "experimental/serverStatus"
                 and m["params"]["quiescent"])
        results = {}
        for request_id, case in enumerate(
            ("retained", "rebound", "removed", "rewritten", "duplicated", "native", "shadowed", "helper"), 2
        ):
            if case == "helper":
                number = next(i for i, line in enumerate(lines) if "#[receipt_helper]" in line)
            else:
                start = next(i for i, line in enumerate(lines) if line.startswith(f"pub mod {case} "))
                number = next(i for i in range(start, len(lines))
                              if lines[i].lstrip().startswith("#[")
                              and not lines[i].lstrip().startswith("#[cfg("))
            offset = lines[number].index("[") + 1
            last = lines[number].index("]", offset)
            # Ask at the terminal attribute name, including qualified spellings.
            column = lines[number].rfind("::", offset, last)
            if column >= 0:
                offset = column + 2
            result = request(request_id, "rust-analyzer/expandMacro", {
                "textDocument": {"uri": source.as_uri()},
                "position": {"line": number, "character": offset + 1},
            })
            if result is None:
                results[case] = None
                continue
            expansion = result["expansion"]
            results[case] = {
                "keys": sorted(result),
                "name": result["name"],
                "chosenCalls": len(re.findall(r"\bchosen\s*\(", expansion)),
                "replacementCalls": len(re.findall(r"\breplacement\s*\(", expansion)),
                "expansionError": expansion.startswith("Expansion had errors:"),
            }
        print(json.dumps(results, indent=2))
        request(100, "shutdown")
        send(method="exit")
        assert server.wait(timeout=10) == 0
    finally:
        if server.poll() is None:
            server.kill()
            server.wait()
