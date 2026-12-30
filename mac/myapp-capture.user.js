// ==UserScript==
// @name         MyApp – capture LinkedIn profiles and conversations
// @description  Saves the LinkedIn profile, the job offer (LinkedIn or Welcome to the Jungle) or the conversation you are looking at to MyApp (your private MyOffers repo). Conversations only with people you track in MyApp. It only reads the page you opened: no clicks, no extra requests to LinkedIn.
// @match        https://www.linkedin.com/*
// @match        https://www.welcometothejungle.com/*
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @connect      media.licdn.com
// @connect      api.github.com
// @run-at       document-idle
// @noframes
// @version      29
// @updateURL    https://thomasglx.github.io/my-app/myapp-capture.user.js
// @downloadURL  https://thomasglx.github.io/my-app/myapp-capture.user.js
// ==/UserScript==
(() => {
  const REPO = "thomasglx/MyOffers", WAIT = 1500;
  let lastUrl = "";

  const slug = u => (u.match(/\/in\/([^/?#]+)/) || [])[1];
  const b64 = s => btoa(unescape(encodeURIComponent(s)));
  // saving to GitHub: when two saves happen at the same moment GitHub refuses one (409): try it again a moment later
  // No connection (e.g. a Wi-Fi that blocks GitHub)? The save waits in Safari and is sent again every minute until it works.
  const later = async (opts) => {
    const box = JSON.parse(await GM.getValue("outbox", "[]") || "[]");
    if (!box.some(x => x.url === opts.url)) box.push({ url: opts.url, data: opts.data, at: Date.now() });
    GM.setValue("outbox", JSON.stringify(box.filter(x => Date.now() - x.at < 3 * 864e5).slice(-300)));
  };
  const gmPut = opts => {
    let n = 0;
    const go = () => GM.xmlHttpRequest({ ...opts,
      onload: r => {
        if (r.status === 409 && n++ < 5) return setTimeout(go, 700 + Math.random() * 1800);
        if (r.status === 0 || r.status >= 500) later(opts);
        if (opts.onload) opts.onload(r);
      },
      onerror: e => { later(opts); if (opts.onerror) opts.onerror(e); } });
    go();
  };
  setInterval(async () => {
    const box = JSON.parse(await GM.getValue("outbox", "[]") || "[]"); if (!box.length) return;
    const t = await GM.getValue("token", ""); if (!t) return;
    const x = box[0];
    GM.xmlHttpRequest({ method: "PUT", url: x.url, data: x.data,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      onload: async r => { if (r.status < 300 || r.status === 422) {   // 422: already saved
          const b2 = JSON.parse(await GM.getValue("outbox", "[]") || "[]").filter(y => y.url !== x.url);
          GM.setValue("outbox", JSON.stringify(b2)); console.log("[MyApp] waiting save sent", r.status, b2.length, "left"); } } });
  }, 20000);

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

  /* Welcome to the Jungle (v20): the offer page you open is saved once, so MyApp can check it against your target and write the letter.
     Only the page you opened, nothing is clicked. Nothing else of the LinkedIn reader runs on this site. */
  if (location.hostname.endsWith("welcometothejungle.com")) {
    const seen = {};
    setInterval(async () => {
      const m = location.pathname.match(/\/companies\/([^/]+)\/jobs\/([^/?#]+)/); if (!m) return;
      const key = m[1] + "/" + m[2];
      let text = "";
      for (const sc of document.querySelectorAll('script[type="application/ld+json"]')) {
        try { const j = JSON.parse(sc.textContent); const x = [].concat(j["@graph"] || j).find(y => y && y["@type"] === "JobPosting");
              if (x && x.description) { const d = document.createElement("div"); d.innerHTML = x.description; text = [x.title, (x.hiringOrganization || {}).name, d.innerText].filter(Boolean).join("\n"); } } catch {}
      }
      if (text.length < 400) text = ((document.querySelector("main") || document.body).innerText || "").trim();
      if (text.length < 400 || (seen[key] || 0) >= text.length) return;
      seen[key] = text.length;
      const done = JSON.parse(await GM.getValue("wttj", "{}") || "{}"); if ((done[key] || 0) >= text.length) return;
      const t = await token(); if (!t) return;
      done[key] = text.length; GM.setValue("wttj", JSON.stringify(Object.fromEntries(Object.entries(done).slice(-500))));
      const body = JSON.stringify({ kind: "page", site: "wttj", path: key, u: location.origin + location.pathname, title: document.title, t: text.slice(0, 30000), at: new Date().toISOString(), v: 20 });
      gmPut({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-page-wttj.json`,
        headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
        data: JSON.stringify({ message: "Offer page: " + document.title.slice(0, 80), content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
        onload: r => console.log("[MyApp] WTTJ offer", key, "→ GitHub", r.status) });
    }, 1500);
    return;
  }

  let lastLen = 0;
  async function capture(force) {
    const url = location.href.split("?")[0].replace(/\/$/, ""), s = slug(url);
    if (!s || (url === lastUrl && !force) || /\/(overlay|recent-activity|details)\//.test(location.pathname)) return;
    const name = document.title.replace(/^\(\d+\)\s*/, "").split(" | ")[0].trim();
    let text = document.body.innerText || "";
    const i = name ? text.indexOf(name) : -1;
    text = text.slice(i > 0 ? i : 0);
    // the posts (Activity) and LinkedIn's suggestions take room for nothing: keep the profile itself, Education and the rest included
    const a = text.indexOf("\nActivity\n"), e = text.indexOf("\nExperience\n");
    if (a > 0 && e > a) text = text.slice(0, a) + text.slice(e);
    const side = text.search(/\n(More profiles for you|People you may know|Explore Premium profiles|You might like)\n/);
    if (side > 0) text = text.slice(0, side);
    text = text.slice(0, 40000);
    if (text.length < 300) return;                       // page not loaded yet: tried again in a moment
    lastUrl = url;
    if (force && text.length < lastLen + 400) return;    // nothing new appeared since the last save
    lastLen = text.length;
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ u: url, n: name, t: text, at: new Date().toISOString(), kind: "profile" });
    const path = `state/captures/${Date.now()}-${s.replace(/[^a-z0-9-]/gi, "").slice(0, 60)}.json`;
    gmPut({
      method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/${path}`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Capture: " + name, content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => { if (r.status === 401) GM.setValue("token", ""); },        // a refused key is asked again on the next profile
    });
    savePhoto(s, name, t);
  }

  /* The profile photo shown at the top of the page → MyApp (state/networking_photos/<slug>.jpg), once per person.
     It is the image LinkedIn already displays (its image server, usually from Safari's cache): nothing is clicked or opened. */
  async function savePhoto(s, name, t) {
    if (await GM.getValue("photo:" + s, "")) return;
    const img = [...document.querySelectorAll("main img")].find(i => /profile-displayphoto/.test(i.src) && (i.naturalWidth || i.width) >= 100 && (!name || !i.alt || i.alt.includes(name.split(" ")[0])));
    if (!img) return;
    GM.xmlHttpRequest({ method: "GET", url: img.src, responseType: "arraybuffer", onload: r => {
      if (r.status !== 200 || !r.response) return;
      const u8 = new Uint8Array(r.response); let bin = ""; for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
      const path = `state/networking_photos/${s.replace(/[^a-z0-9-]/gi, "").slice(0, 80)}.jpg`;
      GM.xmlHttpRequest({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/${path}`,
        headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
        data: JSON.stringify({ message: "Photo: " + name, content: btoa(bin), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
        onload: x => { if (x.status < 300 || x.status === 422) GM.setValue("photo:" + s, "1"); } });
    } });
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
  // Who the script may save: people you track (list kept by your Mac) + all your LinkedIn connections (fixed list).
  // Anyone else is never sent anywhere.
  const getList = (t, file) => new Promise(res => {
    const timer = setTimeout(() => res(null), 15000);
    GM.xmlHttpRequest({ method: "GET", url: `https://api.github.com/repos/${REPO}/contents/state/${file}`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github.raw" },
      onload: r => { clearTimeout(timer); console.log("[MyApp]", file, "→ GitHub", r.status); try { res(r.status === 200 ? JSON.parse(r.responseText) : null); } catch { res(null); } },
      onerror: e => { clearTimeout(timer); console.log("[MyApp]", file, "failed", e); res(null); } });
  });
  async function trackedPeople() {
    if (tracked && Date.now() - tracked.at < 3600e3) return tracked;
    const t = await token(); if (!t) return null;
    const [a, b] = await Promise.all([getList(t, "networking_tracked.json"), getList(t, "networking_connections.json")]);
    if (!a && !b) return tracked;
    tracked = { at: Date.now(), names: [...new Set([...(a && a.names || []), ...(b && b.names || [])])], slugs: [...new Set([...(a && a.slugs || []), ...(b && b.slugs || [])])] };
    console.log("[MyApp] people MyApp may save:", tracked.names.length);
    return tracked;
  }
  let lastThread = "", lastThreadLen = 0;
  const ping = async (status, who) => {   // tells the Mac what happened, so it can confirm with a notification (no message text)
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ kind: "ping", status, n: who || "", at: new Date().toISOString(), v: 18 });
    gmPut({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-ping.json`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Ping v29: " + status, content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => { console.log("[MyApp] ping", status, "→ GitHub", r.status); if (r.status === 401) GM.setValue("token", ""); },
      onerror: e => console.log("[MyApp] ping", status, "failed", e) });
  };
  const said = new Set();
  const diag = (th, reason) => { if (said.has(th + reason)) return; said.add(th + reason); ping("debug_" + reason); };   // why nothing was saved (no name, no text)
  const lastLenBy = {};
  // one conversation pane (the Messaging page, or a chat window opened from a profile) → MyApp, only if the person is in MyApp
  async function savePane(th, pane, threadUrl) {
    const link = [...pane.querySelectorAll('a[href*="/in/"]')].map(a => a.href).find(h => slug(h) && !/\/in\/me\b/.test(h)) || "";
    const head = [...pane.querySelectorAll("h2, .msg-entity-lockup__entity-title, .msg-thread__link-to-profile, [class*='bubble-header__title'], [class*='overlay-bubble-header'] a, [class*='entity-lockup__entity-title'], [class*='thread__link-to-profile']")].find(h => !/conversation list|messaging/i.test(h.innerText || "")) || pane.querySelector("h2, .msg-entity-lockup__entity-title, .msg-thread__link-to-profile, [class*='bubble-header__title'], [class*='overlay-bubble-header'] a");
    const name = (head && head.innerText || "").split("\n")[0].split(/,| [–—-] /)[0].trim();   // "Daniel Mullarkey, CFA" → "Daniel Mullarkey"
    const full = pane.innerText || "", text = full.slice(-20000);
    if (text.length < 80) return diag(th, "empty_pane");
    if (text.length < (lastLenBy[th] || 0) + 40) return;
    const tp = await trackedPeople(); if (!tp) return diag(th, "no_tracked_list");
    // Who is it? LinkedIn's messaging links often use internal ids, so also look for a known name at the top of the pane
    const sl = (slug(link) || "").toLowerCase(), top = " " + nk(head && head.innerText || "") + " ";
    const who = (sl && tp.slugs.includes(sl)) ? name : (name && tp.names.includes(nk(name))) ? name : tp.names.find(n => n.includes(" ") && top.includes(" " + n + " "));
    if (!who) { if (lastLenBy[th] !== 1e9) { lastLenBy[th] = 1e9; ping("not_tracked"); } return; }   // not someone in MyApp: no name, no text leaves Safari
    lastLenBy[th] = text.length;
    const seenLen = JSON.parse(await GM.getValue("threadLen2", "{}") || "{}");
    if (Math.abs((seenLen[th] || 0) - text.length) < 40) { ping("same", name || who); return; }   // nothing new since the last save
    seenLen[th] = text.length; GM.setValue("threadLen2", JSON.stringify(seenLen));
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ u: link.split("?")[0], n: name || who, t: text, thread: threadUrl, at: new Date().toISOString(), kind: "thread" });
    gmPut({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-thread-${th.replace(/[^a-z0-9-]/gi, "").slice(0, 40)}.json`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Conversation: " + (name || who), content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => { console.log("[MyApp] conversation", name || who, "→ GitHub", r.status, r.status >= 300 ? r.responseText.slice(0, 200) : ""); if (r.status === 401) GM.setValue("token", ""); },
      onerror: e => console.log("[MyApp] conversation upload failed", e) });
  }
  async function captureThread() {
    // 1. the Messaging page
    const th = (location.pathname.match(/\/messaging\/thread\/([^/]+)/) || [])[1];
    if (th) {
      if (th !== lastThread) { console.log("[MyApp] conversation open:", th.slice(0, 12)); lastThread = th; }
      // 30/12 (v29): the open conversation only, never the conversation list next to it (v28 took the whole page)
      const LIST = ".msg-conversations-container, [class*='msg-conversations-container'], [class*='conversation-list'], [class*='conversations-list']";
      const ml = document.querySelector(".msg-s-message-list, [class*='msg-s-message-list']");
      let pane = document.querySelector(".msg-convo-wrapper, .msg-thread");
      if (ml && (!pane || (pane.innerText || "").length < 80)) {
        pane = ml;
        while (pane.parentElement && pane.parentElement !== document.body && !pane.parentElement.querySelector(LIST)) pane = pane.parentElement;
      }
      if (pane && pane.querySelector(LIST)) pane = null;   // still holds the list: save nothing
      if (!pane) diag(th, "no_pane"); else await savePane(th, pane, location.href.split("?")[0]);
    }
    // 2. chat windows opened anywhere on LinkedIn (e.g. "Message" on a profile), bottom right of the page
    for (const b of document.querySelectorAll("[class*='msg-overlay-conversation-bubble']")) {
      if (b.offsetHeight < 160 || !b.querySelector("[class*='msg-s-message-list'], [class*='message-list']")) continue;   // minimised window
      const h = b.querySelector("[class*='bubble-header__title'], [class*='overlay-bubble-header'] h2, [class*='overlay-bubble-header'] a");
      const nm = (h && h.innerText || "").split("\n")[0].trim(); if (!nm) continue;
      await savePane("overlay-" + nk(nm).replace(/ /g, "-"), b, "");
    }
  }
  // Status is written to Safari's JavaScript console only (Develop → Show JavaScript Console), never on the page
  const log = (...a) => console.log("[MyApp]", ...a);
  // Conversations are read ~1 s after the page shows something new (no fixed wait), and every 5 s as a safety net
  let busy = false, soon = 0;
  const runThread = async () => {
    if (busy) return; busy = true;
    try { await captureThread(); }
    catch (e) { log("conversation error", e); ping("debug_error_" + String(e && e.message || e).replace(/[^\w .:-]/g, "").slice(0, 60)); }
    busy = false;
  };
  new MutationObserver(() => { if (!soon) soon = setTimeout(() => { soon = 0; runThread(); }, 1000); })
    .observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  setInterval(runThread, 5000);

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
    const body = JSON.stringify({ kind: "live", items, at: new Date().toISOString(), v: 18 });
    gmPut({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-live.json`,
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
  // New messages from the conversation lists: the Messaging page (left column) and the chat list at the bottom right of
  // every LinkedIn page. Read every 4 s: name, date, first line. A new first line = a new message.
  let snips = null, listDiag = "";
  const DATE = /^(\d{1,2}[:h]\d{2}\s?([AP]M)?|[A-Z][a-zé]{2,4}\.? \d{1,2}|\d{1,2} [a-zé]{3,5}\.?|Today|Yesterday|Aujourd.hui|Hier|Mon|Tue|Wed|Thu|Fri|Sat|Sun|lun\.?|mar\.?|mer\.?|jeu\.?|ven\.?|sam\.?|dim\.?|\d+\s?(m|h|d|w|min|j|sem)\.?|now|maintenant)$/i;
  const NOISE = /^(Status is|Active now|Active conversation|Conversation active|Press return|Appuyez sur|Mobile$|•$|\.$|Sponsored|Sponsorisé|InMail|Unread|Non lu|\d+$|Open the options|Mark as|Star)/i;
  function cards() {
    const set = new Set(document.querySelectorAll(".msg-conversation-listitem, .msg-conversations-container__convo-item, .msg-overlay-list-bubble__convo-item, [class*='msg-conversation-card'], [class*='convo-item']"));
    document.querySelectorAll('a[href*="/messaging/thread/"]').forEach(a => { const li = a.closest("li"); if (li) set.add(li); });
    // keep the outermost card only
    return [...set].filter(el => ![...set].some(o => o !== el && o.contains(el)));
  }
  function parseCard(r) {
    const L = (r.innerText || "").split("\n").map(x => x.trim()).filter(Boolean);
    if (L.length < 2 || L.join(" ").length > 600) return null;
    const unread = /unread/i.test(r.className) || L.some(l => /^\d+$/.test(l)) || !!r.querySelector("[class*='unread'], .notification-badge");
    const lines = L.filter(l => !NOISE.test(l));
    const full = lines[0], di = lines.findIndex((l, i) => i > 0 && DATE.test(l));
    const rest = (di > 0 ? lines.slice(di + 1) : lines.slice(1)).filter(l => !DATE.test(l));
    const sn = rest.join(" ").replace(/\s+/g, " ").replace(/\s*\.?\s*(Active conversation|Press return to go to conversation details|Conversation active)\.?/gi, "").trim();
    const a = r.querySelector('a[href*="/messaging/thread/"]');
    return { full, sn, unread, th: a ? a.href.split("?")[0] : "" };
  }
  setInterval(async () => {
    if (!snips) snips = JSON.parse(await GM.getValue("snips2", "{}") || "{}");
    const list = cards();
    let changed = false, parsed = 0;
    list.forEach(r => {
      const c = parseCard(r); if (!c || !c.full || !c.sn) return;
      parsed++;
      const name = c.full.split(/,| [–—-] /)[0].trim(), key = c.th || nk(name);
      const group = / et | and /.test(c.full) || c.full.split(",").slice(1).some(x => x.trim().split(/\s+/).length >= 2);
      if (group || snips[key] === c.sn) return;
      const first = !(key in snips); snips[key] = c.sn; changed = true;
      if (first && !c.unread) return;                                   // what was already there before: not new
      const m = c.sn.match(/^(Vous|You)\s?:\s*/i), them = c.sn.match(/^([^:]{2,40})\s?:\s*/);
      const t = m ? c.sn.slice(m[0].length) : them && nk(name).startsWith(nk(them[1])) ? c.sn.slice(them[0].length) : c.sn;
      const it = { id: "snip-" + key.replace(/\W/g, "").slice(-30) + "-" + t.slice(0, 20).replace(/\W/g, ""), n: m ? ME : name, t, at: new Date().toISOString(), thread: c.th, parts: m ? [{ n: name }] : [] };
      addLive(it, true).catch(() => {});
    });
    if (changed) GM.setValue("snips2", JSON.stringify(snips));
    // one line per page type in the Mac log, so a change in LinkedIn's page can be spotted and fixed
    const d = `list_${location.pathname.startsWith("/messaging") ? "msg" : "page"}_${list.length ? (parsed ? "ok" : "unparsed") : "none"}`;
    if (d !== listDiag && (list.length || location.pathname.startsWith("/messaging"))) { listDiag = d; log(d, list.length, parsed); if (!said.has(d)) { said.add(d); ping("debug_" + d + "_" + list.length + "_" + parsed); } }
  }, 2000);

  /* Your Sent invitations page and your Connections page: read when you open them (and again when you scroll and more loads),
     so MyApp syncs your requests by itself (no copy-paste). Only your own lists, nothing is clicked. */
  let listLen = {}, listT = 0;
  setInterval(() => {
    const kind = /\/mynetwork\/invitation-manager\/sent/.test(location.pathname) ? "sent" : /\/mynetwork\/invite-connect\/connections/.test(location.pathname) ? "connections" : "";
    if (!kind) return;
    const text = (document.querySelector("main") || document.body).innerText || "";
    if (text.length < 300 || text.length < (listLen[kind] || 0) + 300) return;
    clearTimeout(listT);
    listT = setTimeout(async () => {
      const now = (document.querySelector("main") || document.body).innerText || "";
      if (now.length < (listLen[kind] || 0) + 300) return;
      listLen[kind] = now.length;
      const t = await token(); if (!t) return;
      const body = JSON.stringify({ kind, t: now.slice(0, 300000), at: new Date().toISOString(), v: 18 });
      gmPut({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-${kind}.json`,
        headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
        data: JSON.stringify({ message: "List: " + kind, content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
        onload: r => log(kind, "list → GitHub", r.status) });
    }, 2500);
  }, 2000);

  /* Invitations you send yourself (v21): when you click Connect and then Send, the person is saved at once so MyApp knows
     whom you invited. It only notices your own clicks; nothing on the page is clicked or changed. */
  let pendingConnect = null;
  async function sendConnect() {
    const c = pendingConnect; pendingConnect = null; if (!c || !c.n) return;
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ kind: "connect", n: c.n, u: c.u, head: c.head, at: new Date().toISOString(), v: 21 });
    gmPut({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-connect.json`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Request: " + c.n.slice(0, 60), content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => log("connect", c.n, "→ GitHub", r.status) });
  }
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("button, a"); if (!b) return;
    const lab = ((b.getAttribute("aria-label") || "") + " " + (b.innerText || "")).replace(/\s+/g, " ").trim();
    const m = lab.match(/Invite (.+?) to connect/i) || lab.match(/Inviter (.+?) à rejoindre/i);
    if (m || /^(Connect|Se connecter)\b/i.test((b.innerText || "").trim())) {
      const card = b.closest("li, .entity-result, [data-chameleon-result-urn], [data-view-name='search-entity-result-universal-template']");
      const a = card && card.querySelector('a[href*="/in/"]');
      const onProfile = slug(location.href);
      const u = (a ? a.href : onProfile ? location.href : "").split("?")[0];
      const n = m ? m[1].trim() : a ? (a.innerText || "").split("\n")[0].trim() : document.title.replace(/^\(\d+\)\s*/, "").split(" | ")[0].trim();
      const lines = card ? (card.innerText || "").split("\n").map(x => x.trim()).filter(Boolean) : (document.querySelector("main h1") ? [n, (document.querySelector("main .text-body-medium") || {}).innerText || ""] : []);
      const head = lines.find((x, i) => i > 0 && x !== n && !/^(•|·)|degree|^(1st|2nd|3rd)|connect|message|follow/i.test(x)) || "";
      pendingConnect = { n, u, head, at: Date.now() };
      // no "Send" step (LinkedIn sometimes sends at once): saved when the button turns to Pending
      setTimeout(() => { if (pendingConnect && pendingConnect.n === n && /pending|en attente/i.test((b.innerText || "") + (b.getAttribute("aria-label") || ""))) sendConnect(); }, 4000);
      return;
    }
    if (pendingConnect && Date.now() - pendingConnect.at < 120000 && /(^|\s)(Send|Send without a note|Send now|Envoyer|Envoyer sans note)(\s|$)/i.test(lab)) sendConnect();
  }, true);

  /* Job offers (v19): when you open a LinkedIn job (its own page, or the right-hand pane in a job search), its description is
     saved once so MyApp can write the cover letter. Only the page you opened, nothing is clicked. */
  let jobSeen = null;
  setInterval(async () => {
    const id = (location.pathname.match(/\/jobs\/view\/(\d+)/) || [])[1] || new URLSearchParams(location.search).get("currentJobId");
    if (!id) return;
    const box = document.querySelector("#job-details, .jobs-description__content, .jobs-description-content__text, [class*='jobs-description']");
    const text = ((box && box.innerText) || "").trim();
    if (text.length < 400) return;                                            // description not loaded yet
    if (!jobSeen) jobSeen = JSON.parse(await GM.getValue("jobs", "{}") || "{}");
    if ((jobSeen[id] || 0) >= text.length) return;                            // already saved
    const top = document.querySelector(".job-details-jobs-unified-top-card__container--two-pane, .jobs-unified-top-card, .job-details-jobs-unified-top-card__primary-description-container, .jobs-details__main-content, main");
    const q = sel => ((document.querySelector(sel) || {}).innerText || "").trim().split("\n")[0];
    const title = q(".job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title, h1");
    const company = q(".job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name");
    const t = await token(); if (!t) return;
    jobSeen[id] = text.length; GM.setValue("jobs", JSON.stringify(Object.fromEntries(Object.entries(jobSeen).slice(-500))));
    const head = ((top && top.innerText) || "").slice(0, 1500);
    const body = JSON.stringify({ kind: "job", job: id, u: "https://www.linkedin.com/jobs/view/" + id + "/", title, company, head, t: text.slice(0, 30000), at: new Date().toISOString(), v: 19 });
    gmPut({ method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/state/captures/${Date.now()}-job-${id}.json`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Job offer: " + (company || "") + " – " + (title || id), content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => console.log("[MyApp] job", id, "→ GitHub", r.status) });
  }, 1500);


  /* ---- People search filters (v22): when you filter a LinkedIn people search by Current company and/or Location, MyApp
     learns the company id and the location id (from the address) with the name that goes with them (from the results:
     "Current: … at <Company>", and the location lines). Next time, "People · analyst" opens the search already filtered.
     Nothing is clicked; only the ids and names are saved (state/networking_li_filters.json). */
  const learned = {};
  async function saveFilter(compId, company, geoId, place) {
    const t = await token(); if (!t) return;
    const url = `https://api.github.com/repos/${REPO}/contents/state/networking_li_filters.json`;
    GM.xmlHttpRequest({ method: "GET", url, headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json" }, onload: r => {
      let doc = { companies: {}, geos: {} }, sha;
      if (r.status === 200) { const j = JSON.parse(r.responseText); sha = j.sha; try { doc = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, ""))))); } catch {} }
      doc.companies = doc.companies || {}; doc.geos = doc.geos || {};
      if (compId && company && (doc.companies[compId] || {}).label === company) { if (!geoId) return; }
      if (compId && company) doc.companies[compId] = { label: company, at: new Date().toISOString() };
      if (geoId && place) doc.geos[geoId] = { label: place, at: new Date().toISOString() };
      gmPut({ method: "PUT", url, headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
        data: JSON.stringify({ message: "LinkedIn search filter: " + (company || place), content: b64(JSON.stringify(doc, null, 1)), ...(sha ? { sha } : {}), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
        onload: r2 => console.log("[MyApp] search filter learned", company, place, r2.status) });
    } });
  }
  /* v23 (15/12): a company page you open (linkedin.com/company/…) shows "See all N employees", a link that carries the
     company's id (currentCompany=…). MyApp keeps that id with the page's name, so the Current company filter works for
     every firm you have looked at. Read only: nothing is clicked, no page is opened. */
  setInterval(async () => {
    if (!/^\/company\/[^/]+/.test(location.pathname)) return;
    const slugC = location.pathname.split("/")[2];
    if (learned["c:" + slugC]) return;
    // the tab title is "Lazard: Posts | LinkedIn" or "Lazard | LinkedIn" on every tab of a company page
    const name = (((document.querySelector("main h1") || document.querySelector("h1") || {}).innerText || "").trim()
      || document.title.replace(/\s*\|\s*LinkedIn\s*$/i, "").replace(/:\s*[^:]*$/, "").replace(/^\(\d+\)\s*/, "")).trim();
    if (!name || /^linkedin$/i.test(name)) return;
    // 1) a link that carries the id (employees, jobs); 2) else the company id the page itself is built on (urn:li:…company:N)
    const hrefs = [...document.querySelectorAll("a[href]")].map(a => decodeURIComponent(a.getAttribute("href") || ""));
    const fromLink = hrefs.map(h => (h.match(/currentCompany=\[?"?(\d+)/) || h.match(/f_C=(\d+)/) || [])[1]).filter(Boolean);
    const html = document.documentElement.innerHTML;
    const urns = {}; (html.match(/urn:li:(?:fsd_|fs_normalized_)?company:(\d+)/g) || []).forEach(u => { const n = u.split(":").pop(); urns[n] = (urns[n] || 0) + 1; });
    const topUrn = Object.entries(urns).sort((a, b) => b[1] - a[1])[0];
    const id = fromLink[0] || (topUrn && topUrn[1] >= 3 ? topUrn[0] : "");
    learned["c:" + slugC] = 1;
    if (id && name.length <= 90) saveFilter(id, name, "", "");
    // once per version: what the page offered, so a LinkedIn change can be fixed quickly (ids and counts only)
    if (await GM.getValue("cdebug", "") === "25") return;
    await GM.setValue("cdebug", "25");
    const t = await token(); if (!t) return;
    const url = `https://api.github.com/repos/${REPO}/contents/state/debug/li_company_page.json`;
    const body = JSON.stringify({ at: new Date().toISOString(), path: location.pathname, name, chosen: id, from_links: fromLink.slice(0, 10), urns: Object.entries(urns).sort((a, b) => b[1] - a[1]).slice(0, 10),
      sample_links: hrefs.filter(h => /search|jobs|company/.test(h)).slice(0, 25) }, null, 1);
    GM.xmlHttpRequest({ method: "GET", url, headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json" }, onload: r => {
      const sha = r.status === 200 ? JSON.parse(r.responseText).sha : undefined;
      gmPut({ method: "PUT", url, headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
        data: JSON.stringify({ message: "LinkedIn company page check", content: b64(body), ...(sha ? { sha } : {}), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }) });
    } });
  }, 3000);
  setInterval(async () => {
    if (!location.pathname.startsWith("/search/results/people")) return;
    const q = new URLSearchParams(location.search);
    const ids = k => { try { return JSON.parse(q.get(k) || "[]"); } catch { return []; } };
    const comp = ids("currentCompany"), geo = ids("geoUrn");
    if (comp.length !== 1 && geo.length !== 1) return;
    const lines = (document.querySelector("main") || document.body).innerText.split("\n").map(x => x.trim()).filter(Boolean);
    const top = arr => { const c = {}; arr.forEach(x => c[x] = (c[x] || 0) + 1); const b = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return b && b[1] >= 2 ? b[0] : ""; };
    const company = comp.length === 1 ? top(lines.filter(l => /^(Current|Actuel)\s*:/i.test(l)).map(l => l.replace(/^.*?\s(at|chez)\s+/i, "").trim())) : "";
    const place = geo.length === 1 ? top(lines.filter(l => /^[A-ZÀ-Ý][^,]{1,40}(, [^,]{2,40}){1,2}$/.test(l) && !/\b(at|chez)\b/.test(l))) : "";
    const key = comp.join() + "|" + geo.join() + "|" + company + "|" + place;
    if ((!company && comp.length === 1) || (!place && geo.length === 1) || learned[key]) return;
    learned[key] = 1;
    saveFilter(company ? comp[0] : "", company, place ? geo[0] : "", place);
  }, 3000);

  let pending = "";
  setInterval(() => {
    const u = location.href.split("?")[0].replace(/\/$/, "");
    if (u !== lastUrl && u !== pending && slug(u)) { pending = u; lastLen = 0; setTimeout(() => { if (location.href.split("?")[0].replace(/\/$/, "") === u) { capture(); if (window.name === "li" && lastUrl === u) readDown(); } pending = ""; }, WAIT); }
  }, 700);
})();
