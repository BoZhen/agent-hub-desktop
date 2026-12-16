"""Tmux Hub APIs — list, create, and browse directories (and make new ones) for tmux session management."""
from __future__ import annotations

import asyncio
import logging
import os
import re
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from agent_hub.api.uploads import attachment_paths
from agent_hub.services import claude_accounts, tmux_input
from agent_hub.services.session_manager import mark_tmux_ended, tmux_lifecycle_lock

# The launcher offers Claude Code, Codex, and — when their config
# directories exist — Claude Code on further accounts (claude2, claude3;
# services/claude_accounts.py). Each runs plain
# with the tool's default model. Approvals and sandboxing follow the
# user's own configuration (Claude: permissions.defaultMode in
# settings.json; Codex: approval_policy and sandbox_mode in config.toml),
# so no flag is added. Codex runs bare: its hooks are a native feature
# (`[features] hooks = true` plus ~/.codex/hooks.json), so no wrapper
# such as oh-my-codex is needed. pi reports through the extension in
# scripts/pi-hub-extension.js and does not ask before running tools.
# opencode reports through the plugin in scripts/opencode-hub-plugin.js.
# Its plugins run in its server, which by default is a background service
# shared by every opencode client; `--standalone` gives each terminal UI a
# private server of its own, started inside the pane, so the plugin knows
# the session's tmux. Its approvals follow its own `permissions` setting.
# Kimi Code reports through its hooks ([[hooks]] in ~/.kimi-code/config.toml
# running scripts/kimi-hub-hook.sh); it asks before running commands and
# writing files unless started in one of its auto modes.
# The keys double as the session's `tool` value once hooks report in, so
# restore.py can rebuild the same command and environment on resume;
# keep them stable. "claude-yolo", "codex-yolo" and "omx-yolo" are
# retired keys: rows launched by earlier versions still carry them, and
# restore.py still knows their flags.
_ALLOWED_COMMANDS = {
    "claude",
    "claude2",
    "claude3",
    "codex",
    "pi",
    "opencode",
    "kimi",
}

# Maps a virtual command key → the actual binary name that gets resolved
# via shutil.which.
_COMMAND_BIN: dict[str, str] = {
    "claude": "claude",
    "claude2": "claude",
    "claude3": "claude",
    "codex": "codex",
    "pi": "pi",
    "opencode": "opencode",
    "kimi": "kimi",
}

# Extra args appended after the resolved command path.
_COMMAND_ARGS: dict[str, list[str]] = {
    "claude": [],
    "claude2": [],
    "claude3": [],
    "codex": [],
    "pi": [],
    "opencode": ["--standalone"],
    "kimi": [],
}

# Auto-name prefix for the generated tmux name: "claude-<workdir>-N",
# "claude2-<workdir>-N", "claude3-<workdir>-N", "codex-<workdir>-N", "pi-<workdir>-N",
# "opencode-<workdir>-N" and "kimi-<workdir>-N".
_NAME_PREFIX: dict[str, str] = {
    "claude": "claude",
    "claude2": "claude2",
    "claude3": "claude3",
    "codex": "codex",
    "pi": "pi",
    "opencode": "opencode",
    "kimi": "kimi",
}


def launch_env(tool: str, config: Any) -> dict[str, str]:
    """Environment a tmux needs for `tool`, shared by launch, resume and
    fork so a session of a further Claude account (claude2, claude3)
    always opens under its own CLAUDE_CONFIG_DIR."""
    directory = claude_accounts.config_dir(tool, config)
    return {"CLAUDE_CONFIG_DIR": directory} if directory else {}


# Codex asks the terminal for its background colour once, when it starts
# (OSC 11, 250 ms), and shades the prompts you typed only if it gets an
# answer. tmux answers for a pane only while a terminal is attached, and
# the Hub starts sessions detached, before the web terminal connects. So a
# Codex pane first asks the same question itself, every 0.25 s, until a
# terminal answers or CODEX_TERMINAL_WAIT_S passes; then Codex starts.
CODEX_TERMINAL_WAIT_S = 10


