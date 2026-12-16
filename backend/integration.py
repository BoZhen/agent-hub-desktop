"""Optional, user-confirmed CLI hooks. No credentials in CLI configuration."""
import http.client
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import tomllib
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parent
HOME = Path.home()
CONFIG = Path(os.environ.get("XDG_CONFIG_HOME") or HOME / ".config")
CODEX = Path(os.environ.get("CODEX_HOME") or HOME / ".codex")
FILES = {
    "claude": Path(os.environ.get("CLAUDE_CONFIG_DIR") or HOME / ".claude") / "settings.json",
    "codex": CODEX / "hooks.json",
    "kimi": Path(os.environ.get("KIMI_CODE_HOME") or HOME / ".kimi-code") / "config.toml",
    "pi": HOME / ".pi/agent/extensions/agent-hub-desktop.js",
    "opencode": CONFIG / "opencode/plugins/agent-hub-desktop.js",
}
EVENTS = ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop")
MARK = "Agent Hub Desktop"
HOOK = "integration.py"
START = "# >>> Agent Hub Desktop"
END = "# <<< Agent Hub Desktop"


def write_private(path, text):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8") as tmp:
        tmp.write(text)
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def read(path):
    if path.is_symlink():
        raise ValueError("配置为符号链接，请手动接入，原文件未修改。")
    return path.read_text(encoding="utf-8") if path.exists() else ""


def owned(command):
    return "/backend/integration.py" in command and " report " in command


def json_config(tool, old, cmd):
    obj = json.loads(old or "{}")
    hooks = obj.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        raise ValueError("无法识别 hooks 配置。")
    for event in EVENTS + (("PostToolUseFailure",) if tool == "claude" else ()):
        entries = hooks.get(event, [])
        kept = []
        for entry in entries:
            actions = entry.get("hooks", [])
            filtered = [a for a in actions if not owned(a.get("command", ""))]
            if actions == filtered:
                kept.append(entry)
            elif filtered:
                kept.append({**entry, "hooks": filtered})
        if cmd:
            kept.append({"hooks": [{"type": "command", "command": cmd + " " + event, "timeout": 5}]})
        if kept:
            hooks[event] = kept
        else:
            hooks.pop(event, None)
    if not hooks:
        obj.pop("hooks")
    return json.dumps(obj, ensure_ascii=False, indent=2) + "\n"


def codex_features(old):
    current = tomllib.loads(old).get("features", {}).get("hooks")
    if current is True:
        return old
    if current is False:
        raise ValueError("Codex 已明确禁用 hooks。请先在 config.toml 中启用。")
    section = re.search(r"(?m)^[ \t]*\[features\][^\n]*$", old)
    flag = "\nhooks = true  " + START + "\n"
    if section:
        new = old[:section.end()] + flag + old[section.end():]
    else:
        new = old.rstrip() + "\n\n[features]" + flag
    if tomllib.loads(new)["features"]["hooks"] is not True:
        raise ValueError("请先在 Codex 配置中手动启用 hooks。")
    return new


def kimi_config(old, cmd):
    new = re.sub(r"(?ms)^# >>> Agent Hub Desktop\n.*?^# <<< Agent Hub Desktop\n?", "", old)
    if cmd:
        new = new.rstrip() + "\n\n" + START + "\n"
        for event in EVENTS + ("PostToolUseFailure", "StopFailure", "Interrupt"):
            new += f'[[hooks]]\nevent = "{event}"\ncommand = {json.dumps(cmd)}\ntimeout = 5\n'
        new += END + "\n"
    tomllib.loads(new)
    return new


def plugin(tool, marker):
    # Reuse the Hub's existing event translations. Re-read the per-launch
    # capability for every request, including after a desktop restart.
    filename = "pi-hub-extension.js" if tool == "pi" else "opencode-hub-plugin.js"
    src = (ROOT / "scripts" / filename).read_text()
    helper = """// Agent Hub Desktop
import {readFileSync as readHubState} from 'node:fs';
async function desktopRequest(path, options) {
  try {
    const state = JSON.parse(readHubState(MARKER_FILE, 'utf8'));
    if (!Number.isInteger(state.port) || !process.env.TMUX?.startsWith(state.runtime + '/')) return {status: 0};
    options.headers['X-Hub-Event-Key'] = state.key;
    options.redirect = 'error';
    return await fetch('http://127.0.0.1:' + state.port + path, options);
  } catch { return {status: 0}; }
}
""".replace("MARKER_FILE", json.dumps(str(marker)))
    if src.count("fetch(HUB + path,") != 1:
        raise ValueError("无法识别插件版本。")
    return helper + src.replace("fetch(HUB + path,", "desktopRequest(path,")


