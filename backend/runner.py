"""Private, loopback-only services for the desktop client.

The only startup message is written to the parent's private pipe. No token is
ever passed to the user's CLI in argv, the environment or a browser URL.
"""
import asyncio
import base64
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import secrets
import shutil
import socket
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
LOOPBACK = "127.0.0.1"
sys.path[:0] = [str(ROOT), str(ROOT / "terminal"), str(ROOT / "files")]


def runtime_directory(data):
    if sys.platform != "darwin":
        return Path(os.environ.get("XDG_RUNTIME_DIR") or data) / "agent-hub-desktop"
    # A Darwin Unix-domain socket path has limited space. Do not place
    # tmux's socket below a long Application Support or TMPDIR path.
    return Path("/private/tmp") / f"agent-hub-{os.getuid()}"


def prepare_runtime(data):
    runtime = runtime_directory(data)
    runtime.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (runtime.is_symlink() or runtime.stat().st_uid != os.getuid()
            or runtime.stat().st_mode & 0o077):
        raise RuntimeError("The desktop runtime directory is not private")
    os.environ["TMUX_TMPDIR"] = str(runtime)
    path = os.environ.get("PATH", os.defpath)
    if sys.platform == "darwin":
        path = os.pathsep.join([str(ROOT / "bin"), path, "/opt/homebrew/bin", "/usr/local/bin"])
        os.environ["TERMINFO_DIRS"] = os.pathsep.join(
            [str(ROOT / "share/terminfo"), "/usr/share/terminfo", "/opt/homebrew/share/terminfo"]
        )
        os.environ.setdefault("SHELL", "/bin/zsh")
    else:
        path += os.pathsep + str(ROOT / "bin")
    os.environ["PATH"] = path
    return runtime


def bind(preferred=0):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.bind((LOOPBACK, preferred))
    except OSError:
        sock.bind((LOOPBACK, 0))
    sock.setblocking(False)
    sock.listen(128)
    return sock


def origin(sock):
    return f"http://{LOOPBACK}:{sock.getsockname()[1]}"


def basic(key):
    return "Basic " + base64.b64encode(f"desktop:{key}".encode()).decode()


class PrivateHub:
    """Authenticate HTTP and WebSocket connections before any Hub route."""
    def __init__(self, app, address, key, hook_key):
        self.app = app
        self.host = address.removeprefix("http://").encode()
        self.key = basic(key).encode()
        self.hook = hook_key.encode()

    async def __call__(self, scope, receive, send):
        kind = scope["type"]
        if kind == "lifespan":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        allowed = secrets.compare_digest(headers.get(b"authorization", b""), self.key)
        if (scope.get("method") == "POST"
                and (scope["path"] == "/api/events" or re.fullmatch(r"/api/sessions/[^/]+/title", scope["path"]))):
            allowed |= secrets.compare_digest(headers.get(b"x-hub-event-key", b""), self.hook)
        if allowed and headers.get(b"host") == self.host:
            return await self.app(scope, receive, send)
        if kind == "websocket":
            return await send({"type": "websocket.close", "code": 1008})
        await send({"type": "http.response.start", "status": 403, "headers": []})
        await send({"type": "http.response.body", "body": b"Open Agent Hub Desktop to connect."})