def terminal_wait_sh() -> str:
    """Shell commands that return once a terminal answers the colour
    query, or after CODEX_TERMINAL_WAIT_S. The answer ends with ESC \\,
    so `read -d '\\'` takes all of it."""
    # The Bash shipped with macOS needs an integer timeout for read -t.
    timeout = 1 if sys.platform == "darwin" else 0.25
    tries = max(1, round(CODEX_TERMINAL_WAIT_S / timeout))
    return (
        r"""if [ -t 0 ] && s=$(stty -g); then stty raw -echo; n=%d; """
        r"""while [ "$n" -gt 0 ]; do printf '\033]11;?\033\\'; """
        rf"""IFS= read -r -d '\' -t {timeout} reply && break; n=$((n-1)); done; """
        r"""stty "$s"; fi; """
    ) % tries


def wait_for_terminal(argv: list[str]) -> list[str]:
    """Pane command that runs argv once a terminal answers the colour
    query (see CODEX_TERMINAL_WAIT_S)."""
    return ["bash", "-c", terminal_wait_sh() + 'exec "$@"', "_", *argv]


def session_path(env: Mapping[str, str] | None = None) -> str:
    """PATH pinned onto a session the Hub starts (launch, resume, fork).

    It is the Hub's own PATH, which main._augment_path extends with the
    user's CLI directories, minus the Hub's virtualenv: `uv run` puts
    .venv/bin first, and pinning that made `python` in every session the
    Hub started resolve to the Hub's interpreter.
    """
    env = os.environ if env is None else env
    drop = set()
    if env.get("VIRTUAL_ENV"):
        drop.add(os.path.normpath(os.path.join(env["VIRTUAL_ENV"], "bin")))
    if sys.prefix != sys.base_prefix:
        drop.add(os.path.normpath(os.path.join(sys.prefix, "bin")))
    parts = env.get("PATH", "").split(os.pathsep)
    return os.pathsep.join(p for p in parts if p and os.path.normpath(p) not in drop)

logger = logging.getLogger(__name__)
router = APIRouter()

_SEP = "\t"
_FORMAT = _SEP.join([
    "#{session_name}",
    "#{pane_current_path}",
    "#{session_attached}",
    "#{session_created}",
    "#{pane_dead}",
    "#{@agent_hub_title}",
])


def _extra_command_dirs(home: Path | None = None) -> list[str]:
    """Return user-level CLI install dirs missing from systemd user PATH.

    The Hub usually runs as a systemd user service.  That environment often
    does not load interactive shell startup files, so CLIs installed by nvm /
    npm / uv can be invisible to ``shutil.which`` even though they work in a
    normal terminal.  Keep this list conservative and user-scoped.
    """
    root = (home or Path.home()).expanduser()
    dirs = [
        root / ".local" / "bin",
        root / ".bun" / "bin",
        root / ".npm-global" / "bin",
        root / ".nvm" / "current" / "bin",
        # Kimi Code's installer puts its binary here.
        root / ".kimi-code" / "bin",
    ]
    node_versions = root / ".nvm" / "versions" / "node"
    if node_versions.is_dir():
        dirs.extend(sorted(node_versions.glob("*/bin"), reverse=True))
    # fnm uses a different layout: ~/.fnm/node-versions/<ver>/installation/bin
    fnm_versions = root / ".fnm" / "node-versions"
    if fnm_versions.is_dir():
        dirs.extend(sorted(fnm_versions.glob("*/installation/bin"), reverse=True))
    return [str(path) for path in dirs if path.is_dir()]


def _resolve_command(bin_name: str, *, path_env: str | None = None, home: Path | None = None) -> str | None:
    """Resolve a command using PATH plus common per-user CLI directories."""
    search_path = path_env if path_env is not None else os.environ.get("PATH", "")
    paths = [p for p in search_path.split(os.pathsep) if p]
    seen = set(paths)
    for extra in _extra_command_dirs(home):
        if extra not in seen:
            paths.append(extra)
            seen.add(extra)
    for directory in paths:
        candidate = Path(directory) / bin_name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