def change(tool, enable, data):
    path = FILES[tool]
    old = read(path)
    if not enable and not old:
        return
    cmd = shlex.join([sys.executable, "-I", "-B", str(ROOT / HOOK), "report", tool, str(data)]) if enable else ""
    if enable and tool not in ("pi", "opencode") and (
        "codex-hub-hook" in old or "kimi-hub-hook" in old or "/api/events" in old
    ):
        raise ValueError("发现已有 Hub 接入，请先核对原有配置，避免重复上报。")
    changes = []
    if tool in ("claude", "codex"):
        new = json_config(tool, old, cmd)
        if tool == "codex":
            config = CODEX / "config.toml"
            original = read(config)
            updated = codex_features(original) if enable else original.replace("\nhooks = true  " + START + "\n", "\n")
            tomllib.loads(updated)
            changes.append((config, original, updated))
    elif tool == "kimi":
        new = kimi_config(old, cmd)
    else:
        other = "pi-hub-extension.js" if tool == "pi" else "opencode-hub-plugin.js"
        if enable and (path.parent / other).exists():
            raise ValueError("发现已有 Hub 插件，请先核对原有配置，避免重复上报。")
        if old and not old.startswith("// " + MARK + "\n"):
            raise ValueError("同名插件已经存在，请先核对原文件。")
        new = plugin(tool, data / "events.json") if enable else ""
    changes.append((path, old, new))
    backup = data / "config-backups" / f"{time.time_ns()}-{tool}"
    for target, before, after in changes:
        if before != after and before:
            write_private(backup / target.name, before)
    for target, before, after in changes:
        if before == after:
            continue
        if read(target) != before:
            raise ValueError("配置有改动，请重新打开此窗口。")
        if after:
            write_private(target, after)
        else:
            target.unlink(missing_ok=True)


def report(tool, data, event):
    state = json.loads((data / "events.json").read_text())
    tmux = os.environ.get("TMUX", "")
    pane = os.environ.get("TMUX_PANE", "")
    local = tmux.startswith(state["runtime"] + "/")
    if not local and tool != "codex":
        return
    payload = json.load(sys.stdin)
    if event:
        payload.setdefault("hook_event_name", event)
    name = ""
    if local and pane and (tool != "codex" or event == "SessionStart"):
        line = subprocess.check_output([state["tmux"], "display-message", "-p", "-t", pane,
                                        "#{session_name}\t#{pane_pid}"], timeout=1, text=True)
        name, parent = line.strip().split("\t")
        if tool == "codex":
            # A shared app-server may retain the first TUI's environment.
            pid = os.getpid()
            if sys.platform == "darwin":
                lines = subprocess.check_output(
                    ["/bin/ps", "-ax", "-o", "pid=,ppid="], timeout=1, text=True
                )
                parents = {int(p): int(pp) for p, pp in (line.split() for line in lines.splitlines())}
                while pid > 1 and pid != int(parent):
                    pid = parents.get(pid, 0)
            else:
                while pid > 1 and pid != int(parent):
                    pid = int(Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[1])
            if pid != int(parent):
                name = ""
    if tool != "codex" and not name:
        return
    query = urlencode({"tool": tool, "host": socket.gethostname(), "tmux_session": name})
    conn = http.client.HTTPConnection("127.0.0.1", int(state["port"]), timeout=2)
    try:
        conn.request("POST", "/api/events?" + query, json.dumps(payload),
                     {"Content-Type": "application/json", "X-Hub-Event-Key": state["key"]})
        conn.getresponse().read()
    finally:
        conn.close()


if __name__ == "__main__":
    os.umask(0o077)
    action, tool, data_dir, *args = sys.argv[1:]
    data = Path(data_dir)
    if action == "report":
        try:
            report(tool, data, args[0] if args else "")
        except Exception:
            pass  # Never hold up an agent while the desktop is closed.
        if tool == "codex":
            print("{}")
    else:
        try:
            if action in ("install", "remove"):
                change(tool, action == "install", data)
            from glob import glob
            paths = [os.environ.get("PATH", ""), str(HOME / ".local/bin"), str(HOME / ".bun/bin"),
                     str(HOME / ".npm-global/bin"), str(HOME / ".kimi-code/bin"),
                     *glob(str(HOME / ".nvm/versions/node/*/bin")),
                     *glob(str(HOME / ".fnm/node-versions/*/installation/bin"))]
            rows = []
            for key, file in FILES.items():
                try:
                    content = read(file)
                    enabled = owned(content) if key in ("claude", "codex") else (
                        START in content if key == "kimi" else content.startswith("// " + MARK))
                except (OSError, ValueError):
                    enabled = False
                rows.append({"tool": key, "file": str(file), "enabled": enabled,
                             "installed": bool(shutil.which(key, path=os.pathsep.join(paths)))})
            print(json.dumps({"tools": rows}))
        except (OSError, ValueError, KeyError, AttributeError, TypeError) as e:
            print(json.dumps({"error": str(e)}))
