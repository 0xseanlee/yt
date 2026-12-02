#!/usr/bin/env python3
"""DWN authorized API for a Raspberry Pi. Serve via HTTPS reverse proxy/tunnel."""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

from google.auth.transport import requests as google_requests
from google.oauth2 import id_token

from engine import BASE, jobs, lock as engine_lock, worker, validate, cleanup

CLIENT_ID = os.environ["DWN_GOOGLE_CLIENT_ID"]
ORIGIN = os.environ.get("DWN_ALLOWED_ORIGIN", "https://0xseanlee.github.io").rstrip("/")
ADMIN_EMAIL = os.environ["DWN_ADMIN_EMAIL"].strip().lower()
PUBLIC_API = os.environ["DWN_PUBLIC_API"].rstrip("/")
if not PUBLIC_API.startswith("https://"):
    raise SystemExit("DWN_PUBLIC_API must be HTTPS")
if not CLIENT_ID or not ORIGIN.startswith("https://"):
    raise SystemExit("Missing trusted OAuth origin/client ID")
DB = Path(os.environ.get("DWN_DB", str(BASE / "users.sqlite3")))
DB.parent.mkdir(parents=True, exist_ok=True)
db = sqlite3.connect(str(DB), check_same_thread=False)
db.execute("""CREATE TABLE IF NOT EXISTS users(
    sub TEXT PRIMARY KEY, email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', seen INTEGER NOT NULL)""")
db.commit()
db_lock = threading.RLock()
sessions = {}  # sha256(token) -> (sub, expires)
owners = {}    # job ID -> user sub
tickets = {}   # sha256(ticket) -> (job ID, expires)
auth_lock = threading.RLock()
MAX_SESSIONS = 100
SESSION_LIFETIME = 3600

def check_google(credential):
    claims = id_token.verify_oauth2_token(
        credential, google_requests.Request(), CLIENT_ID)
    if claims.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
        raise ValueError("Invalid token issuer")
    if claims.get("email_verified") is not True:
        raise ValueError("Google email not verified")
    sub, email = claims.get("sub"), str(claims.get("email", "")).lower()
    if not sub or not email or len(email) > 320:
        raise ValueError("Invalid identity")
    return sub, email

def get_user(sub):
    with db_lock:
        return db.execute("SELECT sub,email,status FROM users WHERE sub=?", (sub,)).fetchone()

def user_role(row):
    return "admin" if row and row[1] == ADMIN_EMAIL else "user"

def require_user(h):
    hdr = h.headers.get("Authorization", "")
    if not hdr.startswith("Bearer "):
        raise PermissionError("Login required")
    key = hashlib.sha256(hdr[7:].encode()).hexdigest()
    with auth_lock:
        entry = sessions.get(key)
        if not entry or entry[1] < time.monotonic():
            raise PermissionError("Session expired")
    row = get_user(entry[0])
    if not row:
        raise PermissionError("Unknown user")
    return row

def require_approved(row):
    if user_role(row) != "admin" and row[2] != "approved":
        raise PermissionError("Account not approved")

def require_admin(row):
    if user_role(row) != "admin":
        raise PermissionError("Admin only")

def job_for(row, jid):
    with auth_lock:
        if owners.get(jid) != row[0] and user_role(row) != "admin":
            raise PermissionError("Not your job")
    with engine_lock:
        s = jobs.get(jid)
        if not s:
            raise FileNotFoundError("Job expired")
        if s.get("expires", float("inf")) <= time.monotonic():
            raise FileNotFoundError("File expired")
        return s.copy()

def get_progress(s):
    log = s.get("log", "")
    matches = list(re.finditer(r"\[download\]\s+([\d.]+)%([^\r\n]*)", log))
    last = matches[-1] if matches else None
    tail = log[last.end():] if last else log
    if s.get("ready"):
        return "完成", 100.0, "", ""
    if s.get("error"):
        return "失敗", None, "", ""
    if re.search(r"(?:frame=\s*\d+|Stream mapping:|ffmpeg version)", tail):
        return "轉碼中", None, "", ""
    if re.search(r"\[Merger\]|\[VideoRemuxer\]", tail):
        return "合併中", None, "", ""
    if last:
        line = last.group(2)
        speed = re.search(r"at\s+([^\s]+)", line)
        eta = re.search(r"ETA\s+([^\s]+)", line)
        return "下載中", min(100.0, float(last.group(1))), (
            speed.group(1) if speed else ""), (eta.group(1) if eta else "")
    return "準備中", None, "", ""