async def _tmux_ls() -> list[dict[str, Any]]:
    proc = await asyncio.create_subprocess_exec(
        "tmux", "ls", "-F", _FORMAT,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    stdout, _ = await proc.communicate()
    if proc.returncode != 0:
        return []
    sessions: list[dict[str, Any]] = []
    for line in stdout.decode("utf-8", errors="replace").splitlines():
        parts = line.split(_SEP)
        if len(parts) < 5:
            continue
        name, cwd, attached, created, dead = parts[:5]
        title = parts[5] if len(parts) > 5 else ""
        try:
            created_ts = int(created)
        except ValueError:
            created_ts = 0
        sessions.append({
            "name": name,
            "cwd": cwd,
            "attached": attached == "1",
            "created_at": created_ts,
            "dead": dead == "1",
            "title": title or None,
        })
    return sessions


@router.get("/tmux/list")
async def list_tmux(request: Request) -> dict[str, list]:
    """List tmux sessions not currently owned by an active/idle Claude session."""
    conn = request.app.state.db
    sessions = await _tmux_ls()

    cursor = await conn.execute(
        "SELECT DISTINCT tmux_session FROM sessions "
        "WHERE tmux_session IS NOT NULL AND status IN ('active', 'idle')"
    )
    rows = await cursor.fetchall()
    claimed = {r["tmux_session"] for r in rows if r["tmux_session"]}

    bare = [s for s in sessions if s["name"] not in claimed]
    return {"sessions": bare}


class NewTmuxRequest(BaseModel):
    name: str | None = None
    cwd: str
    command: str | None = None  # e.g. "claude" — launched inside the new tmux
    title: str | None = None  # the session's name in the Hub; renamable later


def clean_title(raw: str | None) -> str:
    """A Hub name: one line, at most 80 characters (400 otherwise)."""
    title = " ".join((raw or "").split())
    if len(title) > 80:
        raise HTTPException(400, "Session name is limited to 80 characters")
    return title


# Matches the web-terminal server's accepted name regex so every name
# agent-hub hands out can be attached to from the browser.
_VALID_NAME_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")


def _auto_name(cwd: str, existing: set[str], prefix: str = "") -> str:
    base = os.path.basename(cwd.rstrip("/")) or "tmux"
    # Collapse any non-ASCII-safe runs to a single hyphen so Chinese
    # directory names / spaces still produce an attachable name.
    base = re.sub(r"[^a-zA-Z0-9_-]+", "-", base).strip("-") or "tmux"
    if prefix:
        base = f"{prefix}-{base}"
    # Leave room for a "-NNN" suffix within the 64-char cap.
    if len(base) > 60:
        base = base[:60].rstrip("-") or "tmux"
    i = 1
    while f"{base}-{i}" in existing:
        i += 1
    return f"{base}-{i}"


def _valid_tmux_name(name: str) -> bool:
    return bool(_VALID_NAME_RE.match(name))


@router.post("/tmux/new")
async def new_tmux(request: Request, req: NewTmuxRequest) -> dict[str, Any]:
    cwd_path = Path(req.cwd).expanduser()
    if not cwd_path.is_absolute():
        raise HTTPException(400, "cwd must be an absolute path")
    try:
        resolved = cwd_path.resolve(strict=True)
    except FileNotFoundError:
        raise HTTPException(400, f"cwd does not exist: {req.cwd}")
    if not resolved.is_dir():
        raise HTTPException(400, f"cwd is not a directory: {req.cwd}")
    if not os.access(resolved, os.R_OK | os.X_OK):
        raise HTTPException(400, f"cwd is not accessible: {req.cwd}")

    title = clean_title(req.title)
    cmd_path: str | None = None
    if req.command:
        if req.command not in _ALLOWED_COMMANDS:
            raise HTTPException(
                400,
                f"command must be one of {sorted(_ALLOWED_COMMANDS)}",
            )
        if req.command in claude_accounts.ACCOUNTS and not claude_accounts.config_dir(req.command, request.app.state.config):
            raise HTTPException(
                400,
                f"Claude account {req.command} is not set up: AGENT_HUB_{req.command.upper()}_CONFIG_DIR must point at its config directory",
            )
        bin_name = _COMMAND_BIN.get(req.command, req.command)
        cmd_path = _resolve_command(bin_name)
        if not cmd_path:
            raise HTTPException(400, f"command not found in PATH: {bin_name}")

    existing_sessions = await _tmux_ls()
    existing_names = {s["name"] for s in existing_sessions}

    name = req.name.strip() if req.name else ""
    if name:
        # Fold Chinese-IME smart punctuation back to ASCII so a user
        # typing "codex-a" with "智能标点" on doesn't silently create a
        # session the web-terminal will refuse to attach to.
        name = name.replace("\u2013", "-").replace("\u2014", "-")
        if not _valid_tmux_name(name):
            raise HTTPException(
                400,
                "tmux name must be 1-64 ASCII letters/digits/underscore/hyphen",
            )
        if name in existing_names:
            raise HTTPException(409, f"tmux session '{name}' already exists")
    else:
        cmd_key = req.command or ""
        name = _auto_name(
            str(resolved), existing_names,
            prefix=_NAME_PREFIX.get(cmd_key, cmd_key),
        )

    tmux_args = [
        "tmux", "new-session", "-d", "-s", name, "-c", str(resolved),
    ]
    # Pin the hub's augmented PATH onto the new session. Without this,
    # `tmux new-session -d` inherits the long-running tmux server's
    # PATH (set when the user first ran tmux outside the hub), not
    # the hub process's. claude/codex hooks inside the pane then can't
    # find user-installed node, codex, etc. -e is per-session, so other
    # tmux sessions are unaffected. session_path() leaves out the Hub's
    # own virtualenv.
    path = session_path()
    if path:
        tmux_args.extend(["-e", f"PATH={path}"])
    for key, value in launch_env(req.command or "", request.app.state.config).items():
        tmux_args.extend(["-e", f"{key}={value}"])
    if cmd_path:
        argv = [
            cmd_path,
            *_COMMAND_ARGS.get(req.command or "", []),
            *claude_accounts.settings_args(req.command, str(resolved), request.app.state.config),
        ]
        if req.command == "pi" and title:
            # pi keeps a session name of its own; give it the same one.
            argv += ["--name", title]
        if req.command == "opencode" and title:
            # opencode titles a new session itself after the first prompt;
            # the plugin hands it this name instead.
            argv = ["env", f"AGENT_HUB_TITLE={title}", *argv]
        tmux_args.extend(wait_for_terminal(argv) if req.command == "codex" else argv)

    proc = await asyncio.create_subprocess_exec(
        *tmux_args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr = await proc.communicate()
    if proc.returncode != 0:
        err = stderr.decode("utf-8", errors="replace").strip() or "unknown"
        raise HTTPException(500, f"tmux new-session failed: {err}")

    if cmd_path:
        from agent_hub.services.session_manager import mark_hub_launched
        mark_hub_launched(name, req.command or "")
    if title:
        await tmux_input.set_tmux_title(name, title)

    return {"name": name, "cwd": str(resolved), "command": req.command, "title": title or None}


class KillTmuxRequest(BaseModel):
    name: str


async def end_tmux(conn, name: str, *, missing_only: bool = False) -> bool:
    """Caller holds tmux_lifecycle_lock. Dismiss never runs kill-session.

    '=' disables tmux prefix matching: a missing 'work' must not kill
    'work-2'. Only a confirmed absence counts as an already-ended session.
    """
    command = "has-session" if missing_only else "kill-session"
    proc = await asyncio.create_subprocess_exec(
        "tmux", command, "-t", f"={name}",
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr = await proc.communicate()
    if proc.returncode == 0:
        if missing_only:
            raise HTTPException(409, "This session is connected again. Nothing was stopped.")
    else:
        err = stderr.decode("utf-8", errors="replace").strip() or "unknown"
        if not (err.startswith(("can't find session:", "no server running on ", "no sessions"))
                or (err.startswith("error connecting to ") and err.endswith("(No such file or directory)"))):
            raise HTTPException(500, f"tmux {command} failed: {err}")
    await mark_tmux_ended(conn, name)
    return proc.returncode == 0


@router.post("/tmux/kill")
async def kill_tmux(request: Request, req: KillTmuxRequest) -> dict[str, Any]:
    """Bare tmux sessions and older clients that still close by name."""
    if not _valid_tmux_name(req.name):
        raise HTTPException(400, "invalid tmux name")
    async with tmux_lifecycle_lock:
        killed = await end_tmux(request.app.state.db, req.name)
    return {"name": req.name, "killed": killed}


def check_phone_keys(keys: list[str]) -> None:
    """Refuse keys a phone may not press (tmux_input.PHONE_KEYS)."""
    allowed = tmux_input.PHONE_KEYS
    if not keys or len(keys) > 8 or any(k not in allowed for k in keys):
        raise HTTPException(400, f"keys must be 1 to 8 of {', '.join(sorted(allowed))}")


class TmuxInputRequest(BaseModel):
    name: str
    text: str | None = None  # pasted, then Enter unless submit is false
    submit: bool = True
    attachments: list[str] = []  # files saved by POST /uploads, pasted before the text
    keys: list[str] = []  # tmux key names from tmux_input.PHONE_KEYS, pressed after the text


@router.post("/tmux/input")
async def tmux_type(request: Request, req: TmuxInputRequest) -> dict[str, Any]:
    """Type into the agent CLI of a tmux by name. The phone page uses it for
    a session it has just started and the Hub does not know yet: Codex,
    opencode and Kimi Code report a session only with its first prompt,
    which has to be typed somewhere. Once the session reports, the session endpoints
    (/sessions/{id}/send and /keys) take over."""
    if not _valid_tmux_name(req.name):
        raise HTTPException(400, "invalid tmux name")
    text = (req.text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    attachments = attachment_paths(request, req.attachments)
    if not text and not attachments and not req.keys:
        raise HTTPException(400, "nothing to type")
    if req.keys:
        check_phone_keys(req.keys)
    if req.name not in {s["name"] for s in await _tmux_ls()}:
        raise HTTPException(404, f"tmux session '{req.name}' not found")
    try:
        pane = await tmux_input.agent_pane(req.name)
        if text or attachments:
            await tmux_input.send(pane, text, req.submit, attachments)
        if req.keys:
            await tmux_input.press(pane, *req.keys)
    except tmux_input.NoAgentError as e:
        raise HTTPException(409, str(e))
    except tmux_input.TmuxInputError as e:
        raise HTTPException(502, str(e))
    return {"ok": True}


@router.get("/browse")
async def browse(path: str = Query(default=""), hidden: bool = Query(default=False)) -> dict[str, Any]:
    """List subdirectories of path for the directory picker. Folders whose
    name starts with "." are left out unless hidden is set (the path
    completion asks for them once a name starts with ".")."""
    if not path:
        path = str(Path.home())
    p = Path(path).expanduser()
    if not p.is_absolute():
        raise HTTPException(400, "path must be absolute")
    try:
        resolved = p.resolve(strict=True)
    except FileNotFoundError:
        raise HTTPException(404, f"path not found: {path}")
    if not resolved.is_dir():
        raise HTTPException(400, f"not a directory: {path}")
    if not os.access(resolved, os.R_OK | os.X_OK):
        raise HTTPException(403, f"not accessible: {path}")

    entries: list[dict[str, Any]] = []
    try:
        for child in sorted(resolved.iterdir(), key=lambda c: c.name.lower()):
            if child.name.startswith(".") and not hidden:
                continue
            try:
                if not child.is_dir():
                    continue
            except OSError:
                continue
            if not os.access(child, os.R_OK | os.X_OK):
                continue
            entries.append({"name": child.name, "is_dir": True})
    except PermissionError:
        raise HTTPException(403, f"permission denied: {path}")

    parent = str(resolved.parent) if resolved != resolved.parent else None
    return {
        "path": str(resolved),
        "parent": parent,
        "entries": entries,
    }


class MkdirRequest(BaseModel):
    path: str
    name: str


@router.post("/browse/mkdir")
async def mkdir(req: MkdirRequest) -> dict[str, Any]:
    """Create folder name inside path, for the directory picker's New
    folder. Only that one level is created, and an existing folder is an
    error rather than reused."""
    name = req.name.strip()
    if not name or name in (".", "..") or "/" in name or "\0" in name:
        raise HTTPException(400, "a folder name cannot be empty, '.', '..' or contain '/'")
    p = Path(req.path).expanduser()
    if not p.is_absolute():
        raise HTTPException(400, "path must be absolute")
    try:
        parent = p.resolve(strict=True)
    except FileNotFoundError:
        raise HTTPException(404, f"path not found: {req.path}")
    if not parent.is_dir():
        raise HTTPException(400, f"not a directory: {req.path}")
    target = parent / name
    try:
        target.mkdir()
    except FileExistsError:
        raise HTTPException(409, f"{name} already exists")
    except PermissionError:
        raise HTTPException(403, f"permission denied: {parent}")
    except OSError as e:
        raise HTTPException(400, f"cannot create {name}: {e.strerror}")
    return {"path": str(target)}
