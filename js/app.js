/* MyApp shell: first-launch setup, navigation between sections. */
(() => {
  const $ = id => document.getElementById(id);

  const SECTIONS = { news: () => News.show(), todo: () => Todo.show("todo"), calendar: () => Todo.show("calendar"), courses: () => Courses.show(location.hash.split("/")[1]),
                     offers: () => Offers.show(), networking: () => Networking.show(location.hash.split("/")[1]) };
  const current = () => { const k = location.hash.slice(1).split("/")[0]; return k in SECTIONS ? k : "todo"; };

  let running = false, lastOk = 0;
  async function start() {
    if (running) return;
    running = true;
    try { await startInner(); } finally { running = false; }
  }
  async function startInner() {
    window.name = "myapp";  // the → MyApp bookmark reuses this tab instead of opening a new one
    if (location.hash.startsWith("#capture=")) {
      if (!window.__MYAPP_PREVIEW__ && !GH.getToken()) return showSetup("Connect once in this window, then click the bookmark again.");
      const raw = location.hash.slice(9);
      history.replaceState(null, "", "#networking/today");
      Object.keys(SECTIONS).forEach(k => { $(k).hidden = k !== "networking"; }); $("setup").hidden = true;
      await Networking.show("today");
      return Networking.capture(raw);
    }
    const preview = !!window.__MYAPP_PREVIEW__;
    if (!preview && !GH.getToken()) return showSetup();
    const sec = current();
    $("setup").hidden = true; $("btn-disconnect").hidden = preview;
    Object.keys(SECTIONS).forEach(k => { $(k).hidden = k !== sec; });
    document.querySelectorAll(".nav-item").forEach(a => a.classList.toggle("active", a.dataset.section === sec));
    $("nav-sub").classList.toggle("open", sec === "networking");
    $("nav-sub-c").classList.toggle("open", sec === "courses");
    try { await SECTIONS[sec](); lastOk = Date.now(); if (sec === "offers") Networking.load().catch(() => {}); }
    catch (e) {
      if (e.status === 401 || e.status === 403) { GH.setToken(null); return showSetup(e.message); }
      if (sec === "offers" && Offers.hasData()) { return toastMsg("Couldn't refresh (connection). Showing the last data."); }
      $({ networking: "net-body", news: "news-body", todo: "todo-body", calendar: "cal-body", courses: "courses-body" }[current()] || "list").innerHTML = `<div class="empty error">Couldn't load ${current()}: ${String(e.message).replace(/</g, "&lt;")}</div>`;
    }
  }

  function showSetup(msg) {
    Object.keys(SECTIONS).forEach(k => { $(k).hidden = true; }); $("setup").hidden = false; $("btn-disconnect").hidden = true;
    $("setup-error").textContent = msg || "";
  }

  $("setup-form").addEventListener("submit", e => {
    e.preventDefault();
    GH.setToken($("token").value.trim());
    $("token").value = "";
    start();
  });
  $("btn-paste").addEventListener("click", async () => {
    try { const t = (await navigator.clipboard.readText()).trim(); if (t) { $("token").value = t; $("setup-form").requestSubmit(); } }
    catch { $("setup-error").textContent = "Couldn't read the clipboard: long-press the field and choose Paste."; }
  });
  $("btn-iphone").addEventListener("click", async () => {
    const t = GH.getToken ? GH.getToken() : null;
    if (!t) return toastMsg("Connect MyApp on this Mac first.");
    try { await navigator.clipboard.writeText(t); toastMsg("Key copied. On your iPhone: open thomasglx.github.io/my-app in Safari, Share → Add to Home Screen, open it, tap Paste. The clipboard is cleared in 2 minutes."); setTimeout(() => navigator.clipboard.writeText("").catch(() => {}), 120000); }
    catch { toastMsg("Couldn't copy the key."); }
  });
  $("btn-disconnect").addEventListener("click", () => {
    if (confirm("Remove your access key from this browser?")) { GH.setToken(null); showSetup(); }
  });
  /* Refresh buttons show what happened: spinning while loading, then "Updated" / "Up to date" / "Failed" + the time. */
  const hhmm = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  async function doRefresh(btn, sig, fn) {
    if (btn.classList.contains("busy")) return;
    const before = sig();
    btn.className = "btn ghost refresh busy"; btn.innerHTML = `<span class="spin">↻</span> Refreshing…`;
    let label, cls, msg;
    try {
      await Promise.all([fn(), new Promise(r => setTimeout(r, 600))]); // spinner visible at least 0.6 s
      const changed = sig() !== before;
      label = changed ? "✓ Updated" : "✓ Up to date"; cls = "ok";
      msg = changed ? "Refreshed: new data loaded" : "Checked GitHub: nothing new since the last load";
    } catch (e) {
      label = "⚠ Failed"; cls = "bad"; msg = "Refresh failed: " + (e.message || "connection problem") + ". The data shown is the last one loaded.";
      if (e.status === 401 || e.status === 403) { GH.setToken(null); showSetup(e.message); }
    }
    btn.className = "btn ghost refresh " + cls; btn.innerHTML = `${label} <span class="rtime">${hhmm()}</span>`;
    toastMsg(msg, cls === "ok");
    setTimeout(() => { btn.className = "btn ghost refresh"; btn.innerHTML = `↻ Refresh <span class="rtime">${label.includes("Failed") ? "last try failed" : "checked " + hhmm()}</span>`; }, 3500);
  }
  $("btn-refresh").addEventListener("click", e => doRefresh(e.currentTarget, Offers.signature, () => Offers.show()));
  $("btn-news-refresh").addEventListener("click", e => doRefresh(e.currentTarget, News.signature, () => News.refresh()));
  $("btn-todo-refresh").addEventListener("click", e => doRefresh(e.currentTarget, Todo.signature, () => Todo.refresh()));
  $("btn-cal-refresh").addEventListener("click", e => doRefresh(e.currentTarget, Todo.signature, () => Todo.refresh()));
  $("btn-courses-refresh").addEventListener("click", () => Courses.show());
  $("btn-net-refresh")?.addEventListener("click", e => doRefresh(e.currentTarget, Networking.signature, () => Networking.refresh()));
  window.addEventListener("hashchange", start);
  // Refresh when coming back to the app, at most every 2 minutes
  document.addEventListener("visibilitychange", () => { if (!document.hidden && GH.getToken() && Date.now() - lastOk > 120000) start(); });
  function toastMsg(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toastMsg.t); toastMsg.t = setTimeout(() => (t.hidden = true), 4000); }

  start();
})();

// New version published? Reload by itself (checked when the window comes back to the front, and every 5 min).
(() => {
  const mine = (document.querySelector('script[src*="app.js?v="]')?.getAttribute("src").match(/v=(\d+)/) || [])[1];
  async function check() {
    if (!mine || document.getElementById("recbar")) return;            // never during a call recording
    try {
      const html = await (await fetch("./?nocache=" + Date.now(), { cache: "no-store" })).text();
      const live = (html.match(/app\.js\?v=(\d+)/) || [])[1];
      if (live && live !== mine) location.reload();
    } catch {}
  }
  window.addEventListener("focus", check);
  setInterval(check, 5 * 60 * 1000);
})();
