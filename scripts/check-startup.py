"""Smoke test the built host. Add --setup to time installation from committed HEAD with an empty package cache."""
import hashlib
import http.client
import json
import os
import pathlib
import plistlib
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def check_setup(repo, host, env, home):
    """Opt-in install benchmark of committed HEAD. No prebuilt UI, user config or existing node_modules."""
    clone = home / "source"
    env = dict(env, LOG_HOME=str(home / ".log-server"), BUN_INSTALL_CACHE_DIR=str(home / "packages"),
               PATH=env["PATH"] + os.pathsep + str(pathlib.Path(shutil.which("git")).parent))
    subprocess.run(["git", "clone", "--quiet", "--no-hardlinks", "--single-branch", str(repo), str(clone)],
                   check=True, env=env)
    assert not (clone / "node_modules").exists() and not (clone / "web/dist").exists()
    state = pathlib.Path(env["LOG_HOME"])
    runtime = clone / "web/dist-runtime/ui.js"
    for name in ("cold", "repeat", "repair"):
        if name == "repair":
            runtime.write_bytes(b"damaged fixture")
        out = home / (name + ".log")
        start = time.monotonic()
        with out.open("wb") as log:
            args = [*host, "setup"] + ([] if name == "cold" else ["--offline"])
            proc = subprocess.Popen(args, cwd=clone, env=env, stdout=log, stderr=log)
        try:
            while "session and UI ready" not in out.read_text():
                if proc.poll() is not None or time.monotonic() - start > 240:
                    raise RuntimeError(f"{name} setup failed: {out.read_text()[-1400:]}")
                time.sleep(.025)
            elapsed = time.monotonic() - start
            assert ("Verified the existing web build" in out.read_text()) == (name == "repeat")
            assert runtime.stat().st_size > 100
            status = subprocess.check_output([*host, "status"], cwd=clone, env=env, text=True, timeout=15)
            assert f"PID {proc.pid}" in status
            config = json.loads((state / "config.json").read_text())
            if name == "cold":
                initial = config
            assert config == initial and config["nightly.on"] is False
            print(f"{name} setup ready in {elapsed:.3f}s", flush=True)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
        with sqlite3.connect((state / "log.sqlite").as_uri() + "?mode=ro", uri=True) as db:
            assert db.execute("SELECT count(*) FROM submissions").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM tasks WHERE kind = 'pi.generation'").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM runs").fetchone()[0] == 0


