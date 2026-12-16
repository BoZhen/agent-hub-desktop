"""Further Claude Code accounts, each in a config directory of its own.

Claude Code keeps an account (login or API settings, transcripts, hooks)
in the directory CLAUDE_CONFIG_DIR names, ~/.claude unless set. Each
account here has a launcher key, which is also the `tool` of its
sessions, and a HubConfig field naming its directory. The launcher offers
an account while its directory exists, and launching, resuming, restarting
or forking one of its sessions sets CLAUDE_CONFIG_DIR again.

A session started outside the Hub (a `claude3` typed in tmux) reports
through the same hooks as the main account, so its account is told by
where its transcript lives: <config dir>/projects/.
"""
from __future__ import annotations

import errno
import json
import logging
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

import aiosqlite

logger = logging.getLogger(__name__)

# Launcher key → HubConfig field with the account's config directory.
ACCOUNTS: dict[str, str] = {
    "claude2": "claude2_config_dir",
    "claude3": "claude3_config_dir",
}


def config_dir(tool: str | None, config: Any) -> str | None:
    """Expanded path of the account's config directory, or None when the
    tool is no account here or its directory does not exist."""
    field = ACCOUNTS.get(tool or "")
    raw = getattr(config, field, None) if field and config is not None else None
    if not raw:
        return None
    path = Path(raw).expanduser()
    return str(path) if path.is_dir() else None


def config_dirs(config: Any) -> list[str]:
    """The config directories of the accounts set up on this machine."""
    return [d for d in (config_dir(tool, config) for tool in ACCOUNTS) if d]


def account_dirs(config: Any) -> dict[str, Path]:
    result = {"claude": Path.home() / ".claude"}
    for key in ACCOUNTS:
        if directory := config_dir(key, config):
            result[key] = Path(directory)
    return {key: path.resolve() for key, path in result.items() if path.is_dir()}


def account_key(row: dict) -> str | None:
    tool = row.get("tool")
    if row.get("parent_session_id"):
        return None
    if tool in ("claude", "claude-fork"):
        return "claude"
    return tool if tool in ACCOUNTS else None


def history_missing(row: dict, config: Any) -> bool:
    """SessionStart alone does not guarantee Claude ever wrote a file."""
    if row.get("status") != "stopped" or not account_key(row):
        return False
    if row.get("transcript_path") and Path(row["transcript_path"]).is_file():
        return False
    try:
        return not any(_project_file(root, row).is_file() for root in account_dirs(config).values())
    except ValueError:
        return True


def _project_file(root: Path, row: dict) -> Path:
    # Same encoding as Claude Code and claude-console.proj_folder. Do not
    # accept a client-supplied filename, even one stored in a hook payload.
    sid, cwd = row["session_id"], row["cwd"]
    if not re.fullmatch(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", sid) or not os.path.isabs(cwd):
        raise ValueError("Invalid Claude session ID or working directory")
    folder = re.sub("[^A-Za-z0-9]", "-", os.path.abspath(cwd))
    path = root / "projects" / folder / (sid + ".jsonl")
    if path.parent.parent.is_symlink() or path.parent.is_symlink() or path.is_symlink():
        raise ValueError("Cannot transfer a symlinked Claude transcript")
    return path


def transfer_paths(row: dict, target: str, config: Any) -> tuple[Path, Path]:
    """Plan a handover, or adopt a transcript already moved by Claude Console."""
    source = account_key(row)
    roots = account_dirs(config)
    if source not in roots or target not in roots or roots[source] == roots[target]:
        raise ValueError("Choose a different configured Claude account")
    src = _project_file(roots[source], row)
    dst = _project_file(roots[target], row)
    if src.exists() and dst.exists():
        raise ValueError("Both accounts have this transcript. Neither copy was changed.")
    if not src.exists() and row["status"] == "stopped" and dst.exists():
        src = dst
    if not src.is_file():
        raise ValueError("No saved conversation found for this session ID in either account")
    if src != dst and row.get("transcript_path") and Path(row["transcript_path"]).resolve() != src:
        raise ValueError("The recorded transcript is in another project or account")
    # Check the id inside the file too. A path by itself is insufficient.
    with src.open("rb") as f:
        for line in f.read(1024 * 1024).splitlines():
            try:
                obj = json.loads(line)
            except (UnicodeDecodeError, ValueError):
                continue
            if isinstance(obj, dict) and obj.get("sessionId"):
                if obj["sessionId"] == row["session_id"]:
                    return src, dst
                break
    raise ValueError("Cannot verify the Claude session ID in the transcript")


def _move(src: Path, dst: Path) -> None:
    """Publish a complete file without overwriting a competing destination."""
    dst.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        os.link(src, dst, follow_symlinks=False)
    except OSError as exc:
        if exc.errno != errno.EXDEV:
            raise
        with tempfile.NamedTemporaryFile(dir=dst.parent) as tmp, src.open("rb") as source:
            shutil.copyfileobj(source, tmp)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.link(tmp.name, dst)
    try:
        src.unlink()
    except OSError:
        dst.unlink()
        raise


async def transfer(conn: aiosqlite.Connection, row: dict, target: str, config: Any) -> None:
    """Caller holds the session and tmux locks and has waited for Claude to exit."""
    src, dst = transfer_paths(row, target, config)
    if src != dst:
        _move(src, dst)
    try:
        cur = await conn.execute(
            "UPDATE sessions SET tool = ?, transcript_path = ? "
            "WHERE session_id = ? AND tool = ? AND status = 'stopped' AND parent_session_id IS NULL",
            (target, str(dst), row["session_id"], row["tool"]),
        )
        if cur.rowcount != 1:
            raise ValueError("The session changed. Refresh and try again.")
        await conn.commit()
    except Exception:
        if src != dst:
            _move(dst, src)
        raise


def tool_for_transcript(transcript_path: str | None, config: Any) -> str | None:
    """The account whose config directory holds this transcript, or None
    (the main account, or no transcript)."""
    if not transcript_path:
        return None
    for tool in ACCOUNTS:
        directory = config_dir(tool, config)
        if directory and transcript_path.startswith(directory.rstrip("/") + "/"):
            return tool
    return None


def settings_args(tool: str | None, cwd: str | None, config: Any) -> list[str]:
    """Extra claude arguments for an account's session started in the home
    directory. There Claude Code reads ~/.claude/settings.json, the main
    account's file, as the project's settings, which outrank the account's
    own settings.json; `--settings` puts the account's file back on top."""
    directory = config_dir(tool, config)
    if not directory or not cwd:
        return []
    settings = Path(directory) / "settings.json"
    try:
        at_home = Path(cwd).expanduser().resolve() == Path.home().resolve()
    except OSError:
        return []
    return ["--settings", str(settings)] if at_home and settings.is_file() else []


async def reclassify(conn: aiosqlite.Connection, config: Any) -> int:
    """Give sessions recorded as the main account the account their
    transcript belongs to: rows from before an account was known to the
    Hub, or started outside it before this check existed. Returns the
    number of rows changed."""
    changed = 0
    for tool in ACCOUNTS:
        directory = config_dir(tool, config)
        if not directory:
            continue
        prefix = directory.rstrip("/") + "/"
        cursor = await conn.execute(
            "UPDATE sessions SET tool = ? WHERE tool IN ('claude', 'claude-fork') "
            "AND substr(transcript_path, 1, ?) = ?",
            (tool, len(prefix), prefix),
        )
        changed += cursor.rowcount or 0
    if changed:
        await conn.commit()
        logger.info("Moved %d session(s) to the account their transcript belongs to", changed)
    return changed
