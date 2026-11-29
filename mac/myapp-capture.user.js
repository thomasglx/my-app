// ==UserScript==
// @name         MyApp – capture LinkedIn profiles
// @description  Saves the LinkedIn profile you are looking at to MyApp (your private MyOffers repo). It only reads the page you opened: no clicks, no extra requests to LinkedIn.
// @match        https://www.linkedin.com/in/*
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @run-at       document-idle
// @version      3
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

  let pending = "";
  setInterval(() => {
    const u = location.href.split("?")[0].replace(/\/$/, "");
    if (u !== lastUrl && u !== pending && slug(u)) { pending = u; lastLen = 0; setTimeout(() => { if (location.href.split("?")[0].replace(/\/$/, "") === u) { capture(); if (window.name === "li") readDown(); } pending = ""; }, WAIT); }
  }, 2000);
})();
