"""Kimi Code sessions, read from Kimi's own session files.

Kimi Code keeps each session in a directory of its own,
$KIMI_CODE_HOME/sessions/<workspace>/<session id>/ (KIMI_CODE_HOME is
~/.kimi-code unless set), and what the main agent does in
agents/main/wire.jsonl, one JSON record per line. The Hub reads three
kinds of record:

- "agent.message.appended": a message of the conversation, in
  message.message: {"role": "user" | "assistant" | "tool", "content":
  [{"type": "text", "text"} | {"type": "think"} | ...], "toolCalls":
  [{"name", "arguments": "<JSON text>"}]}. A message the user typed has
  message.meta.source "input".
- "turn.ended": the end of a turn, with "reason" "completed", "cancelled"
  (Esc) or "failed" (and "error": {"message"}).
- "usage.record": the tokens of one model request, "model" and "usage":
  {"inputOther", "output", "inputCacheRead", "inputCacheCreation"}.

A turn's messages are written when it ends, before Kimi runs its Stop
hook. The hooks name the session but not this file, so it is found by the
session id.
"""
from __future__ import annotations

import glob
import json
import os
import re
from typing import Any

# Kimi names a session "session_<uuid>".
_SESSION_ID_RE = re.compile(r"^session_[0-9A-Za-z-]+$")
# How much of the end of the file last_reply reads.
_TAIL_BYTES = 512 * 1024


def home() -> str:
    """Kimi Code's data directory."""
    return os.path.expanduser(os.environ.get("KIMI_CODE_HOME") or "~/.kimi-code")


def wire_path(session_id: str) -> str | None:
    """The main agent's wire.jsonl of a session, or None."""
    if not _SESSION_ID_RE.match(session_id or ""):
        return None
    pattern = os.path.join(
        glob.escape(home()), "sessions", "*", session_id, "agents", "main", "wire.jsonl"
    )
    hits = glob.glob(pattern)
    return max(hits, key=os.path.getmtime) if hits else None


def message_text(content: Any) -> str:
    """The text blocks of a message's content; an image counts as
    "[image]" and the model's thinking is left out."""
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    parts = []
    for block in content:
        if not isinstance(block, dict):
            continue
        if block.get("type") == "text":
            parts.append(block.get("text") or "")
        elif block.get("type") in ("image", "image_url"):
            parts.append("[image]")
    return "\n".join(p for p in parts if p).strip()


def read_usage(path: str) -> dict | None:
    """Token totals and the latest model of a session, in read_usage's
    shape (transcript_reader), or None when the file cannot be read."""
    totals = {"input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_create_tokens": 0}
    model = None
    try:
        with open(path, "rb") as f:
            for line in f:
                # Most lines are other records; skip them before parsing.
                if b'"usage.record"' not in line:
                    continue
                record = _parse(line)
                if record is None or record.get("type") != "usage.record":
                    continue
                usage = record.get("usage")
                if isinstance(usage, dict):
                    totals["input_tokens"] += _count(usage.get("inputOther"))
                    totals["output_tokens"] += _count(usage.get("output"))
                    totals["cache_read_tokens"] += _count(usage.get("inputCacheRead"))
                    totals["cache_create_tokens"] += _count(usage.get("inputCacheCreation"))
                model = record.get("model") or model
    except OSError:
        return None
    return {**totals, "model": model}


def last_reply(path: str) -> str | None:
    """The text of the newest assistant message in the last turn, or None
    when that turn has none."""
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - _TAIL_BYTES))
            lines = f.read().split(b"\n")
    except OSError:
        return None
    for line in reversed(lines):
        record = _parse(line)
        if record is None:
            continue
        if record.get("type") == "turn.prompt":
            return None
        message = user_or_assistant(record)
        if message is None:
            continue
        if message.get("role") == "user":
            return None
        text = message_text(message.get("content"))
        if text:
            return text
    return None


def user_or_assistant(record: dict) -> dict | None:
    """The message of an "agent.message.appended" record when it is one the
    user typed or a reply of the model; None for anything else (tool
    results, text Kimi adds to the context)."""
    if record.get("type") != "agent.message.appended":
        return None
    wrapper = record.get("message")
    message = wrapper.get("message") if isinstance(wrapper, dict) else None
    if not isinstance(message, dict):
        return None
    role = message.get("role")
    if role == "assistant":
        return message
    meta = wrapper.get("meta") if isinstance(wrapper, dict) else None
    if role == "user" and isinstance(meta, dict) and meta.get("source") == "input":
        return message
    return None


def _parse(line: bytes) -> dict | None:
    line = line.strip()
    if not line:
        return None
    try:
        record = json.loads(line)
    except ValueError:
        return None
    return record if isinstance(record, dict) else None


def _count(value: Any) -> int:
    return value if isinstance(value, int) else 0
