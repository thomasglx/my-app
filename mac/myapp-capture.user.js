// ==UserScript==
// @name         MyApp – capture LinkedIn profiles
// @description  Saves the LinkedIn profile you are looking at to MyApp (your private MyOffers repo). It only reads the page you opened: no clicks, no extra requests to LinkedIn.
// @match        https://www.linkedin.com/in/*
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @run-at       document-idle
// @version      1
// ==/UserScript==
(() => {
  const REPO = "thomasglx/MyOffers", WAIT = 6000;
  let lastUrl = "";

  const slug = u => (u.match(/\/in\/([^/?#]+)/) || [])[1];
  const b64 = s => btoa(unescape(encodeURIComponent(s)));

  function toast(msg, ok = true) {
    const d = document.createElement("div");
    d.textContent = msg;
    d.style.cssText = `position:fixed;bottom:18px;right:18px;z-index:2147483647;padding:8px 14px;border-radius:999px;font:600 13px -apple-system,sans-serif;color:#fff;background:${ok ? "#263F48" : "#A3342A"};box-shadow:0 4px 16px rgba(0,0,0,.2)`;
    document.body.appendChild(d); setTimeout(() => d.remove(), 2500);
  }

  async function token() {
    let t = await GM.getValue("token", "");
    if (!t) {
      t = (prompt("MyApp: paste your GitHub key once (Terminal: security find-generic-password -s myapp-github -w | pbcopy, then Cmd+V)") || "").replace(/[^A-Za-z0-9_]/g, "");
      if (t) await GM.setValue("token", t);
    }
    return t;
  }

  async function capture() {
    const url = location.href.split("?")[0].replace(/\/$/, ""), s = slug(url);
    if (!s || url === lastUrl || /\/(overlay|recent-activity|details)\//.test(location.pathname)) return;
    lastUrl = url;
    const name = document.title.replace(/^\(\d+\)\s*/, "").split(" | ")[0].trim();
    let text = document.body.innerText || "";
    const i = name ? text.indexOf(name) : -1;
    text = text.slice(i > 0 ? i : 0).slice(0, 15000);
    if (text.length < 300) return;                       // page not loaded (or not a profile)
    const t = await token(); if (!t) return;
    const body = JSON.stringify({ u: url, n: name, t: text, at: new Date().toISOString(), kind: "profile" });
    const path = `state/captures/${Date.now()}-${s.replace(/[^a-z0-9-]/gi, "").slice(0, 60)}.json`;
    GM.xmlHttpRequest({
      method: "PUT", url: `https://api.github.com/repos/${REPO}/contents/${path}`,
      headers: { Authorization: "Bearer " + t, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      data: JSON.stringify({ message: "Capture: " + name, content: b64(body), committer: { name: "MyApp Safari", email: "myapp@users.noreply.github.com" } }),
      onload: r => r.status < 300 ? toast("Saved to MyApp ✓") : (r.status === 401 ? (GM.setValue("token", ""), toast("MyApp: key refused, reload to paste it again", false)) : toast("MyApp: not saved (" + r.status + ")", false)),
      onerror: () => toast("MyApp: not saved (network)", false),
    });
  }

  // LinkedIn changes pages without reloading: check the address every 2 s, capture 6 s after a new profile opens
  let pending = "";
  setInterval(() => {
    const u = location.href.split("?")[0].replace(/\/$/, "");
    if (u !== lastUrl && u !== pending && slug(u)) { pending = u; setTimeout(() => { if (location.href.split("?")[0].replace(/\/$/, "") === u) capture(); pending = ""; }, WAIT); }
  }, 2000);
})();
