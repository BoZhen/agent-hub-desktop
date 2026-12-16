#!/usr/bin/env python3
"""Web terminal for tmux sessions: Tornado serves static/ and bridges a PTY
running `tmux attach` to the browser over a WebSocket."""

import base64
import fcntl
import json
import os
import pty
import re
import secrets
import signal
import struct
import subprocess
import termios
import uuid
from pathlib import Path

import tornado.ioloop
import tornado.web
import tornado.websocket

SHELL = os.environ.get("SHELL", "/usr/bin/bash")
PORT = int(os.environ.get("WEBTERMINAL_PORT", "7700"))
AUTH = os.environ.get("WEBTERMINAL_AUTH", "")  # user:pass
TMUX = "/usr/bin/tmux"


def _valid_session_name(name: str) -> bool:
    """Restrict tmux session names to safe characters."""
    return bool(re.match(r'^[a-zA-Z0-9_-]{1,64}$', name))


def _auto_session_name() -> str:
    return "auto-" + uuid.uuid4().hex[:8]

STATIC_DIR = Path(__file__).resolve().parent / "static"
INDEX_FILE = STATIC_DIR / "index.html"


def _static_version() -> str:
    """Cache-busting token for /static assets: the newest mtime under static/."""
    try:
        return str(int(max(p.stat().st_mtime for p in STATIC_DIR.rglob("*") if p.is_file())))
    except (ValueError, OSError):
        return "0"


def render_index() -> str:
    """The page shell with the asset version stamped into every /static URL.
    Read on each request so front-end edits show up without a restart."""
    return INDEX_FILE.read_text(encoding="utf-8").replace("__V__", _static_version())


class BasicAuthMixin:
    """HTTP Basic Auth check. Skipped when AUTH is empty."""

    def _check_auth(self):
        if not AUTH:
            return True
        header = self.request.headers.get("Authorization", "")
        if header.startswith("Basic "):
            try:
                decoded = base64.b64decode(header[6:]).decode()
                if secrets.compare_digest(decoded, AUTH):
                    return True
            except Exception:
                pass
        self.set_status(401)
        self.set_header("WWW-Authenticate", 'Basic realm="webterminal"')
        self.finish()
        return False


class IndexHandler(BasicAuthMixin, tornado.web.RequestHandler):
    def get(self):
        if not self._check_auth():
            return
        # Force re-fetch on each load. Without this, phone browsers
        # heuristically cache the HTML and keep showing the previous
        # version after we ship a fix.
        self.set_header("Cache-Control", "no-store")
        self.write(render_index())


class TermWebSocket(BasicAuthMixin, tornado.websocket.WebSocketHandler):
    def open(self):
        self.fd = None
        self.child_pid = None
        self.session_name = None
        self.is_anonymous = False
        if AUTH:
            header = self.request.headers.get("Authorization", "")
            ok = False
            if header.startswith("Basic "):
                try:
                    decoded = base64.b64decode(header[6:]).decode()
                    ok = secrets.compare_digest(decoded, AUTH)
                except Exception:
                    pass
            if not ok:
                self.close(4401, "Unauthorized")
                return

        # Parse URL parameters
        attach = self.get_argument("attach", None)
        name = self.get_argument("name", None)
        cwd = self.get_argument("cwd", None)
        cmd = self.get_argument("cmd", None)

        # Determine tmux command
        if attach:
            if not _valid_session_name(attach):
                self.close(4400, "Invalid session name")
                return
            rc = subprocess.call([TMUX, "has-session", "-t", attach],
                                 stderr=subprocess.DEVNULL)
            if rc != 0:
                self.close(4404, "Session not found")
                return
            self.session_name = attach
            tmux_cmd = [TMUX, "attach-session", "-t", attach]
        elif name:
            if not _valid_session_name(name):
                self.close(4400, "Invalid session name")
                return
            self.session_name = name
            tmux_cmd = [TMUX, "new-session", "-A", "-s", name]
        else:
            self.session_name = _auto_session_name()
            self.is_anonymous = True
            tmux_cmd = [TMUX, "new-session", "-s", self.session_name]

        # Spawn PTY with tmux
        master_fd, slave_fd = pty.openpty()
        child_pid = os.fork()
        if child_pid == 0:
            # child
            os.close(master_fd)
            os.setsid()
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
            os.dup2(slave_fd, 0)
            os.dup2(slave_fd, 1)
            os.dup2(slave_fd, 2)
            if slave_fd > 2:
                os.close(slave_fd)
            env = os.environ.copy()
            env["TERM"] = "xterm-256color"
            os.execvpe(tmux_cmd[0], tmux_cmd, env)
        else:
            # parent
            os.close(slave_fd)
            self.fd = master_fd
            self.child_pid = child_pid
            tornado.ioloop.IOLoop.current().add_handler(
                self.fd, self._read_pty, tornado.ioloop.IOLoop.READ
            )
            # Send initial cwd/cmd after tmux initializes
            if not attach and (cwd or cmd):
                loop = tornado.ioloop.IOLoop.current()
                if cwd:
                    loop.call_later(0.3, self._send_initial_keys,
                                    f"cd {cwd}")
                if cmd:
                    delay = 0.5 if cwd else 0.3
                    loop.call_later(delay, self._send_initial_keys, cmd)

    def _send_initial_keys(self, text):
        """Send a command string to the tmux session via the PTY."""
        if self.fd:
            try:
                os.write(self.fd, (text + "\n").encode())
            except OSError:
                pass

    def _read_pty(self, fd, events):
        try:
            data = os.read(fd, 65536)
            if data:
                self.write_message(data, binary=True)
            else:
                self.close()
        except OSError:
            self.close()

    def on_message(self, message):
        if isinstance(message, str) and message.startswith("{"):
            try:
                msg = json.loads(message)
                if msg.get("type") == "resize":
                    cols, rows = msg["cols"], msg["rows"]
                    winsize = struct.pack("HHHH", rows, cols, 0, 0)
                    fcntl.ioctl(self.fd, termios.TIOCSWINSZ, winsize)
                    if self.child_pid:
                        os.kill(self.child_pid, signal.SIGWINCH)
                    return
            except (ValueError, KeyError):
                pass
        if self.fd:
            os.write(self.fd, message if isinstance(message, bytes) else message.encode())

    def on_close(self):
        if self.fd:
            try:
                tornado.ioloop.IOLoop.current().remove_handler(self.fd)
            except Exception:
                pass
            try:
                os.close(self.fd)
            except OSError:
                pass
        if self.child_pid:
            try:
                os.waitpid(self.child_pid, os.WNOHANG)
            except OSError:
                pass
        # Clean up anonymous sessions (no one will reattach)
        if self.is_anonymous and self.session_name:
            try:
                subprocess.call([TMUX, "kill-session", "-t", self.session_name],
                                stderr=subprocess.DEVNULL)
            except Exception:
                pass

    def check_origin(self, origin):
        return True


