"""
The fleet token, for hooks.

Hooks are spawned by Claude Code — not by the NeonCore server and not by your shell — so an
env var set for `npm start` never reaches them. Resolution is therefore env FIRST (so a remote
machine or a test can override), then the file the server publishes at ~/.neoncore/token.

Never raises. A hook that dies because it could not find a credential is worse than a hook
that sends none: in permissive mode the unauthenticated call still works and gets logged,
which is exactly the migration this supports. Returning {} keeps the old behaviour intact.
"""
import os
import subprocess

TOKEN_FILE = os.path.expanduser("~/.neoncore/token")


def fleet_token():
    """The token, or None. Env wins so a remote agent can point at another fleet."""
    env = (os.environ.get("NEONCORE_FLEET_TOKEN") or "").strip()
    if env:
        return env
    try:
        with open(TOKEN_FILE, "r") as fh:
            return fh.read().strip() or None
    except OSError:
        return None


def auth_headers():
    """Headers to merge into a request. Empty when no token is configured."""
    token = fleet_token()
    return {"Authorization": "Bearer " + token} if token else {}


def session_proc():
    """
    Which session of the cartridge this hook belongs to, as processes: {"relayPid", "enginePid",
    "inboxPid", "inboxToken"} with only the keys that were found — or {"nested": True} when the
    hook fired in an engine running inside a session, which is not a session of its own. Sent as `proc` in the register
    body so the server can keep one record per session (server/src/lib/cartridge-sessions.ts) —
    two Claude Code terminals in one repo share a cartridge, and a message must reach the right
    one.

    Found by walking up from this hook: the NeonCore relay (agent/relay/index.js) if there is one,
    the engine it spawned, and — Claude Code only — the process that owns an addressed inbox
    socket (/tmp/cc-socks/<pid>.sock). The inbox token is the one the engine was started with; it
    is read from the environment and never logged.

    Never raises, and returns {} when nothing can be told: registration works without it.
    """
    try:
        out = subprocess.run(
            ["ps", "-axo", "pid=,ppid=,command="],
            capture_output=True, text=True, timeout=2,
        ).stdout
        table = {}
        for line in out.splitlines():
            parts = line.split(None, 2)
            if len(parts) < 2 or not parts[0].isdigit() or not parts[1].isdigit():
                continue
            table[int(parts[0])] = (int(parts[1]), parts[2] if len(parts) > 2 else "")

        chain = []
        pid = os.getppid()
        while pid > 1 and pid in table and len(chain) < 24:
            chain.append(pid)
            pid = table[pid][0]

        def engine_like(pid):
            argv0 = (table[pid][1].split(None, 1) or [""])[0]
            return os.path.basename(argv0) in ("claude", "codex")

        def has_inbox(pid):
            return os.path.exists(os.path.join("/tmp/cc-socks", "%d.sock" % pid))

        relay_at = -1
        for i, pid in enumerate(chain):
            cmd = table[pid][1]
            if "relay/index.js" in cmd and "node" in (cmd.split(None, 1) or [""])[0]:
                relay_at = i
                break

        # The session's engine: the relay's child, else the outermost process that owns an inbox.
        if relay_at > 0:
            engine_at = relay_at - 1
        elif relay_at == 0:
            return {}
        else:
            owners = [i for i, pid in enumerate(chain) if has_inbox(pid)]
            if not owners:
                return {}
            engine_at = owners[-1]

        # An engine running INSIDE the session (a `claude -p` a tool started, a headless run) is
        # not a session of the cartridge: it must neither take over the record nor add one.
        for pid in chain[:engine_at]:
            if engine_like(pid) or has_inbox(pid):
                return {"nested": True}

        proc = {"enginePid": chain[engine_at]}
        if relay_at > 0:
            proc["relayPid"] = chain[relay_at]
        if has_inbox(chain[engine_at]):
            proc["inboxPid"] = chain[engine_at]
            token = (os.environ.get("CLAUDE_CODE_MESSAGING_TOKEN") or "").strip()
            if token:
                proc["inboxToken"] = token
        return proc
    except Exception:
        return {}
