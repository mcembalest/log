"""Boot a fresh Log in isolation and exercise the app and media endpoints."""
import http.client
import hashlib
import secrets
import json
import pathlib
import shutil
import socket
import subprocess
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
        media.mkdir(parents=True)
        main, embed = port(), port()
        while main == embed:
            embed = port()
        # Omit LOG_HOME intentionally to verify fresh installs default to ~/.log-server (never ~/.log or ~/.rexcel).
        env = dict(HOME=folder, TMPDIR=folder,
                   LOG_TOKEN_FILE=str(home / "token"), PATH=str(pathlib.Path(executable).parent),
                   REXCEL_PORT=str(main), EMBED_PORT=str(embed), REXCEL_SESSION="smoke-test")
        mcp = port()
        while mcp in (main, embed):
            mcp = port()
        token = secrets.token_hex(32)
        env["LOG_MCP_PORT"] = str(mcp)
        (state / "mcp-grants.json").write_text(json.dumps([dict(
            app="smoke", threads=[1], sha256=hashlib.sha256(token.encode()).hexdigest())]))
        process = subprocess.Popen([executable, "log.ts"], cwd=repo, env=env)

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
            print("Fresh installation, chat, rooms and media ranges passed")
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