def check():
    repo = pathlib.Path(__file__).resolve().parents[1]
    executable = shutil.which("bun")
    assert executable
    with tempfile.TemporaryDirectory() as folder:
        home = pathlib.Path(folder)
        state = home / ".log-server"
        media = state / "media"
        host = [executable, "scripts/host.ts"]
        main, embed = port(), port()
        while main == embed:
            embed = port()
        # Exercise the default home before pinning the same path for the server.
        env = dict(HOME=folder, TMPDIR=folder, LOG_INSTANCE=str(state / "instance"),
                   LOG_TOKEN_FILE=str(home / "token"), LOG_SECRET_REXCEL_VAPID=secrets.token_urlsafe(32),
                   PATH=str(pathlib.Path(executable).parent),
                   REXCEL_PORT=str(main), EMBED_PORT=str(embed), REXCEL_SESSION="smoke-test")
        if sys.argv[1:] == ["--setup"]:
            return check_setup(repo, host, env, home)
        def cli(command):
            return subprocess.check_output([*host, command], cwd=repo, env=env, text=True, timeout=15)

        cli("configure")
        config = state / "config.json"
        settings = config.read_bytes()
        assert json.loads(settings) == {"nightly.on": False, "backup.on": False}
        assert all(path.stat().st_mode & 0o077 == 0 for path in (state, config))
        env["LOG_HOME"] = str(state)
        cli("configure")
        assert config.read_bytes() == settings and not (state / "log.sqlite").exists()
        if sys.platform == "darwin":
            cli("service")
            cli("service")
            agent = next((home / "Library/LaunchAgents").glob("*.plist"))
            service = plistlib.loads(agent.read_bytes())
            assert service["RunAtLoad"] and service["KeepAlive"]
            assert service["ProgramArguments"][-1] == "run"
            assert service["EnvironmentVariables"]["LOG_HOME"] == str(state)
            assert service["EnvironmentVariables"]["LOG_TAILNET"] == "0"
            assert env["LOG_SECRET_REXCEL_VAPID"] not in agent.read_text()
            agent.write_text("already managed")
            assert subprocess.run([*host, "service"], cwd=repo, env=env, capture_output=True).returncode != 0
            assert agent.read_text() == "already managed"
        media.mkdir(exist_ok=True)
        mcp = port()
        while mcp in (main, embed):
            mcp = port()
        token = secrets.token_hex(32)
        env["LOG_MCP_PORT"] = str(mcp)
        env["LOG_MCP_EVENTS"] = "1"
        owner_token = secrets.token_hex(32)
        (state / "mcp-grants.json").write_text(json.dumps([dict(
            app="smoke", threads=[1], sha256=hashlib.sha256(token.encode()).hexdigest()), dict(
            app="smoke-owner", tier="principal-admin", sha256=hashlib.sha256(owner_token.encode()).hexdigest())]))
        web = "https://log.example.ts.net"
        preview = web + ":8443"
        (state / "origins.json").write_text(json.dumps(dict(web=[web], embed=preview)))
        output = home / "host.log"
        with output.open("wb") as log:
            process = subprocess.Popen([*host, "run"], cwd=repo, env=env, stdout=log)

        def get(path, headers=None):
            conn = http.client.HTTPConnection("127.0.0.1", main, timeout=3)
            try:
                conn.request("GET", path, headers=headers or {})
                response = conn.getresponse()
                return response.status, response.headers, response.read()
            finally:
                conn.close()

        try:
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError("server exited during startup")
                try:
                    status, _, data = get("/api/health")
                    if status == 200 and json.loads(data)["ok"]:
                        break
                except OSError:
                    pass
                time.sleep(.15)
            else:
                raise RuntimeError("server failed to become ready")
            status = cli("status")
            assert f"127.0.0.1:{main}/" in status and f"PID {process.pid}" in status
            assert "Model access has not been tested" in status and "DuckDB" in status
            # A second setup must report the running writer without rebuilding assets underneath it.
            assert f"PID {process.pid}" in cli("setup")
            assert json.loads(config.read_text()) == json.loads(settings)
            assert (home / "token").stat().st_mode & 0o077 == 0
            # Read only the synthetic JSON config. The model picker on GET /api/config has its own stubbed test.
            before = config.read_bytes()
            status, headers, raw = get("/api/config/file")
            assert status == 200 and headers.get_content_type() == "application/json"
            settings_export = json.loads(raw)
            meta = settings_export.pop("$ir")
            assert meta["kind"] == "json" and meta["exists"] and not meta["errors"]
            assert settings_export == json.loads(get("/api/config/file?ir=0")[2])
            full = json.loads(get("/api/config/file?all=1&ir=0")[2])
            assert "$ir" not in full and settings_export.items() <= full.items() and len(full) > len(settings_export)
            for days, expected in [("", 7), ("?days=0", 7), ("?days=abc", 7), ("?days=2.5", 3), ("?days=90", 30)]:
                status, headers, raw = get("/api/config/evidence" + days)
                assert status == 200 and headers["cache-control"] == "no-store"
                evidence = json.loads(raw)
                assert evidence["windowDays"] == expected and isinstance(evidence["proposals"], list)
            assert config.read_bytes() == before
            # Exercise the documented read-only Mesh routes through the actual front door.
            status, headers, raw = get("/api/mesh/snapshot")
            assert status == 200 and headers.get_content_type() == "application/json"
            snap = json.loads(raw)
            assert {"at", "lastEntryId", "organs", "organNames", "labels", "clients", "events"} <= snap.keys()
            assert len(snap["events"]) <= 32 and token.encode() not in raw and b"sha256" not in raw
            conn = http.client.HTTPConnection("127.0.0.1", main, timeout=5)
            try:
                conn.request("GET", "/api/mesh/stream", headers={"Last-Event-ID": "123"})
                with conn.getresponse() as stream:
                    assert stream.status == 200 and stream.headers.get_content_type() == "text/event-stream"
                    first = stream.readline()
                    assert first.startswith(b"data: ") and stream.readline() == b"\n"
                    frame = json.loads(first[6:])
                    assert frame.pop("type") == "mesh:snapshot" and frame.keys() == snap.keys()
                    assert token.encode() not in first and b"sha256" not in first
            finally:
                conn.close()
            # Simulate both Serve routes without Tailscale, device lookup or a real account.
            forwarded = {"Host": "log.example.ts.net", "X-Forwarded-For": "100.64.0.12",
                         "Cookie": "fixture=header-canary", "Sec-Fetch-Site": "same-origin"}
            assert json.loads(get("/api/origins", forwarded)[2])["embed"] == preview
            assert json.loads(get("/api/origins")[2])["embed"] == f"http://127.0.0.1:{embed}"
            for origin, expected in ((preview, 403), (web, 200)):
                conn = http.client.HTTPConnection("127.0.0.1", main, timeout=5)
                try:
                    conn.request("POST", "/api/config", json.dumps({"set": {"nightly.on": False}}),
                                 {**forwarded, "Origin": origin, "Content-Type": "application/json"})
                    response = conn.getresponse()
                    assert response.status == expected, (origin, response.status)
                    response.read()
                finally:
                    conn.close()
            assert b"header-canary" not in output.read_bytes()
            with sqlite3.connect((state / "log.sqlite").as_uri() + "?mode=ro", uri=True) as db:
                assert db.execute("SELECT count(*) FROM submissions").fetchone()[0] == 0
                assert db.execute("SELECT count(*) FROM tasks WHERE kind = 'pi.generation'").fetchone()[0] == 0
                assert db.execute("SELECT count(*) FROM runs").fetchone()[0] == 0
                latest = db.execute("SELECT value FROM log_state WHERE store='generation' ORDER BY key DESC LIMIT 1").fetchone()
                active = json.loads(latest[0])["set"]
                assert active["nightly.on"] is False and active["backup.on"] is False
            conn = http.client.HTTPConnection("127.0.0.1", mcp, timeout=3)
            try:
                conn.request("POST", "/mcp", json.dumps(dict(jsonrpc="2.0", id=1, method="tools/call",
                    params=dict(name="thread_tree", arguments={}))), {
                    "Authorization": "Bearer " + token, "Content-Type": "application/json",
                    "Accept": "application/json, text/event-stream"})
                response = conn.getresponse()
                result = response.read()
                assert response.status == 200, response.status
                payload = next((line[6:] for line in result.splitlines() if line.startswith(b"data: ")), result)
                threads = json.loads(payload)["result"]["structuredContent"]["threads"]
                assert [thread["id"] for thread in threads] == [1]
            finally:
                conn.close()
            # Discover and seed the real owner-wide feed before creating a file.
            protocol = "2026-07-28"
            def event_rpc(method, caller, **params):
                conn = http.client.HTTPConnection("127.0.0.1", mcp, timeout=3)
                meta = {"io.modelcontextprotocol/protocolVersion": protocol,
                        "io.modelcontextprotocol/clientCapabilities": {"extensions": {"io.modelcontextprotocol/events": {}}}}
                headers = {"Authorization": "Bearer " + caller, "Content-Type": "application/json",
                           "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": protocol,
                           "Mcp-Method": method}
                if "name" in params:
                    headers["Mcp-Name"] = params["name"]
                try:
                    conn.request("POST", "/mcp", json.dumps(dict(jsonrpc="2.0", id=1, method=method,
                                 params=dict(_meta=meta, **params))), headers)
                    response = conn.getresponse()
                    raw = response.read()
                    assert response.status == 200, response.status
                    payload = next((line[6:] for line in raw.splitlines() if line.startswith(b"data: ")), raw)
                    return json.loads(payload)["result"]
                finally:
                    conn.close()

            event_name = "thread.changed"
            assert event_name in [e["name"] for e in event_rpc("events/list", owner_token)["events"]]
            assert event_name not in [e["name"] for e in event_rpc("events/list", token)["events"]]
            seed = event_rpc("events/poll", owner_token, name=event_name, arguments={}, maxEvents=100)
            assert seed["events"] == [] and seed["cursor"]
            feed_cursor = seed["cursor"]
            # Store two local versions with no turn, then read them through the public web routes.
            def save(endpoint, **body):
                conn = http.client.HTTPConnection("127.0.0.1", main, timeout=5)
                try:
                    conn.request("POST", endpoint, json.dumps(body),
                                 {**forwarded, "Origin": web, "Content-Type": "application/json"})
                    response = conn.getresponse()
                    assert response.status == 200, (endpoint, response.status)
                    return json.loads(response.read())
                finally:
                    conn.close()

            fixture = media / "a & b.md"
            fixture.write_text("first")
            lookup = "/api/artifacts/by-path"
            query = lookup + "?" + urlencode({"path": str(fixture.resolve())})
            assert get(lookup + "?path=%20")[0] == 400 and get(query)[0] == 404
            # The path index follows durable commits asynchronously.
            def indexed(version):
                deadline = time.monotonic() + 3
                while time.monotonic() < deadline:
                    status, _, raw = get(query)
                    assert status in (200, 404)
                    if status == 200 and (found := json.loads(raw))["version"] == version:
                        assert found["thread_id"] == found["id"] == opened["id"]
                        return
                    time.sleep(.02)
                raise AssertionError(f"file index did not reach version {version}")

            opened = save("/api/artifacts", path="/media/" + fixture.name, message="open")
            route = "/api/artifacts/" + str(opened["id"])
            indexed(1)
            assert save(route, source="second", message="edit")["version"] == 2
            indexed(2)
            changes = []
            for _ in range(20):
                page = event_rpc("events/poll", owner_token, name=event_name, arguments={},
                                 cursor=feed_cursor, maxEvents=100)
                feed_cursor = page["cursor"]
                changes.extend(page["events"])
                if not page.get("hasMore"):
                    break
            else:
                raise AssertionError("owner feed backlog did not drain")
            versions_seen = [e["data"]["version"] for e in changes
                             if e["data"]["thread"] == opened["id"] and e["data"]["change"] == "artifact.version_created"]
            assert versions_seen == [1, 2], versions_seen
            assert len({e["eventId"] for e in changes}) == len(changes)
            assert event_rpc("events/poll", owner_token, name=event_name, arguments={},
                             cursor=feed_cursor, maxEvents=100)["events"] == []
            status, headers, raw = get(route + "/versions")
            assert status == 200 and headers.get_content_type() == "application/json"
            versions = json.loads(raw)
            assert [(v["n"], v["message"]) for v in versions] == [(1, "open"), (2, "edit")]
            assert all("source" not in v and v["who"] and v["writer"]["kind"] for v in versions)
            for suffix, n, source in [("", 2, "second"), ("?version=1", 1, "first"),
                                      ("?version=0", 2, "second"), ("?version=abc", 2, "second")]:
                view = json.loads(get(route + suffix)[2])
                assert view["versions"] == versions and view["version"] == 2 and view["source"] == source
                assert all(view[key] == versions[n - 1][key] for key in ("n", "message", "at"))
            assert get(route + "?version=3")[0] == 404
            for suffix in ("", "/versions"):
                assert get("/api/artifacts/999999" + suffix)[0] == 404
            with sqlite3.connect((state / "log.sqlite").as_uri() + "?mode=ro", uri=True) as db:
                assert db.execute("SELECT count(*) FROM tasks WHERE kind = 'pi.generation'").fetchone()[0] == 0
                assert db.execute("SELECT count(*) FROM runs").fetchone()[0] == 0
            # Representative guards in the route index: a conventional read, an early rejection and a file subroute.
            assert json.loads(get("/api/jobs?from=1&to=2")[2])["jobs"] == []
            assert isinstance(json.loads(get(route + "/messages?turns=all")[2])["messages"], list)
            assert get("/api/explorer/topos")[0] == 200
            for path in ["/", "/api/rooms", "/api/messages?before=9007199254740991"]:
                assert get(path)[0] == 200, path
            assert (state / "log.sqlite").exists(), "expected default state in ~/.log-server/log.sqlite"
            assert not (home / ".log").exists(), "fresh install must not create ~/.log"
            assert not (home / ".rexcel").exists(), "fresh install must not create ~/.rexcel"
            for ext in ["pdf", "mp4"]:
                fixture = media / ("sample." + ext)
                with fixture.open("wb") as stream:
                    stream.seek(8 * 1024 * 1024)
                    stream.write(b"tail")
                status, headers, data = get("/api/file?path=/media/" + fixture.name,
                                            {"Range": "bytes=-4", "Sec-Fetch-Dest": "empty"})
                assert status == 206 and data == b"tail" and headers["Content-Length"] == "4", (status, ext)
            print("Fresh host, UI, config export and evidence, Mesh JSON/SSE, read-only MCP, owner event replay, file reads, rooms, history and media ranges passed")
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


if __name__ == "__main__":
    check()
