// ==UserScript==
// @name         MyApp – capture LinkedIn profiles and conversations
// @description  Saves the LinkedIn profile or the conversation you are looking at to MyApp (your private MyOffers repo). Conversations only with people you track in MyApp. It only reads the page you opened: no clicks, no extra requests to LinkedIn.
// @match        https://www.linkedin.com/*
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @run-at       document-idle
// @noframes
// @version      12
// @updateURL    https://thomasglx.github.io/my-app/myapp-capture.user.js
// @downloadURL  https://thomasglx.github.io/my-app/myapp-capture.user.js
// ==/UserScript==
(() => {
  const REPO = "thomasglx/MyOffers", WAIT = 6000;
  let lastUrl = "";

  const slug = u => (u.match(/\/in\/([^/?#]+)/) || [])[1];
  const b64 = s => btoa(unescape(encodeURIComponent(s)));

  // Nothing is ever added to the LinkedIn page (no message, no element): the result shows in MyApp → Retrieve data.
  const toast = () => {};

  async function token() {
    let t = await GM.getValue("token", "");
    if (!t) {
      t = (prompt("MyApp: paste your GitHub key once (Terminal: security find-generic-password -s myapp-github -w | pbcopy, then Cmd+V)") || "").replace(/[^A-Za-z0-9_]/g, "");
      if (t) await GM.setValue("token", t);
    }
    return t;
  }

  let lastLen = 0;
  async function capture(force) {
    const url = location.href.split("?")[0].replace(/\/$/, ""), s = slug(url);
    if (!s || (url === lastUrl && !force) || /\/(overlay|recent-activity|details)\//.test(location.pathname)) return;
    lastUrl = url;
    const name = document.title.replace(/^\(\d+\)\s*/, "").split(" | ")[0].trim();
    let text = document.body.innerText || "";
    const i = name ? text.indexOf(name) : -1;
    text = text.slice(i > 0 ? i : 0).slice(0, 15000);
    if (text.length < 300) return;                       // page not loaded (or not a profile)
    if (force && text.length < lastLen + 400) return;    // nothing new appeared since the last save
    lastLen = text.length;
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ u: url, n: name, t: text, at: new Date().toISOString(), kind: "profile" });
    const path = `state/captures/${Date.now()}-${s.replace(/[^a-z0-9-]/gi, "").slice(0, 60)}.json`;
    GM.xmlHttpRequest({
      method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/${path}`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Capture: " + name, content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => { if (r.status === 401) GM.setValue("token", ""); },        // a refused key is asked again on the next profile
    });
  }

  // LinkedIn changes pages without reloading: check the address every 2 s, capture 6 s after a new profile opens
  // LinkedIn loads the lower sections (Education, Licenses, Languages…) only when you scroll:
  // save again each time you stop scrolling and more of the profile has appeared.
  let scrollT = 0;
  window.addEventListener("scroll", () => { clearTimeout(scrollT); scrollT = setTimeout(() => { if (lastUrl) capture(true); }, 2500); }, { passive: true });

  // Assisted tour only (the window MyApp opened, named "li"): read down the page slowly and irregularly, like a person, then save.
  const rnd = (a, b) => a + Math.random() * (b - a);
  async function readDown() {
    let y = window.scrollY;
    while (y + window.innerHeight < document.body.scrollHeight - 50) {
      y += rnd(250, 650); window.scrollTo({ top: y, behavior: "smooth" });
      await new Promise(r => setTimeout(r, rnd(700, 1800)));
    }
    await new Promise(r => setTimeout(r, 1500));
    capture(true);
  }

  /* ---- Conversations (linkedin.com/messaging/thread/…): only the open conversation pane, and only with someone tracked in MyApp.
     Friends and anyone not tracked are never sent anywhere. */
  const nk = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]+/g, " ").trim();
  let tracked = null;
  async function trackedPeople() {
    if (tracked && Date.now() - tracked.at < 3600e3) return tracked;
    const t = await token(); if (!t) return null;
    // a small list (names + profile ids of the people you track) that your Mac keeps up to date
    const raw = await new Promise(res => {
      const timer = setTimeout(() => res(""), 15000);
      GM.xmlHttpRequest({ method: "GET", url: `https://api.github.com/repos/${REPO}/contents/state/networking_tracked.json`,
        headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github.raw" },
        onload: r => { clearTimeout(timer); console.log("[MyApp] tracked list → GitHub", r.status); res(r.status === 200 ? r.responseText : ""); },
        onerror: e => { clearTimeout(timer); console.log("[MyApp] tracked list failed", e); res(""); } });
    });
    if (!raw) return tracked;
    const d = JSON.parse(raw);
    tracked = { at: Date.now(), names: d.names || [], slugs: d.slugs || [] };
    console.log("[MyApp] tracked list:", tracked.names.length, "people");
    return tracked;
  }
  let lastThread = "", lastThreadLen = 0;
  const ping = async (status, who) => {   // tells the Mac what happened, so it can confirm with a notification (no message text)
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ kind: "ping", status, n: who || "", at: new Date().toISOString(), v: 12 });
    GM.xmlHttpRequest({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-ping.json`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Ping v12: " + status, content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => { console.log("[MyApp] ping", status, "→ GitHub", r.status); if (r.status === 401) GM.setValue("token", ""); },
      onerror: e => console.log("[MyApp] ping", status, "failed", e) });
  };
  const said = new Set();
  const diag = (th, reason) => { if (said.has(th + reason)) return; said.add(th + reason); ping("debug_" + reason); };   // why nothing was saved (no name, no text)
  async function captureThread() {
    const th = (location.pathname.match(/\/messaging\/thread\/([^/]+)/) || [])[1]; if (!th) return;
    if (th !== lastThread) console.log("[MyApp] conversation open:", th.slice(0, 12));
    const pane = document.querySelector(".msg-convo-wrapper") || document.querySelector(".msg-thread") || document.querySelector(".scaffold-layout__detail") || document.querySelector("main"); if (!pane) return diag(th, "no_pane");
    const link = [...pane.querySelectorAll('a[href*="/in/"]')].map(a => a.href).find(h => slug(h) && !/\/in\/me\b/.test(h)) || "";
    const head = pane.querySelector("h2, .msg-entity-lockup__entity-title, .msg-thread__link-to-profile");
    const name = (head && head.innerText || "").split("\n")[0].split(/,| [–—-] /)[0].trim();   // "Daniel Mullarkey, CFA" → "Daniel Mullarkey"
    const full = pane.innerText || "", text = full.slice(-20000);
    if (text.length < 80) return diag(th, "empty_pane");
    if (th === lastThread && text.length < lastThreadLen + 40) return;
    const tp = await trackedPeople(); if (!tp) return diag(th, "no_tracked_list");
    // Who is it? LinkedIn's messaging links often use internal ids, so also look for a tracked name at the top of the pane
    const sl = (slug(link) || "").toLowerCase(), top = " " + nk((head && head.innerText || "") + " " + full.slice(0, 800)) + " ";
    const who = (sl && tp.slugs.includes(sl)) ? name : (name && tp.names.includes(nk(name))) ? name : tp.names.find(n => n.includes(" ") && top.includes(" " + n + " "));
    if (!who) { if (th !== lastThread) { lastThread = th; lastThreadLen = 1e9; ping("not_tracked"); } return; }   // not someone you track: no name, no text leaves Safari
    lastThread = th; lastThreadLen = text.length;
    const seenLen = JSON.parse(await GM.getValue("threadLen", "{}") || "{}");
    if (Math.abs((seenLen[th] || 0) - text.length) < 40) { ping("same", name || who); return; }   // nothing new since the last save
    seenLen[th] = text.length; GM.setValue("threadLen", JSON.stringify(seenLen));
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ u: link.split("?")[0], n: name || who, t: text, thread: location.href.split("?")[0], at: new Date().toISOString(), kind: "thread" });
    GM.xmlHttpRequest({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-thread-${th.replace(/[^a-z0-9-]/gi, "").slice(0, 40)}.json`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Conversation: " + (name || who), content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => { console.log("[MyApp] conversation", name || who, "→ GitHub", r.status, r.status >= 300 ? r.responseText.slice(0, 200) : ""); if (r.status === 401) GM.setValue("token", ""); },
      onerror: e => console.log("[MyApp] conversation upload failed", e) });
  }
  // Status is written to Safari's JavaScript console only (Develop → Show JavaScript Console), never on the page
  const log = (...a) => console.log("[MyApp]", ...a);
  setInterval(async () => {
    if (!location.pathname.startsWith("/messaging/thread/")) return;
    try { await captureThread(); }
    catch (e) { log("conversation error", e); ping("debug_error_" + String(e && e.message || e).replace(/[^\w .:-]/g, "").slice(0, 60)); }
  }, 7000);

  /* ---- Live messages (needs the companion script "MyApp – live LinkedIn messages").
     That script copies the messages your LinkedIn tab already receives; here we keep only people in MyApp (tracked + your
     connections) and save them in one small file. Backup: the conversation list of the Messaging page (name + first line).
     Nothing is written on the LinkedIn page, nothing is sent to LinkedIn. */
  const ME = "thomas galoux";
  let queue = [], flushT = 0;
  const known = async (n, u) => { const tp = await trackedPeople(); if (!tp) return false; const s = (slug(u || "") || "").toLowerCase(); return (s && tp.slugs.includes(s)) || tp.names.includes(nk(String(n || "").split(/,| [–—-] /)[0])); };
  const sentTo = {};   // thread → the other person (to file your own messages)
  async function addLive(it, partial) {
    const mine = nk(it.n) === ME;
    let other = mine ? (it.parts || []).find(p => nk(p.n) !== ME) || sentTo[it.thread] || null : { n: it.n, u: it.u };
    if (!other || !other.n) return;
    if (!mine && it.thread) sentTo[it.thread] = other;
    if ((it.parts || []).filter(p => nk(p.n) !== ME).length > 1) return;          // group conversation: skipped
    if (Date.now() - new Date(it.at).getTime() > 14 * 864e5) return;            // older history: already in MyApp
    if (!(await known(other.n, other.u))) return;                                // not someone in MyApp: never leaves Safari
    queue.push({ id: String(it.id).slice(-80), n: other.n, u: other.u || "", type: mine ? "message_sent" : "message_received", t: it.t, at: it.at, thread: it.thread || "", ...(partial ? { partial: true } : {}) });
    clearTimeout(flushT); flushT = setTimeout(flush, 1500);
  }
  let sent = null;
  async function flush() {
    if (!sent) sent = new Set(JSON.parse(await GM.getValue("liveSent", "[]") || "[]"));
    const items = queue.filter(x => !sent.has(x.id)); queue = [];
    if (!items.length) return;
    items.forEach(x => sent.add(x.id)); GM.setValue("liveSent", JSON.stringify([...sent].slice(-3000)));
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ kind: "live", items, at: new Date().toISOString(), v: 12 });
    GM.xmlHttpRequest({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-live.json`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Live: " + items.length + " message(s)", content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => { log("live", items.length, "→ GitHub", r.status); if (r.status === 401) GM.setValue("token", ""); },
      onerror: e => log("live upload failed", e) });
  }
  document.addEventListener("myapp-live-x9", ev => {
    let d; try { d = JSON.parse(ev.detail); } catch { return; }
    const e = { data: d };
    if (e.data.myappLiveDebug) { log("live:", e.data.myappLiveDebug); if (!said.has(e.data.myappLiveDebug)) { said.add(e.data.myappLiveDebug); ping("debug_" + e.data.myappLiveDebug); } }
    (e.data.myappLive || []).forEach(it => addLive(it).catch(() => {}));
  });
  document.dispatchEvent(new CustomEvent("myapp-ready-x9"));   // tells the live script it can hand over what it already saw
  setTimeout(() => document.dispatchEvent(new CustomEvent("myapp-ready-x9")), 3000);
  // Backup: the conversation list (left column of Messaging), read every 4 s. A new first line = a new message.
  let snips = null;
  setInterval(async () => {
    if (!location.pathname.startsWith("/messaging")) return;
    if (!snips) snips = JSON.parse(await GM.getValue("snips", "{}") || "{}");
    const rows = document.querySelectorAll(".msg-conversation-listitem, .msg-conversations-container__convo-item");
    let changed = false;
    rows.forEach(r => {
      const n = (r.querySelector(".msg-conversation-listitem__participant-names, .msg-conversation-card__participant-names") || {}).innerText || "";
      const sn = ((r.querySelector(".msg-conversation-card__message-snippet, .msg-conversation-listitem__message-snippet, .msg-conversation-card__message-snippet-body") || {}).innerText || "").replace(/\s+/g, " ").trim();
      const a = r.querySelector('a[href*="/messaging/thread/"]'), th = a ? a.href.split("?")[0] : "";
      const full = n.split("\n")[0].trim(), name = full.split(/,| [–—-] /)[0].trim(), key = th || name;
      const group = / et | and /.test(full) || full.split(",").slice(1).some(x => x.trim().split(/\s+/).length >= 2);
      if (!name || !sn || group || snips[key] === sn) return;
      const first = !(key in snips); snips[key] = sn; changed = true;
      const unread = /unread/.test(r.className) || !!r.querySelector(".notification-badge, .msg-conversation-card__unread-count");
      if (first && !unread) return;                                   // what was already there before: not new
      const m = sn.match(/^(Vous|You)\s?:\s*/i), them = sn.match(/^([^:]{2,40})\s?:\s*/);
      const t = m ? sn.slice(m[0].length) : them && nk(them[1]) && nk(name).startsWith(nk(them[1])) ? sn.slice(them[0].length) : sn;
      const it = { id: "snip-" + (th.match(/thread\/([^/]+)/) || [, name])[1].slice(-30) + "-" + t.slice(0, 20).replace(/\W/g, ""), n: m ? ME : name, t, at: new Date().toISOString(), thread: th, parts: m ? [{ n: name }] : [] };
      addLive(it, true).catch(() => {});
    });
    if (changed) GM.setValue("snips", JSON.stringify(snips));
  }, 4000);

  let pending = "";
  setInterval(() => {
    const u = location.href.split("?")[0].replace(/\/$/, "");
    if (u !== lastUrl && u !== pending && slug(u)) { pending = u; lastLen = 0; setTimeout(() => { if (location.href.split("?")[0].replace(/\/$/, "") === u) { capture(); if (window.name === "li") readDown(); } pending = ""; }, WAIT); }
  }, 2000);
})();