class ListTerminalsHandler(BasicAuthMixin, tornado.web.RequestHandler):
    def get(self):
        if not self._check_auth():
            return
        result = subprocess.run(
            [TMUX, "list-sessions", "-F",
             "#{session_name}|#{session_created}|#{session_windows}|#{session_attached}"],
            capture_output=True, text=True,
        )
        sessions = []
        for line in result.stdout.strip().splitlines():
            if not line:
                continue
            parts = line.split("|")
            if len(parts) >= 4:
                sessions.append({
                    "name": parts[0],
                    "created": int(parts[1]),
                    "windows": int(parts[2]),
                    "attached": int(parts[3]),
                })
        self.set_header("Content-Type", "application/json")
        self.write(json.dumps({"sessions": sessions}))


class SendKeysHandler(BasicAuthMixin, tornado.web.RequestHandler):
    def post(self, name):
        if not self._check_auth():
            return
        if not _valid_session_name(name):
            self.set_status(400)
            self.write(json.dumps({"error": "Invalid session name"}))
            return
        rc = subprocess.call([TMUX, "has-session", "-t", name],
                             stderr=subprocess.DEVNULL)
        if rc != 0:
            self.set_status(404)
            self.write(json.dumps({"error": "Session not found"}))
            return
        try:
            body = json.loads(self.request.body)
            keys = body["keys"]
        except (json.JSONDecodeError, KeyError):
            self.set_status(400)
            self.write(json.dumps({"error": "Body must contain 'keys'"}))
            return
        parts = keys.split("\n")
        for i, part in enumerate(parts):
            if part:
                subprocess.call([TMUX, "send-keys", "-t", name, "-l", part],
                                stderr=subprocess.DEVNULL)
            if i < len(parts) - 1:
                subprocess.call([TMUX, "send-keys", "-t", name, "Enter"],
                                stderr=subprocess.DEVNULL)
        self.set_header("Content-Type", "application/json")
        self.write(json.dumps({"ok": True}))


class KillTerminalHandler(BasicAuthMixin, tornado.web.RequestHandler):
    def delete(self, name):
        if not self._check_auth():
            return
        if not _valid_session_name(name):
            self.set_status(400)
            self.write(json.dumps({"error": "Invalid session name"}))
            return
        rc = subprocess.call([TMUX, "has-session", "-t", name],
                             stderr=subprocess.DEVNULL)
        if rc != 0:
            self.set_status(404)
            self.write(json.dumps({"error": "Session not found"}))
            return
        subprocess.call([TMUX, "kill-session", "-t", name],
                        stderr=subprocess.DEVNULL)
        self.set_header("Content-Type", "application/json")
        self.write(json.dumps({"ok": True}))


def main():
    app = tornado.web.Application(
        [
            (r"/", IndexHandler),
            (r"/ws", TermWebSocket),
            (r"/static/(.*)", tornado.web.StaticFileHandler, {"path": str(STATIC_DIR)}),
            (r"/api/terminals", ListTerminalsHandler),
            (r"/api/terminals/([^/]+)/send", SendKeysHandler),
            (r"/api/terminals/([^/]+)", KillTerminalHandler),
        ],
        # Server-side pings notice phones that fell asleep mid-session, so
        # the browser reconnects instead of sitting on a dead socket.
        websocket_ping_interval=20,
        websocket_ping_timeout=60,
    )
    app.listen(PORT, address="0.0.0.0")
    print(f"Web terminal running at http://0.0.0.0:{PORT}")
    print(f"Shell: {SHELL} (via tmux)")
    print(f"Auth: {'enabled' if AUTH else 'disabled'}")
    tornado.ioloop.IOLoop.current().start()


if __name__ == "__main__":
    main()