class API(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def common_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Access-Control-Allow-Origin", ORIGIN)
        self.send_header("Vary", "Origin")

    def send_json(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.common_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def fail(self, exc):
        if isinstance(exc, PermissionError):
            code = 403
        elif isinstance(exc, FileNotFoundError):
            code = 404
        elif isinstance(exc, (ValueError, KeyError, TypeError, json.JSONDecodeError)):
            code = 400
        else:
            code = 500
            print("API ERROR:", repr(exc), flush=True)
        self.send_json({"error": str(exc) if code != 500 else "Internal server error"}, code)

    def body(self):
        try:
            n = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid content length")
        if not 0 < n <= 8192:
            raise ValueError("Invalid request size")
        obj = json.loads(self.rfile.read(n))
        if not isinstance(obj, dict):
            raise ValueError("Expected JSON object")
        return obj

    def check_origin(self):
        if self.headers.get("Origin") not in (None, ORIGIN):
            raise PermissionError("Origin blocked")

    def do_OPTIONS(self):
        if self.headers.get("Origin") != ORIGIN:
            return self.send_json({"error":"Origin blocked"}, 403)
        self.send_response(204)
        self.common_headers()
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization,Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        try:
            self.check_origin()
            p = urlsplit(self.path).path
            if p == "/auth/google":
                cred = self.body().get("credential")
                if not isinstance(cred, str) or len(cred) > 7000:
                    raise ValueError("Missing Google credential")
                sub, email = check_google(cred)
                with db_lock:
                    db.execute("""INSERT INTO users(sub,email,status,seen)
                      VALUES(?,?,?,?) ON CONFLICT(sub)
                      DO UPDATE SET email=excluded.email,seen=excluded.seen""",
                      (sub, email, "approved" if email == ADMIN_EMAIL else "pending", int(time.time())))
                    db.commit()
                row = get_user(sub)
                t = secrets.token_urlsafe(48)
                with auth_lock:
                    for k,(_,until) in list(sessions.items()):
                        if until <= time.monotonic():
                            del sessions[k]
                    if len(sessions) >= MAX_SESSIONS:
                        raise ValueError("Too many active sessions")
                    sessions[hashlib.sha256(t.encode()).hexdigest()] = (
                        sub, time.monotonic() + SESSION_LIFETIME)
                return self.send_json({
                    "token":t, "email":email,
                    "role":user_role(row),"status":row[2]})
            row = require_user(self)
            if p.startswith("/admin/users/"):
                require_admin(row)
                sub = p.removeprefix("/admin/users/")
                data = self.body()
                status = data.get("status")
                if not re.fullmatch(r"[\w-]{1,255}", sub):
                    raise ValueError("Invalid user")
                if status not in ("approved", "denied"):
                    raise ValueError("Invalid status")
                with db_lock:
                    target = get_user(sub)
                    if not target or user_role(target) == "admin":
                        raise PermissionError("Invalid target")
                    db.execute("UPDATE users SET status=? WHERE sub=?", (status, sub))
                    db.commit()
                return self.send_json({"ok":True})
            if p == "/download":
                require_approved(row)
                data = self.body()
                options = {k:data.get(k) for k in ("url","format","quality")}
                options["codec"] = "auto"
                validate(options)
                with engine_lock:
                    if any(not(s.get("ready") or s.get("error")) for s in jobs.values()):
                        raise ValueError("Another download is in progress")
                    jid = secrets.token_hex(16)
                    jobs[jid] = {"ready":False,"log":"","active":0}
                    with auth_lock:
                        owners[jid] = row[0]
                threading.Thread(target=worker,args=(jid,options),daemon=True).start()
                return self.send_json({"id":jid})
            m = re.fullmatch(r"/jobs/([a-f0-9]{32})/file-ticket", p)
            if m:
                require_approved(row)
                jid=m.group(1)
                s=job_for(row,jid)
                if not s.get("ready"):
                    raise ValueError("File not ready")
                ticket=secrets.token_urlsafe(48)
                ttl=min(60, max(0, s["expires"]-time.monotonic()))
                if ttl<=0:
                    raise FileNotFoundError("File expired")
                with auth_lock:
                    tickets[hashlib.sha256(ticket.encode()).hexdigest()] = (
                        jid, time.monotonic()+ttl)
                return self.send_json({"url":PUBLIC_API+"/files/"+jid+"?ticket="+quote(ticket)})
            raise FileNotFoundError("Unknown endpoint")
        except Exception as exc:
            self.fail(exc)

    def do_GET(self):
        try:
            self.check_origin()
            p = urlsplit(self.path).path
            if p == "/health":
                return self.send_json({"status":"ok"})
            if p.startswith("/files/"):
                return self.stream_file(p.removeprefix("/files/"))
            row=require_user(self)
            if p == "/me":
                return self.send_json({"email":row[1],"role":user_role(row),"status":row[2]})
            if p == "/admin/users":
                require_admin(row)
                with db_lock:
                    users=[{"sub":r[0],"email":r[1],"status":r[2]}
                        for r in db.execute("SELECT sub,email,status FROM users ORDER BY seen DESC")]
                return self.send_json({"users":users})
            m = re.fullmatch(r"/jobs/([a-f0-9]{32})", p)
            if m:
                require_approved(row)
                s = job_for(row,m.group(1))
                phase,percent,speed,eta=get_progress(s)
                ttl=max(0,int(s.get("expires",time.monotonic()+300)-time.monotonic()))
                return self.send_json({
                    "phase":phase,"percent":percent,"speed":speed,"eta":eta,
                    "ready":s.get("ready",False),"error":s.get("error"),
                    "name":s.get("name"),"ttl":ttl})
            raise FileNotFoundError("Unknown endpoint")
        except Exception as exc:
            self.fail(exc)

    def stream_file(self,jid):
        m=re.fullmatch(r"[a-f0-9]{32}", jid)
        if not m:
            raise FileNotFoundError("Unknown file")
        query=parse_qs(urlsplit(self.path).query)
        t=query.get("ticket",[""])[0]
        key=hashlib.sha256(t.encode()).hexdigest()
        with auth_lock:
            valid=tickets.get(key)
            if not valid or valid[0]!=jid or valid[1] <=time.monotonic():
                raise PermissionError("Invalid download ticket")
        with engine_lock:
            s=jobs.get(jid)
            if not s or not s.get("ready") or s["expires"]<=time.monotonic():
                raise FileNotFoundError("File expired")
            f=Path(s["file"])
            if f.parent.resolve() != (BASE/"cache"/jid).resolve():
                raise PermissionError("Invalid path")
            size=f.stat().st_size
            s["active"] += 1
        try:
            start,end=0,size-1
            range_header=self.headers.get("Range")
            if range_header:
                m=re.fullmatch(r"bytes=(\d*)-(\d*)",range_header)
                if not m or not any(m.groups()):
                    return self.send_range_error(size)
                a,b=m.groups()
                if a:
                    start=int(a)
                    if b:end=min(int(b),end)
                else:start=max(0,size-int(b))
                if start>end or start>=size:
                    return self.send_range_error(size)
            count=end-start+1
            self.send_response(206 if range_header else 200)
            self.common_headers()
            self.send_header("Content-Type","application/octet-stream")
            self.send_header("Accept-Ranges","bytes")
            self.send_header("Content-Length",str(count))
            self.send_header("Content-Disposition",
                             "attachment; filename*=UTF-8''"+quote(f.name))
            if range_header:
                self.send_header("Content-Range",f"bytes {start}-{end}/{size}")
            self.end_headers()
            self.connection.settimeout(30)
            with f.open("rb") as src:
                src.seek(start)
                while count>0:
                    chunk=src.read(min(count,1024*1024))
                    if not chunk:break
                    self.wfile.write(chunk)
                    count-=len(chunk)
        except (BrokenPipeError,ConnectionResetError,TimeoutError):
            pass
        finally:
            with engine_lock:
                s["active"]-=1

    def send_range_error(self,size):
        self.send_response(416)
        self.common_headers()
        self.send_header("Content-Range",f"bytes */{size}")
        self.send_header("Content-Length","0")
        self.end_headers()

def purge_auth():
    while True:
        time.sleep(60)
        now=time.monotonic()
        with auth_lock:
            for k,(_,expires) in list(sessions.items()):
                if expires < now:del sessions[k]
            for k,(_,expires) in list(tickets.items()):
                if expires < now:del tickets[k]
            for jid in list(owners):
                if jid not in jobs:del owners[jid]

if __name__=="__main__":
    threading.Thread(target=cleanup,daemon=True).start()
    threading.Thread(target=purge_auth,daemon=True).start()
    host=os.environ.get("DWN_HOST","127.0.0.1")
    port=int(os.environ.get("DWN_PORT","0"))
    # Port 0 asks the OS to reserve an available TCP port atomically.
    server=ThreadingHTTPServer((host,port),API)
    actual_port=server.server_address[1]
    portfile=BASE/"api.port"
    portfile.write_text(str(actual_port)+"\\n")
    portfile.chmod(0o600)
    print(f"DWN API listening on {host}:{actual_port}",flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        portfile.unlink(missing_ok=True)
