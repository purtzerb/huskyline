#!/usr/bin/env python3
"""Claude Code session index.

Writes ~/Documents/Claude Sessions.md: every interactive Claude Code session on this Mac (running ones
first), grouped by folder, with a copy-paste resume command. Transcripts are local, so a session can be
resumed under ANY logged-in account.

  claude-sessions.py                 rebuild the doc (cheap: only changed transcripts are re-read)
  claude-sessions.py --archive ID..  move sessions out of /resume into ~/.claude/session-archive (reversible)
  claude-sessions.py --restore ID..  move archived sessions back
  claude-sessions.py --list-stale    print ids the default cleanup rule would archive
"""
import glob, json, os, shutil, sys, time
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
CLAUDE = os.path.join(HOME, ".claude")
PROJECTS = os.path.join(CLAUDE, "projects")
ARCHIVE = os.path.join(CLAUDE, "session-archive")
LIVE_DIR = os.path.join(CLAUDE, "sessions")
STATE_DIR = os.path.join(HOME, ".cache", "claude-sessions")
CACHE = os.path.join(STATE_DIR, "cache.json")
ACCOUNTS = os.path.join(STATE_DIR, "accounts.json")
OUT = os.path.join(HOME, "Documents", "Claude Sessions.md")
HEAD_BYTES = 400_000
TAIL_BYTES = 3_000_000
# Automation runs (claude -p, Agent SDK) are hidden from /resume by Claude Code itself.
HIDDEN_ENTRYPOINTS = {"sdk-cli", "sdk-ts", "sdk-py"}
STALE_DAYS = 7


def read_jsonl(blob):
    for line in blob.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            yield json.loads(line)
        except ValueError:
            continue


