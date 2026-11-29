// ==UserScript==
// @name         MyApp – live LinkedIn messages
// @description  Keeps a copy of the LinkedIn messages your open LinkedIn tab already receives, so MyApp shows them within seconds. It sends nothing to LinkedIn, adds nothing to the page and clicks nothing. Works together with "MyApp – capture LinkedIn profiles and conversations".
// @match        https://www.linkedin.com/*
// @inject-into  page
// @run-at       document-start
// @grant        none
// @noframes
// @version      3
// @updateURL    https://thomasglx.github.io/my-app/myapp-live.user.js
// @downloadURL  https://thomasglx.github.io/my-app/myapp-live.user.js
// ==/UserScript==
(() => {
  /* LinkedIn's own page receives every new message (full text) through its live connection, and the full conversations
     when it loads Messaging. This script only reads those answers as they arrive, inside your own Safari tab:
     no extra request, no second session, nothing changed on the page. Each message is handed to the other MyApp script
     (window message), which decides whether it concerns someone in MyApp and saves it. */
  const RT = /\/realtime\//, MSG = /messag|messenger/i;
  // The other MyApp script starts after the page has loaded: keep what arrives before, hand it over when it says "ready"
  let ready = false, early = [];
  const post = (items, dbg) => {
    const m = { myappLive: items || [], myappLiveDebug: dbg || "" };
    if (!ready) { if (early.length < 300) early.push(m); return; }
    send(m);
  };
  // private event names on the document (LinkedIn's own code never listens to them); text only
  const send = m => { try { document.dispatchEvent(new CustomEvent("myapp-live-x9", { detail: JSON.stringify(m) })); } catch {} };
  document.addEventListener("myapp-ready-x9", () => { if (ready) return; ready = true; early.forEach(send); early = []; });
  const said = new Set();
  const debug = d => { if (!said.has(d)) { said.add(d); post([], d); } };
  debug("live_loaded");

  const txt = v => typeof v === "string" ? v : v && typeof v.text === "string" ? v.text : "";
  const slugOf = u => ((String(u || "").match(/\/in\/([^/?#"]+)/) || [])[1] || "");
  const threadOf = s => { const m = String(s || "").match(/(2-[A-Za-z0-9+/=_-]{10,})/); return m ? "https://www.linkedin.com/messaging/thread/" + m[1] + "/" : ""; };

  // a person anywhere below x: {firstName, lastName, profileUrl / publicIdentifier}
  function personIn(x, refs, depth = 0) {
    if (!x || typeof x !== "object" || depth > 6) return null;
    if (typeof x === "string") return null;
    const f = txt(x.firstName), l = txt(x.lastName);
    if (f || l) return { n: (f + " " + l).trim(), u: x.profileUrl || x.url || (x.publicIdentifier ? "https://www.linkedin.com/in/" + x.publicIdentifier : "") };
    for (const [k, v] of Object.entries(x)) {
      const w = k.startsWith("*") && typeof v === "string" ? refs.get(v) : v;
      if (w && typeof w === "object") { const r = personIn(w, refs, depth + 1); if (r) return r; }
    }
    return null;
  }
  // every message object in a LinkedIn answer: {body:{text}, sender, deliveredAt, conversation}
  function walk(x, refs, out, depth = 0) {
    if (!x || typeof x !== "object" || depth > 14) return;
    if (Array.isArray(x)) { x.forEach(y => walk(y, refs, out, depth + 1)); return; }
    const body = x.body && txt(x.body);
    const sendK = Object.keys(x).find(k => /^\*?(sender|actor|from)$/i.test(k));
    if (body && sendK) {
      const s = x[sendK], sender = personIn(typeof s === "string" ? refs.get(s) : s, refs) || {};
      const convK = Object.keys(x).find(k => /conversation/i.test(k));
      const conv = convK ? (typeof x[convK] === "string" ? x[convK] : x[convK] && (x[convK].entityUrn || x[convK].backendUrn || "")) : "";
      const convObj = convK && typeof x[convK] === "string" ? refs.get(x[convK]) : convK ? x[convK] : null;
      // the other people in that conversation (to know who your own message went to)
      const parts = [];
      if (convObj && typeof convObj === "object") {
        const pk = Object.keys(convObj).find(k => /participants/i.test(k));
        (Array.isArray(convObj[pk]) ? convObj[pk] : []).forEach(p => { const r = personIn(typeof p === "string" ? refs.get(p) : p, refs); if (r) parts.push(r); });
      }
      const at = typeof x.deliveredAt === "number" ? new Date(x.deliveredAt).toISOString() : typeof x.createdAt === "number" ? new Date(x.createdAt).toISOString() : new Date().toISOString();
      const id = String(x.entityUrn || x.backendUrn || x.dashEntityUrn || "") || (at + body.slice(0, 30));
      out.push({ id, n: sender.n || "", u: sender.u || "", t: body.slice(0, 5000), at, thread: threadOf(conv || x.entityUrn || ""), parts: parts.slice(0, 6) });
      return;
    }
    for (const v of Object.values(x)) if (v && typeof v === "object") walk(v, refs, out, depth + 1);
  }
  function handle(json, src) {
    const refs = new Map();
    (Array.isArray(json && json.included) ? json.included : []).forEach(o => { if (o && o.entityUrn) refs.set(o.entityUrn, o); });
    const out = []; walk(json, refs, out);
    if (out.length) { post(out); debug("live_" + src + "_ok"); }
    else if (src === "stream") debug("live_stream_nomsg_" + Object.keys(json || {}).slice(0, 4).join("-").replace(/[^\w-]/g, "").slice(0, 50));
  }
  // live connection: "data: {…}" lines, one event per line
  function onStreamText(chunk, st) {
    st.buf += chunk;
    const lines = st.buf.split("\n"); st.buf = lines.pop();
    for (const l of lines) {
      const s = l.replace(/^data:\s?/, "").trim();
      if (!s || s[0] !== "{") continue;
      try { handle(JSON.parse(s), "stream"); } catch {}
    }
  }
  async function readStream(res) {
    try {
      debug("live_stream_seen");
      const rd = res.body.getReader(), dec = new TextDecoder(), st = { buf: "" };
      for (;;) { const { done, value } = await rd.read(); if (done) break; onStreamText(dec.decode(value, { stream: true }), st); }
    } catch {}
  }
  async function readJson(res) { try { handle(await res.json(), "page"); } catch {} }

  // fetch: answers are copied (clone), LinkedIn's own reading is untouched
  try {
    const of = window.fetch;
    window.fetch = new Proxy(of, { apply(t, self, args) {
      const p = Reflect.apply(t, self, args);
      try {
        const u = String(args[0] && args[0].url || args[0] || "");
        if (RT.test(u)) p.then(r => { try { readStream(r.clone()); } catch {} }, () => {});
        else if (MSG.test(u)) p.then(r => { try { if (/json/.test(r.headers.get("content-type") || "")) readJson(r.clone()); } catch {} }, () => {});
      } catch {}
      return p;
    } });
  } catch {}
  // XMLHttpRequest (some LinkedIn versions use it for the same answers)
  try {
    const X = XMLHttpRequest.prototype, oo = X.open;
    X.open = new Proxy(oo, { apply(t, xhr, args) {
      try {
        const u = String(args[1] || "");
        if (RT.test(u)) { const st = { buf: "", len: 0 }; debug("live_stream_seen");
          xhr.addEventListener("progress", () => { try { const s = xhr.responseText || ""; onStreamText(s.slice(st.len), st); st.len = s.length; } catch {} }); }
        else if (MSG.test(u)) xhr.addEventListener("load", () => { try { if (/json/.test(xhr.getResponseHeader("content-type") || "")) handle(JSON.parse(xhr.responseText), "page"); } catch {} });
      } catch {}
      return Reflect.apply(t, xhr, args);
    } });
  } catch {}
  // EventSource
  try {
    const OE = window.EventSource;
    if (OE) window.EventSource = new Proxy(OE, { construct(t, args, nt) {
      const es = Reflect.construct(t, args, nt);
      try { if (RT.test(String(args[0] || ""))) { debug("live_stream_seen"); es.addEventListener("message", e => { try { handle(JSON.parse(e.data), "stream"); } catch {} }); } } catch {}
      return es;
    } });
  } catch {}
})();
