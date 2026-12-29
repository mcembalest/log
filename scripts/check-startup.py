"""Boot a fresh Log in isolation and exercise the app and media endpoints."""
import hashlib
import http.client
import json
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


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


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
        env = dict(HOME=folder, TMPDIR=folder,
                   LOG_TOKEN_FILE=str(home / "token"), LOG_SECRET_REXCEL_VAPID=secrets.token_urlsafe(32),
                   PATH=str(pathlib.Path(executable).parent),
                   REXCEL_PORT=str(main), EMBED_PORT=str(embed), REXCEL_SESSION="smoke-test")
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
        (state / "mcp-grants.json").write_text(json.dumps([dict(
            app="smoke", threads=[1], sha256=hashlib.sha256(token.encode()).hexdigest())]))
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
            assert (home / "token").stat().st_mode & 0o077 == 0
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
            print("Fresh host, UI, read-only MCP, rooms, history and media ranges passed")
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
