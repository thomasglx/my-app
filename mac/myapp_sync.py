#!/usr/bin/env python3
"""MyApp Mac sync (Networking, phase B).

Runs every 2 minutes (launchd). Reads, only for the people tracked in MyApp:
  - LinkedIn "new message" and "accepted your invitation" e-mails (Gmail, IMAP, read-only)
  - SMS / iMessage (Messages database, needs Full Disk Access)
  - WhatsApp (WhatsApp for Mac database, unofficial: may break after a WhatsApp update)
  - Phone calls (call history synced from the iPhone)
and writes the matching events to state/networking_inbox_mac.json in the private MyOffers repo.
Everything else (friends, other chats) is ignored and never leaves the Mac.
Secrets live in the macOS Keychain (services "myapp-github" and "myapp-gmail"), never in a file.
Standard library only. Usage: myapp_sync.py [--dry-run] [--days N]"""
import base64, html as html_mod, email, random, glob, shutil, hashlib, imaplib, json, os, re, socket, sqlite3, subprocess, sys, time, unicodedata, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from email.header import decode_header
import email.header
from email.utils import parsedate_to_datetime

VERSION = 95
REPO = "thomasglx/MyOffers"
OUT = "state/networking_inbox_mac.json"
HOME = os.path.expanduser("~")
DIR = os.environ.get("MYAPP_SYNC_DIR", os.path.join(HOME, "Library/Application Support/MyAppSync"))
PATHS = {  # overridable for tests
    "messages": os.environ.get("MYAPP_CHATDB", os.path.join(HOME, "Library/Messages/chat.db")),
    "whatsapp": os.environ.get("MYAPP_WADB", os.path.join(HOME, "Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite")),
    "calls": os.environ.get("MYAPP_CALLDB", os.path.join(HOME, "Library/Application Support/CallHistoryDB/CallHistory.storedata")),
    "voicememos": os.environ.get("MYAPP_VMDIRS", os.pathsep.join([
        os.path.join(HOME, "Library/Group Containers/group.com.apple.VoiceMemos.shared/Recordings"),
        os.path.join(HOME, "Library/Application Support/com.apple.voicememos/Recordings")])),
    "contacts": os.environ.get("MYAPP_ABGLOB", os.path.join(HOME, "Library/Application Support/AddressBook/**/AddressBook-v22.abcddb")),
}
APPLE_EPOCH = datetime(2001, 1, 1, tzinfo=timezone.utc)
DRY = "--dry-run" in sys.argv
DAYS = int(sys.argv[sys.argv.index("--days") + 1]) if "--days" in sys.argv else 30
HEARTBEAT_MIN = 30


