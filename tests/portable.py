"""Offline smoke test for an extracted bundle inside a minimal Ubuntu root."""
import http.client
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import tomllib
from urllib.parse import urlsplit

from websockets.sync.client import connect

BACK = Path(sys.argv[1]).resolve()
assert Path(sys.executable).resolve().is_relative_to(BACK)
assert not any(shutil.which(s) for s in ("python3", "node", "tmux", "uv")), "Use an empty test machine"
t = tempfile.TemporaryDirectory()
home = Path(t.name)
run = home / "run"
run.mkdir()
data = home / ".local/share/agent-hub-desktop"
env = {"PATH": "/usr/bin:/bin", "SHELL": "/bin/bash", "LANG": "C.UTF-8", "HOME": str(home),
       "XDG_RUNTIME_DIR": str(run), "XDG_CONFIG_HOME": str(home / ".config")}
python = [sys.executable, "-I", "-B"]
proc = subprocess.Popen([*python, BACK / "runner.py", data], env=env, cwd=home, stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE, text=True)
tmux = BACK / "bin/tmux"
tmux_env = {**env, "TMUX_TMPDIR": str(run / "agent-hub-desktop")}


def request(path, payload=None):
    url = info["hub"]
    client = http.client.HTTPConnection(urlsplit(url).netloc, timeout=5)
    try:
        client.request("POST" if payload else "GET", path, json.dumps(payload) if payload else None,
                       {"Authorization": info["headers"][url], "Content-Type": "application/json"})
        response = client.getresponse()
        assert response.status == 200, (path, response.status, response.read()[:200])
        return json.load(response)
    finally:
        client.close()


def config(action, tool):
    result = json.loads(subprocess.check_output([*python, BACK / "integration.py", action, tool, data], env=env))
    assert "error" not in result, result
    return next(row for row in result["tools"] if row["tool"] == tool)


try:
    info = json.loads(proc.stdout.readline())
    assert len(info["headers"]) == 3
    assert Path(json.loads((data / "events.json").read_text())["tmux"]) == tmux
    assert (data / "events.json").stat().st_mode & 0o077 == 0
    assert not request("/api/tmux/list")["sessions"]
    print("PASS  no system Python, tmux or Node, no network", flush=True)
    request("/api/tmux/new", {"name":"portable", "cwd":str(home)})
    assert request("/api/tmux/list")["sessions"][0]["name"] == "portable"
    terminal = list(info["headers"])[1]
    with connect(terminal.replace("http:", "ws:") + "/ws?attach=portable", origin=terminal, open_timeout=4,
                 additional_headers={"Authorization":info["headers"][terminal]}, close_timeout=2) as ws:
        ws.recv(timeout=5)
        ws.send(b"printf 'portable' > check.txt\r")
        for _ in range(80):
            if (home / "check.txt").exists():
                break
            time.sleep(.05)
        assert (home / "check.txt").read_text() == "portable"
        print("PASS  bundled tmux, WebSocket, terminal and shell", flush=True)
    (home / ".codex").mkdir()
    (home / ".codex/config.toml").write_text('[features]\nexisting = true\n')
    original = {"custom": 1, "hooks":{"Stop":[{"hooks":[{"type":"command","command":"true"}]}]}}
    (home / ".claude").mkdir()
    (home / ".claude/settings.json").write_text(json.dumps(original))
    for tool in ("claude","codex","kimi","pi","opencode"):
        assert config("install",tool)["enabled"]
        assert config("install",tool)["enabled"]
    assert tomllib.loads((home / ".codex/config.toml").read_text())["features"] == {"existing":True,"hooks":True}
    assert len(tomllib.loads((home / ".kimi-code/config.toml").read_text())["hooks"]) == 8
    hooks = json.loads((home / ".claude/settings.json").read_text())["hooks"]
    assert len(hooks["SessionStart"]) == 1
    name, pane = subprocess.check_output(
        [tmux,"display-message","-t","=portable:","-p","#{socket_path} #{pane_id}"],
        text=True, env=tmux_env).strip().split()
    hook_env = {**tmux_env,"TMUX":name + ",1,0","TMUX_PANE":pane}
    sid = "portable-test-id"
    for event in ("SessionStart","Stop"):
        cmd = hooks[event][-1]["hooks"][0]["command"]
        content = {"session_id":sid,"hook_event_name":event,"cwd":str(home)}
        subprocess.run(["/bin/sh","-c",cmd], check=True, env=hook_env, input=json.dumps(content), text=True)
    for _ in range(80):
        rows = request("/api/sessions")
        if rows and rows[0]["status"] == "idle":
            break
        time.sleep(.05)
    assert rows and rows[0]["session_id"] == sid and rows[0]["status"] == "idle", rows
    assert request("/api/sessions/" + sid + "/end", {"confirm":True})["ok"]
    assert request("/api/sessions/" + sid)["status"] == "stopped"
    assert request("/api/orphan-sessions") == {"orphans":[]}
    for tool in ("claude","codex","kimi","pi","opencode"):
        assert not config("remove",tool)["enabled"]
    assert json.loads((home / ".claude/settings.json").read_text()) == original
    assert tomllib.loads((home / ".codex/config.toml").read_text())["features"] == {"existing":True}
    assert not (home / ".pi/agent/extensions/agent-hub-desktop.js").exists()
    print("PASS  hook install/remove, simulated events, idle and End without a lost session", flush=True)
finally:
    proc.stdin.close()
    proc.wait(timeout=10)
    if Path(tmux_env["TMUX_TMPDIR"]).exists():
        subprocess.run([tmux, "kill-server"], env=tmux_env, capture_output=True)
        time.sleep(.2)
    t.cleanup()