def companions(terminal, files, term_key, file_key):
    import tornado.httpserver
    import tornado.web
    import webterminald as term
    import web_file_manager as fm

    term.AUTH = "desktop:" + term_key
    term.TMUX = shutil.which("tmux")
    fm.AUTH = "desktop:" + file_key
    if not term.TMUX:
        raise RuntimeError("No tmux runtime found")

    class AttachedTerminal(term.TermWebSocket):
        client = None

        def check_origin(self, value):
            return value == origin(terminal)

        def open(self):
            # Only existing terminals. Never accept an anonymous shell or
            # the standalone server's optional startup command via URL.
            self.fd = self.child_pid = self.session_name = None
            self.is_anonymous = False
            name = self.get_argument("attach", None)
            if not name or not term._valid_session_name(name):
                self.close(4400, "Choose a session")
                return
            if not secrets.compare_digest(self.request.headers.get("Authorization", ""), basic(term_key)):
                self.close(4401, "Unauthorized")
                return
            if subprocess.call([term.TMUX, "has-session", "-t", "=" + name], stderr=subprocess.DEVNULL):
                self.close(4404, "Session not found")
                return
            # Avoid running Python after forking the multithreaded Hub on
            # macOS. Establish a controlling terminal in a fresh interpreter.
            master, slave = pty.openpty()
            try:
                self.client = subprocess.Popen(
                    [sys.executable, "-I", "-B", "-c",
                     "import os,sys,fcntl,termios; fcntl.ioctl(0,termios.TIOCSCTTY,0); "
                     "os.execv(sys.argv[1],sys.argv[1:])",
                     term.TMUX, "attach-session", "-t", "=" + name],
                    stdin=slave, stdout=slave, stderr=slave,
                    env={**os.environ, "TERM": "xterm-256color"}, start_new_session=True,
                )
            except OSError:
                os.close(master)
                raise
            finally:
                os.close(slave)
            self.fd, self.child_pid, self.session_name = master, self.client.pid, name
            loop = tornado.ioloop.IOLoop.current()
            loop.add_handler(master, self._read_pty, loop.READ)

        def on_close(self):
            # Closing the master detaches this client, leaving the tmux
            # server running. Reap the child without blocking the event loop.
            self.child_pid = None
            super().on_close()
            if self.client:
                asyncio.get_running_loop().run_in_executor(None, self.client.wait)

    def static(base):
        return {"path": str(base)}

    terminal_app = tornado.web.Application([
        (r"/", term.IndexHandler),
        (r"/ws", AttachedTerminal),
        (r"/static/(.*)", tornado.web.StaticFileHandler, static(term.STATIC_DIR)),
        (r"/api/terminals/([^/]+)/send", term.SendKeysHandler),
    ], websocket_ping_interval=20, websocket_ping_timeout=20)
    files_app = tornado.web.Application([
        (r"/", fm.IndexHandler),
        (r"/api/list", fm.ListHandler),
        (r"/api/favorites", fm.FavoritesHandler),
        (r"/api/file", fm.FileHandler),
        (r"/api/stat", fm.StatHandler),
        (r"/api/upload", fm.UploadHandler),
        (r"/preview/(.*)", fm.PreviewHandler),
        (r"/vendor/(.*)", fm.AuthStaticHandler, static(ROOT / "files" / "vendor")),
        (r"/pdfjs/(.*)", fm.AuthStaticHandler, static(fm.PDFJS_DIR)),
        (r"/mathjax/(.*)", fm.AuthStaticHandler, static(fm.MATHJAX_DIR)),
    ])
    servers = [tornado.httpserver.HTTPServer(terminal_app),
               tornado.httpserver.HTTPServer(files_app, max_body_size=fm.MAX_UPLOAD_BYTES)]
    servers[0].add_socket(terminal)
    servers[1].add_socket(files)
    return servers


async def run(data):
    import uvicorn
    import integration

    # A different socket namespace prevents an embedded Hub from sweeping
    # the host's tmux sessions or taking over the host's pane pipes.
    runtime = prepare_runtime(data)
    os.environ["WEBFM_CONFIG_DIR"] = str(data / "files")
    os.environ.pop("TMUX", None)
    os.environ.pop("TMUX_PANE", None)
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"
    os.environ.pop("WEBFM_EXTRA_ROOTS", None)
    hub, terminal, files = bind(7800), bind(), bind()
    os.environ["AGENT_HUB_WEBFM_URL"] = origin(files)
    from agent_hub.config import HubConfig
    from agent_hub.main import create_app

    keys = [secrets.token_hex(32) for _ in range(3)]
    hook_key = secrets.token_hex(32)
    servers = companions(terminal, files, keys[1], keys[2])
    config = HubConfig(hub_id="desktop", host=LOOPBACK, port=hub.getsockname()[1],
                       db_path=str(data / "hub.db"), terminal_port=terminal.getsockname()[1],
                       uploads_dir=str(data / "uploads"))
    app = create_app(config)
    app.state.desktop = True
    app.state.terminal_auth = ("desktop", keys[1])
    app.state.pipe_dir = runtime / "pipes"
    private = PrivateHub(app, origin(hub), keys[0], hook_key)
    server = uvicorn.Server(uvicorn.Config(
        private, host=LOOPBACK, port=config.port, proxy_headers=False,
        access_log=False, log_level="warning", timeout_graceful_shutdown=2,
    ))
    loop = asyncio.get_running_loop()

    def parent_gone():
        if not os.read(0, 4096):
            loop.remove_reader(0)
            server.should_exit = True

    loop.add_reader(0, parent_gone)
    running = asyncio.create_task(server.serve(sockets=[hub]))
    marker = data / "events.json"
    try:
        while not server.started and not running.done():
            await asyncio.sleep(0.04)
        if server.started:
            integration.write_private(marker, json.dumps({
                "port": config.port, "key": hook_key,
                "runtime": str(runtime), "tmux": shutil.which("tmux"),
            }))
            info = {origin(s): basic(k) for s, k in zip((hub, terminal, files), keys)}
            print(json.dumps({"hub": origin(hub), "headers": info}), flush=True)
        await running
    finally:
        marker.unlink(missing_ok=True)
        for s in servers:
            s.stop()


if __name__ == "__main__":
    os.umask(0o077)
    directory = Path(sys.argv[1]).resolve()
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chdir(directory)
    lock = (directory / "hub.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    asyncio.run(run(directory))