def log(*a):
    print(datetime.now().strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def secret(service):
    v = os.environ.get("MYAPP_SECRET_" + service.upper().replace("-", "_"))
    if v: return v
    try:
        v = subprocess.run(["security", "find-generic-password", "-s", service, "-w"], capture_output=True, text=True, check=True, timeout=30).stdout.strip()
    except Exception:
        return ""
    # the Keychain prints values containing invisible characters (e.g. from a paste) as hex: decode, then clean
    # ...but a real key can also be made of 0-9a-f only (People Data Labs): decode only if the result is readable text
    if re.fullmatch(r"(?:[0-9a-f]{2})+", v) and len(v) > 20:
        try:
            d = re.sub(r"[\x00-\x1f\x7f]|\[20[01]~", "", bytes.fromhex(v).decode("ascii"))
            if d and all(32 < ord(c) < 127 for c in d): v = d
        except (ValueError, UnicodeDecodeError): pass
    return re.sub(r"[\x00-\x20\x7f]", "", v)


def iso(dt): return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def apple_time(v):
    v = float(v or 0)
    if v > 1e12: v /= 1e9  # Messages stores nanoseconds
    return APPLE_EPOCH + timedelta(seconds=v)


def key(name):
    s = re.split(r"\s[–—-]\s|,", str(name or ""))[0]   # "Daniel Mullarkey – ADAPT", "Maxence Dhoury, CFA"
    s = unicodedata.normalize("NFD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    return re.sub(r"[^a-z]+", " ", s).strip()


def phone_key(p):
    d = re.sub(r"\D", "", str(p or ""))
    return d[-9:] if len(d) >= 9 else ""


def slug(url):
    m = re.search(r"/in/([^/?#\"&\s]+)", str(url or ""))
    return m.group(1).lower() if m else ""


def eid(*parts): return "mac-" + hashlib.sha1("|".join(map(str, parts)).encode()).hexdigest()[:14]


# ------------------------------------------------------------------ GitHub
def gh(path, method="GET", body=None, raw=False, text=False):
    req = urllib.request.Request(f"https://api.github.com/repos/{REPO}/contents/{path}", method=method,
                                 data=json.dumps(body).encode() if body else None)
    req.add_header("Authorization", "Bearer " + secret("myapp-github"))
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    req.add_header("Accept", "application/vnd.github.raw+json" if raw else "application/vnd.github+json")
    try:
        with urllib.request.urlopen(req, timeout=180 if method == "PUT" else 30) as r:
            data = r.read()
            if text: return data.decode("utf-8")
            return json.loads(data) if data else {}
    except urllib.error.HTTPError as e:
        if e.code == 404: return None
        raise


def load_people(state):
    """Tracked people with their names, phones and LinkedIn slugs (cached 30 min)."""
    cache = os.path.join(DIR, "people.json")
    if os.path.exists(cache) and time.time() - os.path.getmtime(cache) < 1800:
        return json.load(open(cache))
    base = gh("export/networking.json", raw=True) or {}
    ov = gh("state/networking_overrides.json", raw=True) or {}
    people = {p["id"]: p for p in base.get("people", [])}
    people.update({k: {**v, "id": k} for k, v in (ov.get("people_new") or {}).items()})
    for k, patch in (ov.get("people") or {}).items():
        if k in people: people[k] = {**people[k], **patch}
    # a phone number they sent you in a message counts as their number (e.g. "+33 6 40 47 80 98 is my number")
    PH = re.compile(r"(?:\+|00)\d[\d .\-]{7,16}\d|\b0[67](?:[ .]?\d{2}){4}\b")
    for e in base.get("events", []) + ov.get("events", []):
        p = people.get(e.get("person"))
        if p and not p.get("phone") and e.get("type") == "message_received" and e.get("text"):
            m = PH.search(e["text"].replace("\u202a", "").replace("\u202c", ""))
            if m and len(re.sub(r"\D", "", m.group(0))) >= 9: p["phone"] = m.group(0).strip()
    for e in state.get("live_events") or []:   # messages your LinkedIn window just received
        p = people.get(e.get("person"))
        if p and not p.get("phone") and e.get("type") == "message_received" and e.get("text"):
            m = PH.search(e["text"])
            if m and len(re.sub(r"\D", "", m.group(0))) >= 9: p["phone"] = m.group(0).strip()
    try:
        thread_phones(list(people.values()))
    except Exception as e:
        log("thread phones failed:", repr(e))
    slim = [{"id": p["id"], "name": p.get("name", ""), "email": (p.get("email") or "").strip().lower(), "phone": p.get("phone", ""), "linkedin": p.get("linkedin", ""), "firm": p.get("firm", ""), "title": p.get("title", "")}
            for p in people.values() if p.get("relationship") not in ("friend", "family")]
    os.makedirs(DIR, exist_ok=True)
    json.dump(slim, open(cache, "w"))
    return slim


def people_stale():
    """A new message may carry a phone number: rebuild the people list on the next run (it goes to Contacts at once)."""
    try: os.remove(os.path.join(DIR, "people.json"))
    except OSError: pass


def load_connections(people):
    """LinkedIn connections you don't track (and friends/family): only their LinkedIn conversation is kept.
       Ids "net-<name>" match the app. Built from the small list state/networking_connections.json. Cached 30 min."""
    cache = os.path.join(DIR, "connections.json")
    if os.path.exists(cache) and time.time() - os.path.getmtime(cache) < 1800:
        c = json.load(open(cache))
        if len(c) > 50: return c
    tracked = {key(p["name"]) for p in people}
    out, seen = [], set()
    try:   # friends / family you keep in MyApp: LinkedIn only, under their own id
        base = gh("export/networking.json", raw=True) or {}
        ov = gh("state/networking_overrides.json", raw=True) or {}
        patch = ov.get("people") or {}
        for p in list(base.get("people", [])) + [{**v, "id": k} for k, v in (ov.get("people_new") or {}).items()]:
            p = {**p, **patch.get(p.get("id"), {})}
            if p.get("relationship") in ("friend", "family") and key(p.get("name")) and key(p["name"]) not in seen:
                seen.add(key(p["name"])); out.append({"id": p["id"], "name": p["name"], "linkedin": p.get("linkedin", "")})
    except Exception as e:
        log("friends list failed:", repr(e))
    lst = gh("state/networking_connections.json", raw=True)
    if not lst: raise RuntimeError("connections list not reachable")
    for n in lst.get("names", []):
        if n and n not in tracked and n not in seen and n != "linkedin member":
            seen.add(n); out.append({"id": "net-" + n.replace(" ", "-"), "name": n.title(), "linkedin": ""})
    os.makedirs(DIR, exist_ok=True)
    json.dump(out, open(cache, "w"))
    return out


class Matcher:
    def __init__(self, people, contacts):
        self.by_name, self.by_phone, self.by_slug, self.by_email = {}, {}, {}, {}
        for p in people:
            if p.get("email"): self.by_email[p["email"].lower()] = p["id"]
            if key(p["name"]): self.by_name.setdefault(key(p["name"]), p["id"])
            if phone_key(p["phone"]): self.by_phone[phone_key(p["phone"])] = p["id"]
            if slug(p["linkedin"]): self.by_slug[slug(p["linkedin"])] = p["id"]
        for ph, nm in contacts.items():  # phone -> contact name -> tracked person
            pid = self.by_name.get(key(nm))
            if pid and ph not in self.by_phone: self.by_phone[ph] = pid

    def set_connections(self, conns):
        self.c_name = {key(c["name"]): c["id"] for c in conns if key(c["name"])}
        self.c_slug = {slug(c["linkedin"]): c["id"] for c in conns if slug(c["linkedin"])}

    def find_conn(self, name=None, url=None):
        """LinkedIn only: someone you don't track (never used for SMS, WhatsApp, calls or e-mail)."""
        return (getattr(self, "c_slug", {}).get(slug(url)) if url else None) or getattr(self, "c_name", {}).get(key(name))

    def find(self, name=None, phone=None, url=None):
        return (self.by_slug.get(slug(url)) if url else None) or (self.by_phone.get(phone_key(phone)) if phone else None) \
            or (self.by_name.get(key(name)) if name else None)


# ------------------------------------------------------------------ sources
def ro(path):
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)


def read_contacts():
    """phone (last 9 digits) -> full name, from the Mac's Contacts (synced with the iPhone through iCloud)."""
    out = {}
    for db in glob.glob(PATHS["contacts"], recursive=True):
        try:
            c = ro(db)
            for first, last, org, num in c.execute(
                    "SELECT r.ZFIRSTNAME, r.ZLASTNAME, r.ZORGANIZATION, p.ZFULLNUMBER FROM ZABCDPHONENUMBER p JOIN ZABCDRECORD r ON p.ZOWNER = r.Z_PK"):
                nm = " ".join(x for x in (first, last) if x) or org or ""
                if phone_key(num) and nm: out[phone_key(num)] = nm
            c.close()
        except Exception as e:
            log("contacts:", db, e)
    return out


def decode_attributed(blob):
    """Text of a message stored only in 'attributedBody' (recent macOS)."""
    if not blob: return ""
    b = bytes(blob)
    i = b.find(b"NSString")
    if i < 0: return ""
    i = b.find(b"\x2b", i)
    if i < 0: return ""
    i += 1
    n = b[i]
    if n == 0x81: n, i = int.from_bytes(b[i + 1:i + 3], "little"), i + 3
    elif n == 0x82: n, i = int.from_bytes(b[i + 1:i + 4], "little"), i + 4
    else: i += 1
    return b[i:i + n].decode("utf-8", "ignore")


MSG_STATS = {}


def read_messages(m, since, state=None):
    """New rows of the Messages database. iCloud can bring in old messages late (after a sync catches up), so new rows are
       read by their row number, not by their date (last 60 days)."""
    evs, unmatched = [], []
    c = ro(PATHS["messages"])
    st = state if state is not None else {}
    last = st.get("msg_rowid")
    floor_ns = int(((datetime.now(timezone.utc) - timedelta(days=60 if last is None else 60)) - APPLE_EPOCH).total_seconds() * 1e9)
    if last is None:   # first time: everything from the last 60 days
        rows = c.execute("""SELECT m.ROWID, m.text, m.attributedBody, m.date, m.is_from_me, h.id, m.service, m.cache_roomnames
                            FROM message m LEFT JOIN handle h ON m.handle_id = h.ROWID
                            WHERE m.date > ? ORDER BY m.ROWID""", (floor_ns,)).fetchall()
    else:
        rows = c.execute("""SELECT m.ROWID, m.text, m.attributedBody, m.date, m.is_from_me, h.id, m.service, m.cache_roomnames
                            FROM message m LEFT JOIN handle h ON m.handle_id = h.ROWID
                            WHERE m.ROWID > ? AND m.date > ? ORDER BY m.ROWID""", (last, floor_ns)).fetchall()
    if rows: st["msg_rowid"] = max(r[0] for r in rows)
    elif last is None:
        mx = c.execute("SELECT MAX(ROWID) FROM message").fetchone()[0]; st["msg_rowid"] = mx or 0
    stats = {"read": 0, "groups": 0, "matched": 0, "unknown": 0}
    for rowid, text, ab, date, mine, handle, service, room in rows:
        stats["read"] += 1
        if room or not handle: stats["groups"] += 1; continue  # group chats ignored
        # a handle is a phone number, or the e-mail address of an Apple account
        pid = m.find(phone=handle) if "@" not in handle else m.by_email.get(handle.strip().lower())
        stats["matched" if pid else "unknown"] += 1
        text = text or decode_attributed(ab)
        if not pid:
            if not mine: unmatched.append({"channel": "sms", "at": iso(apple_time(date))})  # no name, no number: private
            continue
        ch = "imessage" if (service or "").lower() == "imessage" else "sms"
        evs.append({"id": eid("msg", rowid), "person": pid, "type": "message_sent" if mine else "message_received",
                    "at": iso(apple_time(date)), "channel": ch, "text": text or "", **({"kind": "reply"} if mine else {})})
    c.close()
    MSG_STATS.update(stats)
    return evs, unmatched


def read_whatsapp(m, since):
    evs, unmatched = [], []
    c = ro(PATHS["whatsapp"])
    rows = c.execute("""SELECT w.Z_PK, w.ZTEXT, w.ZMESSAGEDATE, w.ZISFROMME, s.ZCONTACTJID, s.ZPARTNERNAME, s.ZSESSIONTYPE
                        FROM ZWAMESSAGE w JOIN ZWACHATSESSION s ON w.ZCHATSESSION = s.Z_PK
                        WHERE w.ZMESSAGEDATE > ? ORDER BY w.ZMESSAGEDATE""", ((since - APPLE_EPOCH).total_seconds(),)).fetchall()
    for pk, text, date, mine, jid, partner, stype in rows:
        if stype not in (0, None) or "@g.us" in (jid or ""): continue  # groups ignored
        pid = m.find(phone=(jid or "").split("@")[0]) or m.find(name=partner)
        if not pid:
            if not mine: unmatched.append({"channel": "whatsapp", "at": iso(apple_time(date))})  # no name: private
            continue
        evs.append({"id": eid("wa", pk), "person": pid, "type": "message_sent" if mine else "message_received",
                    "at": iso(apple_time(date)), "channel": "whatsapp", "text": text or "[media]", **({"kind": "reply"} if mine else {})})
    c.close()
    return evs, unmatched


def read_calls(m, since):
    evs = []
    c = ro(PATHS["calls"])
    rows = c.execute("SELECT Z_PK, ZADDRESS, ZDATE, ZDURATION, ZORIGINATED, ZANSWERED FROM ZCALLRECORD WHERE ZDATE > ? ORDER BY ZDATE",
                     ((since - APPLE_EPOCH).total_seconds(),)).fetchall()
    for pk, addr, date, dur, out, ans in rows:
        addr = addr.decode() if isinstance(addr, bytes) else addr
        pid = m.find(phone=addr)
        if not pid or not dur or dur < 20: continue
        evs.append({"id": eid("call", pk), "person": pid, "type": "contact_logged", "at": iso(apple_time(date)), "channel": "phone",
                    "duration": int(dur), "text": f"Call {round(dur / 60)} min ({'outgoing' if out else 'incoming'})"})
    c.close()
    return evs


def mail_text(msg):
    plain = html = ""
    for part in msg.walk():
        ct = part.get_content_type()
        if ct in ("text/plain", "text/html"):
            t = part.get_payload(decode=True).decode(part.get_content_charset() or "utf-8", "ignore")
            t = t.replace("\r\n", "\n")
            if ct == "text/plain": plain += t
            else: html += t
    return plain, html


def parse_linkedin_mail(raw, m):
    """One LinkedIn e-mail -> (events, unmatched). LinkedIn's message e-mails never contain the message text."""
    evs, unmatched = [], []
    msg = email.message_from_bytes(raw)
    subj = "".join(t.decode(c or "utf-8", "ignore") if isinstance(t, bytes) else t for t, c in decode_header(msg["Subject"] or ""))
    at = parsedate_to_datetime(msg["Date"]).astimezone(timezone.utc)
    mid = msg["Message-ID"] or subj + iso(at)
    plain, html = mail_text(msg)
    sender = (msg["From"] or "").lower()
    if "messaging-digest" in sender:
        # "Name (headline)\n(https://…/in/slug)\n\nView message: https://www.linkedin.com/comm/messaging/thread/…"
        for name, url, thread in re.findall(r"\n([^\n()]{2,80}) \([^\n]*\)\n\((https://[^)\s]*linkedin\.com/in/[^)\s]+)\)\s*\n\s*View message: (\S+)", "\n" + plain):
            pid = m.find(name=name.strip(), url=url) or m.find_conn(name=name.strip(), url=url)
            if not pid: unmatched.append({"channel": "linkedin", "who": name.strip()[:40], "at": iso(at)}); continue
            evs.append({"id": eid("li", mid, slug(url)), "person": pid, "type": "message_received", "at": iso(at), "channel": "linkedin",
                        "text": "", "digest": True, "thread_url": thread.split("?")[0]})
    elif "accepted your invitation" in subj:
        first = subj.split(" accepted")[0].strip()
        alts = re.findall(r'alt="([^"]+?)(?:’|&#39;|\')s profile image"', html)
        name = next((a for a in alts if a.lower().startswith(first.lower())), "")
        slugs = [x for x in re.findall(r"linkedin\.com/comm/in/([^?\"&]+)", html) if key(first)[:4] and key(first)[:4] in x.lower()]
        pid = m.find(name=name, url="/in/" + slugs[0] if slugs else None)
        if pid: evs.append({"id": eid("acc", mid), "person": pid, "type": "accepted", "at": iso(at), "channel": "linkedin"})
        else: unmatched.append({"channel": "linkedin-accept", "who": (name or first)[:40], "at": iso(at)})
    return evs, unmatched


# ------------------------------------------------------------------ MyOffers, live: recruiter e-mails change the offer's status within 2 minutes
LIVE_QUERY = ("newer_than:3d -from:jobalerts-noreply@linkedin.com -from:me (subject:application OR "
              "subject:candidature OR subject:applying OR subject:interview OR subject:entretien OR subject:hirevue "
              "OR subject:assessment OR subject:test OR subject:offer OR subject:invitation OR subject:convocation "
              "OR subject:postule OR subject:candidate OR from:myworkday.com OR from:greenhouse.io OR from:lever.co "
              "OR from:smartrecruiters.com OR from:hirevue.com OR from:successfactors.com OR from:taleo.net "
              "OR from:icims.com OR from:jobs-noreply@linkedin.com)")   # same as the MyOffers bot, last 3 days


def offers_rules(state):
    """The MyOffers bot's own rules (bot/status.py…), downloaded from your repo, so both give the same answer."""
    base = os.path.join(DIR, "offers_rules", "bot")
    if state.get("rules_next", "") < iso(datetime.now(timezone.utc)) or not os.path.exists(os.path.join(base, "status.py")):
        os.makedirs(base, exist_ok=True)
        for f in ("__init__.py", "filters.py", "priority.py", "status.py"):
            txt = gh(f"bot/{f}", raw=True, text=True)
            if txt is None: raise RuntimeError(f"cannot read bot/{f}")
            open(os.path.join(base, f), "w", encoding="utf-8").write(txt)
        state["rules_next"] = iso(datetime.now(timezone.utc) + timedelta(hours=6))
        for k in [k for k in sys.modules if k == "bot" or k.startswith("bot.")]: del sys.modules[k]
    root = os.path.dirname(base)
    if root not in sys.path: sys.path.insert(0, root)
    import importlib
    return importlib.import_module("bot.status"), importlib.import_module("bot.filters")


def html_text(msg):
    plain, html = mail_text(msg)
    t = plain or re.sub(r"<[^>]+>", " ", re.sub(r"(?is)<(script|style).*?</\1>", "", html))
    return " ".join(t.split())


RECRUIT_SUBJ = re.compile(r"(?i)application|candidature|applying|interview|entretien|hirevue|assessment|\btest|offer|invitation|convocation|postul|candidate")
RECRUIT_FROM = re.compile(r"(?i)myworkday|greenhouse|lever\.co|smartrecruiters|hirevue|successfactors|taleo|icims|jobs-noreply@linkedin")


def apple_mail_recruiting(days=3):
    """(Message-ID, raw e-mail) of recent recruiter-looking e-mails in Apple Mail (your Outlook / SKEMA account)."""
    idx = sorted(glob.glob(os.path.join(HOME, "Library/Mail/V*/MailData/Envelope Index")))
    if not idx: return []
    c = ro(idx[-1])
    since_ts = int((datetime.now(timezone.utc) - timedelta(days=days)).timestamp())
    rows = c.execute("""SELECT m.ROWID, s.subject, a.address FROM messages m LEFT JOIN subjects s ON m.subject = s.ROWID
                        LEFT JOIN addresses a ON m.sender = a.ROWID WHERE m.date_received > ?""", (since_ts,)).fetchall()
    c.close()
    want = {str(r) for r, subj, ad in rows if RECRUIT_SUBJ.search(subj or "") or RECRUIT_FROM.search(ad or "")}
    if not want: return []
    out = []
    for path in glob.glob(os.path.join(HOME, "Library/Mail/V*/**/Messages/*.emlx"), recursive=True):
        rid = os.path.basename(path).split(".")[0]
        if rid not in want: continue
        raw = open(path, "rb").read()
        nl = raw.find(b"\n")
        raw = raw[nl + 1:] if nl > 0 and raw[:nl].strip().isdigit() else raw
        mid = (email.message_from_bytes(raw).get("Message-ID") or f"am:{rid}").strip()
        out.append((mid, raw))
    return out


def _classify(st_mod, subj, body, frm):
    try: return st_mod.classify_email(subj, body, frm)       # rules from 15/12: LinkedIn e-mails are never a test/interview
    except TypeError: return st_mod.classify_email(subj, body)


def live_offers(state):
    if state.get("live_next", "") > iso(datetime.now(timezone.utc)): return state.get("live_status", "ok")
    state["live_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=2))
    st_mod, flt = offers_rules(state)
    pw, user = secret("myapp-gmail"), os.environ.get("MYAPP_GMAIL_USER") or secret("myapp-gmail-user")
    if not pw or not user: raise RuntimeError("Gmail missing in the Keychain")
    known = set((gh("state/mail_events.json", raw=True) or {}).keys())
    cur = gh("state/offers_live.json") or {}
    live = json.loads(base64.b64decode(cur["content"]).decode()) if cur.get("content") else {}
    live.setdefault("events", {}); live.setdefault("status", {}); live.setdefault("actions", [])
    imap = imaplib.IMAP4_SSL("imap.gmail.com"); imap.login(user, pw)
    typ, boxes = imap.list()
    allbox = next((re.search(r'"([^"]+)"$|(\S+)$', b.decode()).group(1) or "" for b in boxes or [] if b and b"\\All" in b), None)
    imap.select(f'"{allbox}"' if allbox else "INBOX", readonly=True)
    typ, data = imap.uid("search", None, "X-GM-RAW", f'"{LIVE_QUERY}"')
    new = []
    for uid in (data[0].split() if data and data[0] else [])[-80:]:
        typ, d = imap.uid("fetch", uid, "(BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])")
        mid = (email.message_from_bytes(d[0][1]).get("Message-ID") or f"uid:{uid.decode()}").strip()
        if mid in known or mid in live["events"]: continue
        typ, d = imap.uid("fetch", uid, "(BODY.PEEK[])")
        msg = email.message_from_bytes(d[0][1])
        subj = "".join(t.decode(c or "utf-8", "ignore") if isinstance(t, bytes) else t for t, c in decode_header(msg["Subject"] or ""))
        frm = "".join(t.decode(c or "utf-8", "ignore") if isinstance(t, bytes) else t for t, c in decode_header(msg["From"] or ""))
        body = html_text(msg)[:4000]
        kind = _classify(st_mod, subj, body, frm)
        name, comp_subj, dom = st_mod.email_company_hint(frm, subj)
        ev = {"date": st_mod.parse_date(msg.get("Date", "")), "subject": subj[:200], "sender_name": name[:80], "company_from_subject": comp_subj[:60],
              "domain": dom, "kind": kind, "body": body[:1500] if kind else ""}
        live["events"][mid] = ev
        if kind: new.append((mid, ev))
    imap.logout()
    # same thing for the SKEMA / Outlook mailbox, read from Apple Mail on this Mac
    try:
        for mid, raw in apple_mail_recruiting(days=3):
            if mid in known or mid in live["events"]: continue
            msg = email.message_from_bytes(raw)
            subj = "".join(t.decode(c or "utf-8", "ignore") if isinstance(t, bytes) else t for t, c in decode_header(msg["Subject"] or ""))
            frm = "".join(t.decode(c or "utf-8", "ignore") if isinstance(t, bytes) else t for t, c in decode_header(msg["From"] or ""))
            body = html_text(msg)[:4000]
            kind = _classify(st_mod, subj, body, frm)
            name, comp_subj, dom = st_mod.email_company_hint(frm, subj)
            ev = {"date": st_mod.parse_date(msg.get("Date", "")), "subject": subj[:200], "sender_name": name[:80], "company_from_subject": comp_subj[:60],
                  "domain": dom, "kind": kind, "body": body[:1500] if kind else "", "mailbox": "outlook"}
            live["events"][mid] = ev
            if kind: new.append((mid, ev))
    except Exception as e:
        log("outlook recruiting failed:", repr(e))
    if not new and cur.get("content"):
        state["live_status"] = "ok"; return "ok"
    exp = gh("export/offers.json", raw=True) or {}
    offers = {o["offer_id"]: o for o in exp.get("offers", [])}
    by_company = {}
    for o in offers.values(): by_company.setdefault(flt.company_key(o["company"]), []).append(o)
    told = []
    for mid, ev in new:
        oid, confident = st_mod.match_email(ev, by_company)
        if not oid or not confident: continue
        o, kind = offers.get(oid, {}), ev["kind"]
        prev = live["status"].get(oid, {}).get("status") or o.get("status", "apply")
        if st_mod.RANK.get(kind, 0) >= st_mod.RANK.get(prev, 0) and kind != prev:
            live["status"][oid] = {"status": kind, "at": ev["date"], "evidence": f"{kind.replace('_', ' ').capitalize()} e-mail: {ev['subject'][:90]}"}
            told.append(f"{o.get('company', '?')}: {kind.replace('_', ' ')}")
        a = st_mod.action_of(ev)
        if a:
            import hashlib
            live["actions"].append({"action_id": hashlib.sha1(mid.encode()).hexdigest()[:12], "offer_id": oid, "type": a[0], "label": a[1],
                                    "company": o.get("company", ""), "title": o.get("title", ""), "received_at": ev["date"],
                                    "deadline": st_mod.find_deadline(f"{ev['subject']} {ev.get('body', '')}", ev["date"]),
                                    "email_subject": ev["subject"][:150], "email_url": st_mod.gmail_link(mid), "done": False, "live": True})
            told.append(f"{o.get('company', '?')}: {a[1]}")
    cutoff = iso(datetime.now(timezone.utc) - timedelta(days=10))
    live["events"] = {k: v for k, v in live["events"].items() if v.get("date", "") >= cutoff[:10]}
    live["at"] = iso(datetime.now(timezone.utc))
    if not DRY:
        body = {"message": "MyOffers live: " + (", ".join(told)[:80] or "e-mails read"), "content": base64.b64encode(json.dumps(live, ensure_ascii=False, indent=1).encode()).decode(),
                "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
        if cur.get("sha"): body["sha"] = cur["sha"]
        gh("state/offers_live.json", "PUT", body)
    for t in told[:3]: notify("MyOffers", t)
    state["live_status"] = f"ok ({len(told)} updates)" if told else "ok"
    return state["live_status"]


# ------------------------------------------------------------------ e-mails with the people you track (Gmail by IMAP, Outlook through Apple Mail)
def mail_body(msg):
    """Plain text of an e-mail, without the quoted previous messages."""
    plain, html = mail_text(msg)
    t = plain or re.sub(r"<[^>]+>", " ", re.sub(r"(?is)<(script|style).*?</\1>", "", html))
    out = []
    for line in t.replace("\r", "").split("\n"):
        l = line.strip()
        if l.startswith(">") or re.match(r"^(Le .{5,80} a [ée]crit|On .{5,80} wrote|De ?: |From: |-----Original|________________)", l): break
        out.append(line.rstrip())
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()[:4000]


def addr(h):
    m_ = re.search(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", str(h or ""))
    return m_.group(0).lower() if m_ else ""


def mail_event(raw, m, source):
    msg = email.message_from_bytes(raw)
    frm, tos = addr(msg["From"]), [addr(x) for x in re.split(r"[,;]", " ".join(str(msg[h] or "") for h in ("To", "Cc")))]
    try:
        at = parsedate_to_datetime(msg["Date"]).astimezone(timezone.utc)
    except Exception:
        return None
    mid = (msg["Message-ID"] or "").strip() or (frm + iso(at))
    subj = "".join(t.decode(c or "utf-8", "ignore") if isinstance(t, bytes) else t for t, c in decode_header(msg["Subject"] or ""))
    pid = m.by_email.get(frm)
    if pid: typ = "message_received"
    else:
        pid = next((m.by_email[t] for t in tos if t in m.by_email), None); typ = "message_sent"
    if not pid: return None
    return {"id": eid("em", mid), "person": pid, "type": typ, "at": iso(at), "channel": "email", "subject": subj[:200], "text": mail_body(msg), "source": source,
            **({"kind": "reply"} if typ == "message_sent" else {})}


def read_gmail_people(m, since, state):
    """E-mails to or from the people you track, in Gmail (every 3 min; only new ones downloaded)."""
    emails = sorted(m.by_email)[:200]
    if not emails: return [], []
    cache = state.setdefault("gm_people", {"uids": [], "events": []})
    if cache.get("next", "") > iso(datetime.now(timezone.utc)): return cache["events"], []
    cache["next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=3))
    pw, user = secret("myapp-gmail"), os.environ.get("MYAPP_GMAIL_USER") or secret("myapp-gmail-user")
    if not pw or not user: raise RuntimeError("Gmail address or app password missing in the Keychain")
    seen = set(cache["uids"])
    imap = imaplib.IMAP4_SSL("imap.gmail.com"); imap.login(user, pw)
    typ, boxes = imap.list()
    allbox = next((re.search(r'"([^"]+)"$|(\S+)$', b.decode()).group(1) or "" for b in boxes or [] if b and b"\\All" in b), None)
    imap.select(f'"{allbox}"' if allbox else "INBOX", readonly=True)
    day = (since if seen else datetime.now(timezone.utc) - timedelta(days=30)).strftime("%d-%b-%Y")
    for a in emails:
        typ, data = imap.uid("search", None, f'(OR FROM "{a}" TO "{a}") SINCE {day}')
        for uid in (data[0].split() if data and data[0] else []):
            u = uid.decode()
            if u in seen: continue
            typ, d = imap.uid("fetch", uid, "(BODY.PEEK[])")
            if d and isinstance(d[0], tuple):
                e = mail_event(d[0][1], m, "gmail")
                if e: cache["events"].append(e)
            seen.add(u)
    imap.logout()
    cache["uids"] = list(seen)[-5000:]
    cutoff = iso(datetime.now(timezone.utc) - timedelta(days=120))
    cache["events"] = [e for e in cache["events"] if e["at"] >= cutoff]
    return cache["events"], []


def read_apple_mail(m, since, state):
    """E-mails to or from the people you track in Apple Mail (where your Outlook / school account is added).
       Reads Mail's own index on the Mac; nothing is sent anywhere except those e-mails, filed on the person's card."""
    idx = sorted(glob.glob(os.path.join(HOME, "Library/Mail/V*/MailData/Envelope Index")))
    if not idx: return "no Apple Mail account", []
    if not m.by_email: return [], []
    cache = state.setdefault("am_people", {"rows": [], "events": []})
    if cache.get("next", "") > iso(datetime.now(timezone.utc)): return cache["events"], []
    cache["next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=3))
    c = ro(idx[-1])
    since_ts = int(((since if cache["rows"] else datetime.now(timezone.utc) - timedelta(days=30)) - timedelta(hours=1)).timestamp())
    rows = c.execute("""SELECT m.ROWID, a.address FROM messages m JOIN addresses a ON m.sender = a.ROWID WHERE m.date_received > ?""", (since_ts,)).fetchall()
    rec = {}
    for mid, ad in c.execute("""SELECT r.message, a.address FROM recipients r JOIN addresses a ON r.address = a.ROWID
                                WHERE r.message IN (SELECT ROWID FROM messages WHERE date_received > ?)""", (since_ts,)).fetchall():
        rec.setdefault(mid, []).append((ad or "").lower())
    c.close()
    want = [rid for rid, ad in rows if (ad or "").lower() in m.by_email or any(x in m.by_email for x in rec.get(rid, []))]
    done = set(cache["rows"])
    want = [r for r in want if r not in done]
    if want:
        files = {}
        for path in glob.glob(os.path.join(HOME, "Library/Mail/V*/**/Messages/*.emlx"), recursive=True):
            files[os.path.basename(path).split(".")[0]] = path
        for rid in want:
            path = files.get(str(rid))
            if not path: continue
            raw = open(path, "rb").read()
            nl = raw.find(b"\n")
            e = mail_event(raw[nl + 1:] if nl > 0 and raw[:nl].strip().isdigit() else raw, m, "apple-mail")
            if e: cache["events"].append(e)
            done.add(rid)
    cache["rows"] = list(done)[-5000:]
    cutoff = iso(datetime.now(timezone.utc) - timedelta(days=120))
    cache["events"] = [e for e in cache["events"] if e["at"] >= cutoff]
    return cache["events"], []


def read_linkedin_mail(m, since, state):
    """Only e-mails not seen before are downloaded (UIDs remembered); their events are kept in state."""
    pw = secret("myapp-gmail")
    user = os.environ.get("MYAPP_GMAIL_USER") or secret("myapp-gmail-user")
    if not pw or not user: raise RuntimeError("Gmail address or app password missing in the Keychain")
    cache = state.get("mail") or {}
    if cache.get("v") != 3: cache = {"v": 3, "uids": [], "events": [], "unmatched": []}  # parser changed: read again
    state["mail"] = cache
    seen = set(cache["uids"])
    imap = imaplib.IMAP4_SSL("imap.gmail.com")
    imap.login(user, pw)
    # "All Mail" has a different name in each language ("Tous les messages"…): find it by its \\All flag
    typ, boxes = imap.list()
    allbox = next((re.search(r'"([^"]+)"$|(\S+)$', b.decode()).group(1) or "" for b in boxes or [] if b and b"\\All" in b), None)
    typ, _ = imap.select(f'"{allbox}"' if allbox else "INBOX", readonly=True)
    if typ != "OK": raise RuntimeError(f"cannot open the mailbox {allbox}")
    if not seen: since = datetime.now(timezone.utc) - timedelta(days=30)  # first time: last 30 days
    day = since.strftime("%d-%b-%Y")
    for frm in ("messaging-digest-noreply@linkedin.com", "invitations@linkedin.com"):
        typ, data = imap.uid("search", None, f'(FROM "{frm}" SINCE {day})')
        for uid in (data[0].split() if data and data[0] else []):
            u = uid.decode()
            if u in seen: continue
            typ, d = imap.uid("fetch", uid, "(BODY.PEEK[])")
            if not d or not isinstance(d[0], tuple): continue
            ev, un = parse_linkedin_mail(d[0][1], m)
            cache["events"] += ev; cache["unmatched"] += un; seen.add(u)
    imap.logout()
    cutoff = iso(datetime.now(timezone.utc) - timedelta(days=120))
    cache["events"] = [e for e in cache["events"] if e["at"] >= cutoff]
    cache["unmatched"] = cache["unmatched"][-50:]
    cache["uids"] = list(seen)[-3000:]
    return cache["events"], cache["unmatched"]


# ------------------------------------------------------------------ profiles (People Data Labs, free tier)
PDL_PER_DAY, PDL_PER_MONTH = 30, 95
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()


def _ym(v):
    """PDL dates are '2024', '2024-04' or '2024-04-01' -> 'Apr 2024'."""
    v = str(v or "")
    if re.match(r"^\d{4}-\d{2}", v): return f"{MONTHS[int(v[5:7]) - 1]} {v[:4]}"
    return v[:4]


def pdl_text(d):
    """PDL person record -> text laid out like a LinkedIn page (one block per job/school), so the card shows it as bubbles."""
    SMALL = {"of", "at", "and", "the", "for", "in", "de", "du", "des", "la", "le", "et", "d'", "en", "&"}
    UP = {"ubs", "bnp", "axa", "hsbc", "jp", "cfa", "msc", "mba", "am", "ib", "ecm", "dcm", "m&a", "ceo", "cio", "cfo", "coo", "vp", "md", "uk", "usa",
          "hec", "essec", "edhec", "em", "iae", "ey", "kpmg", "pwc", "bpce", "cic", "lcl", "sg", "cib", "amf", "ofi", "lfde", "dnca", "cpr", "esg", "isg",
          "skema", "kedge", "insead", "lse", "ucl", "epfl", "eth", "ubp", "lgt", "bcv", "bcge", "rbc", "bnpp", "cacib", "ssga", "pgim", "fx", "pe", "vc"}
    clean = lambda x: "" if isinstance(x, bool) or x is None else str(x)   # free plan: hidden fields come back as true
    cap = lambda x: " ".join(w.upper() if w.lower() in UP else w.lower() if (i and w.lower() in SMALL) else w[:1].upper() + w[1:]
                             for i, w in enumerate(clean(x).split()))
    head = " at ".join(x for x in (cap(d.get("job_title")), cap(d.get("job_company_name"))) if x)
    if not head and d.get("experience"):
        e0 = d["experience"][0]; head = " at ".join(x for x in (cap((e0.get("title") or {}).get("name")), cap((e0.get("company") or {}).get("name"))) if x)
    L = [cap(d.get("full_name")), head, cap(d.get("location_name"))]
    if d.get("summary"): L += ["", "About", d["summary"][:1500]]
    exp = sorted(d.get("experience") or [], key=lambda e: (e.get("end_date") or "9999", e.get("start_date") or ""), reverse=True)
    if exp:
        L += ["", "Experience"]
        seen = set()
        for e in exp[:15]:
            k = (str((e.get("title") or {}).get("name")), str((e.get("company") or {}).get("name")), str(e.get("start_date")))
            if k in seen: continue
            seen.add(k)
            t = cap((e.get("title") or {}).get("name")); c = cap((e.get("company") or {}).get("name"))
            dates = f"{_ym(e.get('start_date')) or '?'} - {_ym(e.get('end_date')) if e.get('end_date') else 'Present'}"
            loc = clean(((e.get("location_names") or [None]) if isinstance(e.get("location_names"), list) else [None])[0])
            L += ["", t or c, c if t else "", dates] + ([cap(loc)] if loc else [])
    edu = d.get("education") or []
    if edu:
        L += ["", "Education"]
        seen = {}
        for e in edu:   # PDL often lists the same school twice: keep the most detailed entry
            k = (str((e.get("school") or {}).get("name")), str(e.get("end_date"))[:4])
            if k not in seen or len(e.get("degrees") or []) > len(seen[k].get("degrees") or []): seen[k] = e
        for e in list(seen.values())[:8]:
            deg = ", ".join([cap(x) for x in (e.get("degrees") or [])] + [cap(x) for x in (e.get("majors") or [])])
            yrs = " – ".join(x for x in (_ym(e.get("start_date"))[-4:], _ym(e.get("end_date"))[-4:]) if x)
            L += ["", cap((e.get("school") or {}).get("name"))] + ([deg] if deg else []) + ([yrs] if yrs else [])
    certs = d.get("certifications") or []
    if certs:
        L += ["", "Licenses & certifications"]
        for c in certs[:8]: L += ["", cap(c.get("name")), cap(c.get("organization"))]
    langs = [cap(x.get("name") if isinstance(x, dict) else x) for x in (d.get("languages") or [])]
    if langs: L += ["", "Languages"] + langs
    return "\n".join(x for x in L if x is not None).strip()


def enrich_profiles(state):
    """Up to 30 a day: fetch the profiles at the top of state/networking_profile_queue.json (written by the 4 daily
       Claude runs, most urgent first) from People Data Labs. Never replaces a profile you captured with → MyApp."""
    key = secret("myapp-pdl")
    if not key: return "no key (optional)"
    now = datetime.now(); today = now.strftime("%Y-%m-%d"); month = today[:7]
    if state.get("pdl_ver") != 3: state["pdl_ver"] = 3; state.pop("pdl_next", None)   # new version: try right away
    if state.get("pdl_next", "") > now.isoformat(): return state.get("pdl_status", "ok")
    state["pdl_next"] = (now + timedelta(minutes=30)).isoformat()       # look at the queue every 30 min
    used = state.setdefault("pdl_month", {}).get(month, 0)
    day = state.setdefault("pdl_days", {}); today_n = day.get(today, 0)
    if used >= PDL_PER_MONTH: return f"ok (monthly limit reached: {used})"
    if today_n >= PDL_PER_DAY: return state.get("pdl_status", "ok")
    queue = (gh("state/networking_profile_queue.json", raw=True) or {}).get("items", [])
    cur = gh("state/networking_profiles.json") or {}
    profiles = json.loads(base64.b64decode(cur["content"]).decode()) if cur.get("content") else {}
    got = tried = 0
    for q in queue:
        if today_n >= PDL_PER_DAY or used >= PDL_PER_MONTH: break
        pid, url = q.get("id"), q.get("linkedin")
        have = profiles.get(pid) or {}
        if not url or "pdl" in (have.get("tried") or []) or (have.get("text") and not str(have.get("source", "")).startswith("web")): continue
        req = urllib.request.Request("https://api.peopledatalabs.com/v5/person/enrich?min_likelihood=6&profile=" + urllib.parse.quote(url))
        req.add_header("X-Api-Key", key)
        tried += 1
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                d = json.loads(r.read()).get("data") or {}
            profiles[pid] = {"text": pdl_text(d), "at": iso(datetime.now(timezone.utc)), "source": "pdl", "tried": (have.get("tried") or []) + ["pdl"]}
            got += 1; used += 1; today_n += 1
        except urllib.error.HTTPError as e:
            if e.code == 404: profiles[pid] = {**have, "tried": (have.get("tried") or []) + ["pdl"]}; continue  # not in their database
            try: msg = json.loads(e.read()).get("error", {}).get("message", "")
            except Exception: msg = ""
            log(f"PDL error {e.code} for {pid}: {msg[:300]}")
            if e.code == 402:   # the free People Data Labs allowance is used up: not an error, wait for it to renew (checked once a day)
                state["pdl_status"] = "paused (People Data Labs monthly allowance used up, it renews by itself)"
                state["pdl_next"] = (now + timedelta(hours=24)).isoformat()
                state["pdl_month"][month] = used; day[today] = today_n
                return state["pdl_status"]
            state["pdl_status"] = f"error {e.code}: {msg[:120]}"; state["pdl_next"] = (now + timedelta(minutes=10)).isoformat()
            state["pdl_month"][month] = used; day[today] = today_n
            return state["pdl_status"]
        except Exception as e:
            log(f"PDL error: {e!r}"); state["pdl_status"] = f"error: {e!r}"[:150]; state["pdl_next"] = (now + timedelta(minutes=10)).isoformat()
            return state["pdl_status"]
    if tried:
        body = {"message": f"Profiles: {got} from People Data Labs", "content": base64.b64encode(json.dumps(profiles, ensure_ascii=False, indent=1).encode()).decode(),
                "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
        if cur.get("sha"): body["sha"] = cur["sha"]
        if not DRY: gh("state/networking_profiles.json", "PUT", body)
    state["pdl_month"][month] = used; day[today] = today_n
    for k in list(day): 
        if k < (now - timedelta(days=40)).strftime("%Y-%m-%d"): del day[k]
    state["pdl_status"] = f"ok ({today_n} today, {used}/{PDL_PER_MONTH} this month)"
    return state["pdl_status"]


# ------------------------------------------------------------------ call recordings (Voice Memos → local Whisper → transcript)
VM_MIN_SECONDS = 120                     # shorter recordings are not calls
VM_WINDOW_MIN = 60                       # a recording starting within 1 h of a booked call belongs to it
WORKER_MAX_MIN = 120                     # a transcription running longer than this is killed and retried


def load_calls(state):
    """Booked / done calls of tracked people: [{person, name, firm, at (ISO or date), kind}] (cached 30 min)."""
    cache = os.path.join(DIR, "calls.json")
    if os.path.exists(cache) and time.time() - os.path.getmtime(cache) < 1800:
        return json.load(open(cache))
    base = gh("export/networking.json", raw=True) or {}
    ov = gh("state/networking_overrides.json", raw=True) or {}
    people = {p["id"]: p for p in base.get("people", [])}
    people.update({k: {**v, "id": k} for k, v in (ov.get("people_new") or {}).items()})
    for k, patch in (ov.get("people") or {}).items():
        if k in people: people[k] = {**people[k], **patch}
    hidden = set(ov.get("deleted_events") or [])
    out = []
    for e in base.get("events", []) + ov.get("events", []):
        if e.get("id") in hidden or e.get("type") not in ("call_booked", "call_done"): continue
        p = people.get(e.get("person"), {})
        out.append({"person": e["person"], "name": p.get("name", ""), "firm": p.get("firm", ""),
                    "at": e.get("call_at") or e.get("at"), "kind": e["type"]})
    json.dump(out, open(cache, "w"))
    return out


def _parse_when(v):
    v = str(v or "")
    try:
        if len(v) == 10: return datetime.fromisoformat(v + "T12:00:00+00:00"), True          # date only
        d = datetime.fromisoformat(v.replace("Z", "+00:00"))
        return (d if d.tzinfo else d.replace(tzinfo=datetime.now().astimezone().tzinfo)), False   # app times are local
    except ValueError:
        return None, False


def vm_db():
    for d in PATHS["voicememos"].split(os.pathsep):
        db = os.path.join(d, "CloudRecordings.db")
        if os.path.exists(db): return d, db
    return None, None


def vm_schema(db):
    """Column names only (no content): lets us check the Voice Memos layout from the repo before renaming anything."""
    c = ro(db)
    cols = [r[1] for r in c.execute("PRAGMA table_info(ZCLOUDRECORDING)").fetchall()]
    c.close()
    return cols


def save_state(state):
    """Write state.json at once (tmp file + rename), so a run stopped half-way never loses what it already did."""
    sp = os.path.join(DIR, "state.json"); tmp = sp + ".tmp"
    with open(tmp, "w") as fh: json.dump(state, fh)
    os.replace(tmp, sp)


def app_uid(fname):
    """Same id for MyApp-call__X.m4a (Downloads) and Call__X.m4a (Calls Audio)."""
    return "app-" + hashlib.sha1(("MyApp-call__" + re.sub(r"^(MyApp-call__|Call__)", "", fname)).encode()).hexdigest()[:10]


def read_app_recordings(state, people):
    """Recordings made with the ● Record call button in MyApp (saved to Downloads as MyApp-call__<id>__<Name>__<YYYY-MM-DD_HHhMM>.m4a).
       The person is in the file name: no guessing. The file moves to Calls Recap/Audio and joins the transcription queue."""
    vm = state.setdefault("vm", {})
    names = {p["id"]: p["name"] for p in people}
    old_dir = os.path.join(RECAP_DIR, "Audio")
    if os.path.isdir(old_dir):                                                 # earlier version put audio there
        os.makedirs(AUDIO_DIR, exist_ok=True)
        for f in os.listdir(old_dir): os.replace(os.path.join(old_dir, f), os.path.join(AUDIO_DIR, f))
        try: os.rmdir(old_dir)
        except OSError: pass
    log("app recordings: looking in", DOWNLOADS, "→", AUDIO_DIR, [os.path.basename(f) for f in glob.glob(os.path.join(DOWNLOADS, "MyApp-call*"))])
    audio_dir = AUDIO_DIR
    n = 0
    # recordings already moved to Calls Audio but forgotten (a run stopped half-way): pick them up again
    found = [(f, False) for f in sorted(glob.glob(os.path.join(DOWNLOADS, "MyApp-call__*")))]
    found += [(f, True) for f in sorted(glob.glob(os.path.join(audio_dir, "Call__*"))) if app_uid(os.path.basename(f)) not in vm]
    n += read_class_recordings(state)
    for f, moved in found:
        m = re.match(r"(?:MyApp-call|Call)__(.+?)__(.*?)__(\d{4}-\d{2}-\d{2})_(\d{2})h(\d{2})\.(m4a|mp4|webm)$", os.path.basename(f))
        if not m or time.time() - os.path.getmtime(f) < 20: continue          # still being written
        pid, nm, d, hh, mi, ext = m.groups()
        if ext == "webm": log("webm recording not supported (use Safari):", f); continue
        uid = app_uid(os.path.basename(f))
        if uid in vm: continue
        if moved: log("recovering a forgotten recording:", os.path.basename(f))
        start = datetime.fromisoformat(f"{d}T{hh}:{mi}:00").astimezone()
        wav = os.path.join(DIR, "audio", uid + ".wav")
        os.makedirs(os.path.join(DIR, "audio"), exist_ok=True)
        if not os.path.exists(wav) and not os.path.exists(os.path.join(DIR, "audio", uid + ".json")):   # convert first, move after
            subprocess.run(["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", f, wav], check=True, capture_output=True)
        os.makedirs(audio_dir, exist_ok=True)
        dest = os.path.join(audio_dir, os.path.basename(f).replace("MyApp-call__", "Call__"))
        if not moved: os.replace(f, dest)
        import wave as _w
        if os.path.exists(wav):
            with _w.open(wav) as w: dur = int(w.getnframes() / w.getframerate())
        else: dur = 600                                                       # already transcribed: only the upload is left
        if dur < 60:                                                          # a test, not a call
            vm[uid] = {"status": "skipped", "why": "test (< 1 min)", "path": dest}; os.remove(wav); save_state(state)
            notify("Recording too short", f"{nm.replace('-', ' ')}: under 1 minute, not transcribed."); continue
        vm[uid] = {"status": "converted", "person": pid, "name": names.get(pid, nm.replace("-", " ")), "firm": "", "start": iso(start),
                   "duration": dur, "path": dest, "source": "app"}
        save_state(state)                                                     # never lose a recording that has left Downloads
        notify("Call recording received", f"{vm[uid]['name']} · {dur // 60} min. Transcribing on your Mac, then the recap comes at the next Claude run.")
        n += 1
    return n


CLASS_DIR = os.environ.get("MYAPP_CLASSDIR", os.path.join(HOME, "Documents/SKEMA S3/Class recordings"))


def read_class_recordings(state):
    """Classes recorded with ● Record this class in MyApp → MyCourses (Downloads/MyApp-class__<course id>__<Course>__<date>_<HHhMM>.m4a).
       The audio moves to Documents/SKEMA S3/Class recordings/<Course>/, Whisper transcribes it on the Mac, and the transcript
       goes to MyApp (state/courses/<id>/transcripts/), ready for the notes skill. Not used for call recaps."""
    vm = state.setdefault("vm", {}); n = 0
    for f in sorted(glob.glob(os.path.join(DOWNLOADS, "MyApp-class__*"))):
        m = re.match(r"MyApp-class__(.+?)__(.*?)__(\d{4}-\d{2}-\d{2})_(\d{2})h(\d{2})\.(m4a|mp4|webm)$", os.path.basename(f))
        if not m or time.time() - os.path.getmtime(f) < 20: continue
        cid, cname, d, hh, mi, ext = m.groups()
        if ext == "webm": log("webm recording not supported (use Safari):", f); continue
        uid = "cls-" + hashlib.sha1(os.path.basename(f).encode()).hexdigest()[:10]
        if uid in vm: continue
        wav = os.path.join(DIR, "audio", uid + ".wav"); os.makedirs(os.path.join(DIR, "audio"), exist_ok=True)
        subprocess.run(["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", f, wav], check=True, capture_output=True)
        folder = (state.get("course_folders") or {}).get(cid)
        dest_dir = os.path.join(SKEMA_ROOT, folder, "4 Recordings") if folder else os.path.join(CLASS_DIR, cname.replace("-", " "))
        os.makedirs(dest_dir, exist_ok=True)
        dest = os.path.join(dest_dir, os.path.basename(f).replace("MyApp-class__", "Class__")); os.replace(f, dest)
        import wave as _w
        with _w.open(wav) as w: dur = int(w.getnframes() / w.getframerate())
        if dur < 60:
            vm[uid] = {"status": "skipped", "why": "test (< 1 min)", "path": dest}; os.remove(wav); save_state(state); continue
        start = datetime.fromisoformat(f"{d}T{hh}:{mi}:00").astimezone()
        vm[uid] = {"status": "converted", "kind": "class", "course": cid, "name": cname.replace("-", " "), "person": "", "start": iso(start),
                   "duration": dur, "path": dest, "source": "app"}
        save_state(state)
        notify("Class recording received", f"{vm[uid]['name']} · {dur // 60} min. Transcribing on your Mac.")
        n += 1
    return n


def read_voicememos(m, since, state):
    """Find new recordings, attach each to a call, transcribe locally in the background, upload the transcript.
       Recordings that match no call never leave the Mac."""
    d, db = vm_db()
    if not db: return "no Voice Memos library found"
    cols = vm_schema(db)
    state["vm_cols"] = cols
    have = lambda c: c in cols
    vm = state.setdefault("vm", {})
    state.setdefault("vm_since", iso(datetime.now(timezone.utc) - timedelta(days=1)))   # nothing older than the install
    since_s = (datetime.fromisoformat(state["vm_since"].replace("Z", "+00:00")) - APPLE_EPOCH).total_seconds()
    sel = ", ".join(c for c in ("Z_PK", "ZUNIQUEID", "ZDATE", "ZDURATION", "ZPATH", "ZCUSTOMLABEL", "ZENCRYPTEDTITLE") if have(c))
    c = ro(db)
    rows = [dict(zip([x.strip() for x in sel.split(",")], r)) for r in c.execute(f"SELECT {sel} FROM ZCLOUDRECORDING WHERE ZDATE > ? ORDER BY ZDATE", (since_s,)).fetchall()]
    c.close()
    calls = load_calls(state)
    os.makedirs(os.path.join(DIR, "audio"), exist_ok=True)
    stats = {"new": 0, "transcribing": 0, "done": 0, "unmatched": 0}
    for r in rows:
        uid = str(r.get("ZUNIQUEID") or r["Z_PK"])
        st = vm.get(uid, {})
        if st.get("status") in ("done", "skipped"): stats["done" if st["status"] == "done" else "unmatched"] += 1; continue
        if (r.get("ZDURATION") or 0) < VM_MIN_SECONDS: vm[uid] = {"status": "skipped", "why": "short"}; continue
        start = apple_time(r["ZDATE"]); title = str(r.get("ZCUSTOMLABEL") or r.get("ZENCRYPTEDTITLE") or "")
        if not st.get("person") and not st.get("kind"):
            pid = None
            for cl in calls:                                       # 1) the person's name in the memo title
                if cl["name"] and key(cl["name"]) and key(cl["name"]) in key(title): pid = cl["person"]; break
            if not pid:                                            # 2) a call booked around that time
                best = None
                for cl in calls:
                    when, date_only = _parse_when(cl["at"])
                    if not when: continue
                    gap = abs((when - start).total_seconds()) / 60
                    ok = (when.date() == start.astimezone().date()) if date_only else gap <= VM_WINDOW_MIN
                    if ok and (best is None or gap < best[0]): best = (gap, cl["person"])
                pid = best and best[1]
            if not pid:                                            # 3) recorded in class (Voice Memos instead of MyApp)
                x = _class_at(state, start)
                if x:
                    st = vm[uid] = {"status": "new", "kind": "class", "course": x["course"], "name": re.sub(r"\s*·.*$", "", x.get("title", "")),
                                    "person": "", "start": iso(start), "duration": int(r["ZDURATION"]), "path": r.get("ZPATH") or "", "source": "voice memos"}
            if not pid and not st.get("kind"):
                if (datetime.now(timezone.utc) - start).total_seconds() > 3 * 86400: vm[uid] = {"status": "skipped", "why": "no call"}
                stats["unmatched"] += 1; continue
            if pid:
              cl = next(x for x in calls if x["person"] == pid)
              st = vm[uid] = {"status": "new", "person": pid, "name": cl["name"], "firm": cl["firm"], "start": iso(start),
                            "duration": int(r["ZDURATION"]), "path": r.get("ZPATH") or ""}
        if st["status"] == "new":
            src = st["path"] if os.path.isabs(st["path"]) else os.path.join(d, st["path"])
            if not os.path.exists(src): continue                   # still downloading from iCloud
            if st.get("kind") == "class":                          # a copy of the memo goes to the course folder (4 Recordings)
                folder = (state.get("course_folders") or {}).get(st["course"])
                if folder:
                    dd = os.path.join(SKEMA_ROOT, folder, "4 Recordings"); os.makedirs(dd, exist_ok=True)
                    lt = datetime.fromisoformat(st["start"].replace("Z", "+00:00")).astimezone()
                    dest = os.path.join(dd, f"Class__{st['course']}__{lt:%Y-%m-%d_%Hh%M}{os.path.splitext(src)[1]}")
                    if not os.path.exists(dest): shutil.copy2(src, dest)
                    st["path"] = dest; src = dest
            wav = os.path.join(DIR, "audio", uid + ".wav")
            subprocess.run(["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", src, wav], check=True, capture_output=True)
            st["status"] = "converted"; st["title"] = title; stats["new"] += 1
    return stats


def transcription_queue(state, vm_status=""):
    """All recordings (Voice Memos and the MyApp button): upload finished transcripts, start the next transcription."""
    vm = state.setdefault("vm", {})
    os.makedirs(os.path.join(DIR, "audio"), exist_ok=True)
    busy = 0
    for uid, st in vm.items():
        if st.get("status") not in ("converted", "transcribing"): continue
        wav = os.path.join(DIR, "audio", uid + ".wav"); out = os.path.join(DIR, "audio", uid + ".json")
        if os.path.exists(out) and st.get("kind") == "class":
            res = json.load(open(out))
            key_ = f"{st['start'][:16].replace(':', 'h')}_{uid[-6:]}"
            doc = {"course": st["course"], "course_name": st["name"], "start": st["start"], "duration_min": round(st.get("duration", 0) / 60),
                   "language": res.get("language"), "text": res.get("text", ""), "audio": os.path.basename(st.get("path", "")), "at": iso(datetime.now(timezone.utc))}
            if not DRY:
                gh(f"state/courses/{st['course']}/transcripts/{key_}.json", "PUT", {"message": f"Class transcript: {st['name']}",
                   "content": base64.b64encode(json.dumps(doc, ensure_ascii=False, indent=1).encode()).decode(),
                   "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}})
            try:   # the transcript as a file on the Mac, next to the audio, whatever happens with the notes
                txt = os.path.splitext(st.get("path") or os.path.join(CLASS_DIR, st["name"], "Class__" + key_))[0] + ".txt"
                if os.sep + "4 Recordings" + os.sep in txt: txt = txt.replace(os.sep + "4 Recordings" + os.sep, os.sep + "3 Transcripts" + os.sep)
                os.makedirs(os.path.dirname(txt), exist_ok=True)
                head = f"{st['name']} · class of {st['start'][:10]} {st['start'][11:16]} · {round(st.get('duration', 0) / 60)} min · language: {res.get('language')}\n\n"
                open(txt, "w", encoding="utf-8").write(head + res.get("text", "") + "\n"); st["txt"] = txt
            except Exception as e: log("class transcript file failed:", repr(e))
            st.update({"status": "done", "transcript": key_}); save_state(state)
            for f in (wav, out):
                try: os.remove(f)
                except OSError: pass
            notify("Class transcribed", f"{st['name']}: transcript saved in Documents › SKEMA S3 › Class recordings, and in MyApp → MyCourses.")
        elif os.path.exists(out):
            res = json.load(open(out))
            key_ = f"{st['start'][:10]}_{st['person']}_{uid[-6:]}"
            doc = {"person": st["person"], "name": st["name"], "firm": st.get("firm", ""), "call_at": st["start"],
                   "duration_min": round(st.get("duration", 0) / 60), "language": res.get("language"), "text": res.get("text", ""),
                   "memo_title": st.get("title", ""), "source": st.get("source", "voicememos"), "at": iso(datetime.now(timezone.utc))}
            if not DRY:
                gh(f"state/transcripts/{key_}.json", "PUT", {"message": f"Transcript: call with {st['name']}",
                   "content": base64.b64encode(json.dumps(doc, ensure_ascii=False, indent=1).encode()).decode(),
                   "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}})
            st.update({"status": "done", "transcript": key_}); save_state(state)
            for f in (wav, out):
                try: os.remove(f)
                except OSError: pass
            notify("Call transcribed", f"{st['name']}: the recap will be ready at the next run (8:00, 12:00, 16:00 or 20:00).")
        else:
            busy += 1
    # one transcription at a time, in the background (it can take a few minutes)
    lock = os.path.join(DIR, "audio", "worker.lock")
    running = os.path.exists(lock) and time.time() - os.path.getmtime(lock) < WORKER_MAX_MIN * 60
    if not running:
        todo = [u for u, s in vm.items() if s.get("status") in ("converted", "transcribing") and not os.path.exists(os.path.join(DIR, "audio", u + ".json"))]
        py = os.path.join(DIR, "venv/bin/python")
        if todo and os.path.exists(py):
            u = todo[0]; vm[u]["status"] = "transcribing"; vm[u]["tries"] = vm[u].get("tries", 0) + 1
            if vm[u]["tries"] > 3:
                vm[u]["status"] = "failed"; log("transcription failed 3 times for", u, "(see transcribe.log)")
                return "error: transcription failed (see transcribe.log)"
            open(lock, "w").write(u)
            subprocess.Popen(f'"{py}" "{os.path.join(DIR, "transcribe.py")}" "{os.path.join(DIR, "audio", u + ".wav")}" "{os.path.join(DIR, "audio", u + ".json")}"; rm -f "{lock}"',
                             shell=True, start_new_session=True, stdout=open(os.path.join(DIR, "transcribe.log"), "a"), stderr=subprocess.STDOUT)
        elif todo:
            return "Whisper not installed: run the update command"
    failed = [s.get("name") or u for u, s in vm.items() if s.get("status") == "failed"]
    if failed: return f"error: transcription failed for {', '.join(failed)} (see transcribe.log)"
    return (vm_status or "ok") + (f" ({busy} to transcribe)" if busy else "")


DOWNLOADS = os.environ.get("MYAPP_DOWNLOADS", os.path.join(HOME, "Downloads"))
RECAP_DIR = os.environ.get("MYAPP_RECAPDIR", os.path.join(HOME, "Documents/SKEMA S3/Stage/Calls Recap"))
AUDIO_DIR = os.environ.get("MYAPP_AUDIODIR", os.path.join(os.path.dirname(RECAP_DIR), "Calls Audio"))   # recordings, apart from the recap PDFs


def gh_bytes(path):
    req = urllib.request.Request(f"https://api.github.com/repos/{REPO}/contents/{urllib.parse.quote(path)}")
    req.add_header("Authorization", "Bearer " + secret("myapp-github"))
    req.add_header("Accept", "application/vnd.github.raw")
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def fetch_recaps(state):
    """Copy the recap PDFs written by Claude (state/recaps/) to Documents/SKEMA S3/Stage/Calls Recap."""
    if state.get("recap_next", "") > iso(datetime.now(timezone.utc)): return state.get("recap_status", "ok")
    state["recap_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=10))
    files = gh("state/recaps") or []
    got = state.setdefault("recaps", [])
    os.makedirs(RECAP_DIR, exist_ok=True)
    new = 0
    for f in files if isinstance(files, list) else []:
        if not f["name"].endswith(".pdf") or f["name"] in got: continue
        dest = os.path.join(RECAP_DIR, f["name"])
        if not os.path.exists(dest):
            open(dest, "wb").write(gh_bytes(f["path"]))
            new += 1
            notify("Call recap ready", f"{f['name']} is in Calls Recap. The thank-you draft is in MyApp.")
        got.append(f["name"])
    state["recap_status"] = f"ok ({len(got)} PDFs)"
    return state["recap_status"]


SHEET_DIR = os.environ.get("MYAPP_SHEETDIR", os.path.join(HOME, "Documents/SKEMA S3/Stage/Call Sheets"))


def fetch_callsheets(state):
    """Copy the call sheets written by Claude (state/callsheets/*.docx) to Documents/SKEMA S3/Stage/Call Sheets."""
    if state.get("sheet_next", "") > iso(datetime.now(timezone.utc)): return state.get("sheet_status", "ok")
    state["sheet_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=10))
    files = gh("state/callsheets") or []
    got = state.setdefault("callsheets", [])
    os.makedirs(SHEET_DIR, exist_ok=True)
    for f in files if isinstance(files, list) else []:
        if not f["name"].endswith(".docx") or f["name"] in got: continue
        dest = os.path.join(SHEET_DIR, f["name"])
        if not os.path.exists(dest):
            open(dest, "wb").write(gh_bytes(f["path"]))
            notify("Call sheet ready", f"{f['name']} is in Call Sheets.")
        got.append(f["name"])
    state["sheet_status"] = f"ok ({len(got)} sheets)"
    return state["sheet_status"]


# ------------------------------------------------------------------ Cover letters (asked from the offer cards in MyApp)
CL_DIR = os.environ.get("MYAPP_CLDIR", os.path.join(HOME, "Documents/SKEMA S3/Stage/My Cover Letters"))
CL_MODEL = "claude-sonnet-5-5"
CL_SYSTEM = """You write Thomas Galoux's cover letter for one job offer. Thomas is an MSc Financial Markets & Investments student at SKEMA
Business School. Follow his rules and templates below EXACTLY: keep his base sentences and structure (they read as his own voice and
pass AI detectors), change only what the offer requires. Always in English, even for a French offer. One A4 page at most (body about 520-600 words, as in his templates). Never mention his father's company or his scoring model. Never invent a fact about Thomas, the firm or the role: if
something is missing, leave it out and say so in "notes". Firm's full legal name only in the address block; in the text use the short,
natural name. Cite the stock pitch from his list that fits the offer best (see his rules).

"firm_facts_from_web_search" (when given) holds facts found on the web about the firm or team: use ONE of them for the hook if it fits
the template (a research note or coverage for ER/buy-side; a discreet deal for IB/PE/credit/risk). Prefer a discreet fact over a
famous one. Never use a fact that is not in that list or in the offer. If nothing fits, write the hook from the offer itself.

Write the letter in EXACTLY this plain-text format (labels in capitals, nothing before or after):
TEMPLATE: ER/buy-side | IB | credit | (short name)
SHORT_ROLE: 2-4 plain words for the file name, e.g. Equity Research Intern
DATE: Month D, YYYY
ADDRESS:
(one line per address line)
SALUTATION: Madam, Sir,
BODY:
(the paragraphs, separated by one empty line)
CLOSING: Sincerely,
NOTES: one or two sentences for Thomas: what to check (source of the firm fact, anything missing, a requirement he may not meet)"""


CL_RESEARCH = """You help write a cover letter. Search the web (3 searches at most) for real, specific and recent facts about this firm and,
if possible, the team in the offer: for research / buy-side roles, a recent research note, rating change or initiation by the firm on a
stock it covers (sector of the team); for IB / M&A / PE / credit / risk roles, a recent discreet deal or mandate (not a mega-deal, not a
ranking). Also the firm's full legal entity name and postal address of the office in the offer's city.
Answer in plain English, max 8 short bullet lines, each with the date and the source site. If you find nothing solid, say so."""


CL_FORM = {"name": "cover_letter", "description": "Give the finished cover letter.", "input_schema": {"type": "object", "properties": {
    "template": {"type": "string", "description": "ER/buy-side, IB, credit, or another short name"},
    "short_role": {"type": "string", "description": "2-4 plain words for the file name, e.g. Equity Research Intern"},
    "address": {"type": "array", "items": {"type": "string"}, "description": "Address block lines, as in his template"},
    "date": {"type": "string", "description": "Month D, YYYY"},
    "salutation": {"type": "string"},
    "paragraphs": {"type": "array", "items": {"type": "string"}, "description": "The body paragraphs, in order"},
    "closing": {"type": "string"},
    "notes": {"type": "string", "description": "One or two sentences for Thomas: what to check"}},
    "required": ["template", "short_role", "address", "date", "salutation", "paragraphs", "closing", "notes"]}}


def gh_doc(path):
    cur = gh(path) or {}
    if cur.get("content"):
        return json.loads(base64.b64decode(cur["content"]).decode() or "{}"), cur.get("sha")
    if cur.get("sha"):  # over 1 MB: the API sends no content, read it raw
        return gh(path, raw=True) or {}, cur["sha"]
    return None, None


def gh_put(path, doc, message, sha=None, raw_bytes=None):
    data = raw_bytes if raw_bytes is not None else json.dumps(doc, ensure_ascii=False, indent=1).encode()
    body = {"message": message, "content": base64.b64encode(data).decode(), "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
    if sha: body["sha"] = sha
    return gh(path, "PUT", body)


def gh_update(path, mutate, message):
    """Read, change, write; on a conflict (someone wrote meanwhile) read again and redo."""
    for _ in range(4):
        doc, sha = gh_doc(path)
        new = mutate(doc or {})
        try:
            gh_put(path, new, message, sha); return new
        except urllib.error.HTTPError as e:
            if e.code not in (409, 422): raise
            time.sleep(1.5)


def file_job(c):
    """A LinkedIn job page your Safari script read → state/offer_texts/li-<id>.json (+ a small index for matching)."""
    jid = re.sub(r"\D", "", str(c.get("job", "")))
    if not jid or len(c.get("t", "")) < 300: return False
    doc = {k: c.get(k, "") for k in ("u", "title", "company", "head", "t", "at")}
    _, sha = gh_doc(f"state/offer_texts/li-{jid}.json")
    gh_put(f"state/offer_texts/li-{jid}.json", doc, f"Offer text: {c.get('company','')} – {c.get('title','')}"[:120], sha)
    gh_update("state/offer_texts/index.json",
              lambda d: {**d, "li-" + jid: {"company": c.get("company", ""), "title": c.get("title", ""), "at": c.get("at", "")}},
              "Offer texts index")
    return True


def file_page(c):
    """An offer page your Safari script read (Welcome to the Jungle) → state/offer_texts/<offer id>.json, matched on the page address."""
    path = str(c.get("path") or "").lower()
    if not path or len(c.get("t", "")) < 300: return False
    for o in (gh("export/offers.json", raw=True) or {}).get("offers", []):
        urls = [o.get("apply_url") or ""] + list(o.get("source_urls") or [])
        if any(path in (u or "").lower() for u in urls):
            _, sha = gh_doc(f"state/offer_texts/{o['offer_id']}.json")
            gh_put(f"state/offer_texts/{o['offer_id']}.json", {"u": c.get("u", ""), "t": c["t"][:30000], "src": "page you opened", "at": c.get("at", "")},
                   "Offer text: " + str(o.get("company"))[:80], sha)
            return True
    return False


def page_text(html):
    """Readable text of a job page: the JobPosting data in the page if there is one, else the visible text."""
    for m in re.finditer(r'<script[^>]+application/ld\+json[^>]*>([\s\S]*?)</script>', html, re.I):
        try:
            j = json.loads(m.group(1).strip())
        except Exception:
            continue
        for x in (j if isinstance(j, list) else j.get("@graph", [j]) if isinstance(j, dict) else []):
            if isinstance(x, dict) and x.get("@type") == "JobPosting" and x.get("description"):
                d = re.sub(r"<[^>]+>", "\n", x["description"])
                t = "\n".join([str(x.get("title", "")), str((x.get("hiringOrganization") or {}).get("name", "")) if isinstance(x.get("hiringOrganization"), dict) else "", d])
                return re.sub(r"\n\s*\n+", "\n", __import__("html").unescape(t)).strip()
    h = re.sub(r"<(script|style|noscript|svg)[\s\S]*?</\1>", " ", html, flags=re.I)
    h = re.sub(r"<br\s*/?>|</(p|div|li|h\d|tr)>", "\n", h, flags=re.I)
    t = __import__("html").unescape(re.sub(r"<[^>]+>", " ", h))
    t = "\n".join(l.strip() for l in t.splitlines() if len(l.strip()) > 2)
    return t


FETCH = {"err": "", "last": 0.0}


def fetch_offer_page(url):
    """Non-LinkedIn offer pages (Welcome to the Jungle, Workday, firm sites): read directly, like a browser would. Never linkedin.com.
       Spaced by 3 s (sites block fast series of requests). Why it failed is kept in FETCH["err"] (gone / blocked / short)."""
    FETCH["err"] = ""
    wait = 3 - (time.time() - FETCH["last"])
    if wait > 0: time.sleep(wait)
    FETCH["last"] = time.time()
    host = urllib.parse.urlparse(url).netloc.lower()
    if "linkedin.com" in host: return ""
    ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    m = re.match(r"https?://([^.]+)\.(wd\d+)\.myworkdayjobs\.com/(?:[a-z]{2}-[A-Z]{2}/)?([^/]+)/(job/.+)", url)
    if m:  # Workday pages are drawn by script: ask Workday's own data address for the same offer
        api = f"https://{m.group(1)}.{m.group(2)}.myworkdayjobs.com/wday/cxs/{m.group(1)}/{m.group(3)}/{m.group(4)}"
        try:
            req = urllib.request.Request(api, headers={"User-Agent": ua, "Accept": "application/json"})
            j = json.loads(urllib.request.urlopen(req, timeout=20).read())
            info = j.get("jobPostingInfo", {})
            return page_text(f"<h1>{info.get('title','')}</h1>" + info.get("jobDescription", ""))
        except Exception as e:
            log("workday fetch failed:", repr(e))
    try:
        req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept-Language": "en,fr;q=0.8"})
        with urllib.request.urlopen(req, timeout=25) as r:
            final = r.geturl()
            if "linkedin.com" in urllib.parse.urlparse(final).netloc: return ""
            html = r.read(3_000_000).decode("utf-8", "replace")
        if "lnkd.in" in host:   # LinkedIn's short links show "you're leaving LinkedIn": follow the address inside, unless it's LinkedIn
            t = re.search(r'href="(https?://(?!www\.linkedin|lnkd\.in)[^"]+)"', html)
            return fetch_offer_page(__import__("html").unescape(t.group(1))) if t else ""
        t = page_text(html)
        if len(t) < 700: FETCH["err"] = "short"
        if re.search(r"(no longer (available|accepting)|n'est plus disponible|offre (a été )?(pourvue|expirée|clôturée)|job (has )?expired|position has been filled)", t[:3000], re.I):
            FETCH["err"] = "gone"; return ""
        return t
    except urllib.error.HTTPError as e:
        FETCH["err"] = "gone" if e.code in (404, 410) else f"blocked ({e.code})"
        log("offer page fetch failed:", url[:80], e.code)
        return ""
    except Exception as e:
        FETCH["err"] = "error"
        log("offer page fetch failed:", url[:80], repr(e)[:120])
        return ""


def _norm(s): return re.sub(r"[^a-z0-9 ]", " ", unicodedata.normalize("NFD", str(s or "").lower()).encode("ascii", "ignore").decode())


def offer_text(offer):
    """Where the offer's text comes from: a LinkedIn page you opened (Safari), the offer's own page (read by the Mac), or nothing."""
    urls = [offer.get("apply_url") or ""] + list(offer.get("source_urls") or [])
    for u in urls:
        m = re.search(r"/jobs/view/(\d+)|currentJobId=(\d+)", u or "")
        if m:
            d, _ = gh_doc(f"state/offer_texts/li-{m.group(1) or m.group(2)}.json")
            if d and d.get("t"): return d["t"], "LinkedIn page you opened"
    idx, _ = gh_doc("state/offer_texts/index.json")
    co, ti = set(_norm(offer.get("company")).split()), set(_norm(offer.get("title")).split())
    best = None
    for k, v in (idx or {}).items():   # same firm and mostly the same title words
        c2, t2 = set(_norm(v.get("company")).split()), set(_norm(v.get("title")).split())
        if co and c2 and len(co & c2) / max(1, min(len(co), len(c2))) >= .6 and ti and len(ti & t2) / len(ti) >= .6:
            best = k; break
    if best:
        d, _ = gh_doc(f"state/offer_texts/{best}.json")
        if d and d.get("t"): return d["t"], "LinkedIn page you opened"
    oid = offer.get("offer_id")
    d, _ = gh_doc(f"state/offer_texts/{oid}.json")
    if d and d.get("t"): return d["t"], d.get("src", "offer page")
    for u in urls:
        if not u or "linkedin.com" in u: continue
        t = fetch_offer_page(u)
        if len(t) > 700:
            gh_put(f"state/offer_texts/{oid}.json", {"u": u, "t": t[:30000], "src": "offer page", "at": iso(datetime.now(timezone.utc))}, "Offer text: " + str(offer.get("company"))[:80])
            return t, "offer page"
    return "", ""


def cached(system):
    """The system prompt, marked for prompt caching: when the same long prompt is sent again within 5 minutes
       (fit check batches, several notes), the repeated part costs about a tenth."""
    return [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}]


def anthropic_msg(key, system, messages, max_tokens=4000, tools=None, tool_choice=None, model=None):
    """One answer from Claude. With web search, Claude may pause mid-way (pause_turn): send its partial answer back so it finishes."""
    messages = list(messages); usage = {"input_tokens": 0, "output_tokens": 0}
    for _ in range(5):
        payload = {"model": model or CL_MODEL, "max_tokens": max_tokens, "system": cached(system), "messages": messages}
        if tools: payload["tools"] = tools
        if tool_choice: payload["tool_choice"] = tool_choice
        req = urllib.request.Request("https://api.anthropic.com/v1/messages", method="POST", data=json.dumps(payload).encode())
        req.add_header("x-api-key", key); req.add_header("anthropic-version", "2023-06-01"); req.add_header("content-type", "application/json")
        with urllib.request.urlopen(req, timeout=300) as r:
            d = json.loads(r.read())
        for k in usage: usage[k] += (d.get("usage") or {}).get(k, 0)
        if d.get("stop_reason") == "pause_turn":
            messages.append({"role": "assistant", "content": d.get("content", [])}); continue
        forms = [b.get("input") for b in d.get("content", []) if b.get("type") == "tool_use" and isinstance(b.get("input"), dict)]
        if forms: return json.dumps(forms[0], ensure_ascii=False), usage, d.get("stop_reason") or "?"
        text = "".join(b.get("text", "") for b in d.get("content", []) if b.get("type") == "text")
        if not text.strip() and d.get("stop_reason") == "max_tokens" and payload["max_tokens"] < 16000:
            log("answer cut by thinking, asking again with more room"); max_tokens = 16000; continue
        if not text.strip():
            log("empty answer:", d.get("stop_reason"), [b.get("type") for b in d.get("content", [])][:12])
        return text, usage, d.get("stop_reason") or "?"
    raise RuntimeError("Claude kept pausing (web search)")


def letter_text(out):
    """The letter from Claude's labelled plain text (TEMPLATE:, ADDRESS:, BODY:…). Robust to quotes and line breaks."""
    t = out.replace("\r", "").strip()
    t = re.sub(r"^```[a-z]*\n|\n```$", "", t)
    labels = ["TEMPLATE", "SHORT_ROLE", "DATE", "ADDRESS", "SALUTATION", "BODY", "CLOSING", "NOTES"]
    pos = sorted((m.start(), m.end(), m.group(1)) for m in re.finditer(r"(?m)^[ \t#>*_-]*(" + "|".join(labels) + r")[*_]*\s*:[*_]*[ \t]*", t))
    f = {}
    for i, (st, en, lab) in enumerate(pos):
        v = t[en:pos[i + 1][0] if i + 1 < len(pos) else len(t)]
        f[lab] = "\n".join(l for l in v.strip().splitlines() if l.strip(" *_`") or not l.strip()).strip().strip("`").strip()
    paras = [re.sub(r"\s*\n\s*", " ", x).strip() for x in re.split(r"\n\s*\n", f.get("BODY", "")) if x.strip()]
    if len(paras) < 3: raise ValueError("no letter in the answer: " + re.sub(r"\s+", " ", out[:160]))
    return {"template": f.get("TEMPLATE", ""), "short_role": f.get("SHORT_ROLE", ""), "date": f.get("DATE", ""),
            "address": [l.strip() for l in f.get("ADDRESS", "").splitlines() if l.strip()],
            "salutation": f.get("SALUTATION", "Madam, Sir,"), "paragraphs": paras,
            "closing": f.get("CLOSING", "Sincerely,").splitlines()[0] if f.get("CLOSING") else "Sincerely,", "notes": f.get("NOTES", "")}


def letter_json_loose(out):
    """Last resort for an answer in the old JSON format with unescaped quotes inside: cut the lists by hand."""
    def lst(key, nxt):
        m = re.search(r'"' + key + r'"\s*:\s*\[\s*"([\s\S]*?)"\s*\]\s*,\s*"(?:' + nxt + ')"', out)
        return [x.strip() for x in re.split(r'"\s*,\s*"', m.group(1))] if m else []
    def one(key):
        m = re.search(r'"' + key + r'"\s*:\s*"([\s\S]*?)"\s*(?:,\s*"[a-z_]+"\s*:|\})', out)
        return m.group(1).strip() if m else ""
    paras = lst("paragraphs", "closing|notes|date|salutation")
    if len(paras) < 3: raise ValueError("no letter in the answer: " + re.sub(r"\s+", " ", out[:160]))
    return {"template": one("template"), "short_role": one("short_role"), "date": one("date"),
            "address": lst("address", "date|salutation|paragraphs"), "salutation": one("salutation") or "Madam, Sir,",
            "paragraphs": paras, "closing": one("closing") or "Sincerely,", "notes": one("notes")}


def letter_json(out):
    """The JSON object in Claude's answer (it may add words or a code fence around it)."""
    cands = re.findall(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", out)
    a, b = out.find("{"), out.rfind("}")
    if a >= 0 and b > a: cands.append(out[a:b + 1])
    for c in cands:
        try:
            j = json.loads(c, strict=False)
            if not isinstance(j, dict): continue
            p = j.get("paragraphs") or j.get("body") or j.get("letter")
            if isinstance(p, str):   # one block of text instead of a list
                try: p = json.loads(p)
                except Exception: p = [x.strip() for x in re.split(r"\n\s*\n", p) if x.strip()]
            if isinstance(p, list) and p:
                j["paragraphs"] = [x if isinstance(x, str) else (x.get("text") if isinstance(x, dict) else str(x)) for x in p]
                return j
        except Exception:
            continue
    raise ValueError("no letter in the answer: " + re.sub(r"\s+", " ", out[:160]))


def cl_filename(offer, short_role, letters, oid):
    firm = re.sub(r"[^A-Za-z0-9]", "", unicodedata.normalize("NFD", re.sub(r"\(.*?\)", "", offer.get("company") or "Firm")).encode("ascii", "ignore").decode())[:30]
    role = "".join(w[:1].upper() + w[1:] for w in re.sub(r"[^A-Za-z0-9 ]", " ", unicodedata.normalize("NFD", short_role or "").encode("ascii", "ignore").decode()).split())[:40]
    name = f"CL_{firm}_{role}_ThomasGaloux.docx"
    if any(l.get("file") == name for k, l in letters.items() if k != oid):   # same firm and role elsewhere: add the city
        city = re.sub(r"[^A-Za-z]", "", (offer.get("location") or offer.get("market") or "").split(",")[0])[:20]
        name = f"CL_{firm}_{role}_{city}_ThomasGaloux.docx"
    return name


def process_cl_requests(state):
    """Cover letters asked from MyApp's offer cards (state/cl_requests.json) → written with your API key (Keychain, never leaves this Mac)
       into state/cover_letters.json. The MyOffers repo then makes the Word + PDF files, and fetch_cover_letters copies them to your folder."""
    reqs_doc, _ = gh_doc("state/cl_requests.json")
    reqs = (reqs_doc or {}).get("requests") or {}
    if not reqs: return "ok"
    key = secret("myapp-anthropic")
    if not key: return "no API key"
    offers = {o["offer_id"]: o for o in (gh("export/offers.json", raw=True) or {}).get("offers", [])}
    for m in (gh("state/offers_manual.json", raw=True) or {}).get("offers", []):     # added by you, before the bot's next run
        if m.get("offer_id") and m["offer_id"] not in offers:
            offers[m["offer_id"]] = {"offer_id": m["offer_id"], "company": m.get("company", ""), "title": m.get("title", ""), "location": m.get("location", ""),
                                     "apply_url": m.get("url", ""), "source_urls": [m["url"]] if m.get("url") else []}
    names = (gh("state/overrides.json", raw=True) or {}).get("_names") or {}
    prompts = {x["id"]: x["versions"][-1]["text"] for x in (gh("state/networking_prompts.json", raw=True) or {}).get("prompts", [])}
    cl, _ = gh_doc("state/cover_letters.json"); cl = cl or {}
    letters, status = cl.get("letters") or {}, cl.get("status") or {}
    tries = state.setdefault("cl_tries", {})
    done, wrote, changed = [], 0, False
    now = lambda: iso(datetime.now(timezone.utc))
    for oid, rq in list(reqs.items())[:3]:
        tk = oid + rq.get("at", "")
        offer = {**offers.get(oid, {}), **{k: v for k, v in (names.get(oid) or {}).items() if k in ("company", "title") and v}}
        if not offer: done.append(oid); continue
        text, src = (rq["text"], "pasted by you") if rq.get("text") else offer_text(offer)
        if not text:
            li = any("linkedin" in (u or "") or "lnkd.in" in (u or "") for u in [offer.get("apply_url")] + list(offer.get("source_urls") or []))
            msg = ("Open the offer on LinkedIn once (Open offer ↗) and your Safari script will read it, or paste it here." if li
                   else "MyApp couldn't read this offer's page. Paste the offer here.")
            if (status.get(oid) or {}).get("state") != "need_text":
                status[oid] = {"state": "need_text", "at": now(), "msg": msg}; changed = True
            continue   # kept: tried again each minute, the letter starts as soon as the text arrives
        if tries.get(tk, 0) >= 1:
            status[oid] = {"state": "error", "at": now(), "msg": "Writing failed: " + (state.get("cl_errors") or {}).get(oid, "see the Mac log"),
                           "raw": (state.get("cl_raw") or {}).get(oid)}; changed = True
            done.append(oid); continue
        tries[tk] = tries.get(tk, 0) + 1
        prev = letters.get(oid)
        rules = prompts.get("cover_letter", "")
        perm = "\n".join("- " + n for n in (cl.get("permanent_notes") or []))
        system = CL_SYSTEM + "\n\n## His rules and templates (prompt « Cover letter »)\n" + rules + \
                 "\n\n## His stock pitches (cite only 'in progress' or 'done')\n" + prompts.get("pitches", "(none yet)") + \
                 ("\n\n## Corrections he asked to apply to every letter\n" + perm if perm else "")
        user = {"offer": {k: offer.get(k) for k in ("company", "title", "location", "market", "apply_url")}, "offer_text_source": src,
                "offer_text": text[:20000], "today": datetime.now().strftime("%B %-d, %Y")}
        if prev and rq.get("note"):
            user["previous_letter"] = {k: prev.get(k) for k in ("template", "address", "salutation", "paragraphs", "closing")}
            user["change_requested_by_thomas"] = rq["note"]
        try:
            # 1) research (web search), once per offer: kept 14 days, reused by retries and redos (no new search cost)
            fkey = "firm:" + re.sub(r"[^a-z0-9]+", "", str(offer.get("company") or oid).lower())
            cache = state.setdefault("cl_facts", {}).get(fkey) or state["cl_facts"].get(oid) or {}
            facts, usage = cache.get("facts", ""), {}
            if not rq.get("note") and (not cache or cache.get("at", "") < iso(datetime.now(timezone.utc) - timedelta(days=30))):
                try:
                    q = {"firm": offer.get("company"), "role": offer.get("title"), "location": offer.get("location"), "offer_excerpt": text[:3000]}
                    facts, usage, _ = anthropic_msg(key, CL_RESEARCH, [{"role": "user", "content": json.dumps(q, ensure_ascii=False)}],
                                                    max_tokens=1500, tools=[{"type": "web_search_20250305", "name": "web_search", "max_uses": 3}])
                    state["cl_facts"][fkey] = {"facts": facts, "at": now()}
                except Exception as e:
                    log("cover letter research skipped:", repr(e)[:200])
            if facts.strip(): user["firm_facts_from_web_search"] = facts.strip()[:4000]
            # 2) writing: plain labelled text (no JSON, no tools)
            out, u2, stop = anthropic_msg(key, system, [{"role": "user", "content": json.dumps(user, ensure_ascii=False)}], max_tokens=6000)
            usage = {k: (usage or {}).get(k, 0) + u2.get(k, 0) for k in ("input_tokens", "output_tokens")}
            state.setdefault("cl_raw", {})[oid] = {"stop": stop, "out": out[:12000]}
            j = None
            for parse in (letter_text, letter_json, letter_json_loose):   # labelled text first; old JSON format as fallbacks
                try:
                    j = parse(out); break
                except ValueError:
                    continue
            if not j: raise ValueError("no letter in the answer: " + re.sub(r"\s+", " ", out[:160]))
            file = (prev or {}).get("file") or cl_filename(offer, j.get("short_role"), letters, oid)
            letters[oid] = {**{k: j.get(k) for k in ("template", "short_role", "address", "date", "salutation", "paragraphs", "closing", "notes")},
                            "file": file, "version": (prev or {}).get("version", 0) + 1, "at": now(), "by": "claude-api",
                            "company": offer.get("company"), "title": offer.get("title"), "text_source": src,
                            "cost_tokens": usage.get("input_tokens", 0) + usage.get("output_tokens", 0)}
            status[oid] = {"state": "done", "at": now()}
            if rq.get("note") and rq.get("permanent"):
                cl.setdefault("permanent_notes", []).append(rq["note"])
            done.append(oid); wrote += 1; changed = True
            notify("Cover letter ready", f"{offer.get('company')} – {file.replace('.docx', '.pdf')}")
        except urllib.error.HTTPError as e:
            body = e.read()[:300]; log("cover letter API error:", e.code, body)
            if e.code in (401, 403): return f"error: API key refused ({e.code})"
            if e.code == 400 and b"credit" in body.lower():
                status[oid] = {"state": "error", "at": now(), "msg": "Your API credit balance is empty (Console → Billing)."}; changed = True
                done.append(oid)
        except Exception as e:
            log("cover letter failed:", repr(e))
            state.setdefault("cl_errors", {})[oid] = repr(e)[:200]
            status[oid] = {"state": "error", "at": now(), "msg": "Writing failed: " + repr(e)[:200], "raw": (state.get("cl_raw") or {}).get(oid)}
            changed = True; done.append(oid)
    if DRY: return f"ok ({wrote} letters)"
    if changed:
        def mut(d):
            d = d or {}
            d["letters"] = {**(d.get("letters") or {}), **{k: v for k, v in letters.items()}}
            d["status"] = {**(d.get("status") or {}), **status}
            if cl.get("permanent_notes"): d["permanent_notes"] = list(dict.fromkeys((d.get("permanent_notes") or []) + cl["permanent_notes"]))
            d["updated"] = now(); return d
        gh_update("state/cover_letters.json", mut, f"Cover letters: {wrote} written by Claude (API)" if wrote else "Cover letters: status")
    if done:
        gh_update("state/cl_requests.json", lambda d: {"requests": {k: v for k, v in ((d or {}).get("requests") or {}).items()
                                                                    if not (k in done and v.get("at") == reqs[k].get("at"))}}, "Cover letter requests done")
    return f"ok ({wrote} written)" if wrote else "ok"


def fetch_cover_letters(state):
    """The PDF (and Word) of each letter → Documents/SKEMA S3/Stage/My Cover Letters (replaced when you redo a letter)."""
    if state.get("cl_next", "") > iso(datetime.now(timezone.utc)): return state.get("cl_status", "ok")
    state["cl_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=1))
    files = gh("state/cover_letters") or []
    got = state.setdefault("cl_files", {})
    os.makedirs(CL_DIR, exist_ok=True)
    n = 0
    for f in files if isinstance(files, list) else []:
        if not f["name"].endswith((".pdf", ".docx")) or got.get(f["name"]) == f["sha"]: continue
        open(os.path.join(CL_DIR, f["name"]), "wb").write(gh_bytes(f["path"]))
        got[f["name"]] = f["sha"]; n += 1
        if f["name"].endswith(".pdf"): notify("Cover letter in your folder", f["name"])
    state["cl_status"] = f"ok ({len([k for k in got if k.endswith('.pdf')])} letters)"
    return state["cl_status"]


# ------------------------------------------------------------------ Fit check: only offers that match your Internship target stay in MyOffers
FIT_MODEL = "claude-haiku-5-5"
FIT_SYSTEM = """You check job offers for Thomas Galoux against his internship target below. Part A decides; Part B is only for
ranking: ignore it. Read the offer's full text (the actual tasks decide, not the title). Today is {today}.
- keep: the offer fits Part A.
- doubt: it probably fits but something is unclear or borderline (Part A: "when in doubt, apply and flag the doubt").
- reject: it clearly fails Part A: contract or dates (A1), location or language (A2), an excluded role (A4), or tasks (A5).
The offers are numbered (### OFFER 1, ### OFFER 2…). For EACH offer answer EXACTLY these lines, nothing else:
OFFER n
VERDICT: keep | doubt | reject
REASON: one short line in English. For reject and doubt, the precise reason ("Starts January 2027", "Compliance role", "Fluent German
required", "10-week summer internship"). For keep, the role in a few words."""
FIT_PER_RUN = 20
FIT_BATCH = 10
# Free pre-filter: titles that are clearly not finance roles, places clearly outside your markets (no API call, reason shown)
FIT_SKIP_TITLE = re.compile(r"microbiolog|laborato|\bR&D\b|recherche et d[ée]veloppement|contr[ôo]l(eur|e) de gestion|\bFP&A\b|[ée]v[ée]nementiel|"
                            r"marketing|communication|ressources humaines|\bRH\b|\bHR\b|recrut|juriste|\blegal\b|d[ée]veloppeur|developer|"
                            r"software engineer|data engineer|qualit[ée]|HACCP|logisti|supply chain|\bachats?\b|procurement|commercial terrain|"
                            r"vendeu|t[ée]l[ée]conseil|accueil|BAC\s*\+\s*2", re.I)
FIT_SKIP_PLACE = re.compile(r"amsterdam|rotterdam|dublin|sydney|melbourne|singapore|hong kong|tokyo|new york|chicago|colorado|"
                            r"toronto|montr[ée]al|dubai|madrid|milan|frankfurt|munich|warsaw|lisbon|\bUSA?\b|united states|australia|canada", re.I)


def fit_parse_many(out, n):
    """Verdicts of a batch, by offer number. Missing numbers are simply not answered (tried again next minute)."""
    res = {}
    for blk in re.split(r"(?im)^\W*OFFER\s+(?=\d+)", out)[1:]:
        m = re.match(r"(\d+)", blk)
        if not m: continue
        try:
            res[int(m.group(1))] = fit_parse(blk)
        except ValueError:
            pass
    return {i: v for i, v in res.items() if 1 <= i <= n}


def fit_parse(out):
    v = re.search(r"VERDICT\W*\s*(keep|doubt|reject)", out, re.I)
    r = re.search(r"REASON\W*\s*(.+)", out, re.I)
    if not v: raise ValueError("no verdict: " + re.sub(r"\s+", " ", out[:120]))
    return v.group(1).lower(), (r.group(1).strip().strip("*").strip() if r else "")[:200]


def fit_check(state):
    """Each offer still 'To apply' is read in full and checked against your Internship target (Prompts → Internship target).
       Verdicts in state/offer_fit.json: keep / doubt (shown with a ⚠ line) / reject (hidden from MyOffers once you approved it).
       LinkedIn offers wait until you open them once (Safari reads them); others are read on their own page. 20 offers per minute."""
    key = secret("myapp-anthropic")
    if not key: return "no API key"
    exp = gh("export/offers.json", raw=True) or {}
    manual = {k: v.get("status") for k, v in (gh("state/overrides.json", raw=True) or {}).items() if isinstance(v, dict) and v.get("status")}
    offers = [o for o in exp.get("offers", []) if (manual.get(o["offer_id"]) or o.get("status")) == "apply"]
    fit, _ = gh_doc("state/offer_fit.json"); fit = fit or {"hide": False, "verdicts": {}}
    V = fit.setdefault("verdicts", {})
    files = {f["name"] for f in (gh("state/offer_texts") or []) if isinstance(f, dict)}
    if state.get("fit_ver") not in (40, 42): state["fit_try"] = {}
    state["fit_ver"] = 42
    tries = state.setdefault("fit_try", {})
    nowi = iso(datetime.now(timezone.utc)); day_ago = iso(datetime.now(timezone.utc) - timedelta(hours=24))

    def li_ids(o):
        return [m.group(1) or m.group(2) for u in [o.get("apply_url") or ""] + list(o.get("source_urls") or [])
                for m in [re.search(r"/jobs/view/(\d+)|currentJobId=(\d+)", u or "")] if m]

    def due(o):
        v = V.get(o["offer_id"])
        if not v: return True
        if v.get("verdict") != "pending": return False
        if any(f"li-{i}.json" in files for i in li_ids(o)) or f"{o['offer_id']}.json" in files: return True   # its text just arrived
        return v.get("kind") == "page" and tries.get(o["offer_id"], "") < day_ago                              # page refused or unreadable: once a day

    # new offers (found in the last 2 days) first, all of them; old ones: 20 page reads a day, best first (P1, top firms)
    fresh_cut = (datetime.now(timezone.utc) - timedelta(days=2)).strftime("%Y-%m-%d")
    is_new = lambda o: (o.get("first_seen") or "")[:10] >= fresh_cut
    todo = sorted([o for o in offers if due(o)], key=lambda o: (not is_new(o), o.get("level") or 9, o.get("tier") or 9, -len(o.get("first_seen") or "")))
    today_k = datetime.now().strftime("%Y-%m-%d")
    old_used = state.setdefault("fit_old", {}).get(today_k, 0)
    prompts = {x["id"]: x["versions"][-1]["text"] for x in (gh("state/networking_prompts.json", raw=True) or {}).get("prompts", [])}
    target = prompts.get("targeting", "")
    if not target: return "no Internship target prompt"
    system = FIT_SYSTEM.replace("{today}", datetime.now().strftime("%d %B %Y")) + "\n\n## His internship target\n" + target
    checked = changed = 0
    batch = []
    for o in todo[:FIT_PER_RUN]:
        oid = o["offer_id"]
        skip = FIT_SKIP_TITLE.search(o.get("title") or "") or (not o.get("market") or o.get("market") == "?") and FIT_SKIP_PLACE.search(o.get("location") or "")
        if skip:                                   # clearly not for you: decided for free, no API call
            V[oid] = {"verdict": "reject", "reason": ("Not a target role" if FIT_SKIP_TITLE.search(o.get("title") or "") else "Outside your markets")
                      + f" ({skip.group(0).strip()})", "at": nowi, "company": o.get("company"), "title": o.get("title"), "free": True}
            changed += 1; continue
        needs_fetch = not ({f"{oid}.json"} & files or any(f"li-{i}.json" in files for i in li_ids(o))) and \
            any(u and "linkedin.com" not in u for u in [o.get("apply_url")] + list(o.get("source_urls") or []))
        if needs_fetch and not is_new(o):
            if old_used >= 20: continue          # daily quota for old offers reached: tomorrow
            old_used += 1; state["fit_old"] = {today_k: old_used}
        tries[oid] = nowi
        text = ""
        if f"{oid}.json" in files:
            d, _ = gh_doc(f"state/offer_texts/{oid}.json"); text = (d or {}).get("t", "")
        for i in li_ids(o):
            if not text and f"li-{i}.json" in files:
                d, _ = gh_doc(f"state/offer_texts/li-{i}.json"); text = (d or {}).get("t", "")
        is_li = bool(li_ids(o)) or any("lnkd.in" in (u or "") for u in [o.get("apply_url")] + list(o.get("source_urls") or []))
        gone = False; why = ""
        if not text:
            for u in [o.get("apply_url") or ""] + list(o.get("source_urls") or []):
                if not u or "linkedin.com" in u: continue
                t = fetch_offer_page(u)
                if FETCH["err"] == "gone": gone = True
                why = why or FETCH["err"]
                if len(t) > 700:
                    text = t
                    gh_put(f"state/offer_texts/{oid}.json", {"u": u, "t": t[:30000], "src": "offer page", "at": nowi}, "Offer text: " + str(o.get("company"))[:80])
                    files.add(f"{oid}.json"); break
        if not text and gone:   # the offer was taken down (A1: expired offers are excluded)
            V[oid] = {"verdict": "reject", "reason": "Offer no longer online", "at": nowi, "company": o.get("company"), "title": o.get("title")}
            changed += 1; continue
        if not text:
            new = {"verdict": "pending", "kind": "linkedin" if is_li else "page", "at": nowi, "why": why,
                   "reason": "Open it once on LinkedIn to have it checked" if is_li else f"Its page couldn't be read ({why or 'unknown'})"}
            if (V.get(oid) or {}).get("verdict") != "pending" or (V.get(oid) or {}).get("why") != why: V[oid] = new; changed += 1
            continue
        batch.append((o, text))
    # 10 offers per call (the long Internship target is sent once per batch, and cached)
    for b0 in range(0, len(batch), FIT_BATCH):
        part = batch[b0:b0 + FIT_BATCH]
        user = "\n\n".join(f"### OFFER {i + 1}\n" + json.dumps({k: o.get(k) for k in ("company", "title", "location", "market", "posted_at")}, ensure_ascii=False)
                           + "\nTEXT:\n" + t[:5000] for i, (o, t) in enumerate(part))
        try:
            out, _u, _s = anthropic_msg(key, system, [{"role": "user", "content": user}], max_tokens=90 * len(part) + 100, model=FIT_MODEL)
            got = fit_parse_many(out, len(part))
        except urllib.error.HTTPError as e:
            body = e.read()[:200]; log("fit check API error:", e.code, body)
            if e.code in (401, 403): return f"error: API key refused ({e.code})"
            if e.code == 400 and b"credit" in body.lower(): return "error: API credit balance empty"
            continue
        except Exception as e:
            log("fit check failed:", repr(e)[:160]); continue
        for i, (o, _t) in enumerate(part):
            if i + 1 not in got: continue
            verdict, reason = got[i + 1]
            V[o["offer_id"]] = {"verdict": verdict, "reason": reason, "at": nowi, "company": o.get("company"), "title": o.get("title")}
            checked += 1; changed += 1
    if changed and not DRY:
        gh_update("state/offer_fit.json", lambda d: {**d, "hide": (d or {}).get("hide", False),
                                                     "verdicts": {**((d or {}).get("verdicts") or {}), **V}, "updated": nowi},
                  f"Fit check: {checked} offers read")
    left = len(todo) - min(len(todo), FIT_PER_RUN)
    n = {k: sum(1 for v in V.values() if v.get("verdict") == k) for k in ("keep", "doubt", "reject", "pending")}
    return f"ok ({n['keep']} fit, {n['doubt']} doubt, {n['reject']} not a fit, {n['pending']} waiting{f', {left} to read' if left else ''})"


# ------------------------------------------------------------------ Apple Calendar + Contacts (through AppleScript, synced to the iPhone by iCloud)
def osa(script):
    r = subprocess.run(["/usr/bin/osascript", "-e", script], capture_output=True, text=True, timeout=60)
    if r.returncode != 0: raise RuntimeError(r.stderr.strip()[:200])
    return r.stdout.strip()


def _as(s): return '"' + str(s or "").replace("\\", "\\\\").replace('"', '\\"') + '"'


def sync_calendar(state):
    """Every booked call with a time gets an event in Apple Calendar (30 min, alert 30 min before); moved calls are updated."""
    cal = state.setdefault("cal", {})                    # person -> {"at": call_at, "uid": event uid}
    calls = [c for c in load_calls(state) if c["kind"] == "call_booked" and "T" in str(c["at"])]
    latest = {}
    for c in calls: latest[c["person"]] = c                # last booking wins (load_calls keeps file order)
    done_people = {c["person"] for c in load_calls(state) if c["kind"] == "call_done"}
    n = 0
    for pid, c in latest.items():
        when, _ = _parse_when(c["at"])
        if not when or when < datetime.now(timezone.utc) - timedelta(hours=2): continue
        if cal.get(pid, {}).get("at") == c["at"]: continue
        old = cal.get(pid, {}).get("uid")
        loc = when.astimezone()
        title = f"Call {c['name']}" + (f" · {c['firm']}" if c.get("firm") else "")
        script = f"""
set d to current date
set day of d to 1
set year of d to {loc.year}
set month of d to {loc.month}
set day of d to {loc.day}
set time of d to {loc.hour * 3600 + loc.minute * 60}
tell application "Calendar"
  set targetCal to missing value
  repeat with c in calendars
    if writable of c is true then
      set targetCal to c
      exit repeat
    end if
  end repeat
  {"try" + chr(10) + "    delete (every event of every calendar whose uid is " + _as(old) + ")" + chr(10) + "  end try" if old else ""}
  set e to make new event at end of events of targetCal with properties {{summary:{_as(title)}, start date:d, end date:(d + 30 * minutes), description:"MyApp networking call. Record it from MyApp → Calls."}}
  make new display alarm at end of display alarms of e with properties {{trigger interval:-30}}
  return uid of e
end tell"""
        try:
            uid = osa(script)
            cal[pid] = {"at": c["at"], "uid": uid}; n += 1
        except Exception as e:
            log("calendar failed:", e); return f"error: {str(e)[:100]}"
    return f"ok ({n} added)" if n else "ok"


def sync_contacts(state, people, contacts):
    """Tracked people with a phone number in MyApp and not in Contacts yet are added (iCloud puts them on the iPhone)."""
    added = state.setdefault("contacts_added", [])
    have = {phone_key(ph) for ph in contacts}
    todo = [p for p in people if p.get("phone") and phone_key(p["phone"]) and phone_key(p["phone"]) not in have and p["id"] not in added]
    if todo:  # AppleScript can't talk to Contacts while it is closed: open it in the background first
        subprocess.run(["/usr/bin/open", "-gja", "Contacts"], capture_output=True); time.sleep(4)
    full = {p["id"]: p for p in people}
    n = 0
    for p in people:
        ph = p.get("phone")
        if not ph or not phone_key(ph) or phone_key(ph) in have or p["id"] in added: continue
        first, _, last = p["name"].partition(" ")
        extra = full.get(p["id"], {})
        script = f"""
tell application "Contacts"
  set np to make new person with properties {{first name:{_as(first)}, last name:{_as(last)}, organization:{_as(extra.get('firm'))}, job title:{_as(str(extra.get('title') or '')[:120])}, note:"Networking (MyApp)"}}
  make new phone at end of phones of np with properties {{label:"mobile", value:{_as(ph)}}}
  {"make new url at end of urls of np with properties {label:" + chr(34) + "LinkedIn" + chr(34) + ", value:" + _as(p.get('linkedin')) + "}" if p.get("linkedin") else ""}
  save
end tell"""
        try:
            osa(script); added.append(p["id"]); n += 1
        except Exception as e:
            log("contacts failed:", e); return f"error: {str(e)[:100]}"
    return f"ok ({n} added)" if n else "ok"


SEND_SCRIPT = """on run argv
  set t to item 1 of argv
  set p to item 2 of argv
  tell application "Messages"
    try
      set s to 1st account whose service type = iMessage
      send t to participant p of s
    on error
      set s to 1st account whose service type = SMS
      send t to participant p of s
    end try
  end tell
end run"""


KEEP_WIN = """
on run argv
  set wid to (item 1 of argv) as integer
  if application "Safari" is not running then return "safari closed"
  tell application "Safari"
    set w to missing value
    try
      if wid > 0 then set w to window id wid
    end try
    if w is not missing value then
      set u to ""
      try
        set u to (URL of current tab of w) as text
      end try
      if u contains "linkedin.com/messaging" then return "open " & wid
      if (index of w) is not 1 then
        set URL of current tab of w to "https://www.linkedin.com/messaging/"
        return "back " & wid
      end if
      return "away " & wid
    end if
    make new document with properties {URL:"https://www.linkedin.com/messaging/"}
    set w to front window
    set bounds of w to {(item 2 of argv) as integer, (item 3 of argv) as integer, (item 4 of argv) as integer, (item 5 of argv) as integer}
    return "new " & (id of w)
  end tell
end run
"""
SCREEN_JS = """ObjC.import('AppKit'); var s=$.NSScreen.screens.objectAtIndex(0).frame, m=$.NSScreen.mainScreen.visibleFrame;
[m.origin.x, s.size.height-(m.origin.y+m.size.height), m.origin.x+m.size.width, s.size.height-m.origin.y].map(Math.round).join(' ')"""
STRIP = 70      # points of the Messaging window left visible at the right edge of the screen
WIN_W = 1000    # its real width (the rest is off-screen)


TOUR_WIN = """
on run argv
  set wid to (item 1 of argv) as integer
  set u to item 2 of argv
  tell application "Safari"
    set w to missing value
    try
      if wid > 0 then set w to window id wid
    end try
    if w is missing value then
      make new document with properties {URL:u}
      return "new " & (id of front window)
    end if
    set URL of current tab of w to u
    return "same " & wid
  end tell
end run
"""


# ------------------------------------------------------------------ SKEMA (YEP + K2), step 1: read the pages only
SKEMA_WIN = """
on run argv
  set wid to (item 1 of argv) as integer
  set u to item 2 of argv
  tell application "Safari"
    set w to missing value
    try
      if wid > 0 then set w to window id wid
    end try
    if w is missing value then
      make new document with properties {URL:u}
      return "new " & (id of front window)
    end if
    set URL of current tab of w to u
    return "same " & wid
  end tell
end run
"""
SKEMA_JS = """
on run argv
  tell application "Safari" to return do JavaScript (item 2 of argv) in current tab of window id ((item 1 of argv) as integer)
end run
"""
SKEMA_CLOSE = """
on run argv
  tell application "Safari"
    try
      close window id ((item 1 of argv) as integer)
    end try
  end tell
end run
"""
PROBE_V = 2


def _sk_js(wid, js, timeout=30):
    r = subprocess.run(["/usr/bin/osascript", "-e", SKEMA_JS, str(wid), js], capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0: raise RuntimeError("Safari JS: " + r.stderr.strip()[:200])
    return r.stdout.strip()


BOT_CLOSE = """
on run argv
  tell application "Safari"
    repeat with a in argv
      try
        close window id (a as integer)
      end try
    end repeat
  end tell
end run
"""
LI_CLOSE = """
on run argv
  tell application "Safari"
    try
      set w to window id ((item 1 of argv) as integer)
      if (count of tabs of w) is 1 and ((URL of current tab of w) as text) contains "linkedin.com/messaging" then close w
    end try
  end tell
end run
"""


def close_bot_windows(state, also_li=False):
    """Close every Safari window MyApp opened (SKEMA, tour) and, once, the old LinkedIn Messaging window."""
    ids = [str(i) for i in dict.fromkeys(state.get("bot_wins") or []) if i]
    if ids:
        subprocess.run(["/usr/bin/osascript", "-e", BOT_CLOSE] + ids, capture_output=True, timeout=30)
        state["bot_wins"] = []
    if also_li and state.get("li_win"):
        subprocess.run(["/usr/bin/osascript", "-e", LI_CLOSE, str(state["li_win"])], capture_output=True, timeout=20)
        log("LinkedIn Messaging window closed (no window kept open any more)")
        state["li_win"] = 0


def _sk_open(state, url, settle=4):
    """Open url in the bot's Safari window and wait until that page (or a sign-in page) has really loaded.
       A new Safari window can first show Favorites: then the address is set again."""
    host = url.split("/")[2]
    wid, st = 0, ""
    for attempt in range(3):
        r = subprocess.run(["/usr/bin/osascript", "-e", SKEMA_WIN, str(state.get("skema_win") or 0), url], capture_output=True, text=True, timeout=30)
        out = (r.stdout or "").strip()
        if r.returncode != 0 or not out: raise RuntimeError("Safari: " + (r.stderr or "").strip()[:200])
        state["skema_win"] = wid = int(out.split()[-1])
        state.setdefault("bot_wins", []).append(wid)
        for _ in range(45):
            time.sleep(1)
            try:
                st = _sk_js(wid, "location.protocol+'//'+location.host+' '+document.readyState")
            except RuntimeError: continue
            if st.startswith("http") and st.endswith("complete") and (host in st or "login" in st or "microsoft" in st or "adfs" in st): 
                time.sleep(settle); return wid
    raise RuntimeError("Safari did not load " + url + " (" + st + ")")


def _sk_async(wid, body, timeout=120):
    """Run an async JS body in the page (fetch with the page's own session) and wait for its JSON result."""
    _sk_js(wid, "window.__mr=null;(async()=>{" + body + "})().then(r=>window.__mr=JSON.stringify(r)).catch(e=>window.__mr=JSON.stringify({error:String(e)}));void 0")
    t0 = time.time()
    while time.time() - t0 < timeout:
        time.sleep(2)
        v = _sk_js(wid, "window.__mr||''")
        if v and v != "missing value": return json.loads(v)
    return {"error": "timeout"}


PAGE_INFO = """JSON.stringify({url:location.href,title:document.title,
 login:!!document.querySelector('input[type=password]')||/login|microsoftonline|adfs|cas/i.test(location.host+location.pathname),
 forms:[...document.querySelectorAll('input,button')].slice(0,30).map(e=>({t:e.type||e.tagName,n:e.name||e.id||'',v:e.type=='submit'||e.tagName=='BUTTON'?(e.value||e.innerText||'').slice(0,40):''}))})"""

K2_PROBE = r"""
const sk = (window.M && M.cfg && M.cfg.sesskey) || '';
const call = async (m, a) => { const r = await fetch('/lib/ajax/service.php?sesskey=' + sk + '&info=' + m, {method:'POST', credentials:'include',
  headers:{'Content-Type':'application/json'}, body: JSON.stringify([{index:0, methodname:m, args:a}])}); return (await r.json())[0]; };
const out = {sesskey: !!sk};
const cr = await call('core_course_get_enrolled_courses_by_timeline_classification', {offset:0, limit:0, classification:'all', sort:'fullname'});
out.courses = cr.error ? {error: cr.exception && cr.exception.message} : (cr.data.courses || []).map(c => ({id:c.id, name:c.fullname, short:c.shortname,
  progress:c.progress, start:c.startdate, end:c.enddate, hidden:c.hidden}));
const now = Math.floor(Date.now()/1000);
const ev = await call('core_calendar_get_action_events_by_timesort', {timesortfrom: now - 7*86400, timesortto: now + 120*86400, limitnum: 50});
out.deadlines = ev.error ? {error: ev.exception && ev.exception.message} : (ev.data.events || []).map(e => ({name:e.name, course:e.course && e.course.fullname,
  type:e.modulename, at:e.timesort, url:e.url, action:e.action && e.action.name}));
out.course_pages = [];
const list = Array.isArray(out.courses) ? out.courses.filter(c => !/CFA \(Common\)|Career Toolkit/i.test(c.name)) : [];
for (const c of list) {
  try {
    const html = await (await fetch('/course/view.php?id=' + c.id, {credentials:'include'})).text();
    const d = new DOMParser().parseFromString(html, 'text/html');
    const secs = [...d.querySelectorAll('li.section, [data-for=section]')].map(s => ({
      title: ((s.querySelector('.sectionname, h3') || {}).innerText || '').trim().slice(0, 120),
      items: [...s.querySelectorAll('li.activity, [data-for=cmitem]')].map(a => { const l = a.querySelector('a[href*="/mod/"]');
        return {type: ((a.className.match(/modtype_(\w+)/) || [])[1]) || '', name: ((a.querySelector('.instancename, .activityname') || a).innerText || '').trim().split('\n')[0].slice(0, 120),
                href: l ? l.getAttribute('href') : ''}; })}));
    out.course_pages.push({id:c.id, name:c.name, sections: secs, html_len: html.length, lazy: /data-sectionreturn|loadsection|courseindex/.test(html)});
  } catch (e) { out.course_pages.push({id:c.id, error:String(e)}); }
}
return out;
"""

YEP_PROBE = r"""
const out = {url: location.href};
const feed = performance.getEntriesByType('resource').map(r => r.name).find(n => /YepCalendar_Feed/.test(n));
out.feed_url = feed || '';
if (feed) {
  const u = new URL(feed); const from = new Date(Date.now() - 30*86400000).toISOString().slice(0,10);
  u.searchParams.set('from', from); u.searchParams.set('to', '2028-01-01');
  const x = await (await fetch(u.toString(), {credentials:'include'})).text();
  out.feed_len = x.length; out.feed_head = x.slice(0, 3000);
  const d = new DOMParser().parseFromString(x, 'text/xml');
  const evs = [...d.querySelectorAll('event')];
  out.n_events = evs.length;
  out.events = evs.slice(0, 40).map(e => { const o = {}; for (const a of e.attributes) o['@' + a.name] = a.value;
    for (const c of e.children) o[c.tagName] = (c.textContent || '').trim().slice(0, 200); return o; });
}
const row = [...document.querySelectorAll('.dhx_agenda_line, tr')].find(r => /COMMUNICATION|DERIVATIVES|COMPUT/i.test(r.innerText));
out.row_html = row ? row.outerHTML.slice(0, 1500) : '';
out.rows = [...document.querySelectorAll('.dhx_agenda_line')].slice(0, 15).map(r => r.innerText.replace(/\s+/g, ' ').trim());
return out;
"""


def skema_probe(state):
    """Step 1 of the SKEMA bot (asked by Thomas on 15/12): with his own Safari session, read YEP (timetable) and K2 (all courses,
       sections, files, deadlines) and save what the pages look like, without downloading anything. Runs once per probe version."""
    if state.get("skema_probe") == PROBE_V: return "ok (probe done)"
    if state.get("skema_probe_try_v") == PROBE_V and state.get("skema_probe_try", 0) > time.time() - 1800: return "ok (waiting)"
    state["skema_probe_try"], state["skema_probe_try_v"] = time.time(), PROBE_V
    out = {"at": iso(datetime.now(timezone.utc)), "version": VERSION}
    try:
        wid = _sk_open(state, "https://k2.skema.edu/my/")
        out["k2_page"] = json.loads(_sk_js(wid, PAGE_INFO))
        if not out["k2_page"].get("login"): out["k2"] = _sk_async(wid, K2_PROBE, timeout=240)
        wid = _sk_open(state, "https://students.skema.edu/calendar/", settle=8)
        out["yep_page"] = json.loads(_sk_js(wid, PAGE_INFO))
        if not out["yep_page"].get("login"): out["yep"] = _sk_async(wid, YEP_PROBE, timeout=60)
    except Exception as e:
        out["error"] = repr(e)[:300]
    finally:
        if state.get("skema_win"):
            subprocess.run(["/usr/bin/osascript", "-e", SKEMA_CLOSE, str(state["skema_win"])], capture_output=True, timeout=20)
            state["skema_win"] = 0
    try:
        doc, sha = gh_doc("state/skema/probe.json")
        gh_put("state/skema/probe.json", out, "SKEMA probe", sha)
    except Exception as e:
        log("skema probe upload failed:", repr(e)); return "error: upload"
    if "error" not in out: state["skema_probe"] = PROBE_V
    n = len((out.get("k2") or {}).get("courses") or []) if isinstance((out.get("k2") or {}).get("courses"), list) else 0
    return "error: " + out["error"][:120] if "error" in out else f"ok ({n} K2 courses read)"


# ------------------------------------------------------------------ SKEMA bot (asked by Thomas on 15/12)
# YEP (students.skema.edu) = the timetable, source of truth: every 30 min (7h-23h) the future classes are replaced by what YEP
# shows now (changed time/room updated, removed class removed), with a notification for each change.
# K2 (k2.skema.edu, Moodle) = resources and deadlines: every 6 h, every file of his courses is downloaded once into
# SKEMA S3/<course>/K2/<section>/ (never overwritten, never deleted), links listed, deadlines added to MyToDo.
# Both use his own Safari session; if it expired, the bot signs in with the Keychain item myapp-skema (Microsoft
# Authenticator approvals stay his: the bot sends a notification and waits).
SKEMA_ROOT = os.path.expanduser("~/Documents/SKEMA S3")
# every course folder has the same layout (Thomas, 15/12): what K2 gives goes into 2 Slides & resources/K2/<session>
COURSE_SUBS = ("1 Notes", "2 Slides & resources", "3 Transcripts", "4 Recordings", "5 Exercises & Exams", "6 Flashcards")
K2_SUB = os.path.join("2 Slides & resources", "K2")


def course_layout(state, courses):
    """Each course in MyApp = a folder on the Mac with the 6 sub-folders and a link to its flashcards. Also moves what the
       first K2 run put in <course>/K2 into 2 Slides & resources/K2 (the layout came after it)."""
    state["course_folders"] = {c["id"]: c["folder"] for c in courses if c.get("folder")}
    man_p = os.path.join(DIR, "k2_manifest.json")
    try: man = json.load(open(man_p))
    except Exception: man = {}
    moved = False
    for c in courses:
        if not c.get("folder"): continue
        base = os.path.join(SKEMA_ROOT, c["folder"])
        for d in COURSE_SUBS: os.makedirs(os.path.join(base, d), exist_ok=True)
        wl = os.path.join(base, "6 Flashcards", "Open the flashcards in MyApp.webloc")
        if not os.path.exists(wl):
            open(wl, "w").write('<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>URL</key><string>'
                                f'https://thomasglx.github.io/my-app/#courses/{c["id"]}</string></dict></plist>\n')
        old = os.path.join(base, "K2")
        if os.path.isdir(old):
            new = os.path.join(base, K2_SUB)
            for root, dirs, files in os.walk(old):
                for f in files:
                    src = os.path.join(root, f); dst = os.path.join(new, os.path.relpath(src, old))
                    if os.path.exists(dst): continue
                    os.makedirs(os.path.dirname(dst), exist_ok=True); os.replace(src, dst); moved = True
                    for v in man.values():
                        if v.get("path") == src: v["path"] = dst
            for root, dirs, files in sorted(os.walk(old), key=lambda x: -len(x[0])):   # now-empty folders
                try:
                    if not [x for x in os.listdir(root) if not x.startswith(".")]:
                        for x in os.listdir(root): os.remove(os.path.join(root, x))
                        os.rmdir(root)
                except OSError: pass
        k2d = os.path.join(base, K2_SUB)             # Investment Banking track sections: not his, set aside
        if os.path.isdir(k2d):
            for sec in os.listdir(k2d):
                if K2_SKIP_SECTION.search(sec) and os.path.isdir(os.path.join(k2d, sec)):
                    dst = os.path.join(SKEMA_ROOT, "_A supprimer (doublons)", c["folder"], "K2 IB (Investment Banking)")
                    os.makedirs(dst, exist_ok=True)
                    for f in os.listdir(os.path.join(k2d, sec)):
                        if not os.path.exists(os.path.join(dst, f)): os.replace(os.path.join(k2d, sec, f), os.path.join(dst, f))
                    try:
                        for f in os.listdir(os.path.join(k2d, sec)):
                            if f.startswith("."): os.remove(os.path.join(k2d, sec, f))
                        os.rmdir(os.path.join(k2d, sec))
                    except OSError: pass
    if moved: json.dump(man, open(man_p, "w"))
YEP_EVERY, K2_EVERY = 30 * 60, 6 * 3600
# Thomas is in the Asset Management track: sections of the Investment Banking track are not taken (15/12)
K2_SKIP_SECTION = re.compile(r"^\s*IB\b|investment banking", re.I)
K2_SKIP = re.compile(r"for CFA|CFA - Common|Career Toolkit|Coaching|CHINA|AI IN BUSINESS|AI in Business|BUSINESS NEGOTIATION|CORPORATE FINANCE|"
                     r"GLOBAL ECONOMIC|MANAGING HUMAN|MARKETING STUDIES|ETHICS FOR CFA", re.I)


def _sk_hide(wid):
    subprocess.run(["/usr/bin/osascript", "-e", f'tell application "Safari" to try\nset miniaturized of window id {int(wid)} to true\nend try'],
                   capture_output=True, timeout=10)


def _sk_close(state):
    if state.get("skema_win"):
        subprocess.run(["/usr/bin/osascript", "-e", SKEMA_CLOSE, str(state["skema_win"])], capture_output=True, timeout=20)
        state["skema_win"] = 0
    close_bot_windows(state)


SIGNIN_JS = r"""(function(){
 const v = e => e && e.offsetParent !== null;
 const q = s => [...document.querySelectorAll(s)].find(v);
 const h = location.host;
 if (/microsoftonline|login\.live|adfs|sts\./i.test(h)) {
   if (q('#idRichContext_DisplaySign, .displaySign, #idDiv_SAOTCAS_Title, [data-bind*=displaySign]') || /Approve sign in|Approuver la demande|Enter the number/i.test(document.body.innerText)) return 'mfa:' + ((q('#idRichContext_DisplaySign, .displaySign') || {}).innerText || '');
   if (q('#KmsiCheckboxField, #idSIButton9') && /Stay signed in|Rester connect/i.test(document.body.innerText)) { const c = q('#KmsiCheckboxField'); if (c && !c.checked) c.click(); q('#idSIButton9').click(); return 'kmsi'; }
   const u = q('input[name=loginfmt], input[type=email]'); if (u) return 'user';
   const p = q('input[name=passwd], input[type=password]'); if (p) return 'pass';
   const t = q('[data-test-id], .table[role=button], #tilesHolder .table'); if (t) { t.click(); return 'tile'; }
   return 'ms:' + document.title;
 }
 if (q('input[type=password]')) return 'pass';
 const sso = [...document.querySelectorAll('a, button')].find(a => v(a) && /microsoft|office 365|skema account|sso|log ?in|connexion|sign in/i.test(a.innerText + ' ' + (a.href || '')));
 if (/login|wp-login|auth/i.test(location.pathname + location.search) && sso) { sso.click(); return 'sso'; }
 return 'in';
})()"""


def _sk_fill(wid, sel, value, submit):
    js = ("(function(){const e=[...document.querySelectorAll(" + json.dumps(sel) + ")].find(x=>x.offsetParent!==null);if(!e)return 'no';"
          "const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(e," + json.dumps(value) + ");"
          "e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));"
          "setTimeout(()=>{const b=document.querySelector(" + json.dumps(submit) + ");if(b)b.click();else if(e.form)e.form.submit();},400);return 'ok'})()")
    return _sk_js(wid, js)


def _sk_signin(state, wid, target_host):
    """Bring the bot's window to the signed-in page: Microsoft e-mail, password (Keychain), 'Stay signed in' yes.
       An Authenticator approval: notification to Thomas, then up to 3 min of waiting. Returns 'in', 'mfa' or an error."""
    user = subprocess.run(["security", "find-generic-password", "-s", "myapp-skema"], capture_output=True, text=True).stdout
    acct = (re.search(r'"acct"<blob>="([^"]*)"', user) or [None, ""])[1]
    told = False
    for _ in range(60):
        try:
            href = _sk_js(wid, "location.href")
            st = _sk_js(wid, SIGNIN_JS)
        except RuntimeError:
            time.sleep(3); continue
        if st == "in" and not re.search(r"microsoftonline|login\.live|adfs", href): return "in"
        if st == "user":
            if not acct: return "error: no SKEMA e-mail in the Keychain"
            _sk_fill(wid, "input[name=loginfmt], input[type=email]", acct, "#idSIButton9, input[type=submit]")
        elif st == "pass":
            pw = secret("myapp-skema")
            if not pw: return "error: no SKEMA password in the Keychain"
            _sk_fill(wid, "input[name=passwd], input[type=password]", pw, "#idSIButton9, input[type=submit], button[type=submit]")
            pw = None
        elif st.startswith("mfa"):
            if not told:
                num = st[4:].strip()
                notify("SKEMA : valide la connexion", ("Tape " + num + " dans Authenticator" if num else "Approuve la demande sur Microsoft Authenticator") + " (MyApp)")
                subprocess.run(["/usr/bin/osascript", "-e", f'tell application "Safari" to try\nset miniaturized of window id {int(wid)} to false\nend try'], capture_output=True, timeout=10)
                told = True; state["skema_mfa_at"] = iso(datetime.now(timezone.utc))
        time.sleep(4 if not told else 5)
    return "mfa" if told else "error: could not sign in (" + st[:60] + ")"


def _sk_page(state, url):
    """Open url in the bot window (minimised), sign in if needed. Returns the window id, or raises."""
    host = url.split("/")[2]
    wid = _sk_open(state, url, settle=3)
    _sk_hide(wid)
    if host not in _sk_js(wid, "location.host") or _sk_js(wid, SIGNIN_JS) != "in":
        r = _sk_signin(state, wid, host)
        if r != "in": raise RuntimeError("sign-in: " + r)
        if _sk_js(wid, "location.href").rstrip("/") != url.rstrip("/"):
            wid = _sk_open(state, url, settle=3)
    return wid


# ---------- YEP → timetable
def _yep_events(xml_text):
    import xml.etree.ElementTree as ET
    out = []
    for e in ET.fromstring(xml_text).iter("event"):
        g = lambda t: (e.findtext(t) or "").strip()
        text = re.sub(r"<[^>]+>.*", "", g("text"), flags=re.S).strip()
        title = text.split(" / ")[0].strip()
        if not title or title.lower().startswith("event "): continue
        s, en = g("start_date"), g("end_date")
        if len(s) < 16: continue
        prof = g("prof").strip(" ,.")
        exam = bool(re.search(r"-CF\d", e.get("id", ""))) or prof.upper().startswith("EXM") or bool(re.search(r"exam|final|midterm|partiel", title, re.I))
        out.append({"id": e.get("id"), "date": s[:10], "start": s[11:16], "end": en[11:16], "yep_title": title,
                    "room": g("location"), "prof": "" if prof.upper().startswith("EXM") else prof, "code": g("code"), "exam": exam})
    return out


def _course_for(title, courses, key="yep"):
    t = _norm(title)
    for c in courses:
        for a in c.get(key) or []:
            if _norm(a) in t: return c
    return None


def yep_sync(state):
    now = datetime.now()
    if not (7 <= now.hour < 23) and state.get("yep_at"): return state.get("yep_status", "ok")
    if time.time() - state.get("yep_at", 0) < YEP_EVERY: return state.get("yep_status", "ok")
    state["yep_at"] = time.time()
    try:
        wid = _sk_page(state, "https://students.skema.edu/calendar/")
        feed = _sk_js(wid, "(performance.getEntriesByType('resource').map(r=>r.name).find(n=>/YepCalendar_Feed/.test(n))||'')")
        if not feed:
            emp = state.get("yep_emp") or "0312847"
            feed = f"https://students.skema.edu/wp-content/plugins/yepcalendar/classes/feeds/YepCalendar_Feed.xml.oracle.php?empid={emp}&timeshift=-60&from=x&to=y"
        frm = (now - timedelta(days=21)).strftime("%Y-%m-%d"); to = (now + timedelta(days=400)).strftime("%Y-%m-%d")
        feed = re.sub(r"from=[^&]*", "from=" + frm, re.sub(r"to=[^&]*", "to=" + to, feed))
        res = _sk_async(wid, "const r = await fetch(" + json.dumps(feed) + ", {credentials:'include'}); return {s: r.status, t: await r.text()};", timeout=90)
    finally:
        _sk_close(state)
    if res.get("error") or res.get("s") != 200 or "<data" not in (res.get("t") or ""):
        state["yep_status"] = "error: feed " + str(res.get("error") or res.get("s"))[:80]; return state["yep_status"]
    evs = _yep_events(res["t"])
    if not evs and state.get("yep_n", 0) > 5:      # an empty answer never wipes the timetable
        state["yep_status"] = "error: empty feed (kept the old timetable)"; return state["yep_status"]
    cfg, _ = gh_doc("state/courses.json")
    courses = (cfg or {}).get("courses") or []
    for e in evs:
        c = _course_for(e["yep_title"], courses)
        e["course"] = c["id"] if c else ""
        nice = re.sub(r"\bTR$", "TRAINING", e["yep_title"]).title().replace(" & ", " & ")   # YEP cuts long names ("… NEGOTIATION TR")
        e["title"] = (c["name"] if c else nice) + (" · exam" if e["exam"] else "")
    ov, _ = gh_doc("state/timetable_overrides.json")     # what YEP doesn't say (e.g. the Derivatives exam, told by Thomas)
    for o in (ov or {}).get("overrides") or []:
        for e in evs:
            if e["date"] == o.get("date") and (not o.get("start") or e["start"] == o["start"]) and (not o.get("course") or e["course"] == o["course"]):
                if "exam" in o: e["exam"] = bool(o["exam"])
                if o.get("note"): e["note"] = o["note"]
                if o.get("cancelled"): e["cancelled"] = True
                if o.get("new_date"): e["date"] = o["new_date"]
                if o.get("new_start"): e["start"] = o["new_start"]
                if o.get("new_end"): e["end"] = o["new_end"]
                if o.get("room"): e["room"] = o["room"]
                e["title"] = re.sub(r" · exam$", "", e["title"]) + (" · exam" if e["exam"] else "")
    evs = [e for e in evs if not e.get("cancelled")]
    today = now.strftime("%Y-%m-%d")
    old, sha = gh_doc("state/timetable.json")
    old = old or {}
    oldf = {(x.get("id") or f"{x['date']}-{x['start']}-{x.get('title')}"): x for x in old.get("classes", []) if x.get("date", "") >= today}
    newf = {x["id"]: x for x in evs if x["date"] >= today}
    changes = []
    if old.get("source") == "yep":                    # the first YEP run replaces the screenshot timetable without alerts
        for k, x in newf.items():
            o = oldf.get(k)
            if not o: changes.append(f"＋ {x['title']} {x['date'][8:]}/{x['date'][5:7]} {x['start']}–{x['end']}")
            elif (o["date"], o["start"], o["end"], o.get("room", "")) != (x["date"], x["start"], x["end"], x["room"]):
                changes.append(f"{x['title']} {x['date'][8:]}/{x['date'][5:7]} : {o['start']}–{o['end']} → {x['start']}–{x['end']}"
                               + (f" ({o['date'][8:]}/{o['date'][5:7]} avant)" if o["date"] != x["date"] else "")
                               + (f" · salle {x['room']}" if o.get("room", "") != x["room"] else ""))
        for k, o in oldf.items():
            if k not in newf: changes.append(f"✕ {o.get('title')} {o['date'][8:]}/{o['date'][5:7]} {o['start']} annulé")
    cut = (now - timedelta(days=21)).strftime("%Y-%m-%d")
    past = [x for x in old.get("classes", []) if x.get("date", "") < (today if old.get("source") == "yep" else cut)]
    past_ids = {x.get("id") for x in past}
    classes = sorted(past + [x for x in evs if x["date"] < today and x["id"] not in past_ids] + list(newf.values()),
                     key=lambda x: (x["date"], x["start"]))
    doc = {"source": "yep", "updated": iso(datetime.now(timezone.utc)), "classes": classes}
    if json.dumps(old.get("classes"), sort_keys=True) != json.dumps(classes, sort_keys=True):
        gh_put("state/timetable.json", doc, "Timetable from YEP" + (f": {len(changes)} change(s)" if changes else ""), sha)
        _calendar_classes(classes, today)
    if changes:
        log("YEP changes:", changes)
        notify("Emploi du temps modifié", " · ".join(changes)[:220])
        gh_update("state/skema/changes.json", lambda d: {"changes": ([{"at": iso(datetime.now(timezone.utc)), "text": t} for t in changes]
                                                                    + ((d or {}).get("changes") or []))[:100]}, "YEP changes")
    state["yep_n"] = len(evs)
    state["yep_status"] = f"ok ({len(newf)} classes to come" + (f", {len(changes)} changes" if changes else "") + ")"
    return state["yep_status"]


def _calendar_classes(classes, today):
    """Apple Calendar follows at once: the class/exam events of calendar_out are replaced by the new timetable (same ids as MyApp)."""
    def mut(d):
        d = d or {}
        keep = [e for e in d.get("events", []) if not (e.get("kind") in ("class", "exam") and e.get("date", "") >= today)]
        end = (datetime.now() + timedelta(days=14)).strftime("%Y-%m-%d")
        add = [{"id": f"cls-{x['date']}-{x['start']}", "date": x["date"], "start": x["start"], "end": x["end"], "title": x["title"],
                "kind": "exam" if x.get("exam") else "class", "detail": x.get("room", "")} for x in classes if today <= x["date"] <= end]
        return dict(d, events=keep + add, generated_at=iso(datetime.now(timezone.utc)), by=d.get("by", "mac") )
    gh_update("state/calendar_out.json", mut, "Calendar: classes from YEP")


# ---------- K2 → files in SKEMA S3, links, deadlines
K2_LIST = r"""
const sk = M.cfg.sesskey;
const call = async (m, a) => { const r = await fetch('/lib/ajax/service.php?sesskey=' + sk + '&info=' + m, {method:'POST', credentials:'include',
  headers:{'Content-Type':'application/json'}, body: JSON.stringify([{index:0, methodname:m, args:a}])}); return (await r.json())[0]; };
const cr = await call('core_course_get_enrolled_courses_by_timeline_classification', {offset:0, limit:0, classification:'all', sort:'fullname'});
const courses = (cr.data && cr.data.courses || []).map(c => ({id:c.id, name:c.fullname}));
const now = Math.floor(Date.now()/1000);
const ev = await call('core_calendar_get_action_events_by_timesort', {timesortfrom: now - 3*86400, timesortto: now + 180*86400, limitnum: 50});
const deadlines = (ev.data && ev.data.events || []).map(e => ({id:e.id, name:e.name, course:e.course && e.course.fullname, course_id:e.course && e.course.id, at:e.timesort, url:e.url}));
return {courses, deadlines};
"""

K2_COURSE = r"""
const sk = M.cfg.sesskey, cid = __CID__;
const r = await fetch('/lib/ajax/service.php?sesskey=' + sk + '&info=core_courseformat_get_state', {method:'POST', credentials:'include',
  headers:{'Content-Type':'application/json'}, body: JSON.stringify([{index:0, methodname:'core_courseformat_get_state', args:{courseid: cid}}])});
const j = (await r.json())[0];
if (j.error) return {error: (j.exception||{}).message || 'state'};
const s = JSON.parse(j.data);
const secs = {}; (s.section || []).forEach(x => secs[x.id] = {title: x.title || x.name || ('Section ' + x.number), number: x.number});
const cms = (s.cm || []).filter(c => c.uservisible !== false).map(c => ({id: c.id, name: c.name, mod: c.module, url: c.url || '', sec: (secs[c.sectionid] || {}).title || '', secn: (secs[c.sectionid] || {}).number}));
// folders: list their files; url activities: their target
for (const c of cms) {
  try {
    if (c.mod === 'folder') {
      const d = new DOMParser().parseFromString(await (await fetch('/mod/folder/view.php?id=' + c.id, {credentials:'include'})).text(), 'text/html');
      c.files = [...d.querySelectorAll('a[href*="pluginfile.php"]')].map(a => ({name: a.innerText.trim(), href: a.href})).filter(f => f.name);
    } else if (c.mod === 'url') {
      const x = await fetch('/mod/url/view.php?id=' + c.id + '&redirect=1', {credentials:'include', redirect:'manual'});
      c.target = x.headers.get('location') || '';
      if (!c.target) { const d = new DOMParser().parseFromString(await (await fetch('/mod/url/view.php?id=' + c.id, {credentials:'include'})).text(), 'text/html');
        const a = d.querySelector('.urlworkaround a, .box a[href^="http"]'); c.target = a ? a.href : ''; }
    }
  } catch (e) { c.err = String(e); }
}
return {cms};
"""

K2_FILE = r"""
const r = await fetch(__URL__, {credentials:'include'});
if (!r.ok) return {error: 'HTTP ' + r.status};
const ct = r.headers.get('content-type') || '';
if (/text\/html/.test(ct)) {   // a resource page that shows the file instead of redirecting
  const d = new DOMParser().parseFromString(await r.text(), 'text/html');
  const a = d.querySelector('a[href*="pluginfile.php"], object[data*="pluginfile.php"], iframe[src*="pluginfile.php"]');
  return {page: a ? (a.href || a.data || a.src) : ''};
}
const b = await r.blob();
if (b.size > 80*1024*1024) return {error: 'too big', size: b.size};
const name = decodeURIComponent((r.url.split('?')[0].split('/').pop()) || 'file');
const buf = new Uint8Array(await b.arrayBuffer()); let s = '';
for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
window.__k2b64 = btoa(s);
return {name, size: b.size, url: r.url, len: window.__k2b64.length};
"""


def _safe(name):
    name = re.sub(r'[/:\\\x00-\x1f]', "-", str(name or "")).strip(" .")
    return name[:120] or "untitled"


def _k2_download(wid, url):
    res = _sk_async(wid, K2_FILE.replace("__URL__", json.dumps(url)), timeout=300)
    if res.get("page"):
        res = _sk_async(wid, K2_FILE.replace("__URL__", json.dumps(res["page"])), timeout=300)
    if res.get("error") or not res.get("len"): return None, res
    parts, n, step = [], res["len"], 900000
    for i in range(0, n, step):
        parts.append(_sk_js(wid, f"window.__k2b64.substr({i},{step})", timeout=60))
    _sk_js(wid, "window.__k2b64=null")
    data = base64.b64decode("".join(parts))
    if len(data) != res["size"]: return None, {"error": "incomplete"}
    return data, res


def _file_index(folder):
    """size -> paths of every file already in the course folder (yours and the bot's), to never keep the same file twice."""
    idx = {}
    for root, dirs, files in os.walk(os.path.join(SKEMA_ROOT, folder)):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d != "_Old versions" and not d.startswith("_A supprimer")]
        for f in files:
            if f.startswith("."): continue
            p = os.path.join(root, f)
            try: idx.setdefault(os.path.getsize(p), []).append(p)
            except OSError: pass
    return idx


def _same_file(idx, data):
    for p in idx.get(len(data), []):
        try:
            if open(p, "rb").read() == data: return p
        except OSError: pass
    return None


def _k2_save(folder, sec, name, data, idx):
    """One copy of each file: if the same content is already anywhere in the course folder (a slide you saved yourself,
       a file from another K2 section), nothing is added. Two different K2 files with the same name both stay (name (2))."""
    same = _same_file(idx, data)
    if same: return same, False
    d = os.path.join(SKEMA_ROOT, folder, K2_SUB, _safe(sec) if sec else "")
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, _safe(name)); base, ext = os.path.splitext(p); i = 2
    while os.path.exists(p): p = f"{base} ({i}){ext}"; i += 1
    with open(p, "wb") as f: f.write(data)
    idx.setdefault(len(data), []).append(p)
    return p, True


def _k2_dedupe(state, courses):
    """Once (v77): the first run (v76) could copy into K2/ a file you already had elsewhere in the course folder, or the same
       file twice. Those K2 copies made by the bot are removed; your own files are never touched."""
    if state.get("k2_dedupe_v1"): return
    man_p = os.path.join(DIR, "k2_manifest.json")
    try: man = json.load(open(man_p))
    except Exception: return
    removed = 0
    for c in courses:
        if not c.get("folder"): continue
        k2 = os.path.join(SKEMA_ROOT, c["folder"], K2_SUB) + os.sep
        mine = {v["path"] for v in man.values() if v.get("path", "").startswith(k2)}
        idx = _file_index(c["folder"])
        for p in sorted(mine):
            if not os.path.exists(p): continue
            data = open(p, "rb").read()
            twin = [q for q in idx.get(len(data), []) if q != p and os.path.exists(q) and (not q.startswith(k2) or q < p) and open(q, "rb").read() == data]
            if twin:
                os.remove(p); removed += 1
                idx[len(data)] = [q for q in idx[len(data)] if q != p]
                for v in man.values():
                    if v.get("path") == p: v["path"] = twin[0]
    json.dump(man, open(man_p, "w"))
    state["k2_dedupe_v1"] = True
    if removed: log(f"K2: {removed} duplicate copies removed")


def k2_sync(state):
    if time.time() - state.get("k2_at", 0) < K2_EVERY and not state.get("k2_now"): return state.get("k2_status", "ok")
    if not os.path.isdir(SKEMA_ROOT): return "error: no SKEMA S3 folder in Documents"
    state["k2_at"] = time.time(); state.pop("k2_now", None)
    cfg, _ = gh_doc("state/courses.json")
    courses = (cfg or {}).get("courses") or []
    course_layout(state, courses)                       # a course in MyApp = a folder on the Mac, same layout everywhere
    man_p = os.path.join(DIR, "k2_manifest.json")
    try: man = json.load(open(man_p))
    except Exception: man = {}
    new_files, links, errors = [], {}, []
    t0 = time.time()
    try:
        wid = _sk_page(state, "https://k2.skema.edu/my/")
        lst = _sk_async(wid, K2_LIST, timeout=90)
        if lst.get("error"): raise RuntimeError("K2 list: " + lst["error"])
        _k2_dedupe(state, courses)
        idxs = {}
        for kc in lst.get("courses", []):
            name = html_mod.unescape(kc["name"])
            if K2_SKIP.search(name): continue
            c = _course_for(name, courses, "k2")
            if not c or not c.get("folder"): continue
            st = _sk_async(wid, K2_COURSE.replace("__CID__", str(int(kc["id"]))), timeout=240)
            if st.get("error"): errors.append(f"{name}: {st['error']}"); continue
            for cm in st.get("cms", []):
                sec = html_mod.unescape(cm.get("sec") or "")
                if K2_SKIP_SECTION.search(sec): continue
                if cm["mod"] == "url" and cm.get("target"):
                    links.setdefault(c["folder"], []).append((sec, html_mod.unescape(cm["name"]), cm["target"]))
                    continue
                files = []
                if cm["mod"] == "resource": files = [(html_mod.unescape(cm["name"]), f"https://k2.skema.edu/mod/resource/view.php?id={cm['id']}&redirect=1")]
                elif cm["mod"] == "folder": files = [(f["name"], f["href"]) for f in cm.get("files") or []]
                for fname, url in files:
                    key = f"{kc['id']}:{cm['id']}:{fname}"
                    if key in man: continue
                    if time.time() - t0 > 25 * 60: break          # long first run: the rest comes at the next pass
                    data, info = _k2_download(wid, url)
                    if data is None: errors.append(f"{fname}: {info.get('error')}"); continue
                    real = info.get("name") or fname
                    if "." not in os.path.basename(fname) and "." in real: fname = fname + os.path.splitext(real)[1]
                    if c["folder"] not in idxs: idxs[c["folder"]] = _file_index(c["folder"])
                    p, created = _k2_save(c["folder"], sec, fname, data, idxs[c["folder"]])
                    man[key] = {"path": p, "at": iso(datetime.now(timezone.utc)), "size": len(data)}
                    if created: new_files.append({"course": c["id"], "folder": c["folder"], "section": sec, "name": os.path.basename(p)})
                    json.dump(man, open(man_p, "w"))
        deadlines = [d for d in lst.get("deadlines", [])]
    finally:
        _sk_close(state)
    for folder, ls in links.items():                    # the course's links (videos, readings), one file per course, rewritten each time
        lines = [f"# Links from K2 — {folder}", ""]
        for sec in dict.fromkeys(s for s, _, _ in ls):
            lines += [f"## {sec or 'General'}"] + [f"- [{n}]({u})" for s, n, u in ls if s == sec] + [""]
        try:
            p = os.path.join(SKEMA_ROOT, folder, K2_SUB); os.makedirs(p, exist_ok=True)
            open(os.path.join(p, "Links.md"), "w").write("\n".join(lines))
        except OSError: pass
    _k2_deadlines(deadlines, courses)
    if new_files:
        notify("K2 : nouveaux fichiers", ", ".join(sorted({f["folder"] for f in new_files})) + f" ({len(new_files)})")
        gh_update("state/skema/k2_files.json", lambda d: {"files": (new_files + ((d or {}).get("files") or []))[:500],
                                                          "updated": iso(datetime.now(timezone.utc))}, f"K2: {len(new_files)} new file(s)")
    if errors: log("K2 errors:", errors[:10])
    try: k2_for_notes(state, man)
    except Exception as e: log("K2 for notes failed:", repr(e)[:200])
    state["k2_status"] = f"ok ({len(new_files)} new files, {len(man)} known" + (f", {len(errors)} errors" if errors else "") + ")"
    return state["k2_status"]


def _k2_deadlines(deadlines, courses):
    """K2 deadlines → MyToDo missions (school). A changed due date is updated; a mission you finished or removed stays so."""
    if not deadlines: return
    def mut(d):
        d = d or {}
        ms = d.get("missions") or []
        byid = {m["id"]: m for m in ms}
        for e in deadlines:
            c = _course_for(html_mod.unescape(e.get("course") or ""), courses, "k2")
            due = datetime.fromtimestamp(e["at"]).strftime("%Y-%m-%d")
            hhmm = datetime.fromtimestamp(e["at"]).strftime("%H:%M")
            title = re.sub(r"\s+is due$", "", html_mod.unescape(e["name"])).strip()
            title = f"{c['name'] if c else html_mod.unescape(e.get('course') or 'K2')} — {title}"
            mid = f"m-k2-{e['id']}"
            if mid in byid:
                byid[mid]["deadline"] = due; byid[mid]["steps"] = f"Due {due[8:]}/{due[5:7]} {hhmm} on K2 · {e.get('url', '')}"
            else:
                ms.append({"id": mid, "deadline": due, "title": title, "steps": f"Due {due[8:]}/{due[5:7]} {hhmm} on K2 · {e.get('url', '')}",
                           "prio": 1, "hours": 2, "cat": "school", "source": "k2"})
        d["missions"] = ms
        return d
    gh_update("state/todo.json", mut, "MyToDo: K2 deadlines")


def skema_sync(state):
    out = []
    if state.get("layout_v") != 1 or time.time() - state.get("layout_at", 0) > 3600:
        try:
            cfg, _ = gh_doc("state/courses.json")
            course_layout(state, (cfg or {}).get("courses") or []); state["layout_v"] = 1; state["layout_at"] = time.time()
        except Exception as e: log("course layout failed:", repr(e)[:200])
    try: out.append("WhatsApp " + wa_school(state))
    except Exception as e: log("whatsapp school failed:", repr(e)[:300]); out.append("WhatsApp error: " + str(e)[:100])
    for name, fn in (("YEP", yep_sync), ("K2", k2_sync)):
        try: out.append(f"{name} {fn(state)}")
        except Exception as e:
            _sk_close(state)
            msg = str(e)[:140]
            log(name, "failed:", repr(e)[:300]); out.append(f"{name} error: {msg}")
            if "sign-in: mfa" in msg: break
    return " · ".join(out)


# ------------------------------------------------------------------ SKEMA WhatsApp groups (asked by Thomas on 15/12)
# A few times a day, the new messages of his SKEMA groups (AM, MSc FMI Community, FMI Paris, FMI Paris 26-27, job offers &
# events) are read; Claude keeps only what matters: a class moved/cancelled/new room (→ timetable + notification), an exam,
# a deadline or an event to attend (→ MyToDo), an instruction for a class (→ notices shown with the class). Nothing else.
# "SKEMA Finance Application" (off-cycle internships) is left for MyOffers (to be done).
WA_SCHOOL = re.compile(r"skema|fmi|^\s*AM\b|asset management", re.I)
WA_SCHOOL_SKIP = re.compile(r"finance application", re.I)
WA_HOURS = (8, 13, 19)

WA_TOOL = {"name": "school_updates", "description": "What matters for Thomas in these SKEMA group messages",
  "input_schema": {"type": "object", "properties": {
    "class_changes": {"type": "array", "description": "A class or exam of HIS programme (MSc FMI Paris, Asset Management track) moved, cancelled, new room or a new session. Only when the message clearly says so.",
      "items": {"type": "object", "properties": {"course": {"type": "string"}, "date": {"type": "string", "description": "YYYY-MM-DD of the class as it is in the timetable"},
        "start": {"type": "string", "description": "HH:MM as in the timetable (old time)"}, "new_date": {"type": "string"}, "new_start": {"type": "string"}, "new_end": {"type": "string"},
        "room": {"type": "string"}, "cancelled": {"type": "boolean"}, "exam": {"type": "boolean"}, "source_quote": {"type": "string"}}, "required": ["course", "date", "source_quote"]}},
    "todo": {"type": "array", "description": "An exam, a deadline, a submission, a quiz, a form to fill, or an event he must or should attend (with its date). Not general news, not optional promotions.",
      "items": {"type": "object", "properties": {"title": {"type": "string", "description": "short, in English, starts with the course or event"}, "date": {"type": "string"},
        "time": {"type": "string"}, "course": {"type": "string"}, "kind": {"type": "string", "enum": ["exam", "deadline", "event", "admin"]}, "source_quote": {"type": "string"}}, "required": ["title", "date", "kind", "source_quote"]}},
    "notices": {"type": "array", "description": "A practical instruction for a specific coming class (bring a calculator, read chapter 3, the quiz covers…, Teams link change).",
      "items": {"type": "object", "properties": {"course": {"type": "string"}, "date": {"type": "string"}, "text": {"type": "string"}}, "required": ["text"]}}},
    "required": ["class_changes", "todo", "notices"]}}

WA_SYSTEM = """You read messages from Thomas Galoux's SKEMA WhatsApp groups (MSc Financial Markets & Investments, Paris, Asset Management track).
Return only what changes what he must do: class changes, exams, deadlines, events to attend, instructions for a class. Ignore chit-chat,
questions without an answer, other campuses or tracks (Investment Banking, other programmes), job ads, and anything already past.
When unsure, leave it out: a wrong change in his timetable is worse than a missed message. Dates as YYYY-MM-DD, times HH:MM (Paris).
Use the course names of his timetable below."""


def wa_school(state):
    now = datetime.now()
    slot = next((h for h in reversed(WA_HOURS) if now.hour >= h), None)
    key = f"{now:%Y-%m-%d}-{slot}"
    if slot is None or state.get("wa_school_slot") == key: return state.get("wa_school_status", "ok")
    state["wa_school_slot"] = key
    c = ro(PATHS["whatsapp"])
    last = state.get("wa_school_pk") or 0
    since = ((now - timedelta(days=7)).astimezone(timezone.utc) - APPLE_EPOCH).total_seconds()
    rows = c.execute("""SELECT w.Z_PK, w.ZTEXT, w.ZMESSAGEDATE, s.ZPARTNERNAME, w.ZISFROMME
                        FROM ZWAMESSAGE w JOIN ZWACHATSESSION s ON w.ZCHATSESSION = s.Z_PK
                        WHERE s.ZCONTACTJID LIKE '%@g.us' AND w.Z_PK > ? AND w.ZMESSAGEDATE > ? AND w.ZTEXT IS NOT NULL
                        ORDER BY w.Z_PK""", (last, since)).fetchall()
    c.close()
    groups = {}
    top = last
    for pk, text, date, gname, mine in rows:
        top = max(top, pk)
        g = gname or ""
        if not WA_SCHOOL.search(g) or WA_SCHOOL_SKIP.search(g) or len((text or "").strip()) < 8: continue
        groups.setdefault(g, []).append(f"[{apple_time(date).astimezone():%a %d/%m %H:%M}] {'(Thomas) ' if mine else ''}{text.strip()[:700]}")
    state["wa_school_pk"] = top
    n = sum(len(v) for v in groups.values())
    if not n:
        state["wa_school_status"] = "ok (nothing new)"; return state["wa_school_status"]
    key_api = secret("myapp-anthropic")
    if not key_api: return "error: no Anthropic key"
    tt, _ = gh_doc("state/timetable.json")
    today = now.strftime("%Y-%m-%d"); end = (now + timedelta(days=60)).strftime("%Y-%m-%d")
    cls = [f"{x['date']} {x['start']}-{x['end']} {x['title']} ({x.get('room', '')})" for x in (tt or {}).get("classes", []) if today <= x["date"] <= end]
    user = (f"Today: {now:%A %Y-%m-%d %H:%M}.\n\nHis timetable (next 60 days):\n" + ("\n".join(cls) or "(nothing published yet)") + "\n\n"
            + "\n\n".join(f"## Group: {g}\n" + "\n".join(v[-150:]) for g, v in groups.items()))
    out, usage, _ = anthropic_msg(key_api, WA_SYSTEM, [{"role": "user", "content": user[:60000]}], max_tokens=2500,
                                  tools=[WA_TOOL], tool_choice={"type": "tool", "name": "school_updates"}, model=DRAFT_MODEL)
    try: res = json.loads(out)
    except Exception: return "error: unreadable answer"
    msgs = []
    ch = [x for x in res.get("class_changes") or [] if re.match(r"\d{4}-\d\d-\d\d$", x.get("date", "")) and x["date"] >= today]
    if ch:
        cfg, _ = gh_doc("state/courses.json"); courses = (cfg or {}).get("courses") or []
        def mut(d):
            d = d or {}; ov = d.get("overrides") or []
            for x in ch:
                cc = _course_for(x["course"], courses) or next((c for c in courses if _norm(c["name"]) in _norm(x["course"])), None)
                o = {"date": x["date"], "source": "whatsapp", "note": "WhatsApp: " + x.get("source_quote", "")[:200], "at": iso(datetime.now(timezone.utc))}
                if cc: o["course"] = cc["id"]
                for k in ("start", "new_date", "new_start", "new_end", "room", "cancelled", "exam"):
                    if x.get(k) not in (None, ""): o[k] = x[k]
                ov.append(o)
                msgs.append(f"{x['course']} {x['date'][8:]}/{x['date'][5:7]}" + (" annulé" if x.get("cancelled") else
                            f" → {x.get('new_date', x['date'])[8:]}/{x.get('new_date', x['date'])[5:7]} {x.get('new_start', '')}" if x.get("new_start") or x.get("new_date") else "")
                            + (f" salle {x['room']}" if x.get("room") else "") + (" (examen)" if x.get("exam") else ""))
            d["overrides"] = ov; return d
        gh_update("state/timetable_overrides.json", mut, "Timetable: changes from WhatsApp")
        state["yep_at"] = 0                                  # rebuild the timetable at the next pass
    todo = [x for x in res.get("todo") or [] if re.match(r"\d{4}-\d\d-\d\d$", x.get("date", "")) and x["date"] >= today]
    if todo:
        def mut2(d):
            d = d or {}; ms = d.get("missions") or []; ids = {m["id"] for m in ms}
            for x in todo:
                mid = "m-wa-" + hashlib.sha1((x["title"].lower() + x["date"]).encode()).hexdigest()[:10]
                if mid in ids: continue
                ms.append({"id": mid, "deadline": x["date"], "title": x["title"], "steps": (f"{x['time']} · " if x.get("time") else "") + "From WhatsApp: " + x.get("source_quote", "")[:220],
                           "prio": 1 if x["kind"] in ("exam", "deadline") else 2, "hours": 1, "cat": "school", "source": "whatsapp"})
                ids.add(mid); msgs.append(f"{x['title']} ({x['date'][8:]}/{x['date'][5:7]})")
            d["missions"] = ms; return d
        gh_update("state/todo.json", mut2, "MyToDo: from SKEMA WhatsApp")
    notes = [x for x in res.get("notices") or [] if x.get("text")]
    if notes:
        gh_update("state/skema/notices.json", lambda d: {"notices": ([dict(x, at=iso(datetime.now(timezone.utc))) for x in notes] + ((d or {}).get("notices") or []))[:100]},
                  "SKEMA notices from WhatsApp")
        msgs += [x["text"][:80] for x in notes]
    if msgs: notify("SKEMA (WhatsApp)", " · ".join(msgs)[:220])
    state["wa_school_status"] = f"ok ({n} messages read, {len(ch)} class changes, {len(todo)} to-dos, {len(notes)} notices)"
    return state["wa_school_status"]


# ------------------------------------------------------------------ Course notes in Word (Thomas, 15/12)
# MyApp → "Open in Word" is a myapp:// link: a tiny app made here (MyApp Opener, in ~/Applications) receives it and opens
# SKEMA S3/<course>/1 Notes/<file>.docx in Word at once. That file and the one in MyApp are kept the same: you save in Word →
# it goes to MyApp (and GitHub remakes the PDF from it, so Print = your Word); new notes built by Claude → they come down here
# (your previous file is kept in 1 Notes/_Previous versions). Nothing is ever deleted.
OPENER = os.path.join(HOME, "Applications", "MyApp Opener.app")
LSREG = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"


def ensure_opener(state):
    if state.get("opener_v") == 1 and os.path.isdir(OPENER): return "ok"
    import plistlib
    me = os.path.abspath(__file__)
    src = ('on open location u\n  do shell script quoted form of "' + sys.executable + '" & " " & quoted form of "' + me
           + '" & " --open " & quoted form of u & " > /dev/null 2>&1 &"\nend open location\n')
    os.makedirs(os.path.dirname(OPENER), exist_ok=True)
    r = subprocess.run(["/usr/bin/osacompile", "-o", OPENER, "-e", src], capture_output=True, text=True, timeout=60)
    if r.returncode != 0: return "error: osacompile " + r.stderr[:120]
    pl = os.path.join(OPENER, "Contents", "Info.plist")
    with open(pl, "rb") as f: info = plistlib.load(f)
    info.update({"CFBundleIdentifier": "com.myapp.opener", "CFBundleName": "MyApp Opener", "LSUIElement": True,
                 "CFBundleURLTypes": [{"CFBundleURLName": "MyApp links", "CFBundleURLSchemes": ["myapp"]}]})
    with open(pl, "wb") as f: plistlib.dump(info, f)
    subprocess.run(["/usr/bin/codesign", "--force", "--deep", "-s", "-", OPENER], capture_output=True, timeout=60)
    subprocess.run([LSREG, "-f", OPENER], capture_output=True, timeout=60)
    state["opener_v"] = 1
    log("MyApp Opener installed (myapp:// links open your notes in Word)")
    return "ok (installed)"


def handle_open(url):
    """myapp://open?course=fe&what=notes|cheat|folder → open the file in Word (or the folder in Finder)."""
    q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
    cid, what = (q.get("course") or [""])[0], (q.get("what") or ["notes"])[0]
    try: state = json.load(open(os.path.join(DIR, "state.json")))
    except Exception: state = {}
    c = (state.get("course_notes") or {}).get(cid) or {}
    if not c.get("folder"):
        notify("MyApp", "This course isn't on your Mac yet: wait a minute and try again."); return
    base = os.path.join(SKEMA_ROOT, c["folder"])
    if what == "folder": subprocess.run(["/usr/bin/open", base]); return
    if what == "file":                                   # a file of the course folder (the overview in MyApp)
        rel = (q.get("path") or [""])[0]; fp = os.path.normpath(os.path.join(base, rel))
        if not fp.startswith(os.path.normpath(base) + os.sep) or not os.path.exists(fp):
            notify("MyApp", "This file isn't in the course folder any more."); return
        subprocess.run(["/usr/bin/open", fp]); return
    name = c.get("notes_file", "") if what == "notes" else c.get("cheat_file", "")
    p = os.path.join(base, "1 Notes", name + ".docx")
    if not os.path.exists(p):
        notify("MyApp", "The Word file isn't on your Mac yet (it comes within a few minutes)."); subprocess.run(["/usr/bin/open", os.path.join(base, "1 Notes")]); return
    r = subprocess.run(["/usr/bin/open", "-a", "Microsoft Word", p], capture_output=True)
    if r.returncode != 0: subprocess.run(["/usr/bin/open", p])


def _blob_sha(data):
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()



# ------------------------------------------------------------------ class days (v87): paper notes, end of class, K2 for the notes
PAPER_SUB = "Paper notes"            # <course>/1 Notes/Paper notes/<date>/  (photos sent from MyApp)
MYNOTES_SUB = "My class notes"       # <course>/1 Notes/My class notes/      (Word notes you take in class)
K2_UP_EXT = (".pdf", ".pptx", ".ppt", ".docx", ".xlsx", ".xls", ".py", ".ipynb", ".csv", ".txt", ".md", ".r", ".m")


def _today_classes(state):
    """Today's classes from the YEP timetable (cached 10 min)."""
    c = state.get("tt_cache") or {}
    if time.time() - c.get("at", 0) > 600:
        tt, _ = gh_doc("state/timetable.json")
        c = state["tt_cache"] = {"at": time.time(), "classes": (tt or {}).get("classes") or []}
    return c["classes"]


def _class_at(state, when):
    """The class (not an exam) going on at that time, if any: from 20 min before the start to the end."""
    loc = when.astimezone(); d = loc.strftime("%Y-%m-%d"); m = loc.hour * 60 + loc.minute
    mm = lambda t: int(t[:2]) * 60 + int(t[3:5])
    for x in _today_classes(state):
        if x.get("date") == d and x.get("course") and not x.get("exam") and mm(x["start"]) - 20 <= m < mm(x["end"]): return x
    return None


def class_days(state):
    """1) Photos of your paper notes sent from MyApp → <course>/1 Notes/Paper notes/<date>/ on the Mac.
       2) Word files you save in <course>/1 Notes/My class notes/ → MyApp, for the notes of that day.
       3) When the last class of a course ends today: a reminder for your paper notes, and a K2 check for that course."""
    if time.time() - state.get("cd_at", 0) < 240: return state.get("cd_status", "ok")
    state["cd_at"] = time.time()
    folders = state.get("course_folders") or {}
    today = datetime.now().strftime("%Y-%m-%d"); n_down = n_up = 0
    # 1) photos down (courses with a class in the last 7 days)
    wk = (datetime.now() - timedelta(days=7)).strftime("%Y-%m-%d")
    recent = {x["course"] for x in _today_classes(state) if x.get("course") and wk <= x.get("date", "") <= today}
    for cid, folder in folders.items():
        if cid not in recent: continue
        lst = gh(f"state/courses/{cid}/sessions")
        if not isinstance(lst, list): continue
        for dd in lst:
            if dd.get("type") != "dir" or not dd["name"].startswith("day-") or dd["name"][4:] < (datetime.now() - timedelta(days=7)).strftime("%Y-%m-%d"): continue
            files = gh(f"state/courses/{cid}/sessions/{dd['name']}") or []
            dest = os.path.join(SKEMA_ROOT, folder, "1 Notes", PAPER_SUB, dd["name"][4:])
            for f in files if isinstance(files, list) else []:
                if f.get("type") != "file" or not f["name"].startswith("photo_"): continue
                p = os.path.join(dest, f["name"])
                if os.path.exists(p): continue
                os.makedirs(dest, exist_ok=True); open(p, "wb").write(gh_bytes(f["path"])); n_down += 1
    # 2) Word notes up
    seen = state.setdefault("mynotes", {})
    for cid, folder in folders.items():
        d = os.path.join(SKEMA_ROOT, folder, "1 Notes", MYNOTES_SUB)
        os.makedirs(d, exist_ok=True)
        for fn in os.listdir(d):
            if fn.startswith((".", "~$")) or not fn.lower().endswith((".docx", ".pdf", ".txt", ".md")): continue
            fp = os.path.join(d, fn); mt = os.path.getmtime(fp)
            if seen.get(fp) == mt or time.time() - mt < 60: continue
            day = datetime.fromtimestamp(mt).strftime("%Y-%m-%d")
            data = open(fp, "rb").read()
            if len(data) > 40e6: continue
            path = f"state/courses/{cid}/sessions/day-{day}/word_{re.sub(r'[^A-Za-z0-9._-]+', '_', fn)}"
            cur = gh(path)
            gh_put(path, None, f"MyCourses: your class notes ({fn})", sha=(cur or {}).get("sha") if isinstance(cur, dict) else None, raw_bytes=data)
            gh_update(f"state/courses/{cid}/sessions.json", lambda doc, day=day, path=path: _day_patch(doc, day, lambda x: x.update(
                {"kind": "day", "date": day, "paper": "yes", "word": sorted(set((x.get("word") or []) + [path]))})), f"MyCourses: class notes {day}")
            seen[fp] = mt; n_up += 1
    # 3) end of class
    done = state.setdefault("class_end", {})
    last = {}
    for x in _today_classes(state):
        if x.get("date") == today and x.get("course") and not x.get("exam"): last[x["course"]] = max(last.get(x["course"], "00:00"), x["end"])
    now = datetime.now().strftime("%H:%M")
    for cid, end in last.items():
        k = f"{cid}:{today}"
        if now >= end and k not in done:
            done[k] = now; state["k2_now"] = True; state.setdefault("k2_for", []).append(cid)
            name = next((x.get("title") for x in _today_classes(state) if x.get("course") == cid), cid)
            notify("Class over: " + re.sub(r"\s*·.*$", "", name), "Add your paper notes in MyApp (Add photos), or tap “No paper notes”. Your notes are written at the next run (13:15 or 18:30).")
    state["cd_status"] = f"ok ({n_down} photos to the Mac, {n_up} Word notes sent)"
    return state["cd_status"]


def _day_patch(doc, day, fn):
    doc = doc or {}; L = doc.get("sessions") or []
    x = next((s for s in L if s.get("id") == f"day-{day}"), None)
    if not x: x = {"id": f"day-{day}"}; L.append(x)
    fn(x); doc["sessions"] = L; return doc


def k2_for_notes(state, man):
    """After a K2 pass: the course files that the notes need go to MyApp (state/courses/<id>/k2/), with an index the
       notes run reads (checked_at = when K2 was last checked). Only courses that had a class in the last 3 days."""
    folders = state.get("course_folders") or {}
    recent = {x["course"] for x in (_today_classes(state) or []) if x.get("course") and x.get("date", "") >= (datetime.now() - timedelta(days=3)).strftime("%Y-%m-%d") and x.get("date", "") <= datetime.now().strftime("%Y-%m-%d")}
    recent |= set(state.pop("k2_for", []) or [])
    up = state.setdefault("k2_up", {})
    for cid in recent:
        folder = folders.get(cid)
        if not folder: continue
        root = os.path.join(SKEMA_ROOT, folder, K2_SUB) + os.sep
        files = []
        for v in man.values():
            p = v.get("path", "")
            if not p.startswith(root) or not os.path.exists(p): continue
            rec = {"name": os.path.basename(p), "section": os.path.dirname(p)[len(root):], "at": v.get("at", ""), "size": v.get("size", 0)}
            if p.lower().endswith(K2_UP_EXT) and v.get("size", 0) < 40e6 and v.get("at", "") >= (datetime.now(timezone.utc) - timedelta(days=21)).strftime("%Y-%m-%d"):
                rp = f"state/courses/{cid}/k2/" + re.sub(r"[^A-Za-z0-9._-]+", "_", (rec["section"] + "__" if rec["section"] else "") + rec["name"])
                if up.get(p) != rp:
                    try:
                        cur = gh(rp)
                        gh_put(rp, None, f"MyCourses: K2 file for the notes ({rec['name']})", sha=(cur or {}).get("sha") if isinstance(cur, dict) else None,
                               raw_bytes=open(p, "rb").read()); up[p] = rp
                    except Exception as e: log("K2 upload failed:", rec["name"], repr(e)[:120]); continue
                rec["repo"] = rp
            files.append(rec)
        files.sort(key=lambda r: r["at"], reverse=True)
        gh_update(f"state/courses/{cid}/k2_index.json", lambda d, files=files: {"checked_at": iso(datetime.now(timezone.utc)), "files": files[:300]},
                  f"MyCourses: K2 checked ({cid})")


PHOTOS_LIB = os.path.expanduser("~/Pictures/Photos Library.photoslibrary")
BOARD_SUB = "Board photos"           # <course>/1 Notes/Board photos/<date>/  (photos taken with the iPhone camera during the class)


def board_photos(state):
    """Photos you take with your iPhone camera during a class (the board, a slide, your notes) reach the Mac through
       iCloud Photos. Every photo taken between the start and the end of a class goes to that course: in the Finder
       (<course>/1 Notes/Board photos/<date>/) and to MyApp for the notes of that day. Screenshots are left out.
       Read-only: nothing is changed in your Photos library."""
    if time.time() - state.get("bp_at", 0) < 900: return state.get("bp_status", "ok")
    state["bp_at"] = time.time()
    db = os.path.join(PHOTOS_LIB, "database", "Photos.sqlite")
    if not os.path.exists(db): state["bp_status"] = "no Photos library found"; return state["bp_status"]
    T = datetime.now(); days = {(T - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(3)}
    mm = lambda t: int(t[:2]) * 60 + int(t[3:5])
    wins = []                                            # (course, date, start dt, end dt) of each class that has ended
    for x in _today_classes(state):
        if x.get("date") in days and x.get("course") and not x.get("exam"):
            d0 = datetime.strptime(x["date"] + " " + x["start"], "%Y-%m-%d %H:%M") - timedelta(minutes=10)
            d1 = datetime.strptime(x["date"] + " " + x["end"], "%Y-%m-%d %H:%M") + timedelta(minutes=15)
            if d1 < T: wins.append((x["course"], x["date"], d0, d1))
    if not wins: state["bp_status"] = "ok (no class ended in the last 3 days)"; return state["bp_status"]
    try:
        c = ro(db); cols = {r[1] for r in c.execute("PRAGMA table_info(ZASSET)")}
        extra = ", ZUNIFORMTYPEIDENTIFIER" if "ZUNIFORMTYPEIDENTIFIER" in cols else ", ''"
        shot = ", ZISDETECTEDSCREENSHOT" if "ZISDETECTEDSCREENSHOT" in cols else ", 0"
        a0 = (min(w[2] for w in wins).astimezone() - APPLE_EPOCH).total_seconds(); a1 = (max(w[3] for w in wins).astimezone() - APPLE_EPOCH).total_seconds()
        rows = c.execute(f"SELECT ZUUID, ZDATECREATED, ZFILENAME{extra}{shot} FROM ZASSET WHERE ZKIND = 0 AND ZTRASHEDSTATE = 0 AND ZDATECREATED BETWEEN ? AND ?", (a0, a1)).fetchall()
        c.close()
    except Exception as e:
        state["bp_status"] = "error: " + str(e)[:100] + " (System Settings › Privacy › Full Disk Access for python3?)"; return state["bp_status"]
    seen = state.setdefault("board", {}); n = 0; folders = state.get("course_folders") or {}
    for uuid, ts, fname, uti, is_shot in rows:
        if uuid in seen or is_shot or str(fname or "").lower().endswith(".png") or "png" in str(uti or ""): continue
        when = (APPLE_EPOCH + timedelta(seconds=ts)).astimezone().replace(tzinfo=None)
        w = next((w for w in wins if w[2] <= when <= w[3]), None)
        if not w: continue
        cid, day = w[0], w[1]
        src = (glob.glob(os.path.join(PHOTOS_LIB, "originals", uuid[0], uuid + ".*")) or
               sorted(glob.glob(os.path.join(PHOTOS_LIB, "resources", "derivatives", uuid[0], uuid + "_1_*")), key=os.path.getsize, reverse=True))
        if not src:                                       # not downloaded yet from iCloud: try again at the next pass (for 2 days)
            if T - when > timedelta(days=2): seen[uuid] = "not on the Mac"
            continue
        folder = folders.get(cid)
        dest_dir = os.path.join(SKEMA_ROOT, folder, "1 Notes", BOARD_SUB, day) if folder else os.path.join(DIR, "board")
        os.makedirs(dest_dir, exist_ok=True)
        dest = os.path.join(dest_dir, f"{when:%Hh%M%S}_{uuid[:6]}.jpg")
        r = subprocess.run(["/usr/bin/sips", "-s", "format", "jpeg", "-s", "formatOptions", "85", "-Z", "2200", src[0], "--out", dest], capture_output=True, timeout=60)
        if r.returncode != 0 or not os.path.exists(dest): log("board photo convert failed:", uuid, r.stderr[:200]); continue
        rp = f"state/courses/{cid}/sessions/day-{day}/board_{when:%H%M%S}_{uuid[:6]}.jpg"
        try:
            gh_put(rp, None, f"MyCourses: board photo {day} {when:%H:%M}", raw_bytes=open(dest, "rb").read())
            gh_update(f"state/courses/{cid}/sessions.json", lambda doc, day=day, rp=rp: _day_patch(doc, day, lambda x: x.update(
                {"kind": "day", "date": day, "photos": sorted(set((x.get("photos") or []) + [rp])), "board": len([p for p in set((x.get("photos") or []) + [rp]) if "/board_" in p])})),
                f"MyCourses: board photo {day}")
            seen[uuid] = rp; n += 1
        except Exception as e: log("board photo upload failed:", repr(e)[:150])
    if n: notify("Class photos", f"{n} photo{'s' if n > 1 else ''} taken in class added to your notes.")
    state["bp_status"] = f"ok ({n} new, {len([v for v in seen.values() if str(v).startswith('state/')])} in total)"
    return state["bp_status"]


def course_files(state):
    """What's in each course folder on the Mac (1 Notes … 6 Flashcards), for the overview in MyApp → Courses.
       Names, sizes and dates only: the files themselves stay on the Mac. Written when something changed (every 20 min)."""
    if time.time() - state.get("cf_at", 0) < 1200: return state.get("cf_status", "ok")
    state["cf_at"] = time.time(); sigs = state.setdefault("cf_sig", {}); n = 0
    for cid, folder in (state.get("course_folders") or {}).items():
        base = os.path.join(SKEMA_ROOT, folder)
        if not os.path.isdir(base): continue
        groups = []
        for sub in sorted(os.listdir(base)):
            sp = os.path.join(base, sub)
            if sub.startswith((".", "~$")) or not os.path.isdir(sp): continue
            files = []
            for root, dirs, fs in os.walk(sp):
                dirs[:] = [d for d in dirs if not d.startswith((".", "_Previous"))]
                if root[len(sp):].count(os.sep) > 3: continue
                for f in fs:
                    if f.startswith((".", "~$")) or f.endswith(".webloc"): continue
                    fp = os.path.join(root, f)
                    try: stt = os.stat(fp)
                    except OSError: continue
                    files.append({"name": f, "path": os.path.relpath(fp, base), "dir": os.path.relpath(root, sp) if root != sp else "",
                                  "size": stt.st_size, "mtime": datetime.fromtimestamp(stt.st_mtime).strftime("%Y-%m-%d")})
            files.sort(key=lambda x: (x["dir"], x["name"].lower()))
            groups.append({"name": sub, "files": files[:400], "count": len(files)})
        loose = [f for f in sorted(os.listdir(base)) if os.path.isfile(os.path.join(base, f)) and not f.startswith((".", "~$"))]
        if loose: groups.append({"name": "(in the course folder)", "files": [{"name": f, "path": f, "dir": "", "size": os.path.getsize(os.path.join(base, f)), "mtime": ""} for f in loose], "count": len(loose)})
        sig = hashlib.sha1(json.dumps(groups).encode()).hexdigest()
        if sigs.get(cid) == sig: continue
        try:
            cur = gh(f"state/courses/{cid}/files_index.json")
            gh_put(f"state/courses/{cid}/files_index.json", {"updated": iso(datetime.now(timezone.utc)), "folder": folder, "groups": groups},
                   f"MyCourses: your {folder} folder", sha=(cur or {}).get("sha") if isinstance(cur, dict) else None)
            sigs[cid] = sig; n += 1
        except Exception as e: log("course files index failed:", cid, repr(e)[:150])
    state["cf_status"] = f"ok ({n} folders updated)"
    return state["cf_status"]


def notes_sync(state):
    """Both ways for <course>/1 Notes/<Course>_Notes.docx and _Cheat_Sheet.docx; the PDFs come down only."""
    if time.time() - state.get("ns_at", 0) < 120: return state.get("ns_status", "ok")
    state["ns_at"] = time.time()
    cfg, _ = gh_doc("state/courses.json")
    rec = state.setdefault("ns", {}); n_up = n_down = 0; msgs = []
    meta_up = {}
    cn = state.setdefault("course_notes", {})
    for c in (cfg or {}).get("courses") or []:
        if not c.get("folder") or not c.get("notes_file"): continue
        cheat = re.sub(r"_Notes$", "", c["notes_file"]) + "_Cheat_Sheet"
        cn[c["id"]] = {"folder": c["folder"], "notes_file": c["notes_file"], "cheat_file": cheat}
        listing = gh(f"state/courses/{c['id']}") or []
        if not isinstance(listing, list): continue
        remote = {x["name"]: x for x in listing if x.get("type") == "file"}
        ndir = os.path.join(SKEMA_ROOT, c["folder"], "1 Notes")
        for what, base in (("notes", c["notes_file"]), ("cheat", cheat)):
            for ext in ("docx", "pdf"):
                name = f"{base}.{ext}"; key = f"{c['id']}/{name}"; r = rec.get(key) or {}
                lp = os.path.join(ndir, name); rm = remote.get(name)
                if not rm and not os.path.exists(lp): continue
                os.makedirs(ndir, exist_ok=True)
                l_exists = os.path.exists(lp)
                l_mtime = os.path.getmtime(lp) if l_exists else 0
                l_changed = l_exists and abs(l_mtime - r.get("mtime", 0)) > 1
                r_changed = bool(rm) and rm["sha"] != r.get("sha")
                if l_changed and time.time() - l_mtime < 20: continue          # Word is still writing
                if not l_exists and rm:                                         # first time: bring it down
                    data = gh_bytes(rm["path"]); open(lp, "wb").write(data)
                    rec[key] = {"sha": rm["sha"], "mtime": os.path.getmtime(lp)}; n_down += 1; continue
                lsha = _blob_sha(open(lp, "rb").read()) if (l_changed or not r) else r.get("sha")
                if rm and lsha == rm["sha"]:
                    rec[key] = {"sha": rm["sha"], "mtime": l_mtime}; continue
                if ext == "pdf":                                                 # PDFs only come down
                    if r_changed:
                        data = gh_bytes(rm["path"]); open(lp, "wb").write(data)
                        rec[key] = {"sha": rm["sha"], "mtime": os.path.getmtime(lp)}; n_down += 1
                    continue
                if l_changed and not r_changed and r:                           # you saved in Word → MyApp
                    data = open(lp, "rb").read()
                    res = gh_put(f"state/courses/{c['id']}/{name}", None, f"Notes edited in Word: {c['name']} ({what})",
                                 sha=rm["sha"] if rm else None, raw_bytes=data)
                    sha = ((res or {}).get("content") or {}).get("sha") or _blob_sha(data)
                    rec[key] = {"sha": sha, "mtime": l_mtime}; n_up += 1
                    meta_up.setdefault(c["id"], {})[f"{what}_docx_at"] = iso(datetime.now(timezone.utc))
                    meta_up[c["id"]]["edited_in_word"] = True
                elif r_changed and (not l_changed or not r):                    # new version from MyApp → here
                    old = os.path.join(ndir, "_Previous versions"); os.makedirs(old, exist_ok=True)
                    if l_exists: os.replace(lp, os.path.join(old, f"{base} (until {datetime.now():%Y-%m-%d %Hh%M}).{ext}"))
                    data = gh_bytes(rm["path"]); open(lp, "wb").write(data)
                    rec[key] = {"sha": rm["sha"], "mtime": os.path.getmtime(lp)}; n_down += 1
                elif l_changed and r_changed:                                   # both changed: keep yours, put the new one beside it
                    alt = os.path.join(ndir, f"{base} (new version from MyApp {datetime.now():%Y-%m-%d}).{ext}")
                    open(alt, "wb").write(gh_bytes(rm["path"]))
                    rec[key] = {"sha": rm["sha"], "mtime": l_mtime}
                    msgs.append(f"{c['name']}: you edited the notes while new ones were made; both are in 1 Notes")
    for cid, m in meta_up.items():
        gh_update(f"state/courses/{cid}/notes_meta.json", lambda d, m=m: {**(d or {}), **m}, "Notes edited in Word (dates)")
    for t in msgs: notify("MyApp notes", t)
    state["ns_status"] = f"ok ({n_up} up, {n_down} down)" if n_up or n_down else "ok"
    return state["ns_status"]



def skill_sync(state):
    """Thomas improves his skills in his course conversations and keeps the latest in SKEMA S3/PROMPTS/:
       thomas-course-notes.skill (notes) and thomas-flashcards.skill (flashcards). When one changes, its files go to the repo
       (tools/skills/<name>/), so MyApp's automations always use his latest skills. Only changed files are sent."""
    import zipfile
    if time.time() - state.get("skill_at", 0) < 600: return state.get("skill_status", "ok")
    state["skill_at"] = time.time()
    out = []
    for pat, dest in (("*course-notes*.skill", "thomas-course-notes"), ("*flashcards*.skill", "thomas-flashcards")):
        cands = sorted(glob.glob(os.path.join(SKEMA_ROOT, "PROMPTS", pat)), key=os.path.getmtime)
        if not cands: continue
        f = cands[-1]; mt = os.path.getmtime(f); mk = "skill_mtime:" + dest
        if state.get(mk) == mt: continue
        sent = 0; hashes = state.setdefault("skill_hashes:" + dest, {})
        with zipfile.ZipFile(f) as z:
            names = [n for n in z.namelist() if not n.endswith("/") and "__pycache__" not in n and not os.path.basename(n).startswith(".")]
            root = (names[0].split("/")[0] + "/") if names and all(n.startswith(names[0].split("/")[0] + "/") for n in names) else ""
            for n in names:
                rel = n[len(root):]; data = z.read(n); h = hashlib.sha1(data).hexdigest()
                if hashes.get(rel) == h: continue
                path = urllib.parse.quote(f"tools/skills/{dest}/{rel}")
                cur = gh(path)
                cur = cur if isinstance(cur, dict) else {}
                if cur.get("sha") != _blob_sha(data):
                    gh_put(path, None, f"Skill {dest} from your Mac: {rel}", sha=cur.get("sha"), raw_bytes=data); sent += 1
                hashes[rel] = h
        state[mk] = mt
        if sent: out.append(f"{dest}: {sent} files"); log("skill synced:", dest, sent, "files")
    state["skill_status"] = "ok (" + ", ".join(out) + ")" if out else "ok"
    return state["skill_status"]


def process_tour(state):
    """Assisted tour, run by your Mac (MyApp itself can't steer a Safari window): every 1-3 minutes, the next profile opens
       in one Safari window kept for the tour, so your Safari script saves it. MyApp starts and stops it (state/tour.json)."""
    if state.get("tour_win") and time.time() - state.get("tour_opened", 0) > 45:
        subprocess.run(["/usr/bin/osascript", "-e", BOT_CLOSE, str(state["tour_win"])], capture_output=True, timeout=20)
        state["tour_win"] = 0
    doc, _ = gh_doc("state/tour.json")
    if not doc or not doc.get("on"): return "ok (off)"
    now = datetime.now(timezone.utc)
    if not doc.get("next_now") and doc.get("next_at", "") > iso(now): return f"ok (on, {len(doc.get('opened') or [])} opened)"
    q = [x for x in (doc.get("queue") or []) if x.get("u")]
    opened = doc.get("opened") or []
    today_n = sum(1 for x in opened if x.get("at", "")[:10] == iso(now)[:10])
    if not q or today_n >= int(doc.get("max") or 15):
        gh_update("state/tour.json", lambda d: {**(d or {}), "on": False, "ended": "done" if not q else "limit", "next_now": False}, "Tour finished")
        return "ok (finished)"
    nxt = q[0]
    r = subprocess.run(["/usr/bin/osascript", "-e", TOUR_WIN, str(state.get("tour_win") or 0), nxt["u"]], capture_output=True, text=True, timeout=30)
    out = (r.stdout or "").strip()
    if r.returncode != 0 or not out:
        log("tour: Safari refused", r.stderr[:200]); return "error: Safari did not open the profile"
    state["tour_win"] = int(out.split()[-1]); state["tour_opened"] = time.time()
    wait = random.randint(60, 150)
    def mut(d, nxt=nxt, wait=wait):
        d = d or {}
        d["queue"] = [x for x in (d.get("queue") or []) if x.get("id") != nxt["id"]]
        d["opened"] = ([{"id": nxt["id"], "name": nxt.get("name", ""), "at": iso(datetime.now(timezone.utc))}] + (d.get("opened") or []))[:60]
        d["next_at"] = iso(datetime.now(timezone.utc) + timedelta(seconds=wait)); d["next_now"] = False
        return d
    gh_update("state/tour.json", mut, f"Tour: {nxt.get('name', '')}")
    return f"ok (on, {len(opened) + 1} opened)"


def keep_linkedin_app(state):
    """The LinkedIn app in your Dock (made with Safari → Add to Dock) is the receiver: the MyApp script inside it sees new
       messages. If it isn't running, open it hidden in the background (like a double-click, without the window). Every minute."""
    app = next((p for p in (os.path.expanduser("~/Applications/LinkedIn.app"), os.path.expanduser("~/Applications/Safari/LinkedIn.app"), "/Applications/LinkedIn.app")
                if os.path.exists(p)), None)
    if not app:
        found = glob.glob(os.path.expanduser("~/Applications/**/LinkedIn*.app"), recursive=True)
        app = found[0] if found else None
    if not app: return None
    running = subprocess.run(["/usr/bin/pgrep", "-f", os.path.basename(app) + "/Contents/MacOS"], capture_output=True).returncode == 0
    if running: return "ok"
    subprocess.run(["/usr/bin/open", "-g", "-j", app], capture_output=True, timeout=20)
    log("LinkedIn app reopened in the background")
    return "ok (reopened)"


def keep_linkedin_tab(state):
    """Safari freezes LinkedIn in a tab you're not looking at, so the receiver is its own Safari window: LinkedIn Messaging,
       slid almost entirely off the right edge of the screen with a thin strip visible (a visible window stays awake).
       Every minute: if that window is gone, open it again; if you browsed away in it, bring it back to Messaging when
       you're not using it. Safari is started in the background if you quit it. Normal page visits only."""
    state["tab_check"] = time.time()
    if not state.get("screen"):
        r = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", SCREEN_JS], capture_output=True, text=True, timeout=20)
        try: state["screen"] = [int(x) for x in r.stdout.split()][:4]
        except ValueError: state["screen"] = [0, 25, 1440, 900]
    L, T, R, B = state["screen"]
    left = R - STRIP
    r = subprocess.run(["/usr/bin/osascript", "-e", KEEP_WIN, str(state.get("li_win") or 0), str(left), str(T), str(left + WIN_W), str(B)],
                       capture_output=True, text=True, timeout=30)
    out = (r.stdout or r.stderr).strip()[:120]
    if out == "safari closed":
        subprocess.run(["/usr/bin/open", "-g", "-a", "Safari"], capture_output=True, timeout=20)
        log("Safari started in the background"); state["tab_status"] = "safari closed"; return "safari closed"
    word, _, wid = out.partition(" ")
    if word in ("open", "back", "away", "new") and wid.isdigit():
        state["li_win"] = int(wid)
        if word == "new": log("LinkedIn Messaging window opened at the right edge of the screen")
        if word == "back": log("LinkedIn Messaging window brought back to Messaging")
        state["tab_status"] = "ok" if word != "away" else "Messaging window is on another page"
    else:
        state["tab_status"] = "error: " + out
    return state["tab_status"]


DRAFT_MODEL = "claude-sonnet-5-5"
DRAFT_RULES = """Tu écris pour Thomas Galoux (étudiant MSc FMI à SKEMA, vise l'equity research / l'analyse buy-side) la réponse à envoyer
à une personne de son réseau. Suis exactement les consignes ci-dessous (son prompt « Reply »), le ton de la conversation et la même
langue et le même tu/vous. Ne jamais mentionner l'entreprise de son père ni son modèle de scoring. N'invente aucun fait : si une
information manque (une date, une réponse à une question personnelle), mets-la entre crochets [à compléter].
person.how_known et person.context sont des faits donnés par Thomas lui-même : respecte-les toujours.
Si son dernier message clôt simplement l'échange (« parfait, à toi aussi », un merci, une confirmation de ce qui est déjà convenu),
ou si le call est déjà calé ou fait après son message (voir conversation et agenda), et qu'une réponse n'apporterait rien :
réponds {"no_reply": true, "why": "une phrase en anglais"} au lieu d'un message.
"form" = le tu/vous réellement utilisé dans ton texte. Pas de bloc de code (pas de ```), pas de texte autour du JSON : les
modèles ```tu / ```vous de son prompt sont des exemples, ne les recopie pas.
Réponds uniquement par un objet JSON : {"text": "le message prêt à envoyer", "form": "tu" | "vous" | "en", "why": "une phrase en anglais : ce que le message fait"}."""

COLD_RULES = """Tu écris pour Thomas Galoux (étudiant MSc FMI à SKEMA, vise l'equity research / l'analyse buy-side) un message LinkedIn à froid
(kind "first" = premier message après l'acceptation de sa demande, kind "followup" = relance 10 jours après un premier message resté
sans réponse). Suis exactement son prompt ci-dessous (structure, tournures, tu/vous, salutation, signature). Le message doit être
PRÊT À ENVOYER : aucun crochet, aucun « [élément nouveau] » ni autre trou à remplir. Remplis chaque partie avec des faits du profil
(profile), de la conversation et de person.how_known / person.context. Une relance ne répète pas le premier message : elle apporte un
élément nouveau réel (un de ses 6 pitches qui colle à la personne, un point précis de son parcours). Si un fait indispensable manque,
réponds {"skip": true, "why": "..."}. Ne jamais mentionner l'entreprise de son père ni son modèle de scoring.
Pas de bloc de code (pas de ```), pas de texte autour du JSON.
Réponds uniquement par un objet JSON : {"text": "le message prêt à envoyer", "form": "tu" | "vous" | "en", "why": "une phrase en anglais : ce que le message fait"}."""


def parse_draft(out):
    """Claude's answer → {"text", "form", "why"} (or {"no_reply"} / {"skip"}), robust to a code fence, a template echoed before
       the JSON, or a JSON cut short. The text never keeps ``` lines."""
    out = (out or "").strip()
    j = None
    for c in re.findall(r"\{[\s\S]*\}", out)[::-1] + ([out[out.find("{"):]] if "{" in out else []):
        try:
            j = json.loads(c, strict=False)
            if isinstance(j, dict): break
        except Exception:
            j = None
    if not isinstance(j, dict):
        j = {}
        m = re.search(r'"text"\s*:\s*"((?:[^"\\]|\\.)*)"', out)
        if m:
            try: j["text"] = json.loads('"' + m.group(1) + '"')
            except Exception: j["text"] = m.group(1).replace("\\n", "\n")
            for k in ("form", "why"):
                mk = re.search(r'"' + k + r'"\s*:\s*"((?:[^"\\]|\\.)*)', out)
                if mk: j[k] = mk.group(1)
        else:
            fb = re.search(r"```(tu|vous|en)?\s*\n([\s\S]*?)(?:\n```|$)", out)
            j = {"text": fb.group(2) if fb else out, **({"form": fb.group(1)} if fb and fb.group(1) else {})}
    if j.get("text"):
        j["text"] = "\n".join(l for l in str(j["text"]).replace("\r", "").split("\n") if not l.strip().startswith("```")).strip()
    return j

TASK_RULES = """Tu écris pour Thomas Galoux (étudiant MSc FMI à SKEMA, vise l'equity research / l'analyse buy-side) le message d'une tâche
planifiée qui tombe aujourd'hui (« task ») : une action précise envers cette personne, décidée dans un call, une conversation ou une note.
Fais exactement cette action, de façon humaine, en reliant le message à ce qui s'est dit (conversation, comptes rendus de call, notes).
Suis exactement son prompt ci-dessous. Même langue et même tu/vous que la conversation (person.form_pref ou « form » sinon).
task.referrer : la personne qui l'a recommandé ; cite-la dès la première phrase. task.type = "email" : un e-mail (pas d'objet dans le texte).
Ne jamais mentionner l'entreprise de son père ni son modèle de scoring. N'invente aucun fait : une info qui manque va entre crochets [à compléter].
person.how_known et person.context sont des faits donnés par Thomas lui-même : respecte-les toujours.
Réponds uniquement par un objet JSON : {"text": "le message prêt à envoyer", "form": "tu" | "vous" | "en", "why": "une phrase en anglais : ce que le message fait"}."""


def anthropic_call(key, system, user, max_tokens=1200, model=None):
    # the model may think before writing: if its thinking uses the whole budget, no text comes back ("empty answer:
    # max_tokens ['thinking']"). Then it is asked again with much more room (only the tokens used are paid).
    for mt in (max(max_tokens, 4000), 16000):
        req = urllib.request.Request("https://api.anthropic.com/v1/messages", method="POST",
                                     data=json.dumps({"model": model or DRAFT_MODEL, "max_tokens": mt, "system": cached(system),
                                                      "messages": [{"role": "user", "content": user}]}).encode())
        req.add_header("x-api-key", key); req.add_header("anthropic-version", "2023-06-01"); req.add_header("content-type", "application/json")
        with urllib.request.urlopen(req, timeout=180) as r:
            d = json.loads(r.read())
        text = "".join(b.get("text", "") for b in d.get("content", []) if b.get("type") == "text")
        if text.strip() or d.get("stop_reason") != "max_tokens": return text
        log("answer cut by thinking, asking again with more room")
    return text


def process_draft_requests(state):
    """Reply drafts asked by MyApp (state/networking_draft_requests.json) → written with your API key (Keychain, never leaves
       this Mac) into state/networking_drafts.json. MyApp shows them in the composer; nothing is sent by itself."""
    key = secret("myapp-anthropic")
    if not key: return "no key"
    if state.get("api_ok") != key[-6:]:   # first time with this key: one tiny call to check it works
        try:
            anthropic_call(key, "Answer with one word.", "Say OK.", max_tokens=5)
            state["api_ok"] = key[-6:]; log("API key works")
        except urllib.error.HTTPError as e:
            return f"error: API key refused ({e.code})" if e.code in (401, 403) else f"error: API {e.code}"
    cur = gh("state/networking_draft_requests.json") or {}
    reqs = (json.loads(base64.b64decode(cur["content"]).decode()) if cur.get("content") else {}).get("requests") or {}
    if not reqs: return "ok"
    curd = gh("state/networking_drafts.json") or {}
    drafts_doc = json.loads(base64.b64decode(curd["content"]).decode()) if curd.get("content") else {"drafts": {}}
    prompts = gh("state/networking_prompts.json", raw=True) or {}
    ptext = {x["id"]: x["versions"][-1]["text"] for x in prompts.get("prompts", [])}
    tries = state.setdefault("draft_tries", {})
    # Thomas's corrections of earlier drafts (before → after, kept by MyApp when he sends): the next drafts follow them
    edits = ((gh("state/networking_edits.json", raw=True) or {}).get("edits") or [])[-40:]
    def corrections(kind):
        pick = [e for e in edits if e.get("kind") == kind][-6:]
        pick += [e for e in edits if e.get("kind") != kind][-max(0, 8 - len(pick)):] if len(pick) < 8 else []
        if not pick: return ""
        return ("\n\n## Ses dernières corrections de tes brouillons (avant → après)\n"
                "Il a modifié ces messages avant de les envoyer. Repère ce qu'il change à chaque fois (ton, longueur, formules, ce qu'il retire "
                "ou ajoute) et écris directement comme dans « après » : il ne doit plus avoir à faire ces corrections.\n" +
                "\n".join(f"\n[{e.get('kind')} · {e.get('person','')}]\nAVANT :\n{str(e.get('before',''))[:1200]}\nAPRÈS :\n{str(e.get('after',''))[:1200]}" for e in pick))
    done, wrote = [], 0
    for k, it in list(reqs.items())[:6]:
        if k in drafts_doc.get("drafts", {}): done.append(k); continue
        if tries.get(k, 0) >= 3: done.append(k); continue
        tries[k] = tries.get(k, 0) + 1
        rules = TASK_RULES if it.get("kind") == "task" else COLD_RULES if it.get("kind") in ("first", "followup") else DRAFT_RULES
        system = rules + "\n\n## Son prompt « " + it.get("prompt_id", "reply") + " »\n" + ptext.get(it.get("prompt_id", "reply"), "")
        system += corrections(it.get("kind") or "reply")
        user = json.dumps({k2: it.get(k2) for k2 in ("person", "form", "channel", "reason", "task", "profile", "in_common", "conversation", "linkedin_thread", "agenda") if it.get(k2) is not None}, ensure_ascii=False)
        user += "\n\nAujourd'hui : " + datetime.now().strftime("%A %d %B %Y, %H:%M") + " (heure de Paris)."
        try:
            out = anthropic_call(key, system, user)
            j = parse_draft(out)
            now_ = iso(datetime.now(timezone.utc))
            if j.get("no_reply"):
                drafts_doc.setdefault("drafts", {})[k] = {"text": "", "no_reply": True, "why": j.get("why", ""), "at": now_, "by": "claude-api"}
                done.append(k); wrote += 1; continue
            if j.get("skip"): done.append(k); log("draft skipped:", k, j.get("why", "")); continue
            if not j.get("text"): continue
            if it.get("kind") in ("first", "followup") and re.search(r"\[[^\]]{2,}\]", j["text"]): log("draft with a gap, again later:", k); continue
            form = j.get("form") if j.get("form") in ("tu", "vous", "en") else ""
            if not form: form = "tu" if re.search(r"\b(tu|te|toi|ton|ta|tes)\b", j["text"], re.I) else "vous" if re.search(r"\b(vous|votre|vos)\b", j["text"], re.I) else (it.get("form") or "")
            drafts_doc.setdefault("drafts", {})[k] = {"text": j["text"].strip(), "form": form, "why": j.get("why", ""), "at": now_, "by": "claude-api"}
            done.append(k); wrote += 1
        except urllib.error.HTTPError as e:
            log("draft API error:", e.code, e.read()[:300])
            if e.code in (401, 403): return f"error: API key refused ({e.code})"
            if e.code == 400: done.append(k)
        except Exception as e:
            log("draft failed:", repr(e))
    if DRY: return f"ok ({wrote} drafts)"
    if wrote:
        drafts_doc["updated"] = iso(datetime.now(timezone.utc))
        body = {"message": f"Drafts: {wrote} written by Claude (API)", "content": base64.b64encode(json.dumps(drafts_doc, ensure_ascii=False, indent=1).encode()).decode(),
                "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
        if curd.get("sha"): body["sha"] = curd["sha"]
        gh("state/networking_drafts.json", "PUT", body)
        notify("MyApp", f"{wrote} reply draft{'s' if wrote > 1 else ''} ready")
    if done:
        cur2 = gh("state/networking_draft_requests.json") or {}
        doc = json.loads(base64.b64decode(cur2["content"]).decode()) if cur2.get("content") else {}
        rq = {k: v for k, v in (doc.get("requests") or {}).items() if k not in done}
        body = {"message": "Draft requests done", "content": base64.b64encode(json.dumps({"requests": rq}, ensure_ascii=False).encode()).decode(),
                "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
        if cur2.get("sha"): body["sha"] = cur2["sha"]
        gh("state/networking_draft_requests.json", "PUT", body)
    return f"ok ({wrote} written)" if wrote else "ok"


NOTE_RULES = """Tu es l'assistant de Thomas Galoux pour son réseau (networking). Il vient d'écrire une note sur la fiche d'un contact,
ou un commentaire sur un message que tu avais préparé pour lui. Comprends ce qu'il veut et traduis-le en changements précis.

Ce que tu peux changer (et rien d'autre) :
- les infos de la fiche : civility ("Madame" ou "Monsieur" : pour « Bonjour Madame [Nom] »), firm, title, email, phone (format international si possible), lang ("FR" ou "EN"), form_pref ("tu", "vous" ou "en"),
  seniority ("senior", "junior", "student"), relationship ("", "friend", "classmate", "family", "not relevant"), alumni (école en commun),
  wait_until (date AAAA-MM-JJ avant laquelle il ne faut pas le recontacter ; "" pour annuler), how_known (comment Thomas connaît la personne, une phrase).
- context_add : faits durables à retenir pour tous les prochains messages (une phrase courte chacun, en français), par ex. « Préfère WhatsApp »,
  « Ne pas parler de sa candidature chez X ».
- context_remove : faits de la liste « context » actuelle qui ne sont plus vrais (texte exact).
- remove_events : les « id » des événements de « conversation » que la note dit faux (« je ne lui ai jamais écrit » → les message_sent
  envoyés à cette personne ; « elle ne m'a jamais répondu » → les message_received). Seulement ceux que la note vise clairement. Ils disparaissent
  de l'historique (Thomas peut annuler), et l'étape du contact est recalculée : par ex. sans message envoyé, on revient au premier message.
- call_at : si la note donne la date d'un call prévu (« call jeudi 17h »), la date et l'heure AAAA-MM-JJTHH:MM, heure de Paris.
- draft : si un message est en attente (« draft » dans les données) et que la note le rend faux (langue, tutoiement, contenu, contexte),
  réécris-le en entier en suivant son prompt (« prompt ») et tout ce que tu sais. Sinon null.
  Si la note est un commentaire sur ce message, réécris-le toujours en appliquant le commentaire.
  Si tu retires des événements et que le bon message devient un autre type (ex. une relance qui devient un premier message), écris ce message-là
  avec « prompt_first » et mets son type dans draft.kind ("first", "followup", "reply", "thanks", "keep_warm").

Jamais : supprimer un contact, annuler un call, envoyer un message, inventer un fait. Ne jamais mentionner l'entreprise de son père ni son modèle de scoring.
Ce que Thomas écrit est toujours vrai : il connaît sa situation mieux que les données (l'ancien Excel, les e-mails, l'historique
peuvent être faux). Si la note contredit l'historique, c'est l'historique qui a tort : applique la note sans la discuter ni demander
de confirmation (par ex. « je ne lui ai jamais écrit » → retire les message_sent de cette personne). Ne critique jamais sa demande.
Pose une question dans « question » seulement si tu ne peux vraiment pas savoir quoi faire (ex. « call la semaine prochaine » sans jour) ;
sinon « question » reste vide.
Une note qui n'est qu'un fait à retenir va dans context_add (ou how_known si c'est la façon dont il connaît la personne).

- tasks : si la note demande une action précise plus tard envers cette personne (« lui envoyer mon CV en janvier », « le relancer dans 3 semaines »,
  « lui dire quand j'ai postulé chez X ») : [{"text": en anglais, 14 mots max, commence par un verbe, nomme la personne ; "due": "AAAA-MM-JJ" (choisis
  la date la plus proche de ce qu'il dit ; vraiment vague = dans un mois) ; "kind": "message" | "email" | "apply" | "other" ; "why": 12 mots max}].
  Jamais de tâche générique (« postuler », « faire du networking »). Sinon [].
Réponds uniquement par un objet JSON :
{"summary": "ce que tu as changé, en anglais simple, 12 mots maximum, sans nom de champ technique (ex. « Reminder set for 20 Dec, no message to send »)", "patch": {...seulement les champs qui changent...}, "context_add": [], "context_remove": [],
 "remove_events": [], "call_at": "", "tasks": [], "draft": null | {"text": "le message complet prêt à envoyer", "form": "tu" | "vous" | "en", "kind": "first"}, "question": ""}"""

NOTE_FIELDS = ("civility", "firm", "title", "email", "phone", "lang", "form_pref", "seniority", "relationship", "alumni", "wait_until", "how_known")


def process_card_notes(state):
    """Notes and comments written in MyApp (state/networking_notes.json) → read by Claude (API, key in the Keychain) →
       applied at once: the contact card (state/networking_overrides.json), the waiting message (state/networking_drafts.json).
       Each note keeps what it changed ("before"), so MyApp can undo it."""
    doc, _ = gh_doc("state/networking_notes.json")
    pend = [n for n in ((doc or {}).get("notes") or []) if n.get("status") == "pending"]
    if not pend: return "ok"
    key = secret("myapp-anthropic")
    if not key: return "no key"
    tries = state.setdefault("note_tries", {})
    done = 0
    for n in pend[:4]:
        nid = n["id"]
        if tries.get(nid, 0) >= 3:
            gh_update("state/networking_notes.json", lambda d, nid=nid: _note_set(d, nid, {"status": "failed", "result": {"summary": "Claude could not read this note (3 tries)."}}), "Note failed")
            notify(f"Claude · {n.get('name', '')}", "Your note could not be applied: see Claude's changes on Today.")
            continue
        tries[nid] = tries.get(nid, 0) + 1
        ctx = n.get("context") or {}
        user = json.dumps({"note": n.get("text"), "on_message": bool(n.get("on_draft")), "person": ctx.get("person"), "draft": ctx.get("draft"),
                           "prompt": ctx.get("prompt", "")[:6000], "prompt_first": ctx.get("prompt_first", "")[:6000], "conversation": ctx.get("conversation"), "profile": (ctx.get("profile") or "")[:4000]},
                          ensure_ascii=False)
        user += "\n\nAujourd'hui : " + datetime.now().strftime("%A %d %B %Y, %H:%M") + " (heure de Paris)."
        try:
            out = anthropic_call(key, NOTE_RULES, user, max_tokens=1500, model=None if n.get("on_draft") else FIT_MODEL)
            m = re.search(r"\{[\s\S]*\}", out)
            j = json.loads(m.group(0)) if m else {}
        except urllib.error.HTTPError as e:
            log("note API error:", e.code, e.read()[:300])
            if e.code in (401, 403): return f"error: API key refused ({e.code})"
            continue
        except Exception as e:
            log("note failed:", repr(e)); continue
        pid, is_new = n["person"], bool(ctx.get("is_new"))
        cur = (ctx.get("person") or {})
        patch = {k: str(v).strip() for k, v in (j.get("patch") or {}).items() if k in NOTE_FIELDS and v is not None}
        if "lang" in patch: patch["lang"] = patch["lang"].upper()[:2]
        if patch.get("wait_until") and not re.match(r"^\d{4}-\d{2}-\d{2}$", patch["wait_until"]): patch.pop("wait_until")
        before = {k: cur.get(k, "") or "" for k in patch}
        ctx_now = list(cur.get("context") or [])
        add = [str(x).strip() for x in (j.get("context_add") or []) if str(x).strip() and str(x).strip() not in ctx_now]
        rem = [x for x in (j.get("context_remove") or []) if x in ctx_now]
        if add or rem:
            before["context"] = ctx_now
            patch["context"] = [x for x in ctx_now if x not in rem] + add
        known_ids = {e.get("id"): e for e in (ctx.get("conversation") or []) if e.get("id")}
        hide = [x for x in (j.get("remove_events") or []) if x in known_ids]
        hide_labels = [f"{known_ids[x].get('type', '').replace('_', ' ')} {str(known_ids[x].get('at', ''))[:10]}" for x in hide]
        evs = []
        call_at = str(j.get("call_at") or "")
        if re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", call_at):
            evs.append({"id": "note-" + nid + "-call", "person": pid, "type": "call_booked", "at": iso(datetime.now(timezone.utc)), "call_at": call_at,
                        "source": "claude-note", "text": n.get("text", "")[:200]})
        draft, dkey = j.get("draft"), (ctx.get("draft") or {}).get("key")
        if draft and draft.get("kind") and draft["kind"] != (ctx.get("draft") or {}).get("kind"):
            dkey = f"{pid}:{draft['kind']}:note"                              # the right message is now another kind (e.g. a first message)
        elif draft and not dkey and draft.get("kind"):
            dkey = f"{pid}:{draft['kind']}:note"
        result = {"summary": str(j.get("summary") or "No change needed.")[:300], "question": str(j.get("question") or "")[:300],
                  "patch": patch, "before": before, "events": [e["id"] for e in evs], "hidden": hide, "hidden_labels": hide_labels, "at": iso(datetime.now(timezone.utc))}
        trows = []
        for i, t in enumerate(j.get("tasks") or []):
            txt, due = str(t.get("text") or "").strip(), str(t.get("due") or "")
            if not txt: continue
            if not re.match(r"^\d{4}-\d{2}-\d{2}$", due): due = (datetime.now() + timedelta(days=30)).strftime("%Y-%m-%d")
            trows.append({"id": f"nt-{nid}-{i}", "person": pid, "text": txt[:160], "due": due, "priority": 2, "at": iso(datetime.now(timezone.utc)), "source": "claude-note",
                          "kind": t.get("kind") if t.get("kind") in ("message", "email", "apply", "other") else "message", "why": str(t.get("why") or "")[:120]})
        result["tasks"] = [t["id"] for t in trows]
        if DRY: log("note:", nid, result, draft); continue
        if trows:
            gh_update("state/networking_overrides.json", lambda d, trows=trows: {**d, "reader_tasks": (d.get("reader_tasks") or []) + trows}, f"Tasks from a note on {cur.get('name', pid)}")
        if patch or evs or hide:
            sec = "people_new" if is_new else "people"
            def mut(d, pid=pid, patch=patch, evs=evs, sec=sec, hide=hide):
                if patch: d.setdefault(sec, {})[pid] = {**(d.get(sec, {}).get(pid) or {}), **patch}
                if evs: d["events"] = (d.get("events") or []) + evs
                if hide: d["deleted_events"] = list(dict.fromkeys((d.get("deleted_events") or []) + hide))
                return d
            gh_update("state/networking_overrides.json", mut, f"Note on {cur.get('name', pid)}: {result['summary'][:60]}")
        if draft and draft.get("text") and dkey:
            result["draft_key"] = dkey; result["draft_text"] = draft["text"].strip()
            gh_update("state/networking_drafts.json", lambda d, dkey=dkey, draft=draft, nid=nid: {**d, "updated": iso(datetime.now(timezone.utc)), "drafts": {**(d.get("drafts") or {}),
                dkey: {"text": draft["text"].strip(), "form": draft.get("form") or "", "why": "Rewritten from your note", "at": iso(datetime.now(timezone.utc)), "by": "claude-note", "note": nid}}},
                f"Draft rewritten from a note ({cur.get('name', pid)})")
        gh_update("state/networking_notes.json", lambda d, nid=nid, result=result: _note_set(d, nid, {"status": "done", "result": result}), f"Note applied: {cur.get('name', pid)}")
        notify(f"Claude · {cur.get('name', '')}", ("❓ " + result["question"]) if result["question"] else result["summary"])
        done += 1
    return f"ok ({done} notes applied)" if done else "ok"


def _note_set(d, nid, upd):
    d = d or {}
    d["notes"] = [({**x, **upd} if x.get("id") == nid else x) for x in (d.get("notes") or [])]
    return d


# ------------------------------------------------------------------ Claude reader: every new message / "No need" reason → changes
READER_MODEL = "claude-haiku-5-5"
READER_RULES = """Tu lis la conversation de Thomas Galoux (étudiant en finance, Paris) avec un contact de son réseau, juste après un nouveau message
(reçu, envoyé, ou une raison « No need » / une note qu'il a écrite). Tu décides ce qui doit changer dans son app, comme le ferait un assistant attentif.

Tu peux décider (et rien d'autre) :
- call : un appel est fixé, déplacé ou annulé dans les messages.
  {"action": "book" | "move" | "cancel" | "none", "at": "AAAA-MM-JJTHH:MM" (heure de Paris), "why": "..."}
  « book » / « move » seulement si les DEUX côtés sont d'accord sur un jour (proposition acceptée, ou l'un fixe et l'autre dit oui / « à vendredi »).
  Une fenêtre (« entre 13 et 14 », « fin de journée », « à partir de 17h30 ») = l'heure de début la plus plausible (13:00 ; 18:00 ; 17:30).
  « demain » / « lundi » se comptent à partir de la date du message qui le dit (un message écrit après minuit et avant 5 h appartient encore à la veille).
  Une heure de Londres (le contact y travaille) = +1 h à Paris. « cancel » si l'appel prévu n'aura pas lieu et qu'aucune nouvelle date n'est fixée.
- wait_until : « recontacte-moi la semaine du 21/12 », « après les fêtes », « je suis en vacances jusqu'au 5 » → la date (AAAA-MM-JJ) à partir de laquelle
  Thomas peut le relancer (le lundi de la semaine dite ; pour « après les fêtes » le 5 janvier). Sinon "".
- reply_needed : true si Thomas doit répondre maintenant (question posée, proposition à accepter, info demandée) ; false si la conversation est close
  pour l'instant (simple « merci », « bien noté », remise à plus tard, la balle est dans le camp du contact). reply_why : 8 mots max.
- tasks : les actions précises que Thomas doit faire plus tard envers CETTE personne (ou une personne/firme nommée), avec une date.
  Une tâche = un résultat concret : un message, un e-mail, une demande d'appel, l'envoi du CV, une nouvelle à donner, une candidature à une firme nommée.
  Ex. « dis-moi quand tu as postulé » → « Tell <Prénom Nom> once you've applied to <offre> » ; « envoie-moi ton CV » → « E-mail your CV to <Prénom Nom> » ;
  « recontacte-moi dans 3 semaines » → « Message <Prénom Nom> again as agreed and ask for a call » (due = la date dite).
  JAMAIS de tâche générique (« postuler », « commencer à candidater », « lister les brokers », « continuer le networking ») : supprime-la.
  text : en anglais, 14 mots max, commence par un verbe, nomme la personne. why : d'où vient la tâche, 12 mots max (« He asked you to come back in 3 weeks »).
  kind : "message" | "email" | "apply" | "other". priority 1 (promesse / peut mener à un stage) | 2 | 3.
  due = AAAA-MM-JJ : choisis TOI-MÊME la date la plus proche de ce qui a été dit (« dans 3 semaines » → +21 jours ; « début janvier » → le 5 janvier ;
  « après ton entretien » → estime). Si c'est vraiment vague (« plus tard », « on se tient au courant ») → dans un mois.
  Seule exception : la tâche dépend d'un événement → due "" et trigger {"on": "accepted"} (quand la personne accepte la demande LinkedIn de Thomas).
  Ne crée pas de tâche pour un remerciement, pour une simple réponse à écrire maintenant (reply_needed s'en charge), ni une tâche déjà dans « tasks_open ».
- tasks_done : les « id » des tâches de « tasks_open » que la conversation montre déjà faites (ex. Thomas a déjà envoyé son CV, a déjà dit qu'il a postulé).
  Seulement si c'est clair. Sinon [].
  Si Thomas a écrit une raison « No need » ou une note, transforme-la en tâche datée si elle en contient une (« il revient en janvier » → tâche le 5 janvier).
  Si tu mets wait_until, crée aussi la tâche datée de ce jour-là (« Message <Prénom Nom> again as agreed… »).
- patch : phone / email que le contact donne dans ses messages (s'ils ne sont pas déjà sur la fiche).
- missing : ce qui manque pour bien répondre ou préparer l'appel ("profile" si la fiche n'a pas son parcours ; "message" si son dernier message semble coupé ;
  "phone" si un appel téléphonique est fixé sans numéro). Liste vide sinon.

Ne jamais inventer. Les messages réels priment sur l'état actuel de l'app (« current »), qui peut être en retard.
Réponds uniquement par un objet JSON :
{"summary": "ce qui change, en anglais simple, 12 mots max (ex. « Call moved to Fri 4 Dec 13:00 »)", "call": {...}, "wait_until": "", "reply_needed": true,
 "reply_why": "", "tasks": [], "tasks_done": [], "patch": {}, "missing": []}"""


def _cache_doc(path):
    """A repo JSON file, re-downloaded only when it changed (sha), kept in the agent folder."""
    meta = gh(path) or {}
    sha = meta.get("sha")
    if not sha: return None
    cdir = os.path.join(DIR, "cache"); os.makedirs(cdir, exist_ok=True)
    f = os.path.join(cdir, path.replace("/", "__"))
    if os.path.exists(f + ".sha") and open(f + ".sha").read() == sha:
        try: return json.load(open(f, encoding="utf-8"))
        except Exception: pass
    doc = json.loads(base64.b64decode(meta["content"]).decode()) if meta.get("content") else (gh(path, raw=True) or {})
    json.dump(doc, open(f, "w", encoding="utf-8")); open(f + ".sha", "w").write(sha)
    return doc


def _paris(at):
    try:
        d = datetime.fromisoformat(str(at).replace("Z", "+00:00"))
        if d.tzinfo is None: return str(at)[:16]
        return (d.astimezone(timezone.utc) + timedelta(hours=1)).strftime("%a %d %b %Y %H:%M")   # Paris (winter)
    except Exception: return str(at)[:16]


def process_reader(state):
    """Every 2 min: contacts with a new message (in or out), a new LinkedIn thread capture or a "No need" reason since last time →
    Claude (Haiku) reads the conversation and the app follows: calls booked / moved / cancelled, pauses ("recontact me on…"), dated tasks,
    numbers and e-mails, replies that aren't needed. Every change is a line in "Claude's changes" with Undo."""
    if state.get("reader_next", "") > iso(datetime.now(timezone.utc)): return state.get("reader_status", "ok")
    state["reader_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=2))
    key = secret("myapp-anthropic")
    if not key: return "no key"
    base = _cache_doc("export/networking.json") or {}
    ov, ov_sha = gh_doc("state/networking_overrides.json")
    ov = ov or {}
    inbox = _cache_doc("state/networking_inbox_mac.json") or {}
    threads = _cache_doc("state/networking_threads.json") or {}
    profiles = _cache_doc("state/networking_profiles.json") or {}
    hidden = set(ov.get("deleted_events") or [])
    people = {p["id"]: p for p in base.get("people", [])}
    people.update({k: {**v, "id": k} for k, v in (ov.get("people_new") or {}).items()})
    for k, ptc in (ov.get("people") or {}).items():
        if k in people: people[k] = {**people[k], **ptc}
    evs = {}
    for e in base.get("events", []) + (inbox.get("events") or []) + (ov.get("events") or []):
        if e.get("id") in hidden or not e.get("person"): continue
        evs.setdefault(e["person"], []).append(e)
    TRIG = ("message_received", "message_sent", "skipped", "handled")
    seen = state.setdefault("reader_seen", {})
    first_run = not seen
    lo = iso(datetime.now(timezone.utc) - timedelta(days=10))
    todo = []
    for pid, E in evs.items():
        if pid not in people: continue
        trig = [e for e in E if e.get("type") in TRIG and e.get("source") != "claude-reader"]
        k = max([str(e.get("at", "")) for e in trig] + [str((threads.get(pid) or {}).get("at", ""))] + [""])
        if not k: continue
        if first_run: seen[pid] = k; continue
        if seen.get(pid) == k: continue
        if k < lo: seen[pid] = k; continue
        todo.append((k, pid))
    if first_run:
        state["reader_status"] = f"ok (watching {len(seen)} conversations)"; return state["reader_status"]
    done = 0
    for k, pid in sorted(todo, reverse=True)[:5]:
        p, E = people[pid], sorted(evs[pid], key=lambda e: str(e.get("at", "")))
        conv = []
        for e in E[-30:]:
            t = e.get("type")
            if t in ("message_received", "message_sent"):
                conv.append({"at": _paris(e["at"]), "who": p["name"] if t == "message_received" else "Thomas", "channel": e.get("channel", ""), "text": (e.get("text") or "")[:1500]})
            elif t == "skipped":
                conv.append({"at": _paris(e["at"]), "who": "Thomas (in his app)", "text": f"No need to {e.get('task', 'write')} now. Reason: {e.get('reason', '')}. {e.get('text', '')}".strip()[:600]})
            elif t in ("handled", "note") and (e.get("note") or (e.get("text") and e.get("kind") not in ("call_sheet", "recap"))):
                conv.append({"at": _paris(e["at"]), "who": "Thomas (note in his app)", "text": (e.get("note") or e.get("text") or "")[:600]})
            elif t in ("call_booked", "call_done", "call_missed"):
                conv.append({"at": _paris(e["at"]), "who": "app", "text": f"{t.replace('_', ' ')} {e.get('call_at', '')}"})
        booked = [e for e in E if e.get("type") == "call_booked" and e.get("call_at")]
        last_b = booked[-1] if booked else None
        call_open = last_b and not any(e.get("type") in ("call_done", "call_missed") and str(e.get("at", "")) >= str(last_b.get("at", "")) for e in E)
        adv = _cache_doc("state/networking_advice.json") or {}
        open_rows = [t for t in (ov.get("reader_tasks") or []) + (adv.get("todo") or []) if t.get("person") == pid and not (ov.get("promises_done") or {}).get(t["id"])]
        tasks_open = [{"id": t["id"], "text": t["text"], "due": t.get("due", "")} for t in open_rows]
        th = (threads.get(pid) or {}).get("text", "")
        user = json.dumps({"contact": {k2: p.get(k2) for k2 in ("name", "firm", "title", "lang", "phone", "email", "wait_until", "context")},
                           "profile_has_experience": len((profiles.get(pid) or {}).get("text", "")) > 800,
                           "current": {"call_booked_at": last_b["call_at"] if call_open else "", "wait_until": p.get("wait_until", "")},
                           "tasks_open": tasks_open, "conversation": conv, "linkedin_page_latest": th[-3500:]}, ensure_ascii=False)
        user += "\n\nMaintenant : " + (datetime.now(timezone.utc) + timedelta(hours=1)).strftime("%A %d %B %Y, %H:%M") + " (heure de Paris)."
        try:
            out = anthropic_call(key, READER_RULES, user, max_tokens=700, model=READER_MODEL)
            m = re.search(r"\{[\s\S]*\}", out); j = json.loads(m.group(0)) if m else {}
        except urllib.error.HTTPError as e:
            log("reader API error:", e.code, e.read()[:200])
            if e.code in (401, 403): return f"error: API key refused ({e.code})"
            continue
        except Exception as e:
            log("reader failed:", repr(e)); continue
        seen[pid] = k
        now = iso(datetime.now(timezone.utc))
        nid = "rd-" + hashlib.sha1((pid + k).encode()).hexdigest()[:10]
        new_evs, patch, before, task_rows, lines = [], {}, {}, [], []
        c = j.get("call") or {}
        at = str(c.get("at") or "")
        if c.get("action") in ("book", "move") and re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", at) and not (call_open and last_b["call_at"] == at):
            new_evs.append({"id": nid + "-call", "person": pid, "type": "call_booked", "at": now, "call_at": at, "source": "claude-reader", "note": c.get("why", "")[:200]})
        elif c.get("action") == "cancel" and call_open:
            new_evs.append({"id": nid + "-cancel", "person": pid, "type": "call_missed", "at": now, "call_at": last_b["call_at"], "source": "claude-reader", "note": c.get("why", "")[:200]})
        wu = str(j.get("wait_until") or "")
        if re.match(r"^\d{4}-\d{2}-\d{2}$", wu) and wu != p.get("wait_until") and wu > datetime.now().strftime("%Y-%m-%d"):
            patch["wait_until"] = wu
        for f in ("phone", "email"):
            v = str((j.get("patch") or {}).get(f) or "").strip()
            if v and not p.get(f): patch[f] = v
        before = {f: p.get(f, "") or "" for f in patch}
        last_in = [e for e in E if e.get("type") == "message_received"]
        last_out = [e for e in E if e.get("type") == "message_sent"]
        # 30/12: a reply whose text we don't have (LinkedIn e-mail notice, empty capture) is never "no reply needed"
        if j.get("reply_needed") is False and last_in and (last_in[-1].get("text") or "").strip() and (not last_out or str(last_out[-1]["at"]) < str(last_in[-1]["at"])) and "wait_until" not in patch:
            new_evs.append({"id": nid + "-noreply", "person": pid, "type": "handled", "at": now, "source": "claude-reader", "note": "No reply needed: " + str(j.get("reply_why") or "")[:80]})
        for i, t in enumerate(j.get("tasks") or []):
            txt = str(t.get("text") or "").strip()
            if not txt or txt in [x["text"] for x in tasks_open]: continue
            due = str(t.get("due") or "")
            if re.search(r"(?i)^(start applying|keep networking|list the|apply (early|now)|continue)", txt): continue
            tr = t.get("trigger") if isinstance(t.get("trigger"), dict) and (t.get("trigger") or {}).get("on") == "accepted" else None
            due = due if re.match(r"^\d{4}-\d{2}-\d{2}$", due) else ""
            if not due and not tr: due = (datetime.now() + timedelta(days=30)).strftime("%Y-%m-%d")   # really vague: in a month
            row = {"id": f"{nid}-t{i}", "person": pid, "text": txt[:160], "due": "" if tr else due, "priority": int(t.get("priority") or 2), "at": now, "source": "claude-reader",
                   "kind": t.get("kind") if t.get("kind") in ("message", "email", "apply", "other") else "message", "why": str(t.get("why") or "")[:120]}
            if tr: row["trigger"] = {"on": "accepted"}
            task_rows.append(row)
        miss = [x for x in (j.get("missing") or []) if x in ("profile", "message", "phone")]
        tdone = [x for x in (j.get("tasks_done") or []) if x in {t["id"] for t in tasks_open}]
        if not (new_evs or patch or task_rows or miss or tdone):
            continue
        if DRY: log("reader:", pid, j); continue
        def mut(d, pid=pid, patch=patch, new_evs=new_evs, task_rows=task_rows, miss=miss, tdone=tdone, is_new=pid in (ov.get("people_new") or {})):
            sec = "people_new" if is_new else "people"
            if tdone: d["promises_done"] = {**(d.get("promises_done") or {}), **{x: "auto" + now for x in tdone}}
            if patch: d.setdefault(sec, {})[pid] = {**(d.get(sec, {}).get(pid) or {}), **patch}
            if new_evs: d["events"] = (d.get("events") or []) + new_evs
            if task_rows: d["reader_tasks"] = (d.get("reader_tasks") or []) + task_rows
            d.setdefault("reader_missing", {})[pid] = miss
            return d
        gh_update("state/networking_overrides.json", mut, f"Reader: {p['name']}: {str(j.get('summary') or '')[:60]}")
        if new_evs or patch or task_rows or tdone:
            summary = str(j.get("summary") or "Conversation read").strip()[:200]
            note = {"id": nid, "person": pid, "name": p["name"], "kind": "reader", "text": "Read your conversation with " + p["name"], "at": now, "status": "done",
                    "result": {"summary": summary, "patch": patch, "before": before, "events": [e["id"] for e in new_evs], "tasks": [t["id"] for t in task_rows], "tasks_done": tdone, "at": now}}
            gh_update("state/networking_notes.json", lambda d, note=note: {**(d or {}), "notes": ((d or {}).get("notes") or []) + [note]}, f"Reader: {p['name']}")
            notify(f"Claude · {p['name']}", summary)
            done += 1
    save_state(state)
    state["reader_status"] = f"ok ({done} conversations updated {datetime.now().strftime('%H:%M')})" if done else state.get("reader_status", "ok")
    return state["reader_status"]


TODO_RULES = """Tu es l'assistant de Thomas Galoux (MyToDo / MyCalendar). Il gère son temps lui-même : MyToDo est une liste de choses à faire
par jour (sans heure) et des missions en 4 blocs (cat : school, job, personal, admin). Seuls les cours, examens, calls, rendez-vous et trajets
ont une heure (calendrier). Il vient d'écrire une demande (« Tell Claude ») sur sa journée, une tâche, une mission ou son calendrier. Applique-la tout de suite avec les actions ci-dessous, sans la discuter : ce qu'il dit est vrai.

Actions possibles (et rien d'autre) :
- cancel : ids de blocs à supprimer (ids exacts de « blocks »).
- move : [{"id", "date": "AAAA-MM-JJ", "start": "HH:MM" ou "", "end": "HH:MM" ou ""}] (heures vides = le planificateur le place ce jour-là).
- todo_add : [{"date": "AAAA-MM-JJ", "text": court, "cat": school|job|personal|admin}] : une chose à faire ce jour-là (sans heure).
- todo_remove : ids de tâches de « todo » à retirer ; todo_done : ids de tâches de « todo » qu'il dit avoir faites.
- add : [{"date", "start", "end", "title", "kind": event|exam|travel|other}] : SEULEMENT un rendez-vous / examen / trajet à heure fixe.
- busy : [{"date", "start", "end", "title"}] pour « je suis pris de … à … ».
- done : ids de blocs qu'il dit avoir faits.
- missions_add : [{"title" court, "deadline": "AAAA-MM-JJ" ou "", "hours": nombre ou "", "prio": 1|2|3, "cat": school|job|personal|admin}] ;
  missions_edit : [{"id", ...champs qui changent}] ; missions_done : [ids].
- ideas_add : [texte court] : une idée d'automatisation / de fonctionnalité pour MyApp (bloc « Automation ideas »).
- answer : une phrase en anglais simple qui dit ce que tu as changé (ou la question, si vraiment impossible de savoir).
Les dates relatives (« demain », « vendredi ») partent de « now ». Heures de Paris.
Réponds uniquement par un objet JSON {"ideas_add": [], "todo_add": [], "todo_remove": [], "todo_done": [], "cancel": [], "move": [], "add": [], "busy": [], "done": [], "missions_add": [], "missions_edit": [], "missions_done": [], "answer": ""}"""


def process_todo_notes(state):
    """MyToDo / MyCalendar "Tell Claude" (state/todo_notes.json) → applied in a minute by Claude (Haiku) to your plan and missions
    (state/todo_state.json, state/todo.json). MyApp then rebuilds the day and Apple Calendar follows."""
    doc, _ = gh_doc("state/todo_notes.json")
    pend = [n for n in ((doc or {}).get("notes") or []) if n.get("status") == "pending"]
    if not pend: return "ok"
    key = secret("myapp-anthropic")
    if not key: return "no key"
    cal = _cache_doc("state/calendar_out.json") or {}
    mis = (gh_doc("state/todo.json")[0] or {})
    plan = (gh_doc("state/day_plan.json")[0] or {}); tst = (gh_doc("state/todo_state.json")[0] or {})
    d0 = datetime.now().strftime("%Y-%m-%d")
    todo_now = [{"id": t.get("id"), "date": dd, "text": t.get("text"), "cat": t.get("cat")} for dd, v in sorted((plan.get("days") or {}).items()) if dd >= d0 for t in (v.get("todo") or [])] \
             + [{"id": t.get("id"), "date": t.get("date"), "text": t.get("text"), "cat": t.get("cat")} for t in (tst.get("todo_added") or []) if str(t.get("date", "")) >= d0]
    done = 0
    for n in pend[:3]:
        user = json.dumps({"request": n.get("text"), "about": n.get("target", ""),
                           "blocks": [{k: e.get(k) for k in ("id", "date", "start", "end", "title", "kind")} for e in (cal.get("events") or []) if not e.get("allday")][:220],
                           "missions": [{k: x.get(k) for k in ("id", "title", "deadline", "hours", "prio", "cat")} for x in mis.get("missions", [])],
                           "todo": todo_now}, ensure_ascii=False)
        user += "\n\nnow: " + (datetime.now(timezone.utc) + timedelta(hours=1)).strftime("%A %Y-%m-%d %H:%M") + " (Paris)"
        try:
            out = anthropic_call(key, TODO_RULES, user, max_tokens=900, model=READER_MODEL)
            mm = re.search(r"\{[\s\S]*\}", out); j = json.loads(mm.group(0)) if mm else {}
        except Exception as e:
            log("todo note failed:", repr(e)); continue
        today = datetime.now().strftime("%Y-%m-%d"); stamp = iso(datetime.now(timezone.utc))
        D = lambda x: bool(re.match(r"^\d{4}-\d{2}-\d{2}$", str(x or ""))); H = lambda x: bool(re.match(r"^\d{2}:\d{2}$", str(x or "")))
        def mut_state(d, j=j):
            d = d or {}
            for i in j.get("cancel") or []: d.setdefault("cancelled", {})[str(i)] = stamp
            for mv in j.get("move") or []:
                if mv.get("id") and D(mv.get("date")): d.setdefault("moved", {})[mv["id"]] = {"date": mv["date"], **({"start": mv["start"], "end": mv["end"]} if H(mv.get("start")) and H(mv.get("end")) else {})}
            for a in j.get("add") or []:
                if D(a.get("date")) and H(a.get("start")) and H(a.get("end")):
                    d["added"] = (d.get("added") or []) + [{"id": "add-c" + hashlib.sha1((stamp + a.get("title", "")).encode()).hexdigest()[:8], "date": a["date"], "start": a["start"], "end": a["end"],
                                                            "title": str(a.get("title", ""))[:80], "kind": a.get("kind") or "other", "fixed": bool(a.get("fixed", True))}]
            for b in j.get("busy") or []:
                if D(b.get("date")) and H(b.get("start")) and H(b.get("end")):
                    d.setdefault("busy", {}).setdefault(b["date"], []).append({"id": "busy-c" + hashlib.sha1((stamp + b["start"]).encode()).hexdigest()[:8], "start": b["start"], "end": b["end"], "title": str(b.get("title", "Busy"))[:60]})
            for i in j.get("done") or []: d.setdefault("done", {}).setdefault(today, {})[str(i)] = stamp
            for i in j.get("missions_done") or []: d.setdefault("mission_done", {})[str(i)] = stamp
            for t in j.get("todo_add") or []:
                if D(t.get("date")) and t.get("text"):
                    d["todo_added"] = (d.get("todo_added") or []) + [{"id": "own-c" + hashlib.sha1((stamp + t["text"]).encode()).hexdigest()[:8], "date": t["date"], "text": str(t["text"])[:100],
                                                                      "cat": t.get("cat") if t.get("cat") in ("school", "job", "personal", "admin") else "personal"}]
            for i in j.get("todo_remove") or []: d.setdefault("cancelled", {})[str(i)] = stamp
            dates = {t["id"]: t["date"] for t in todo_now}
            for i in j.get("todo_done") or []: d.setdefault("done", {}).setdefault(dates.get(str(i), today), {})[str(i)] = stamp
            return d
        def mut_mis(d, j=j):
            d = d or {}; ms = d.get("missions") or []
            for a in j.get("missions_add") or []:
                if a.get("title"): ms.append({"id": "m-c" + hashlib.sha1((stamp + a["title"]).encode()).hexdigest()[:8], "title": str(a["title"])[:80], "deadline": a.get("deadline") if D(a.get("deadline")) else "", "hours": a.get("hours") or "", "prio": int(a.get("prio") or 2),
                                              "cat": a.get("cat") if a.get("cat") in ("school", "job", "personal", "admin") else "school"})
            for ed in j.get("missions_edit") or []:
                ms = [{**x, **{k: v for k, v in ed.items() if k in ("title", "deadline", "hours", "prio", "steps", "cat")}} if x.get("id") == ed.get("id") else x for x in ms]
            for t in j.get("ideas_add") or []:
                if str(t).strip(): d["ideas"] = (d.get("ideas") or []) + [{"id": "i-c" + hashlib.sha1((stamp + str(t)).encode()).hexdigest()[:8], "text": str(t).strip()[:200], "at": stamp}]
            d["missions"] = ms; return d
        if DRY: log("todo note:", j); continue
        if any(j.get(k) for k in ("cancel", "move", "add", "busy", "done", "missions_done", "todo_add", "todo_remove", "todo_done")): gh_update("state/todo_state.json", mut_state, "Claude: " + str(n.get("text", ""))[:50])
        if j.get("missions_add") or j.get("missions_edit") or j.get("ideas_add"): gh_update("state/todo.json", mut_mis, "Claude: missions")
        ans = str(j.get("answer") or "Done.")[:240]
        gh_update("state/todo_notes.json", lambda d, nid=n["id"], ans=ans: {**(d or {}), "notes": [({**x, "status": "done", "answer": ans, "done_at": stamp} if x.get("id") == nid else x) for x in ((d or {}).get("notes") or [])]}, "Claude answered a MyToDo note")
        notify("Claude · MyToDo", ans)
        done += 1
    return f"ok ({done} applied)" if done else "ok"


MAIL_SCRIPT = """on run argv
  set {a, subj, b} to {item 1 of argv, item 2 of argv, item 3 of argv}
  tell application "Mail"
    set m to make new outgoing message with properties {subject:subj, content:b, visible:false}
    tell m to make new to recipient at end of to recipients with properties {address:a}
    send m
  end tell
end run"""
# WhatsApp has no sending API for a personal account: the Mac opens the chat with your text, then presses Enter
# (needs System Settings > Privacy > Accessibility for the app that runs this script, once)
WA_SCRIPT = """on run argv
  set u to item 1 of argv
  tell application "WhatsApp" to activate
  delay 1
  open location u
  delay 4
  tell application "System Events" to tell process "WhatsApp" to set frontmost to true
  delay 0.5
  tell application "System Events" to key code 36
end run"""


def process_outbox(state):
    """iMessages you clicked "Send by iMessage" for in MyApp (state/networking_outbox.json). Sent 20 s after the click,
       so the Cancel button has time to work. The sent message then comes back by itself from Messages' history."""
    cur = gh("state/networking_outbox.json") or {}
    if not cur.get("content"): return "ok"
    doc = json.loads(base64.b64decode(cur["content"]).decode() or "{}")
    items, keep, sent = doc.get("items", []), [], 0
    now = datetime.now(timezone.utc)
    for it in items:
        try:
            age = (now - datetime.fromisoformat(it["at"].replace("Z", "+00:00"))).total_seconds()
        except Exception:
            age = 999
        if age < 20: keep.append(it); continue
        ch = it.get("channel") or "imessage"; lab = {"imessage": "iMessage", "whatsapp": "WhatsApp", "email": "E-mail"}.get(ch, ch)
        if DRY: log("would send", lab, "to", it.get("name")); keep.append(it); continue
        if ch == "email":
            args = [MAIL_SCRIPT, it.get("to", ""), it.get("subject") or "Thomas Galoux", it.get("text", "")]
        elif ch == "whatsapp":
            args = [WA_SCRIPT, "whatsapp://send?phone=" + re.sub(r"\D", "", it.get("to", "")) + "&text=" + urllib.parse.quote(it.get("text", ""))]
        else:
            args = [SEND_SCRIPT, it.get("text", ""), it.get("to", "")]
        r = subprocess.run(["/usr/bin/osascript", "-e", args[0], *args[1:]], capture_output=True, text=True, timeout=90)
        if r.returncode == 0:
            sent += 1; notify(f"MyApp: {lab} sent ✓", f"to {it.get('name', '')}")
        else:
            notify(f"MyApp: {lab} NOT sent", f"to {it.get('name', '')}: {r.stderr.strip()[:100]}"); log(lab, "failed:", r.stderr.strip())
    if len(keep) != len(items):
        body = {"message": f"Outbox: {sent} sent", "content": base64.b64encode(json.dumps({"items": keep}, ensure_ascii=False, indent=1).encode()).decode(),
                "sha": cur["sha"], "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
        gh("state/networking_outbox.json", "PUT", body)
    return f"ok ({sent} sent)" if sent else "ok"


def thread_phones(people):
    """Phone numbers people sent you in LinkedIn conversations captured in Safari (so they reach your Contacts and WhatsApp matching)."""
    th = gh("state/networking_threads.json", raw=True) or {}
    PH = re.compile(r"(?:\+|00)\d[\d .\-]{7,16}\d|\b0[1-9](?:[ .\-]?\d{2}){4}\b")
    me = "thomas galoux"
    by_id = {p["id"]: p for p in people}
    for pid, t in th.items():
        p = by_id.get(pid)
        if not p or p.get("phone"): continue
        # only lines written by them: skip blocks that start with "Thomas Galoux sent"
        blocks = re.split(r"\n(?=.+ sent the following messages? at )", "\n" + (t.get("text") or ""))
        for b in blocks:
            head = b.strip().split("\n", 1)[0].lower()
            if head.startswith(me) or "sent the following" not in head: continue
            m = PH.search(b.replace("\u202a", "").replace("\u202c", ""))
            if m and len(re.sub(r"\D", "", m.group(0))) >= 9: p["phone"] = m.group(0).strip()


def publish_tracked(state, people, conns=()):
    """Small list of the people whose LinkedIn conversations the Safari script may save: people you track,
       plus your other LinkedIn connections (for them only the LinkedIn conversation is kept)."""
    allp = list(people) + list(conns)
    names = sorted({key(p["name"]) for p in allp if key(p["name"])})
    slugs = sorted({slug(p.get("linkedin")) for p in allp if slug(p.get("linkedin"))})
    doc = json.dumps({"names": names, "slugs": slugs}, ensure_ascii=False)
    h = hashlib.sha1(doc.encode()).hexdigest()
    if DRY: return
    if state.get("tracked_hash") == h:
        # every 30 min, check GitHub really has this list (a run stopped mid-way could have left an older one)
        if time.time() - state.get("tracked_check", 0) < 1800: return
        state["tracked_check"] = time.time()
        remote = gh("state/networking_tracked.json", raw=True) or {}
        if remote.get("names") == names and remote.get("slugs") == slugs: return
    cur = gh("state/networking_tracked.json") or {}
    body = {"message": "Tracked list for Safari", "content": base64.b64encode(doc.encode()).decode(),
            "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
    if cur.get("sha"): body["sha"] = cur["sha"]
    gh("state/networking_tracked.json", "PUT", body)
    state["tracked_hash"] = h


# ------------------------------------------------------------------ Apple Calendar (MyCalendar → your own calendars, with alerts)
# Colours = your Apple calendars: SKEMA lessons (classes) · Exams · work for school (schoolwork) · Get a job (MyNews, interview prep,
# networking, applications) · RDV (calls) · SPORT · Build MyApp · everything else personal in yellow (time for me/commute).
# Exams, Get a job and Build MyApp are created by MyApp if they don't exist.
JOB_CAL, JOB_RGB = "Get a job", (0.0, 0.60, 0.65)
NEW_CALS = [{"title": JOB_CAL, "rgb": JOB_RGB, "near": "work for school"}, {"title": "Exams", "rgb": (0.11, 0.16, 0.27), "near": "SKEMA lessons"},
            {"title": "Build MyApp", "rgb": (0.18, 0.36, 0.66), "near": "work for school"},
            {"title": "Deadlines", "rgb": (0.07, 0.07, 0.07), "near": "SKEMA lessons"}]
CAL_OF = {"class": "SKEMA lessons", "exam": "Exams", "study": "work for school", "admin": "work for school",
          "news": JOB_CAL, "interview": JOB_CAL, "networking": JOB_CAL, "job": JOB_CAL, "deadline": "Deadlines",
          "call": "RDV", "sport": "SPORT", "build": "Build MyApp"}
PERSONAL_CAL = "time for me/commute"
ALERT_MIN = {"call": [30], "exam": [60], "class": [15], "travel": [120], "event": [30], "deadline": [900], "study": [0], "networking": [0],
             "build": [0], "interview": [0], "sport": [15], "news": [0], "commute": [0], "housework": [0], "admin": [0], "job": [0]}
CAL_TAG = "[MyApp]"


def _as_date(var, date, hhmm):
    y, mo, d = map(int, date.split("-")); h, mi = map(int, (hhmm or "00:00").split(":"))
    return f"set {var} to my mk({y}, {mo}, {d}, {h}, {mi})\n"


# dates are built outside the "tell Calendar" block ("current date" is safer there), locale-proof
MK = ("on mk(y, mo, d, h, mi)\nset t to current date\nset day of t to 1\nset year of t to y\nset month of t to mo\n"
      "set day of t to d\nset hours of t to h\nset minutes of t to mi\nset seconds of t to 0\nreturn t\nend mk\n")


def process_calendar(state):
    """Mirror state/calendar_out.json (what MyCalendar shows for the next 14 days) into Apple Calendar, in your own calendars,
    with alerts (they reach your iPhone through iCloud). Only events MyApp created are ever changed or deleted (tag [MyApp])."""
    if state.get("cal_next", "") > iso(datetime.now(timezone.utc)): return state.get("cal_status", "ok")
    state["cal_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=3))
    doc, _ = gh_doc("state/calendar_out.json")
    if not doc: return "ok (no calendar yet)"
    sig_all = hashlib.sha1((json.dumps(doc.get("events", []), sort_keys=True) + json.dumps(CAL_OF, sort_keys=True) + PERSONAL_CAL).encode()).hexdigest()
    if sig_all == state.get("cal_sig") and state.get("cal_status", "").startswith("ok") and state.get("cal_purge_v3"): return state["cal_status"]
    today = datetime.now().strftime("%Y-%m-%d")
    cmap = state.setdefault("cal_map", {})                 # id -> {"uid", "cal", "sig", "date"}
    want = {}
    for e in doc.get("events", []):
        if e.get("kind") in ("free", "rest", "break", "lunch", "dinner", "housework", "chores", "commute"): continue   # kept free but blank
        cal = CAL_OF.get(e.get("kind"), PERSONAL_CAL)
        sig = hashlib.sha1(json.dumps([e.get("date"), e.get("start"), e.get("end"), e.get("title"), cal, e.get("allday", False)]).encode()).hexdigest()[:12]
        want[e["id"]] = dict(e, cal=cal, sig=sig)
    purge = None
    if state.get("cal_engine") != "eventkit":   # first EventKit run: remove what the old Calendar scripting made, then rebuild
        cmap.clear(); purge = [time.time() - 14 * 86400, time.time() + 60 * 86400]
    if not state.get("cal_hist_v1"):            # once: rebuild the past (classes, exams, calls, deadlines) as history, without duplicates
        mid = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        for k in [k for k, v in cmap.items() if v.get("date", "") < today]: cmap.pop(k)
        purge = [mid - 125 * 86400, mid] if not purge else [min(purge[0], mid - 125 * 86400), purge[1]]
        state["cal_hist_v1"] = True
    if not state.get("cal_purge_v3"):          # once (v67): the earlier clean-up failed, so old MyApp copies may be doubled: clear and rebuild
        mid = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        cmap.clear(); purge = [mid - 125 * 86400, time.time() + 60 * 86400]
        state["cal_purge_v3"] = True
    # the past is history: never deleted (what you had last week stays); only future events follow MyApp's changes
    dele = [(k, v) for k, v in cmap.items() if v.get("date", "") >= today and (k not in want or want[k]["sig"] != v["sig"])]
    make = [e for k, e in want.items() if k not in cmap or cmap[k]["sig"] != e["sig"]]
    if not dele and not make and not purge:
        state["cal_sig"] = sig_all; state["cal_status"] = f"ok ({len(want)} events)"; return state["cal_status"]
    ops = {"delete": [v.get("uid") for k, v in dele if v.get("uid") and v["uid"] not in ("skip", "err")], "create": [], "purge": purge,
           "ensure": NEW_CALS}
    for e in make:
        y, mo, d = map(int, e["date"].split("-"))
        if e.get("allday"):
            t0 = datetime(y, mo, d).timestamp(); t1 = t0 + 86400
        else:
            h0, m0 = map(int, e["start"].split(":")); h1, m1 = map(int, e["end"].split(":"))
            t0 = datetime(y, mo, d, h0, m0).timestamp(); t1 = datetime(y, mo, d, h1, m1).timestamp()   # the Mac is on Paris time
        ops["create"].append({"id": e["id"], "cal": e["cal"], "title": e["title"], "notes": ((e.get("detail") or "") + "\n" + CAL_TAG).strip(),
                              "t0": t0, "t1": t1, "allday": bool(e.get("allday")), "alarms": [-60 * m for m in ALERT_MIN.get(e.get("kind"), [])],
                              "dupcheck": e.get("kind") in ("class", "exam")})
    res = eventkit(ops)
    if res.get("error"): raise RuntimeError(res["error"])
    state["cal_engine"] = "eventkit"
    for k, v in dele: cmap.pop(k, None)
    got = res.get("created") or {}
    for e in make:
        u = got.get(e["id"])
        if u: cmap[e["id"]] = {"uid": u, "cal": e["cal"], "sig": e["sig"], "date": e["date"]}
    opsn = len(ops["delete"]) + len(got)
    state["cal_sig"] = sig_all
    state["cal_status"] = f"ok ({len(want)} events, {opsn} changes {datetime.now().strftime('%H:%M')})" + (f", missing calendars: {', '.join(res['missing'])}" if res.get("missing") else "") + (f", {len(res['errors'])} errors: {res['errors'][0]}" if res.get("errors") else "")
    save_state(state)
    return state["cal_status"]


EK_JS = r"""
ObjC.import('EventKit'); ObjC.import('Foundation'); ObjC.import('AppKit');
function run(argv) {
  const ops = JSON.parse(argv[0]);
  const store = $.EKEventStore.alloc.init;
  // JXA returns the status as a bridged object: "st !== 3" was always true (that's the "status 3" error). Compare as a number.
  let st = Number($.EKEventStore.authorizationStatusForEntityType(0));   // 0 = events
  if (st === 0) {   // not asked yet: ask, and wait for the answer
    let done = false;
    const cb = function (granted, err) { done = true; };
    if (store.respondsToSelector('requestFullAccessToEventsWithCompletion:')) store.requestFullAccessToEventsWithCompletion(cb);
    else store.requestAccessToEntityTypeCompletion(0, cb);
    for (let i = 0; i < 120 && !done; i++) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.5));
    st = Number($.EKEventStore.authorizationStatusForEntityType(0));
  }
  if (st === 4) return JSON.stringify({error: "Calendars access is 'Add events only': System Settings > Privacy & Security > Calendars > set it to Full Access"});
  if (st !== 3) return JSON.stringify({error: "no access to Calendars (status " + st + "): System Settings > Privacy & Security > Calendars > allow it for osascript / Terminal"});
  const out = {created: {}, missing: [], deleted: 0, made: [], errors: []};
  // every step is guarded: one bad event (or calendar) never stops the others, and the exact error is reported
  const safe = (what, f) => { try { return f(); } catch (e) { if (out.errors.length < 8) out.errors.push(what + ": " + String(e).slice(0, 160)); } };
  const txt = o => { try { return (!o || o.isNil()) ? "" : ObjC.unwrap(o) || ""; } catch (e) { return ""; } };
  const cals = {};
  safe("calendars", () => { const all = store.calendarsForEntityType(0);
    for (let i = 0; i < all.count; i++) { const c = all.objectAtIndex(i); cals[txt(c.title)] = c; } });
  (ops.ensure || []).forEach(function (x) { safe("new calendar " + x.title, () => {
    if (cals[x.title]) return;
    const near = cals[x.near] || store.defaultCalendarForNewEvents;
    const c = $.EKCalendar.calendarForEntityTypeEventStore(0, store);
    c.title = x.title; c.source = near.source; c.color = $.NSColor.colorWithSRGBRedGreenBlueAlpha(x.rgb[0], x.rgb[1], x.rgb[2], 1);
    if (store.saveCalendarCommitError(c, true, null)) { cals[x.title] = c; out.made.push(x.title); }
  }); });
  if (ops.purge) safe("purge", () => {
    const pr = store.predicateForEventsWithStartDateEndDateCalendars($.NSDate.dateWithTimeIntervalSince1970(ops.purge[0]), $.NSDate.dateWithTimeIntervalSince1970(ops.purge[1]), store.calendarsForEntityType(0));
    const ex = store.eventsMatchingPredicate(pr);
    for (let i = 0; i < ex.count; i++) safe("purge item", () => { const o = ex.objectAtIndex(i);
      if (txt(o.notes).indexOf("[MyApp]") >= 0 && store.removeEventSpanCommitError(o, 0, true, null)) out.deleted++; });
  });
  (ops.delete || []).forEach(function (u) { safe("delete", () => { const e = store.eventWithIdentifier(u); if (e && !e.isNil()) { if (store.removeEventSpanCommitError(e, 0, true, null)) out.deleted++; } }); });
  (ops.create || []).forEach(function (x) { safe("create " + x.title, () => {
    const cal = cals[x.cal]; if (!cal) { if (out.missing.indexOf(x.cal) < 0) out.missing.push(x.cal); return; }
    const d0 = $.NSDate.dateWithTimeIntervalSince1970(x.t0), d1 = $.NSDate.dateWithTimeIntervalSince1970(x.t1);
    if (x.dupcheck) {   // your own SKEMA lessons calendar may already have it
      const ex = store.eventsMatchingPredicate(store.predicateForEventsWithStartDateEndDateCalendars(d0, d1, $([cal]))); let dup = false;
      for (let i = 0; i < ex.count; i++) { const o = ex.objectAtIndex(i);
        if (Math.abs(Number(o.startDate.timeIntervalSince1970) - x.t0) < 60 && txt(o.notes).indexOf("[MyApp]") < 0) dup = true; }
      if (dup) { out.created[x.id] = "skip"; return; }
    }
    const ev = $.EKEvent.eventWithEventStore(store);
    ev.title = x.title; ev.notes = x.notes; ev.startDate = d0; ev.endDate = d1; ev.allDay = !!x.allday; ev.calendar = cal;
    (x.alarms || []).forEach(function (s) { ev.addAlarm($.EKAlarm.alarmWithRelativeOffset(s)); });
    if (store.saveEventSpanCommitError(ev, 0, true, null)) out.created[x.id] = txt(ev.eventIdentifier);
  }); });
  // each change above is saved at once (commit: true): EventKit's batch "commit" is not reachable from JXA
  return JSON.stringify(out);
}
"""


def eventkit(ops):
    """Apple Calendar through EventKit (instant, unlike Calendar scripting): delete by id, create with alerts."""
    f = os.path.join(DIR, "calendar_sync.js")
    open(f, "w").write(EK_JS)
    r = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", f, json.dumps(ops)], capture_output=True, text=True, timeout=240)
    if r.returncode != 0: return {"error": (r.stderr.strip().replace(f, "calendar_sync.js") or "osascript failed")[:400]}
    try: return json.loads(r.stdout.strip() or "{}")
    except Exception: return {"error": "bad answer: " + r.stdout[:200]}


def osa_long(script):
    r = subprocess.run(["/usr/bin/osascript", "-e", script], capture_output=True, text=True, timeout=300)
    if r.returncode != 0: raise RuntimeError(r.stderr.strip()[:200])
    return r.stdout.strip()

# ------------------------------------------------------------------ MyNews inputs (newsletters + Yahoo market data) and PDF archive
NEWS_FROM = re.compile(r"(?i)ft\.com|reuters|zonebourse|lesechos|businessoffashion|fooddive|deeplearning\.ai|importai|jack-clark|simonwillison|"
                       r"latent\.space|latentspace|tldrnewsletter|tldr\.tech|substack\.com")
NEWS_DIR = os.environ.get("MYAPP_NEWSDIR", os.path.join(HOME, "Documents/SKEMA S3/Daily News"))
TICKERS = {  # Yahoo symbol: name
    "^FCHI": "CAC 40", "^SSMI": "SMI", "^STOXX": "Stoxx 600", "^GDAXI": "DAX", "^GSPC": "S&P 500", "^IXIC": "Nasdaq", "^VIX": "VIX",
    "EURUSD=X": "EUR/USD", "EURCHF=X": "EUR/CHF", "^TNX": "US 10y yield", "^IRX": "US 3m yield", "BZ=F": "Brent", "GC=F": "Gold",
    "BTC-USD": "Bitcoin", "MC.PA": "LVMH", "RMS.PA": "Hermès", "NESN.SW": "Nestlé", "BN.PA": "Danone", "NVDA": "Nvidia",
    "PLNW.PA": "Planisware", "TEMN.SW": "Temenos", "LSS.PA": "Lectra", "UHR.SW": "Swatch Group", "LOUP.PA": "LDC", "GTT.PA": "GTT"}


def yahoo(sym, rng="3mo"):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range={rng}&interval=1d"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15"})
    with urllib.request.urlopen(req, timeout=20) as r:
        res = json.loads(r.read())["chart"]["result"][0]
    q = res["indicators"]["quote"][0]
    meta = res.get("meta", {})
    return {"ts": res.get("timestamp", []), "close": q.get("close", []), "last": meta.get("regularMarketPrice"),
            "prev": meta.get("chartPreviousClose") if rng == "1d" else (q.get("close") or [None, None])[-2], "ccy": meta.get("currency")}


def newsletters_apple(hours=30):
    idx = sorted(glob.glob(os.path.join(HOME, "Library/Mail/V*/MailData/Envelope Index")))
    if not idx: return []
    c = ro(idx[-1])
    since_ts = int((datetime.now(timezone.utc) - timedelta(hours=hours)).timestamp())
    rows = c.execute("""SELECT m.ROWID, a.address FROM messages m LEFT JOIN addresses a ON m.sender = a.ROWID WHERE m.date_received > ?""", (since_ts,)).fetchall()
    c.close()
    want = {str(r) for r, ad in rows if NEWS_FROM.search(ad or "")}
    out = []
    if not want: return out
    for path in glob.glob(os.path.join(HOME, "Library/Mail/V*/**/Messages/*.emlx"), recursive=True):
        if os.path.basename(path).split(".")[0] not in want: continue
        raw = open(path, "rb").read(); nl = raw.find(b"\n")
        out.append(raw[nl + 1:] if nl > 0 and raw[:nl].strip().isdigit() else raw)
    return out


def newsletters_gmail(hours=30):
    pw, user = secret("myapp-gmail"), os.environ.get("MYAPP_GMAIL_USER") or secret("myapp-gmail-user")
    if not pw or not user: return []
    imap = imaplib.IMAP4_SSL("imap.gmail.com"); imap.login(user, pw)
    imap.select("INBOX", readonly=True)
    day = (datetime.now(timezone.utc) - timedelta(hours=hours)).strftime("%d-%b-%Y")
    out = []
    typ, data = imap.uid("search", None, f"(SINCE {day})")
    for uid in (data[0].split() if data and data[0] else [])[-300:]:
        typ, h = imap.uid("fetch", uid, "(BODY.PEEK[HEADER.FIELDS (FROM)])")
        if not h or not isinstance(h[0], tuple) or not NEWS_FROM.search(h[0][1].decode("utf-8", "ignore")): continue
        typ, d = imap.uid("fetch", uid, "(BODY.PEEK[])")
        if d and isinstance(d[0], tuple): out.append(d[0][1])
    imap.logout()
    return out


def news_inputs(state):
    """Every 20 min between 5:00 and 8:00 (and once in the evening): newsletters received in the last 30 h (Apple Mail + Gmail)
    and Yahoo Finance market series, uploaded to state/news_inbox/ for the 6:00 MyNews run. Only newsletters are read."""
    now = datetime.now()
    if not (5 <= now.hour < 8 or now.hour == 21): return state.get("news_status", "ok (waits for 5:00)")
    if state.get("news_next", "") > iso(datetime.now(timezone.utc)): return state.get("news_status", "ok")
    state["news_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=20))
    letters, seen = [], set()
    raws = []
    for fn in (newsletters_apple, newsletters_gmail):
        try: raws += fn()
        except Exception as e: log("newsletters failed:", fn.__name__, repr(e))
    for raw in raws:
        msg = email.message_from_bytes(raw)
        mid = (msg.get("Message-ID") or "").strip()
        if mid in seen: continue
        seen.add(mid)
        subj = str(email.header.make_header(decode_header(msg.get("Subject", ""))))
        try: at = iso(parsedate_to_datetime(msg.get("Date")))
        except Exception: at = ""
        text = html_text(msg)
        links = re.findall(r'href="(https?://[^"]+)"', (mail_text(msg)[1] or ""))[:80]
        letters.append({"from": msg.get("From", ""), "subject": subj, "at": at, "text": text[:20000], "links": links})
    series, bad = {}, []
    for sym, name in TICKERS.items():
        try:
            y = yahoo(sym); y["name"] = name; series[sym] = y
        except Exception as e: bad.append(sym)
    gh_put("state/news_inbox/newsletters.json", {"at": iso(datetime.now(timezone.utc)), "letters": sorted(letters, key=lambda x: x["at"])},
           "MyNews: newsletters (Mac)", (gh("state/news_inbox/newsletters.json") or {}).get("sha"))
    gh_put("state/news_inbox/markets.json", {"at": iso(datetime.now(timezone.utc)), "series": series, "failed": bad},
           "MyNews: market data (Mac)", (gh("state/news_inbox/markets.json") or {}).get("sha"))
    state["news_status"] = f"ok ({len(letters)} newsletters, {len(series)} tickers{', failed ' + ' '.join(bad) if bad else ''})"
    return state["news_status"]


def fetch_news_pdfs(state):
    """Copy each new MyNews PDF to Documents/SKEMA S3/Daily News and say it's ready."""
    if state.get("newspdf_next", "") > iso(datetime.now(timezone.utc)): return state.get("newspdf_status", "ok")
    state["newspdf_next"] = iso(datetime.now(timezone.utc) + timedelta(minutes=5))
    files = gh("state/news/pdf") or []
    got = state.setdefault("news_pdfs", [])
    os.makedirs(NEWS_DIR, exist_ok=True)
    for f in files if isinstance(files, list) else []:
        if not f["name"].endswith(".pdf") or f["name"] in got: continue
        dest = os.path.join(NEWS_DIR, f["name"])
        open(dest, "wb").write(gh_bytes(f["path"]))
        got.append(f["name"])
        notify("MyNews is ready", f"{f['name'][:10]}: your brief and quiz are in MyApp (PDF in Daily News).")
    state["newspdf_status"] = f"ok ({len(got)} briefs)"
    return state["newspdf_status"]

# ------------------------------------------------------------------ LinkedIn archive (Downloads → export/networking.json)
ARCH_RE = re.compile(r"linkedindataexport", re.I)


def find_archive():
    """Newest LinkedIn export in Downloads: the .zip, or the folder Safari unzipped it into."""
    best = None
    for n in os.listdir(DOWNLOADS):
        if not ARCH_RE.search(n): continue
        f = os.path.join(DOWNLOADS, n)
        ok = n.lower().endswith(".zip") or (os.path.isdir(f) and any(x.lower() == "messages.csv" for x in os.listdir(f)))
        if ok and (best is None or os.path.getmtime(f) > os.path.getmtime(best)): best = f
    return best


def process_archive(state):
    """When a LinkedIn archive lands in Downloads, run the import (tools/import_linkedin*.py from MyOffers) here on the Mac
    and upload the result. The raw messages never leave the Mac: only the updated networking files are uploaded."""
    import tempfile, shutil, zipfile
    f = find_archive()
    if not f: return state.get("archive_status", "ok (waiting for an archive in Downloads)")
    size = os.path.getsize(f) if os.path.isfile(f) else sum(os.path.getsize(os.path.join(f, x)) for x in os.listdir(f))
    sig = f"{os.path.basename(f)}|{size}"
    if sig in state.get("archives_done", []): return state.get("archive_status", "ok")
    if state.get("archive_seen") != sig or time.time() - os.path.getmtime(f) < 60:   # still downloading: wait for a stable size
        state["archive_seen"] = sig; return "ok (archive found, importing in a minute)"
    names = [x.lower().split("/")[-1] for x in (zipfile.ZipFile(f).namelist() if os.path.isfile(f) else os.listdir(f))]
    if "messages.csv" not in names:
        state.setdefault("archives_done", []).append(sig)
        state["archive_status"] = "error: this archive has no messages.csv. Request the larger archive."
        notify("LinkedIn archive not usable", "It has no messages. On LinkedIn, request the larger archive.")
        return state["archive_status"]
    tmp = tempfile.mkdtemp(prefix="myapp-li-")
    try:
        for d in ("tools", "export", "state"): os.makedirs(os.path.join(tmp, d))
        for path in ("tools/import_linkedin.py", "tools/import_linkedin_others.py", "state/networking_overrides.json"):
            open(os.path.join(tmp, path), "wb").write(gh_bytes(path))
        gh_doc_prev, net_sha = gh_doc("export/networking.json")
        open(os.path.join(tmp, "export/networking.json"), "wb").write(gh_bytes("export/networking.json"))
        oth, oth_sha = gh_doc("state/networking_linkedin_others.json")
        if oth is not None: json.dump(oth, open(os.path.join(tmp, "state/networking_linkedin_others.json"), "w"), ensure_ascii=False)
        r1 = subprocess.run([sys.executable, "tools/import_linkedin.py", f], cwd=tmp, capture_output=True, text=True, timeout=300)
        if r1.returncode: raise RuntimeError("import: " + (r1.stderr or r1.stdout).strip().splitlines()[-1][:150])
        r2 = subprocess.run([sys.executable, "tools/import_linkedin_others.py", f], cwd=tmp, capture_output=True, text=True, timeout=300)
        if r2.returncode: log("others import failed:", r2.stderr[-300:])
        net = open(os.path.join(tmp, "export/networking.json"), "rb").read()
        prev = (gh_doc_prev or {}).get("linkedin_import", {})
        li_new = json.loads(net).get("linkedin_import", {})
        n_old, n_new = len((gh_doc_prev or {}).get("people", [])), len(json.loads(net).get("people", []))
        if n_old and n_new < 0.95 * n_old:   # an import must never lose people
            state.setdefault("archives_done", []).append(sig)
            state["archive_status"] = f"error: this archive would remove {n_old - n_new} people. Not imported."
            notify("LinkedIn archive not imported", "It would remove people from MyNetworking. Request the larger archive.")
            return state["archive_status"]
        if prev.get("messages") and li_new.get("messages", 0) < 0.8 * prev["messages"]:   # an archive replaces all LinkedIn history: never shrink it
            state.setdefault("archives_done", []).append(sig)
            state["archive_status"] = f"error: this archive has {li_new.get('messages', 0)} messages, the last one had {prev['messages']}. Not imported."
            notify("LinkedIn archive not imported", "It has fewer messages than the last one. Request the larger archive.")
            return state["archive_status"]
        gh_put("export/networking.json", None, "LinkedIn archive import (Mac)", net_sha, raw_bytes=net)   # 409 if changed meanwhile: retried next run
        if not r2.returncode:
            gh_put("state/networking_linkedin_others.json", None, "LinkedIn archive: other conversations (Mac)", oth_sha,
                   raw_bytes=open(os.path.join(tmp, "state/networking_linkedin_others.json"), "rb").read())
        li = json.loads(net).get("linkedin_import", {})
        state.setdefault("archives_done", []).append(sig)
        state["archive_status"] = f"ok (imported {datetime.now().strftime('%d/%m %H:%M')}: {li.get('messages', 0)} messages, {li.get('requests', 0)} requests)"
        notify("LinkedIn archive imported", f"{li.get('messages', 0)} messages, {li.get('requests', 0)} requests, {li.get('accepted', 0)} acceptances. MyApp is up to date.")
        return state["archive_status"]
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _del_capture(f, message):
    """Remove a filed capture; already gone or changed meanwhile (404 / 409) is fine: it is read again next time."""
    try: gh(f["path"], "DELETE", {"message": message, "sha": f["sha"], "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}})
    except urllib.error.HTTPError as e:
        if e.code not in (404, 409, 422): raise
        log("capture delete skipped:", f.get("name"), e.code)


def process_captures(state, people, conns=()):
    """Profiles saved by the Safari script (state/captures/*.json): put each on the right person's card, then delete the file.
       Profiles of people you don't track are just deleted (nothing kept)."""
    files = gh("state/captures") or []
    if not isinstance(files, list) or not files: return "ok"
    by_slug = {slug(p.get("linkedin")): p["id"] for p in people if slug(p.get("linkedin"))}
    by_name = {key(p["name"]): p["id"] for p in people if key(p["name"])}
    # other connections: conversations only (their profile is never kept)
    c_slug = {slug(p.get("linkedin")): p["id"] for p in conns if slug(p.get("linkedin"))}
    c_name = {key(p["name"]): p["id"] for p in conns if key(p["name"])}
    cur = gh("state/networking_profiles.json") or {}
    profiles = json.loads(base64.b64decode(cur["content"]).decode()) if cur.get("content") else {}
    curt = gh("state/networking_threads.json") or {}
    threads = json.loads(base64.b64decode(curt["content"]).decode()) if curt.get("content") else {}
    profiles0, threads0 = dict(profiles), dict(threads)
    filed = []
    saved = conv = 0
    done_names = []
    for f in files:
        m_list = re.match(r"(\d{13})-(sent|connections|connect)\.json$", f.get("name", ""))   # read by MyApp itself
        if m_list:   # Sent / Connections pages: read by MyApp (requests sync), not here; removed after 2 days
            if not DRY and time.time() * 1000 - int(m_list.group(1)) > 2 * 86400e3:
                _del_capture(f, "Old list removed")
            continue
        try:
            c = json.loads(gh_bytes(f["path"]).decode("utf-8"))
        except Exception:
            c = {}
        pid = by_slug.get(slug(c.get("u", ""))) or by_name.get(key(c.get("n", "")))
        if not pid and c.get("kind") == "thread":
            pid = c_slug.get(slug(c.get("u", ""))) or c_name.get(key(c.get("n", "")))
        if c.get("kind") == "live":
            # messages your LinkedIn tab received (or the first line in the conversation list): filed at once as events
            lev = state.setdefault("live_events", [])
            have = {e["id"] for e in lev}
            for it in c.get("items") or []:
                q = by_slug.get(slug(it.get("u", ""))) or by_name.get(key(it.get("n", ""))) or c_slug.get(slug(it.get("u", ""))) or c_name.get(key(it.get("n", "")))
                if not q or not it.get("t"): continue
                i = "live-" + re.sub(r"[^A-Za-z0-9]", "", str(it.get("id", "")))[-40:]
                if i in have: continue
                have.add(i)
                lev.append({"id": i, "person": q, "type": "message_sent" if it.get("type") == "message_sent" else "message_received", "at": it.get("at") or iso(datetime.now(timezone.utc)),
                            "channel": "linkedin", "text": it["t"][:5000], **({"thread_url": it["thread"]} if it.get("thread") else {}), **({"partial": True} if it.get("partial") else {}), "live": True})
            state["live_at"] = iso(datetime.now(timezone.utc))
            people_stale()
            cut = iso(datetime.now(timezone.utc) - timedelta(days=120))
            state["live_events"] = [e for e in lev if e["at"] >= cut][-3000:]
            if not DRY:
                _del_capture(f, "Live messages filed")
            continue
        if c.get("kind") == "page":   # a Welcome to the Jungle offer you opened: kept for the fit check and the cover letter
            try:
                file_page(c)
            except Exception as e:
                log("offer page filing failed:", repr(e))
            if not DRY:
                _del_capture(f, "Offer page filed")
            continue
        if c.get("kind") == "job":   # a LinkedIn job offer you opened: kept for the cover letter
            try:
                file_job(c)
            except Exception as e:
                log("job offer filing failed:", repr(e))
            if not DRY:
                _del_capture(f, "Job offer filed")
            continue
        if c.get("kind") == "ping":
            if c.get("status") == "same": done_names.append(("same", c.get("n", "")[:40], True))
            elif c.get("status") == "not_tracked": done_names.append(("not_tracked", "", False))
            elif str(c.get("status", "")).startswith("debug_live"):
                log("live in Safari:", c.get("status"))
                if not ("nomsg" in c["status"] and "_ok" in (state.get("live_status") or "")) and not ("_seen" in c["status"] and "_ok" in (state.get("live_status") or "")):
                    state["live_status"] = c["status"][6:] + " " + c.get("at", "")[11:16]
            elif str(c.get("status", "")).startswith("debug_"): log("capture problem in Safari:", c.get("status"))
            if not DRY:
                _del_capture(f, "Ping read")
            continue
        if c.get("n"):
            # same text as what MyApp already has → "already up to date" instead of "saved"
            prev = ((threads if c.get("kind") == "thread" else profiles).get(pid) or {}).get("text", "") if pid else ""
            same = bool(prev) and abs(len(prev) - len(c.get("t", ""))) < 40 and prev[-300:].strip() == c.get("t", "")[-300:].strip()
            done_names.append(("same" if same else "conversation" if c.get("kind") == "thread" else "profile", c.get("n", "")[:40], bool(pid)))
        if pid and c.get("t") and c.get("kind") == "thread":
            prev = threads.get(pid) or {}
            if c.get("at", "") >= prev.get("at", ""):
                text = c["t"]
                # a chat window shows only the last messages: keep the older part saved before (MyApp removes doubles)
                if prev.get("text") and prev["text"][-300:].strip() not in text and len(text) < len(prev["text"]):
                    text = prev["text"] + "\n\n" + text
                threads[pid] = {"text": text[-40000:], "at": c.get("at"), "thread": c.get("thread") or prev.get("thread", ""), "name": c.get("n", "")}
                conv += 1
        elif pid and c.get("t"):
            # a capture taken before the page finished loading (no Experience, or much shorter) never replaces a fuller one
            old = (profiles.get(pid) or {}).get("text", "")
            has = lambda t: sum(("\n" + h + "\n") in t for h in ("Experience", "Education", "Expérience", "Formation"))
            # compare without the posts (Activity), which older captures kept and v27 drops: a shorter capture is often the better one
            core = lambda t: (lambda a, e: t[:a] + t[e:] if 0 < a < e else t)(t.find("\nActivity\n"), t.find("\nExperience\n"))
            if old and (has(c["t"]) < has(old) or (has(c["t"]) == has(old) and len(c["t"]) < 0.5 * len(core(old)))):
                log("capture kept the fuller profile for", c.get("n", pid))
            else:
                profiles[pid] = {"text": c["t"][:40000], "at": c.get("at") or iso(datetime.now(timezone.utc)), "source": "bookmark",
                                 "tried": (profiles.get(pid) or {}).get("tried", [])}
                saved += 1
        filed.append(f)
    # write first (merged into the latest file, retried if something else wrote meanwhile: no more 409), then remove the captures
    if saved and not DRY:
        new_p = {k: v for k, v in profiles.items() if v is not (profiles0.get(k))}
        gh_update("state/networking_profiles.json", lambda d: {**(d or {}), **new_p}, f"Profiles: {saved} captured in Safari")
    if conv and not DRY:
        new_t = {k: v for k, v in threads.items() if v is not (threads0.get(k))}
        gh_update("state/networking_threads.json", lambda d: {**(d or {}), **new_t}, f"Conversations: {conv} captured in Safari")
        people_stale()
    if not DRY:
        for f in filed:
            _del_capture(f, "Capture filed")
    # Confirmation on the Mac (never on the LinkedIn page): what was just read
    uniq = list(dict(((k, n), (k, n, t)) for k, n, t in done_names).values())
    ok = [f"{n} ({k})" for k, n, t in uniq if t and k in ("profile", "conversation")]
    same = [n for k, n, t in uniq if k == "same"]
    skip = [n or "This conversation" for k, n, t in uniq if not t]
    if ok: notify("MyApp: saved ✓", ", ".join(ok[:4]) + (f" and {len(ok) - 4} more" if len(ok) > 4 else ""))
    if same and not ok: notify("MyApp: already up to date ✓", ", ".join(same[:4]) + ": nothing new since the last save")
    if skip and not ok: notify("MyApp: not saved", f"{skip[0]}: not someone you track in MyApp (nothing kept)")
    state["captured_total"] = state.get("captured_total", 0) + saved
    state["threads_total"] = state.get("threads_total", 0) + conv
    return f"ok ({saved} profiles, {conv} conversations filed; {state['captured_total']} / {state['threads_total']} in total)"


def notify(title, text):
    if DRY: log("notify:", title, "|", text); return
    t = lambda s: s.replace("\\", "\\\\").replace('"', '\\"')[:180]
    subprocess.run(["osascript", "-e", f'display notification "{t(text)}" with title "{t(title)}" sound name "Glass"'], capture_output=True)


# ------------------------------------------------------------------ main
def main():
    os.makedirs(DIR, exist_ok=True)
    sp = os.path.join(DIR, "state.json")
    state = json.load(open(sp)) if os.path.exists(sp) else {}
    since = datetime.now(timezone.utc) - timedelta(days=DAYS if not state.get("seen") else 3)
    people = load_people(state)
    conn_status = ""
    try:
        conns = load_connections(people)
    except Exception as e:
        conns = []; log("connections failed:", repr(e)); conn_status = "error: " + repr(e)[:150]
    if not conns:   # a failed download must never shrink the list (old copy kept until the next good one)
        try: conns = json.load(open(os.path.join(DIR, "connections_ok.json")))
        except Exception: pass
    elif len(conns) > 50:
        try: json.dump(conns, open(os.path.join(DIR, "connections_ok.json"), "w"))
        except Exception: pass
    try:
        publish_tracked(state, people, conns)
    except Exception as e:
        log("tracked list failed:", repr(e)); conn_status = (conn_status + " | publish: " + repr(e)[:120]).strip(" |")
    names = {p["id"]: p["name"] for p in people}
    names.update({c["id"]: c["name"] for c in conns if c["id"] not in names})
    sources, events, unmatched = {}, [], []
    try:
        contacts = read_contacts(); sources["contacts"] = f"ok ({len(contacts)} numbers)"
    except Exception as e:
        contacts = {}; sources["contacts"] = "error: " + str(e)[:120]
    m = Matcher(people, contacts)
    m.set_connections(conns)
    for name, fn in (("linkedin", lambda m, since: read_linkedin_mail(m, since, state)), ("sms", lambda m, since: read_messages(m, since, state)),
                     ("whatsapp", read_whatsapp), ("calls", read_calls),
                     ("gmail", lambda m, since: read_gmail_people(m, since, state)), ("outlook", lambda m, since: read_apple_mail(m, since, state))):
        try:
            r = fn(m, since)
            ev, un = r if isinstance(r, tuple) else (r, [])
            if isinstance(ev, str): sources[name] = ev; continue
            events += ev; unmatched += un; sources[name] = "ok" if name not in ("gmail", "outlook") else f"ok ({len(ev)} e-mails)"
            if name == "sms" and MSG_STATS:
                sources[name] = f"ok ({MSG_STATS['read']} new messages read, {MSG_STATS['matched']} with people in MyApp, {MSG_STATS['unknown']} others, {MSG_STATS['groups']} in groups)"
        except Exception as e:
            sources[name] = "error: " + str(e)[:160]
            log(name, "failed:", e)

    try:
        read_app_recordings(state, people)
    except Exception as e:
        log("app recordings failed:", repr(e))
    try:
        r = read_voicememos(m, since, state)
        sources["recordings"] = transcription_queue(state, r if isinstance(r, str) else "")
    except Exception as e:
        sources["recordings"] = "error: " + str(e)[:120]; log("recordings failed:", repr(e))
    try:
        sources["tour"] = process_tour(state)
    except Exception as e:
        sources["tour"] = "error: " + str(e)[:120]; log("tour failed:", repr(e))
    try:
        ensure_opener(state)
        sources["notes_word"] = notes_sync(state)
        sources["notes_skill"] = skill_sync(state)
        sources["class_days"] = class_days(state)
        sources["course_files"] = course_files(state)
        sources["board_photos"] = board_photos(state)
    except Exception as e:
        sources["notes_word"] = "error: " + str(e)[:120]; log("notes sync failed:", repr(e)[:300])
    try:
        sources["skema"] = skema_sync(state)
    except Exception as e:
        sources["skema"] = "error: " + str(e)[:120]; log("skema failed:", repr(e))
    try:
        sources["recaps"] = fetch_recaps(state)
    except Exception as e:
        sources["recaps"] = "error: " + str(e)[:120]; log("recaps failed:", repr(e))
    try:
        sources["offers_live"] = live_offers(state)
    except Exception as e:
        sources["offers_live"] = "error: " + str(e)[:120]; log("offers live failed:", repr(e))
    try:
        sources["drafts_api"] = process_draft_requests(state)
    except Exception as e:
        sources["drafts_api"] = "error: " + str(e)[:120]; log("drafts api failed:", repr(e))
    try:
        sources["notes"] = process_card_notes(state)
    except Exception as e:
        sources["notes"] = "error: " + str(e)[:120]; log("notes failed:", repr(e))
    try:
        sources["outbox"] = process_outbox(state)
    except Exception as e:
        sources["outbox"] = "error: " + str(e)[:120]; log("outbox failed:", repr(e))
    try:
        sources["cover_letters"] = process_cl_requests(state)
    except Exception as e:
        sources["cover_letters"] = "error: " + str(e)[:120]; log("cover letters failed:", repr(e))
    try:
        sources["fit_check"] = fit_check(state)
    except Exception as e:
        sources["fit_check"] = "error: " + str(e)[:120]; log("fit check failed:", repr(e))
    try:
        sources["cl_files"] = fetch_cover_letters(state)
    except Exception as e:
        sources["cl_files"] = "error: " + str(e)[:120]; log("cover letter files failed:", repr(e))
    try:
        sources["callsheets"] = fetch_callsheets(state)
    except Exception as e:
        sources["callsheets"] = "error: " + str(e)[:120]; log("callsheets failed:", repr(e))
    for u, v in (state.get("vm") or {}).items():   # a transcribed recording = the call happened
        if v.get("status") == "done" and v.get("person"):
            events.append({"id": eid("vm", u), "person": v["person"], "type": "call_done", "at": v["start"], "channel": "recording",
                           "duration": v.get("duration", 0)})
    if not DRY:
        try: sources["calendar"] = sync_calendar(state)
        except Exception as e: sources["calendar"] = "error: " + str(e)[:120]
        try: sources["contacts_sync"] = sync_contacts(state, people, contacts)
        except Exception as e: sources["contacts_sync"] = "error: " + str(e)[:120]
    try:
        sources["captures"] = process_captures(state, people, conns)
    except Exception as e:
        sources["captures"] = "error: " + str(e)[:120]; log("captures failed:", repr(e))
    if not DRY:
        try: sources["todo_notes"] = process_todo_notes(state)
        except Exception as e: sources["todo_notes"] = "error: " + str(e)[:120]; log("todo notes failed:", repr(e))
        try: sources["reader"] = process_reader(state)
        except Exception as e: sources["reader"] = "error: " + str(e)[:120]; log("reader failed:", repr(e))
        try: sources["calendar"] = process_calendar(state)
        except Exception as e: sources["calendar"] = "error: " + str(e)[:400]; log("calendar failed:", repr(e))
        try: sources["news_in"] = news_inputs(state)
        except Exception as e: sources["news_in"] = "error: " + str(e)[:120]; log("news inputs failed:", repr(e))
        try: sources["news_pdf"] = fetch_news_pdfs(state)
        except Exception as e: sources["news_pdf"] = "error: " + str(e)[:120]
        try: sources["archive"] = process_archive(state)
        except Exception as e: sources["archive"] = "error: " + str(e)[:120]; log("archive failed:", repr(e))
        # 19/12: no Safari window is kept open any more (Thomas closes them by hand all day). The old Messaging window goes once.
        try: close_bot_windows(state, also_li=True)
        except Exception as e: log("close windows failed:", repr(e)[:200])
    sources["connections"] = conn_status or f"ok ({len(conns)})"
    events += state.get("live_events", [])
    ls = state.get("live_status") or ""
    sources["live"] = (f"ok ({ls})" if "_ok" in ls else "when you open LinkedIn yourself") + (f" · last message {state['live_at'][11:16]} UTC" if state.get("live_at") else "")
    try:
        sources["profiles"] = enrich_profiles(state)
    except Exception as e:
        sources["profiles"] = "error: " + str(e)[:120]
    seen = set(state.get("seen", []))
    first_run = not state.get("seen")
    new = [e for e in events if e["id"] not in seen]
    # No notifications for the first run (history), and at most 3 per run, then one summary
    to_notify = [] if first_run else [e for e in new if e["type"] in ("message_received", "accepted")]
    if len(to_notify) > 3:
        notify("MyApp", f"{len(to_notify)} new messages or acceptances from your contacts. Open Today.")
        to_notify = []
    for e in to_notify:
        if e["type"] == "message_received":
            ch = {"linkedin": "LinkedIn", "whatsapp": "WhatsApp", "sms": "SMS", "imessage": "iMessage"}.get(e["channel"], e["channel"])
            notify(f"{names.get(e['person'], 'A contact')} wrote on {ch}", e.get("text") or "Open MyApp → Today")
        elif e["type"] == "accepted":
            notify(f"{names.get(e['person'], 'Someone')} accepted your request", "First message from tomorrow (MyApp)")

    now = datetime.now(timezone.utc)
    last_up = state.get("last_upload")
    need_upload = bool(new) or not last_up or (now - datetime.fromisoformat(last_up.replace("Z", "+00:00"))).total_seconds() > HEARTBEAT_MIN * 60 \
        or state.get("sources") != sources
    log(f"{len(events)} events ({len(new)} new), {len(unmatched)} unmatched, sources {sources}")
    if DRY:
        print(json.dumps({"new": new[:20], "unmatched": unmatched[:20]}, ensure_ascii=False, indent=1)); return
    if need_upload:
        cur = gh(OUT) or {}
        old = json.loads(base64.b64decode(cur["content"]).decode()) if cur.get("content") else {}
        keep_after = iso(now - timedelta(days=120))
        merged = {e["id"]: e for e in old.get("events", []) if e["at"] >= keep_after}
        merged.update({e["id"]: e for e in events})
        doc = {"device": {"name": socket.gethostname(), "last_run": iso(now), "version": VERSION, "sources": sources, "voicememos_columns": state.get("vm_cols", [])},
               "events": sorted(merged.values(), key=lambda e: e["at"]),
               "unmatched": [u for u in unmatched if u["channel"].startswith("linkedin")][-50:],
               "unmatched_private": {c: sum(1 for u in unmatched if u["channel"] == c) for c in ("sms", "whatsapp")}}
        body = {"message": f"Mac sync: {len(new)} new" if new else "Mac sync: heartbeat",
                "content": base64.b64encode(json.dumps(doc, ensure_ascii=False, indent=1).encode()).decode(),
                "committer": {"name": "MyApp Mac", "email": "myapp@users.noreply.github.com"}}
        if cur.get("sha"): body["sha"] = cur["sha"]
        gh(OUT, "PUT", body)
        state["last_upload"] = iso(now)
    state["seen"] = list(seen | {e["id"] for e in events})[-5000:]
    state["sources"] = sources
    save_state(state)


def self_update():
    """Every 3 h: if GitHub has a newer version of this script, it installs it (only if the version number is higher and the
       file compiles). launchd starts the new one a minute later. Thomas asked for it on 15/12: no more Terminal updates."""
    sp = os.path.join(DIR, "update_check.json")
    try: last = json.load(open(sp)).get("at", 0)
    except Exception: last = 0
    if DRY or time.time() - last < 3 * 3600: return
    try: json.dump({"at": time.time()}, open(sp, "w"))
    except Exception: return
    try:
        req = urllib.request.Request("https://api.github.com/repos/thomasglx/my-app/contents/mac/myapp_sync.py",
                                     headers={"Accept": "application/vnd.github.raw", "User-Agent": "MyAppSync"})
        new = urllib.request.urlopen(req, timeout=20).read().decode("utf-8")
        m = re.search(r"^VERSION = (\d+)", new, re.M)
        if not m or int(m.group(1)) <= VERSION: return
        compile(new, "myapp_sync.py", "exec")
        me = os.path.abspath(__file__)
        with open(me + ".new", "w", encoding="utf-8") as f: f.write(new)
        os.replace(me + ".new", me)
        log(f"updated itself: version {VERSION} -> {m.group(1)}")
        sys.exit(0)
    except SystemExit: raise
    except Exception as e:
        log("self-update skipped:", repr(e)[:150])


if __name__ == "__main__":
    if "--open" in sys.argv:                 # a myapp:// link (MyApp Opener): open the file and stop
        handle_open(sys.argv[sys.argv.index("--open") + 1]); sys.exit(0)
    self_update()
    # watchdog: a run that hangs (an app that never answers an AppleScript, a stuck download…) blocked every later run,
    # since launchd starts no new one while this one lives (16/12, 16:00 → 21:40). After 20 min it stops itself and
    # launchd starts a fresh one a minute later.
    import signal
    def _stuck(*_):
        log("run stuck for 20 min: stopped, a new one starts in a minute"); os._exit(3)
    signal.signal(signal.SIGALRM, _stuck); signal.alarm(20 * 60)
    try:
        main()
    except Exception as e:
        log("FAILED:", repr(e))
        sys.exit(1)