def prompt_text(entry):
    msg = entry.get("message") or {}
    content = msg.get("content")
    if isinstance(content, list):
        content = " ".join(part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text")
    if not isinstance(content, str):
        return None
    text = content.strip()
    if not text or text.startswith("<") or text.startswith("[Request interrupted") or text.startswith("Caveat:"):
        return None
    return " ".join(text.split())


def scan(path):
    size = os.path.getsize(path)
    with open(path, "rb") as fh:
        head = fh.read(HEAD_BYTES).decode("utf-8", "ignore")
        if size > HEAD_BYTES:
            fh.seek(max(HEAD_BYTES, size - TAIL_BYTES))
            tail = fh.read().decode("utf-8", "ignore")
        else:
            tail = ""
    info = {"title": None, "agent_name": None, "first_prompt": None, "last_prompt": None, "cwd": None,
            "branch": None, "entrypoint": None, "started": None, "start_cwd": None, "last_ts": None, "accounts": [], "prompts": 0}
    accounts = []
    for part in (head, tail):
        for e in read_jsonl(part):
            t = e.get("type")
            if t == "custom-title" and e.get("customTitle"):
                info["title"] = e["customTitle"]
            elif t == "agent-name" and e.get("agentName"):
                info["agent_name"] = e["agentName"]
            elif t in ("summary", "ai-title") and not info["title"]:
                info["title"] = e.get("summary") or e.get("aiTitle") or e.get("title")
            elif t == "last-prompt" and e.get("lastPrompt"):
                info["last_prompt"] = " ".join(str(e["lastPrompt"]).split())
            elif t == "session-owner" and e.get("accountUuid"):
                if not accounts or accounts[-1] != e["accountUuid"]:
                    accounts.append(e["accountUuid"])
            if e.get("cwd"):
                info["cwd"] = e["cwd"]
                # The folder a session STARTED in names its transcript folder; `claude --resume`
                # must run from there, even if the shell later wandered elsewhere.
                info["start_cwd"] = info["start_cwd"] or e["cwd"]
            if e.get("gitBranch"):
                info["branch"] = e["gitBranch"]
            if e.get("entrypoint") and not info["entrypoint"]:
                info["entrypoint"] = e["entrypoint"]
            ts = e.get("timestamp")
            if isinstance(ts, str):
                info["started"] = info["started"] or ts
                info["last_ts"] = ts
            if t == "user" and not e.get("isMeta") and not e.get("isSidechain"):
                text = prompt_text(e)
                if text:
                    info["prompts"] += 1
                    info["first_prompt"] = info["first_prompt"] or text
    info["accounts"] = accounts
    if size > HEAD_BYTES + TAIL_BYTES:
        info["prompts_note"] = "sampled"
    return info


def write(path, text):
    """Whole or not at all, and only for you: prompts can hold anything."""
    for left in glob.glob(glob.escape(path) + ".*.tmp"):
        # One that was stopped halfway leaves its file behind.
        if time.time() - os.path.getmtime(left) > 3600:
            os.remove(left)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as fh:
        fh.write(text)
    os.replace(tmp, path)


def load_json(path, default):
    try:
        with open(path) as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def save_json(path, data):
    write(path, json.dumps(data))


def learn_current_account(accounts):
    cfg = load_json(os.path.join(HOME, ".claude.json"), {})
    acct = cfg.get("oauthAccount") or {}
    uuid = acct.get("accountUuid")
    if uuid:
        label = (acct.get("planDisplayName") or acct.get("organizationType") or "account") + " · " + uuid[:4]
        if uuid not in accounts or not accounts[uuid].get("custom"):
            accounts[uuid] = {"label": label, "custom": False}
    return uuid


def live_sessions():
    live = {}
    for f in glob.glob(os.path.join(LIVE_DIR, "*.json")):
        d = load_json(f, {})
        pid, sid = d.get("pid"), d.get("sessionId")
        if not pid or not sid:
            continue
        try:
            os.kill(int(pid), 0)
        except (OSError, ValueError):
            continue
        live[sid] = {"name": d.get("name"), "status": d.get("status"), "kind": d.get("kind"), "entrypoint": d.get("entrypoint")}
    return live


def collect():
    cache = load_json(CACHE, {})
    fresh = {}
    for path in glob.glob(os.path.join(PROJECTS, "*", "*.jsonl")):
        st = os.stat(path)
        key = f"{st.st_mtime_ns}:{st.st_size}"
        hit = cache.get(path)
        if hit and hit.get("key") == key:
            info = hit["info"]
        else:
            try:
                info = scan(path)
            except OSError:
                continue
        fresh[path] = {"key": key, "info": info}
    save_json(CACHE, fresh)
    sessions = []
    for path, row in fresh.items():
        info = dict(row["info"])
        info["id"] = os.path.basename(path)[:-6]
        info["path"] = path
        info["mtime"] = os.path.getmtime(path)
        info["size"] = os.path.getsize(path)
        sessions.append(info)
    return sessions


# Folders whose sessions are left out, separated by colons.
SKIP = tuple(os.path.join(os.path.expanduser(d), "") for d in os.environ.get("CLAUDE_SESSIONS_SKIP", "").split(":") if d)


def is_interactive(s):
    cwd = (s.get("cwd") or "") + os.sep
    return s.get("entrypoint") not in HIDDEN_ENTRYPOINTS and s.get("prompts", 0) > 0 and not cwd.startswith(SKIP)


def stale_ids(sessions, live):
    """Default cleanup: not running, not the newest session in its folder, idle > STALE_DAYS days."""
    newest = {}
    for s in sessions:
        folder = s.get("cwd") or s["path"]
        if folder not in newest or s["mtime"] > newest[folder]["mtime"]:
            newest[folder] = s
    keep = {s["id"] for s in newest.values()}
    cutoff = time.time() - STALE_DAYS * 86400
    return [s["id"] for s in sessions if s["id"] not in live and s["id"] not in keep and s["mtime"] < cutoff]


def ago(epoch):
    secs = max(0, time.time() - epoch)
    if secs < 3600:
        return f"{int(secs // 60)} min ago"
    if secs < 86400:
        return f"{int(secs // 3600)} h ago"
    return f"{int(secs // 86400)} d ago"


def short(text, n):
    if not text:
        return ""
    text = text.replace("|", "/").replace("`", "'")
    return text if len(text) <= n else text[: n - 1] + "…"


def shell_quote(path):
    return "'" + path.replace("'", "'\\''") + "'"


def render(sessions, live, accounts, current):
    shown = [s for s in sessions if is_interactive(s) or (s["id"] in live and not (s.get("cwd") or "").startswith(SKIP))]
    hidden = len(sessions) - len(shown)
    shown.sort(key=lambda s: s["mtime"], reverse=True)

    def acct(s):
        if not s.get("accounts"):
            return ""
        labels = [accounts.get(u, {}).get("label", "other account · " + u[:4]) for u in s["accounts"]]
        return " → ".join(dict.fromkeys(labels))

    def title(s):
        name = (live.get(s["id"]) or {}).get("name") or s.get("title") or s.get("agent_name")
        return short(name or s.get("first_prompt") or "(untitled)", 60)

    def cmd(s):
        cwd = s.get("start_cwd") or s.get("cwd")
        base = f"claude --resume {s['id']}"
        return f"cd {shell_quote(cwd)} && {base}" if cwd else base

    lines = []
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    cur = accounts.get(current, {}).get("label", "unknown") if current else "not logged in"
    lines += [
        "# Claude Code sessions",
        "",
        f"_Updated {now} · logged in now: **{cur}** · {len(shown)} sessions listed, {hidden} automation runs hidden "
        f"(claude -p, the Agent SDK). Rebuilt automatically when a session starts or finishes a turn._",
        "",
        "The transcripts are on this Mac, so a session can be resumed whichever account is logged in. Its first message then reads the whole conversation again.",
        "",
        f"Archived sessions: `~/.claude/session-archive` — bring one back with `python3 {shell_quote(os.path.abspath(__file__))} --restore <id>`.",
        "",
    ]
    def entry(s, status=None):
        folder = (s.get("start_cwd") or s.get("cwd") or "?").replace(HOME, "~")
        if s.get("start_cwd") and not os.path.isdir(s["start_cwd"]):
            folder += " (folder deleted: recreate it to resume)"
        bits = [f"last active {ago(s['mtime'])}", f"{s.get('prompts', 0)}{'+' if s.get('prompts_note') else ''} prompts"]
        if s.get("branch"):
            bits.append(f"branch `{s['branch']}`")
        if acct(s):
            bits.append(acct(s))
        head = f"- **{title(s)}**" + (f" — _{status}_" if status else "")
        out = [head, f"  - {folder} · " + " · ".join(bits)]
        last = short(s.get("last_prompt"), 110)
        if last:
            out.append(f"  - last prompt: {last}")
        out.append(f"  - `{cmd(s)}`")
        return out

    running = [s for s in shown if s["id"] in live]
    if running:
        lines += ["## Running now", ""]
        for s in running:
            lines += entry(s, live[s["id"]].get("status") or "running")
        lines.append("")
    rest = [s for s in shown if s["id"] not in live]
    groups = {}
    for s in rest:
        groups.setdefault(s.get("cwd") or "(unknown folder)", []).append(s)
    lines += ["## Not running — by folder (most recently used first)", ""]
    for folder, items in sorted(groups.items(), key=lambda kv: -max(i["mtime"] for i in kv[1])):
        lines += [f"### {folder.replace(HOME, '~')}", ""]
        for s in items:
            lines += entry(s)
        lines.append("")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    write(OUT, "\n".join(lines))


def move(ids, src_root, dst_root):
    moved = []
    for sid in ids:
        for path in glob.glob(os.path.join(glob.escape(src_root), "*", glob.escape(sid) + ".jsonl")):
            project = os.path.basename(os.path.dirname(path))
            dst = os.path.join(dst_root, project)
            os.makedirs(dst, exist_ok=True)
            shutil.move(path, os.path.join(dst, sid + ".jsonl"))
            sidecar = os.path.join(os.path.dirname(path), sid)
            if os.path.isdir(sidecar):
                shutil.move(sidecar, os.path.join(dst, sid))
            moved.append(sid)
    return moved


def main(argv):
    os.makedirs(STATE_DIR, exist_ok=True)
    accounts = load_json(ACCOUNTS, {})
    current = learn_current_account(accounts)
    save_json(ACCOUNTS, accounts)
    live = live_sessions()
    if argv[:1] == ["--archive"]:
        safe = [i for i in argv[1:] if i not in live]
        print("archived:", move(safe, PROJECTS, ARCHIVE), "skipped (running):", [i for i in argv[1:] if i in live])
    elif argv[:1] == ["--restore"]:
        print("restored:", move(argv[1:], ARCHIVE, PROJECTS))
    sessions = collect()
    if argv[:1] == ["--list-stale"]:
        by_id = {s["id"]: s for s in sessions}
        for sid in stale_ids([s for s in sessions if is_interactive(s)], live):
            s = by_id[sid]
            print(sid, ago(s["mtime"]), s.get("prompts"), (s.get("cwd") or "").replace(HOME, "~"), "|", short(s.get("title") or s.get("agent_name") or s.get("first_prompt"), 70))
        return
    render(sessions, live, accounts, current)


if __name__ == "__main__":
    main(sys.argv[1:])
