/* MyCourses: one tab per course. Record the class (your Mac transcribes it), open the course notes (Word/PDF), and keep the
   transcripts ready for the notes skill. Data in the private repo: state/courses.json (the course list) and
   state/courses/<id>/ (your files) + state/courses/<id>/transcripts/ (written by your Mac). */
const Courses = (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const CFG = "state/courses.json", TT = "state/timetable.json";
  const st = { cfg: null, tt: null, files: {}, trans: {}, sess: {}, rec: null, cur: null, blobs: {}, open: null, addPast: null, k2: {} };
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }
  const today = () => new Date().toLocaleDateString("sv-SE");
  const fmtD = d => new Date(d + (d.length === 10 ? "T12:00" : "")).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const kb = n => n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB";
  const preview = () => !!window.__MYAPP_PREVIEW__;

  async function load() {
    if (preview()) { const p = window.__MYAPP_PREVIEW_COURSES__ || {}; Object.assign(st, { cfg: p.cfg, tt: p.tt, files: p.files || {}, trans: p.trans || {}, sess: p.sess || {}, k2: p.k2 || {}, fidx: p.fidx || {} }); return; }
    const [cfg, tt] = await Promise.all([GH.readJson(CFG), GH.readJson(TT).catch(() => null)]);
    st.cfg = cfg || { courses: [] }; st.tt = tt || { classes: [] };
    await Promise.all(st.cfg.courses.map(async c => {
      const [f, t, ss, k2] = await Promise.all([GH.list(`state/courses/${c.id}`).catch(() => null), GH.list(`state/courses/${c.id}/transcripts`).catch(() => null),
                                            GH.readJson(`state/courses/${c.id}/sessions.json`).catch(() => null), GH.readJson(`state/courses/${c.id}/k2_index.json`).catch(() => null)]);
      st.k2[c.id] = k2 || {};
      st.sess[c.id] = (ss && ss.sessions) || [];
      st.files[c.id] = (f || []).filter(x => x.type === "file");
      st.trans[c.id] = (t || []).filter(x => x.type === "file" && x.name.endsWith(".json")).sort((a, b) => b.name.localeCompare(a.name));
    }));
  }

  const COLORS = ["#2F6FEB", "#C2410C", "#0E9F6E", "#9333EA", "#DB2777", "#0891B2", "#CA8A04", "#4F46E5", "#DC2626", "#059669", "#7C3AED", "#EA580C", "#0D9488", "#65A30D", "#BE185D"];
  const colOf = c => c.color || COLORS[Math.max(0, st.cfg.courses.indexOf(c)) % COLORS.length];
  const active = () => st.cfg.courses;
  const cheatName = c => String(c.notes_file || "").replace(/_Notes$/, "") + "_Cheat_Sheet";
  const fileOf = (c, name, ext) => (st.files[c.id] || []).find(f => f.name === name + "." + ext);
  const IPHONE = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const RECORD_BEFORE = 120;   // minutes: Record is on from 2 h before a class until its end (Thomas, 15/12)
  const mins = t => { const [h, m] = String(t || "0:0").split(":").map(Number); return h * 60 + m; };
  const nowM = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

  async function show(id) {
    try { await load(); } catch (e) { $("courses-body").innerHTML = `<div class="empty error">Couldn't load Courses: ${esc(e.message)}</div>`; return; }
    const parts = (location.hash.split("/").slice(1));
    id = id || parts[0];
    st.cur = id && id !== "today" ? st.cfg.courses.find(c => c.id === id) || null : null;
    st.mode = parts[1] === "cards" ? "cards" : "course";
    renderNav();
    if (st.cur && st.cur.id !== st.viewFor) { st.view = null; st.viewFor = st.cur.id; }
    if (st.cur) await Promise.all([Flashcards.summary(st.cur).catch(() => null), loadMeta(st.cur),
      preview() ? null : GH.readJson(`state/courses/${st.cur.id}/files_index.json`).then(x => { st.fidx = st.fidx || {}; st.fidx[st.cur.id] = x || {}; }).catch(() => null)]);
    else await Promise.all(active().map(c => Promise.all([Flashcards.summary(c).catch(() => null), loadMeta(c)])));
    render();
  }
  // the Word file was saved after the PDF was made: the PDF is being remade (about a minute); check again every 20 s
  const stale = (c, w) => { const m = (st.meta || {})[c.id] || {}; return (m[w + "_docx_at"] || "") > (m[w + "_pdf_at"] || ""); };
  function watchPdf(c) {
    clearTimeout(watchPdf.t); if (!stale(c, "notes") && !stale(c, "cheat")) return;
    watchPdf.t = setTimeout(async () => { if (!st.cur || st.cur.id !== c.id) return;
      st.meta[c.id] = await GH.readJson(`state/courses/${c.id}/notes_meta.json`).catch(() => st.meta[c.id]) || st.meta[c.id];
      if (!stale(c, "notes") && !stale(c, "cheat")) { st.blobs = {}; const f = await GH.list(`state/courses/${c.id}`).catch(() => null); if (f) st.files[c.id] = f.filter(x => x.type === "file");
        toast("PDF updated from your Word ✓", true); await render(); if (st.viewPath) { const ff = fileOf(c, st.view === "notes" ? c.notes_file : cheatName(c), "pdf"); st.viewPath = ff && ff.path; paintPdf(st.viewPath); } }
      else watchPdf(c); }, 20000);
  }
  async function loadMeta(c) { if (preview() || st.meta?.[c.id]) return; st.meta = st.meta || {}; st.meta[c.id] = await GH.readJson(`state/courses/${c.id}/notes_meta.json`).catch(() => ({})) || {}; }

  // the sidebar: Courses opens a list (Today, then one line per course with its colour)
  function renderNav() {
    const box = $("nav-sub-c"); if (!box || !st.cfg) return;
    const sel = st.cur ? st.cur.id : "today";
    const line = c => `<a href="#courses/${esc(c.id)}" class="${sel === c.id ? "active" : ""}"><span class="cdot" style="background:${colOf(c)}"></span>${esc(c.name)}</a>`;
    const done = st.cfg.courses.filter(c => c.notes_status === "done"), todo = st.cfg.courses.filter(c => c.notes_status !== "done");
    box.innerHTML = `<a href="#courses" class="${sel === "today" ? "active" : ""}">Today</a>
      ${done.length ? `<div class="nav-group">Notes done</div>${done.map(line).join("")}` : ""}
      ${todo.length ? `<div class="nav-group">Notes to make</div>${todo.map(line).join("")}` : ""}`;
  }

  function classes(c) {
    return ((st.tt || {}).classes || []).filter(x => x.course ? x.course === c.id : new RegExp(c.match || c.name, "i").test(x.title || ""))
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  }
  const courseOfClass = x => st.cfg.courses.find(c => x.course ? x.course === c.id : new RegExp(c.match || c.name, "i").test(x.title || ""));
  // the Record button of a class: on from 2 h before the start until the end
  function recBtn(c, x) {
    const recOn = st.rec && st.rec.course === c.id;
    if (recOn) return `<button class="rec-pill on" data-crec="${esc(c.id)}"><i></i>Stop · <span id="crec-t">0:00</span></button><button class="btn ghost mini" data-crecx title="Discard this recording">✕</button>`;
    const T = today(), open = x && x.date === T && nowM() >= mins(x.start) - RECORD_BEFORE && nowM() <= mins(x.end);
    if (x && x.date > T) { const at = mins(x.start) - RECORD_BEFORE; return `<button class="rec-pill" disabled title="Record turns on 2 h before the class"><i></i>From ${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}${x.date === new Date(Date.now() + 864e5).toLocaleDateString("sv-SE") ? " tomorrow" : ""}</button>`; }
    if (x && !open && x.date === T && nowM() < mins(x.start)) {
      const at = mins(x.start) - RECORD_BEFORE; return `<button class="rec-pill" disabled><i></i>Record from ${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}</button>`; }
    return `<button class="rec-pill" data-crec="${esc(c.id)}" ${st.rec ? "disabled" : ""}><i></i>Record</button>`;
  }
  const openWord = (c, what) => `myapp://open?course=${encodeURIComponent(c.id)}&what=${what}`;

  async function render() {
    if (!st.cfg) return;
    if (!st.cur) return renderToday();
    const c = st.cur;
    const head = `<div class="c-title"><span class="cdot big" style="background:${colOf(c)}"></span><h2>${esc(c.name)}</h2>${c.notes_status === "done" ? `<span class="pill ok">✓ notes made with your skill</span>` : `<span class="pill">notes to make with your skill</span>`}</div>`;
    if (st.mode === "cards") { $("courses-body").innerHTML = head + `<div class="c-back"><a href="#courses/${esc(c.id)}">← ${esc(c.name)}</a></div><div id="fc-area">${await Flashcards.view(c)}</div>`; Flashcards.paintBrowse(); return; }
    const T = today(), list = classes(c);
    const next = list.find(x => x.date > T || (x.date === T && mins(x.end) >= nowM()));
    const exam = list.find(x => x.exam || /exam/i.test(x.title)) && list.filter(x => (x.exam || /exam/i.test(x.title)) && x.date >= T)[0];
    const notesDocx = fileOf(c, c.notes_file, "docx"), notesPdf = fileOf(c, c.notes_file, "pdf");
    const cheatDocx = fileOf(c, cheatName(c), "docx"), cheatPdf = fileOf(c, cheatName(c), "pdf");
    const fc = Flashcards.summaryOf(c);
    const sess = (st.sess[c.id] || []).filter(x => x.kind !== "day").sort((a, b) => b.id.localeCompare(a.id));
    const ask = st.open === "__none__" ? null : sess.find(x => x.id === st.open) || sess.find(x => x.status === "needs_resources" && x.date === today());
    const trans = st.trans[c.id] || [];
    const others = (st.files[c.id] || []).filter(f => !/\.json$/.test(f.name) && ![c.notes_file, cheatName(c)].some(n => f.name.startsWith(n + ".")));
    const waiting = sess.filter(x => ["needs_resources", "later"].includes(x.status)).length;
    const doc = (title, docx, pdf, what, empty) => `<div class="cbox c-doc ${pdf ? "clickable" : ""} ${st.view === what ? "on" : ""}" ${pdf ? `data-cprev="${what}"` : ""}><div class="c-doc-h">${title}${pdf ? `<span class="muted small">${st.view === what ? "hide" : "preview"}</span>` : ""}</div>
      ${docx || pdf ? `<div class="c-doc-b">${docx && !IPHONE ? `<a class="btn mini" href="${openWord(c, what)}" data-cword="${what}">Edit</a>` : ""}
        ${pdf ? `<button class="btn mini" data-cprint="${esc(pdf.path)}" data-what="${what}">Print</button>` : ""}
        ${stale(c, what) ? `<span class="st st-wait">PDF being updated from your Word…</span>` : (st.meta || {})[c.id] && (st.meta[c.id].lectures) && what === "notes" ? `<span class="muted small">${st.meta[c.id].lectures} lectures</span>` : ""}</div>` : `<div class="muted small">${empty}</div>`}</div>`;
    $("courses-body").innerHTML = `${head}
      <div class="cbox course-head">
        <div class="ch-info">
          <div class="ch-row"><span class="kf-k">Next class</span><span>${next ? `${next === exam ? "<b>Exam</b> · " : ""}${esc(fmtD(next.date))} · ${esc(next.start)}–${esc(next.end)}${next.room ? " · " + esc(next.room) : ""}` : `<span class="muted">not in YEP yet</span>`}</span></div>
          ${exam && exam !== next ? `<div class="ch-row"><span class="kf-k">Exam</span><span><b>${esc(fmtD(exam.date))} · ${esc(exam.start)}</b> <span class="muted small">in ${Math.round((new Date(exam.date + "T12:00") - new Date(T + "T12:00")) / 864e5)} days</span></span></div>` : ""}
        </div>
        ${(st.rec && st.rec.course === c.id) || (next && next !== exam && next.date === T && nowM() >= mins(next.start) - RECORD_BEFORE) ? `<div class="ch-rec">${recBtn(c, next)}<div class="hint">${st.rec && st.rec.course === c.id ? "Keep this window open until you press Stop." : "On from 2 h before the class. The audio and its transcript go to your course folder."}</div></div>` : ""}
      </div>
      <div class="c-docs">
        ${doc("Notes", notesDocx, notesPdf, "notes", "No notes yet: they appear here once a class is made into notes.")}
        ${doc("Cheat sheet", cheatDocx, cheatPdf, "cheat", "Built with the notes.")}
        <div class="cbox c-doc"><div class="c-doc-h">Flashcards</div>
          ${fc && fc.total ? `<div class="c-doc-b"><a class="btn primary" href="#courses/${esc(c.id)}/cards">Study${fc.due + fc.nw ? ` · ${fc.due + fc.nw}` : ""}</a><span class="muted small">${fc.due} to review · ${fc.nw} new · ${fc.total} cards</span></div>`
            : `<div class="muted small">Built from the notes, one card per block.</div>`}</div>
      </div>
      ${st.view ? `<div class="cbox c-prev"><div id="c-prev-pages"><div class="muted small">Loading the PDF…</div></div></div>` : ""}
      ${st.addPast ? pastForm(c) : ""}
      ${classesBox(c)}
      ${folderBox(c)}`;
    if (st.rec && st.rec.course === c.id) tick();
    if (!preview()) watchPdf(c);
  }

  // Today: what matters for school now, in one screen

  /* the course's classes, one line per day: how many classes, audio, paper notes, notes written */
  function classesBox(c) {
    const T = today(), by = new Map();
    classes(c).filter(x => x.date <= T && !(x.exam || /exam/i.test(x.title))).forEach(x => { if (!by.has(x.date)) by.set(x.date, []); by.get(x.date).push(x); });
    const days = [...by].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 12);
    if (!days.length) return "";
    const row = ([d, cls]) => { const day = dayOf(c, d), au = cls.map(x => audioOf(c, x)), ok = au.filter(a => a.k === "ok").length;
      const st_ = day.status === "done" ? `<span class="st st-ok">✓ lecture ${day.lecture || ""}</span>` : day.status === "waiting" ? `<span class="st st-miss">waiting: ${esc((day.missing || []).join(", "))}</span>` : day.status === "building" ? `<span class="st st-wait">being written</span>` : d === T ? `<span class="st">today</span>` : `<span class="st">not written</span>`;
      return `<div class="cday-row"><b>${esc(fmtD(d))}</b><span class="muted small">${cls.length} class${cls.length > 1 ? "es" : ""} · audio ${ok}/${cls.length}${day.paper === "yes" ? " · paper notes" : ""}</span>${st_}</div>`; };
    return `<details class="cbox c-sess"><summary><b>Classes</b> <span class="muted small">${days.length} day${days.length > 1 ? "s" : ""}</span></summary>${days.map(row).join("")}
      <button class="linkbtn" data-cpast>+ Add a class recorded elsewhere</button></details>`;
  }
  /* what's in the course folder on the Mac (written by the Mac every 20 min): click a file to open it on the Mac */
  const ICO = n => /\.pdf$/i.test(n) ? "PDF" : /\.(docx?|pages)$/i.test(n) ? "DOC" : /\.(pptx?|key)$/i.test(n) ? "PPT" : /\.(xlsx?|csv)$/i.test(n) ? "XLS" : /\.(py|ipynb|r)$/i.test(n) ? "PY" : /\.(jpe?g|png|heic)$/i.test(n) ? "IMG" : /\.(m4a|mp3|wav|mp4)$/i.test(n) ? "AUD" : "TXT";
  function folderBox(c) {
    const fx = (st.fidx || {})[c.id]; if (!fx || !fx.groups) return `<div class="cbox c-sess"><b>Your folder</b> <span class="muted small">your Mac sends the list of files within 20 minutes</span></div>`;
    const grp = g => `<details class="c-fold"><summary>${esc(g.name)} <span class="muted small">${g.count}</span></summary>
      ${g.files.map(f => `<a class="c-file" ${IPHONE ? "" : `href="myapp://open?course=${encodeURIComponent(c.id)}&what=file&path=${encodeURIComponent(f.path)}"`} title="${IPHONE ? "Open it on your Mac" : "Open on your Mac"}"><span class="c-ico">${ICO(f.name)}</span><span class="c-fn">${esc(f.name)}</span><span class="muted small">${esc(f.dir || "")}</span></a>`).join("") || '<div class="muted small">Empty</div>'}</details>`;
    return `<div class="cbox c-sess"><div class="c-doc-h">Your folder <span class="muted small">${esc(fx.folder || "")} · updated ${esc(new Date(fx.updated).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }))}</span></div>${fx.groups.map(grp).join("")}</div>`;
  }
  /* the PDF shown in MyApp (pdf.js, works on iPhone too) */
  async function paintPdf(path) {
    const box = $("c-prev-pages"); if (!box) return;
    try {
      if (!window.pdfjsLib) await new Promise((ok, ko) => { const sc = document.createElement("script"); sc.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"; sc.onload = ok; sc.onerror = ko; document.head.appendChild(sc); });
      pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      const data = await blobOf(path), pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await data.arrayBuffer()) }).promise;
      box.innerHTML = ""; const W = Math.min(box.clientWidth || 800, 900), dpr = Math.min(2, window.devicePixelRatio || 1);
      for (let i = 1; i <= pdf.numPages; i++) {
        if (!$("c-prev-pages") || st.viewPath !== path) return;
        const pg = await pdf.getPage(i), v0 = pg.getViewport({ scale: 1 }), v = pg.getViewport({ scale: W / v0.width * dpr });
        const cv = document.createElement("canvas"); cv.width = v.width; cv.height = v.height; cv.style.width = W + "px"; cv.className = "c-page";
        box.appendChild(cv); await pg.render({ canvasContext: cv.getContext("2d"), viewport: v }).promise;
      }
    } catch (e) { if (box) box.innerHTML = `<div class="muted small">Couldn't show the PDF (${esc(e.message || e)}). Use Print to open it.</div>`; }
  }

  /* Today: one card per course that has classes today. Each class shows its audio; the day shows your paper notes, the K2 check
     and when the notes will be written. The notes are written once per course and per day, after its last class
     (scheduled runs at 13:15 and 18:30), and only when everything is there. */
  const RUNS = ["13:15", "18:30"];
  const slotId = (d, t) => `${d}T${t.replace(":", "h")}`;
  const dayOf = (c, d) => (st.sess[c.id] || []).find(x => x.id === "day-" + d) || { id: "day-" + d, kind: "day", date: d };
  function audioOf(c, x) {
    const s = mins(x.start), e = mins(x.end);
    const tr = (st.trans[c.id] || []).find(f => { const m = f.name.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})h(\d{2})/); return m && m[1] === x.date && +m[2] * 60 + +m[3] >= s - 20 && +m[2] * 60 + +m[3] < e; });
    if (tr) return { k: "ok", t: "✓ audio" };
    const day = dayOf(c, x.date);
    if ((day.no_audio || []).includes(x.start)) return { k: "none", t: "no audio" };
    if (st.rec && st.rec.course === c.id) return { k: "rec", t: "recording…" };
    const rec = (st.sess[c.id] || []).find(z => z.date === x.date && z.start && mins(z.start) >= s - 20 && mins(z.start) < e && z.kind !== "day");
    if (rec) return { k: "wait", t: "transcribing on your Mac" };
    if (x.date === today() && nowM() < e) return { k: "later", t: nowM() >= s ? "now" : "to come" };
    return { k: "miss", t: "no audio yet" };
  }
  function dayStatus(c, cls, day) {
    if (day.status === "done") return { k: "ok", t: `✓ Notes written${day.lecture ? " · lecture " + day.lecture : ""}` };
    if (day.status === "building") return { k: "wait", t: "Notes being written…" };
    if (day.status === "skipped") return { k: "none", t: "No notes for this day" };
    const end = Math.max(...cls.map(x => mins(x.end))), run = RUNS.find(r => mins(r) >= end) || RUNS[0];
    const miss = [];
    cls.forEach(x => { const a = audioOf(c, x); if (a.k === "miss") miss.push(`audio of ${x.start}`); });
    if (!day.paper) miss.push("your paper notes (photos or “No paper notes”)");
    if (day.force) return { k: "wait", t: "Notes at the next run, with what is there" };
    if (day.status === "waiting" && (day.missing || []).length) return { k: "miss", t: "Waiting for: " + day.missing.join(", ") + (day.error ? " · " + day.error : ""), ask: day.ask };
    if (nowM() < end && cls[0].date === today()) return { k: "later", t: `Notes at ${run}, after the last class (${cls[cls.length - 1].end})` + (miss.length ? "" : "") };
    return miss.length ? { k: "miss", t: "Still needed: " + miss.join(", ") } : { k: "ok", t: `Ready · notes at ${run}` };
  }
  function dayCards() {
    const T = today(), all = ((st.tt || {}).classes || []).filter(x => x.date === T && !(x.exam || /exam/i.test(x.title)));
    const by = new Map();
    all.sort((a, b) => a.start.localeCompare(b.start)).forEach(x => { const c = courseOfClass(x); if (!c) return; if (!by.has(c)) by.set(c, []); by.get(c).push(x); });
    const late = active().flatMap(c => (st.sess[c.id] || []).filter(x => x.kind === "day" && x.date < T && x.status === "waiting").map(x => ({ c, x })));
    const lateBox = late.length ? `<div class="cbox cday"><div class="card-h"><h3>Notes waiting</h3></div>${late.map(({ c, x }) => `<div class="cday-row"><span class="cdot" style="background:${colOf(c)}"></span><b>${esc(c.name)}</b><span class="muted small">${esc(fmtD(x.date))}</span><span class="st st-miss">${esc((x.missing || []).join(", ") || x.error || "")}</span>${x.ask && !x.force ? `<button class="btn mini ghost" data-cforce="${esc(c.id)}|${esc(x.date)}">Write without it</button>` : ""}</div>`).join("")}</div>` : "";
    if (!by.size) return lateBox + `<div class="cbox ct-classes"><div class="card-h"><h3>Today's classes</h3></div><div class="empty">No class today.</div></div>`;
    return lateBox + [...by].map(([c, cls]) => {
      const day = dayOf(c, T), cur = cls.find(x => nowM() >= mins(x.start) - RECORD_BEFORE && nowM() <= mins(x.end)) || cls.find(x => mins(x.end) >= nowM());
      const ds = dayStatus(c, cls, day), k2 = st.k2[c.id] || {}, k2n = (k2.files || []).filter(f => (f.at || "") >= T).length;
      const ph = (day.photos || []).length;
      return `<div class="cbox cday"><div class="cday-h"><span class="cdot" style="background:${colOf(c)}"></span><a class="cday-t" href="#courses/${esc(c.id)}">${esc(c.name)}</a></div>
        <div class="cday-cls">${cls.map(x => { const a = audioOf(c, x); return `<div class="cday-row"><b>${esc(x.start)}–${esc(x.end)}</b><span class="muted small">${esc(x.room || "")}</span><span class="st st-${a.k}">${esc(a.t)}</span>${a.k === "miss" ? `<button class="btn mini ghost" data-cnoaudio="${esc(c.id)}|${esc(x.start)}" title="The class happened without a recording: the notes will use the slides and your notes">No audio</button>` : ""}</div>`; }).join("")}</div>
        <div class="cday-row"><b>Paper notes</b><span class="st ${day.paper ? "st-ok" : ""}">${day.paper === "none" ? "none" : ph - (day.board || 0) ? `✓ ${ph - (day.board || 0)} photo${ph - (day.board || 0) > 1 ? "s" : ""}` : "—"}${day.board ? ` · ${day.board} from your camera in class` : ""}</span>
          <label class="btn mini"><i class="ic ic-camera"></i> Add photos<input type="file" accept="image/*" multiple hidden data-cphoto="${esc(c.id)}"></label>${day.paper ? "" : `<button class="btn mini ghost" data-cnopaper="${esc(c.id)}">No paper notes</button>`}</div>
        <div class="cday-row"><b>K2</b><span class="muted small">${k2.checked_at ? `checked ${esc(new Date(k2.checked_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }))}${k2n ? ` · ${k2n} new file${k2n > 1 ? "s" : ""} today` : " · nothing new today"}` : "your Mac checks it when the class ends"}</span></div>
        <div class="cday-st st-${ds.k}">${esc(ds.t)}${ds.ask ? ` <button class="btn mini ghost" data-cforce="${esc(c.id)}|${esc(T)}">Write without it</button>` : ""}</div>
        ${cur ? `<div class="cday-act">${recBtn(c, cur)}</div>` : ""}</div>`;
    }).join("");
  }
  // photos are made smaller on the phone first (2,000 px, JPEG): faster to send, still sharp for the notes
  async function shrink(f) {
    try {
      const bmp = await createImageBitmap(f), k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
      return await new Promise(r => cv.toBlob(r, "image/jpeg", 0.85));
    } catch { return f; }
  }
  async function addPhotos(cid, list) {
    const c = st.cfg.courses.find(x => x.id === cid), T = today(), day = dayOf(c, T), got = [...(day.photos || [])];
    for (const [i, f] of list.entries()) {
      toast(`Sending photo ${i + 1}/${list.length}…`, true);
      const now = new Date(), stamp = now.toTimeString().slice(0, 8).replace(/:/g, "");
      const path = `state/courses/${c.id}/sessions/day-${T}/photo_${stamp}_${i + 1}.jpg`;
      try { const b = await shrink(f); if (!preview()) await GH.putFile(path, await b.arrayBuffer(), `MyCourses: ${c.name} paper notes ${T}`); got.push(path); }
      catch (e) { toast(`Photo ${i + 1} not sent: ${e.message}`, false); }
    }
    await saveSess(c, day.id, { kind: "day", date: T, photos: got, paper: got.length ? "yes" : day.paper || null });
    toast(`✓ ${got.length} photo${got.length > 1 ? "s" : ""} saved · on your Mac in ${c.folder || c.name} › 1 Notes › Paper notes`, true); render();
  }

  function renderToday() {
    const T = today(), tmr = new Date(Date.now() + 864e5).toLocaleDateString("sv-SE"), all = (st.tt || {}).classes || [];
        const exams = all.filter(x => (x.exam || /exam/i.test(x.title)) && x.date >= T).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, 6);
    const last = (() => { try { return localStorage.getItem("myapp.courses.seen") || ""; } catch { return ""; } })();
    const ready = active().map(c => ({ c, d: fileOf(c, c.notes_file, "docx"), m: (st.meta || {})[c.id] || {} })).filter(x => x.d);
    const cards = active().map(c => ({ c, s: Flashcards.summaryOf(c) })).filter(x => x.s && x.s.total);
    const waiting = active().flatMap(c => (st.sess[c.id] || []).filter(x => ["needs_resources", "later"].includes(x.status)).map(x => ({ c, x })));
    const dot = c => `<span class="cdot" style="background:${c ? colOf(c) : "#999"}"></span>`;
    $("courses-body").innerHTML = `<div class="ct-grid">
      ${dayCards()}
      <div class="cbox"><div class="card-h"><h3>Exams</h3></div>
        ${exams.map(x => { const c = courseOfClass(x), n = Math.round((new Date(x.date + "T12:00") - new Date(T + "T12:00")) / 864e5);
          return `<div class="ct-row">${dot(c)}<div class="ct-what">${esc(x.title.replace(/ · exam$/, ""))}<div class="muted small">${esc(fmtD(x.date))} · ${esc(x.start)}${x.room ? " · " + esc(x.room) : ""}</div></div><span class="ct-n ${n <= 3 ? "hot" : ""}">${n === 0 ? "today" : n === 1 ? "tomorrow" : "in " + n + " days"}</span></div>`; }).join("")
          || `<div class="empty">No exam announced.</div>`}</div>
      <div class="cbox"><div class="card-h"><h3>Notes</h3></div>
        ${ready.map(({ c, m }) => { const fresh = (m.built_at || m.docx_at || "") > last && last;
          return `<div class="ct-row">${dot(c)}<div class="ct-what">${esc(c.name)}${fresh ? ` <span class="pill ok">new</span>` : ""}<div class="muted small">${m.lectures ? m.lectures + " lectures" : ""}</div></div>
            <a class="btn mini primary" href="${openWord(c, "notes")}" data-cword="notes" data-cid="${esc(c.id)}">Open</a></div>`; }).join("") || `<div class="empty">No notes yet.</div>`}</div>
      <div class="cbox"><div class="card-h"><h3>Flashcards</h3></div>
        ${cards.map(({ c, s }) => `<div class="ct-row">${dot(c)}<div class="ct-what">${esc(c.name)}<div class="muted small">${s.due} to review · ${s.nw} new</div></div>
          <a class="btn mini ${s.due + s.nw ? "primary" : ""}" href="#courses/${esc(c.id)}/cards">${s.due + s.nw ? "Study " + (s.due + s.nw) : "Done ✓"}</a></div>`).join("") || `<div class="empty">No deck yet.</div>`}</div>
    </div>`;
    try { localStorage.setItem("myapp.courses.seen", new Date().toISOString()); } catch {}
    if (st.rec) tick();
  }

  const SLBL = { later: "waiting for your resources", needs_resources: "waiting for your resources", ready: "notes queued (next run)", building: "notes being written", done: "✓ in the notes", skipped: "no notes" };
  const sessPath = c => `state/courses/${c.id}/sessions.json`;
  function saveSess(c, id, patch) {
    const list = st.sess[c.id] = st.sess[c.id] || [], i = list.findIndex(x => x.id === id);
    if (i < 0) list.push({ id, ...patch }); else list[i] = { ...list[i], ...patch };
    if (preview()) return Promise.resolve();
    return GH.updateJson(sessPath(c), d => { const L = (d.sessions || []).slice(), k = L.findIndex(x => x.id === id);
      if (k < 0) L.push({ id, ...patch }); else L[k] = { ...L[k], ...patch }; return { ...d, sessions: L }; }, `MyCourses: ${c.name} ${id}`);
  }
  // what the notes skill needs besides the recording: the slides, your notes and schemes (photos), anything the teacher stressed
  function resPanel(c, x) {
    return `<div class="cbox res-panel"><div class="card-h"><h3>Add resources · class of ${esc(fmtD(x.date))} · ${esc(x.start)}</h3></div>
      <div class="hint">Everything the notes must be built from: the slides, your handwritten notes and schemes (photos), any code or exercise. You can add more at any time, until you press Make the notes.${x.manual ? "" : ` The transcript is saved on your Mac (SKEMA S3 › ${esc(c.folder || c.name)} › 3 Transcripts), whatever you choose.`}</div>
      <div class="res-files">${(x.files || []).map(f => `<span class="pchip">${/\.(jpe?g|png|heic)$/i.test(f) ? '<i class="ic ic-image"></i>' : '<i class="ic ic-file"></i>'} ${esc(f.split("/").pop())}</span>`).join("") || `<span class="muted small">No file yet</span>`}</div>
      <div class="comp-btns"><label class="btn mini">+ Slides / files<input type="file" data-resup="${esc(x.id)}" multiple accept=".pdf,.pptx,.ppt,.docx,.xlsx,.py,.ipynb,.md,.txt" hidden></label>
        <label class="btn mini">+ Photos of my notes / schemes<input type="file" data-resup="${esc(x.id)}" multiple accept="image/*" hidden></label></div>
      <textarea id="res-note" rows="2" placeholder="Anything else? (what the teacher stressed, exam hints, what to skip…)">${esc(x.note || "")}</textarea>
      <div class="comp-btns"><button class="btn mini ghost" data-resskip="${esc(x.id)}">No notes for this class</button><span class="muted small">${x.status === "ready" ? "Notes queued: you can still add resources before the run." : ""}</span><span class="grow"></span>
        <button class="btn mini ghost" data-reslater="${esc(x.id)}">Later</button>
        <button class="btn mini primary" data-resgo="${esc(x.id)}">Make the notes</button></div></div>`;
  }
  async function resUpload(sid, list) {
    const c = st.cur, x = (st.sess[c.id] || []).find(s => s.id === sid); if (!x) return;
    const got = [...(x.files || [])];
    for (const f of list) {
      if (f.size > 45e6) { toast(`${f.name} is too big (max 45 MB)`, false); continue; }
      toast(`Uploading ${f.name}…`, true);
      const path = `state/courses/${c.id}/sessions/${sid}/${f.name.replace(/[\\/:*?"<>|#]/g, "_")}`;
      try { if (!preview()) await GH.putFile(path, await f.arrayBuffer(), `MyCourses: ${c.name} ${sid} · ${f.name}`); got.push(path); }
      catch (e) { toast(`Couldn't upload ${f.name}: ${e.message}`, false); }
    }
    await saveSess(c, sid, { files: [...new Set(got)] }); toast("Saved ✓", true); render();
  }


  // a class that already happened (or one recorded elsewhere): its date, its transcript (pasted or a file), then its resources
  function pastForm(c) {
    const x = st.addPast && st.addPast !== true ? (st.sess[c.id] || []).find(s => s.id === st.addPast) : null;
    return `<form class="cbox res-panel" id="past-form"><div class="card-h"><h3>${x ? `Transcript · class of ${esc(fmtD(x.date))}` : "Add a past class"}</h3></div>
      ${x ? "" : `<div class="addp-row"><label class="small">Date <input type="date" name="date" value="${today()}" required></label>
        <label class="small">Start <input type="time" name="start" value="09:00" required></label>
        <label class="small">Length (min) <input type="number" name="min" min="0" max="300" placeholder="optional"></label></div>`}
      <div class="hint">Paste the transcript (MacWhisper, Voice Memos, Teams…) or attach it as a .txt file. Leave it empty if you only have the slides and your notes: you add those just after.</div>
      <textarea name="text" rows="6" placeholder="Paste the transcript here"></textarea>
      <div class="comp-btns"><label class="btn mini">Attach a .txt<input type="file" id="past-txt" accept=".txt,.md,.srt,.vtt" hidden></label><span class="muted small" id="past-txt-n"></span>
        <span class="grow"></span><button type="button" class="btn mini ghost" data-cpastx>Cancel</button><button class="btn mini primary">${x ? "Save the transcript" : "Next: add resources"}</button></div></form>`;
  }
  async function savePast(f) {
    const c = st.cur, x = st.addPast && st.addPast !== true ? (st.sess[c.id] || []).find(s => s.id === st.addPast) : null;
    const fd = new FormData(f); let text = String(fd.get("text") || "").trim();
    const file = $("past-txt").files[0]; if (!text && file) text = (await file.text()).trim();
    const date = x ? x.date : fd.get("date"), start = x ? x.start : fd.get("start"), sid = x ? x.id : `${date}T${String(start).replace(":", "h")}`;
    if (!x) await saveSess(c, sid, { date, start, minutes: fd.get("min") ? +fd.get("min") : null, status: "needs_resources", files: [], manual: true, at: new Date().toISOString() });
    if (text && !preview()) {
      const doc = { course: c.id, course_name: c.name, start: `${date}T${start}:00`, duration_min: fd.get("min") ? +fd.get("min") : null, language: "", text, source: "pasted", at: new Date().toISOString() };
      const b = new TextEncoder().encode(JSON.stringify(doc, null, 1));
      await GH.putFile(`state/courses/${c.id}/transcripts/${sid}_manual.json`, b.buffer, `MyCourses: ${c.name} transcript ${sid}`);
    }
    st.addPast = null; st.open = sid; toast(text ? "Transcript saved ✓ Now add the resources." : "Class added ✓ Now add the resources.", true); await show(c.id);
  }

  // ---- recording (same as calls: Safari records, the file goes to Downloads, your Mac picks it up)
  async function startRec(cid) {
    const c = st.cfg.courses.find(x => x.id === cid); if (!c) return;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); }
    catch { return toast("No access to the microphone. Safari → Settings for thomasglx.github.io → Microphone: Allow", false); }
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
    const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : {});
    st.rec = { course: cid, name: c.name, mr, stream, chunks: [], start: Date.now(), type: mr.mimeType || type };
    mr.ondataavailable = e => { if (e.data && e.data.size) st.rec && st.rec.chunks.push(e.data); };
    mr.start(10000);
    try { st.rec.lock = await navigator.wakeLock?.request("screen"); } catch {}
    window.onbeforeunload = () => "A class is being recorded. Stop it first, or it will be lost.";
    render(); toast("Recording the class. Keep this window open until you press Stop.", true);
  }
  function stopRec(discard) {
    const r = st.rec; if (!r) return;
    r.mr.onstop = discard ? () => toast("Recording discarded.", true) : () => {
      const blob = new Blob(r.chunks, { type: r.type || "audio/mp4" }), ext = /webm/.test(r.type) ? "webm" : "m4a", d = new Date(r.start);
      const p2 = n => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}h${p2(d.getMinutes())}`;
      const nm = r.name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `MyApp-class__${r.course}__${nm}__${stamp}.${ext}`;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
      const c = st.cfg.courses.find(x => x.id === r.course), sid = stamp.replace("_", "T");
      saveSess(c, sid, { date: stamp.slice(0, 10), start: stamp.slice(11).replace("h", ":"), minutes: Math.round((Date.now() - r.start) / 60000), status: "recorded", files: [], at: new Date().toISOString() })
        .then(() => render()).catch(() => {});
      toast(`Saved (${Math.round((Date.now() - r.start) / 60000)} min). Your Mac transcribes it (4 Recordings, 3 Transcripts). The notes are written after the course's last class of the day.`, true);
    };
    try { r.mr.stop(); } catch {}
    r.stream.getTracks().forEach(t => t.stop()); try { r.lock?.release(); } catch {}
    window.onbeforeunload = null; st.rec = null; clearTimeout(tick.t); render();
  }
  function tick() {
    clearTimeout(tick.t); if (!st.rec) return;
    const s = Math.floor((Date.now() - st.rec.start) / 1000), el = $("crec-t");
    if (el) el.textContent = `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ":" : ""}${String(Math.floor(s / 60) % 60).padStart(Math.floor(s / 3600) ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;
    tick.t = setTimeout(tick, 1000);
  }

  // ---- files
  async function blobOf(path) { if (!st.blobs[path]) st.blobs[path] = GH.readBlob(path); return st.blobs[path]; }
  async function openPdf(path) {
    const name = path.split("/").pop(), w = window.open("", "_blank");
    try { const b = await blobOf(path), u = URL.createObjectURL(new Blob([b], { type: "application/pdf" })); if (w) w.location = u; else location.href = u; }
    catch { if (w) w.close(); toast("Couldn't open " + name, false); }
  }
  async function download(path, name, blob) {
    const b = blob || await blobOf(path), a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = name || path.split("/").pop(); document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 30000);
  }
  async function transcript(path) { const b = await blobOf(path); return JSON.parse(await b.text()); }
  async function upload(list) {
    const c = st.cur; if (!c || !list.length) return;
    for (const f of list) {
      if (f.size > 45e6) { toast(`${f.name} is too big (max 45 MB)`, false); continue; }
      toast(`Uploading ${f.name}…`, true);
      try { await GH.putFile(`state/courses/${c.id}/${f.name.replace(/[\\/:*?"<>|#]/g, "_")}`, await f.arrayBuffer(), `MyCourses: ${c.name} · ${f.name}`); }
      catch (e) { toast(`Couldn't upload ${f.name}: ${e.message}`, false); return; }
    }
    toast("Saved ✓", true); await show(c.id);
  }

  document.addEventListener("click", async e => {
    if (!e.target.closest("#courses")) return;
    const pr = e.target.closest("[data-cprint]"); if (pr) {
      const m = (st.meta || {})[st.cur ? st.cur.id : ""] || {}, w = pr.dataset.what;
      if ((m[w + "_docx_at"] || "") > (m[w + "_pdf_at"] || "")) return toast("Your last Word changes are being turned into the PDF (about a minute). Try again in a moment.", false);
      return openPdf(pr.dataset.cprint); }
    const pv = e.target.closest("[data-cprev]"); if (pv && !e.target.closest("a, button")) { const w = pv.dataset.cprev, c = st.cur;
      st.view = st.view === w ? null : w; const f = fileOf(c, w === "notes" ? c.notes_file : cheatName(c), "pdf"); st.viewPath = f && st.view ? f.path : null;
      await render(); if (st.viewPath) { if (stale(c, w)) toast("Your last Word changes are being turned into the PDF (about a minute): this preview is the previous version.", false); paintPdf(st.viewPath); } return; }
    const wo = e.target.closest("[data-cword]"); if (wo) { try { localStorage.setItem("myapp.opener.tried", "1"); } catch {} return; }   // myapp:// link: your Mac opens the file in Word
    const co = e.target.closest("[data-copen]"); if (co) { st.open = co.dataset.copen; return; }
    if (e.target.closest("#fc-area")) return Flashcards.click(e, st.cur, render);
    const fo = e.target.closest("[data-cforce]"); if (fo) { const [cid, d] = fo.dataset.cforce.split("|"), c = st.cfg.courses.find(x => x.id === cid);
      await saveSess(c, "day-" + d, { force: true }); toast("OK: the notes are written at the next run with what is there.", true); return render(); }
    const np = e.target.closest("[data-cnopaper]"); if (np) { const c = st.cfg.courses.find(x => x.id === np.dataset.cnopaper), T = today();
      await saveSess(c, "day-" + T, { kind: "day", date: T, paper: "none" }); toast("OK: no paper notes today.", true); return render(); }
    const na = e.target.closest("[data-cnoaudio]"); if (na) { const [cid, t] = na.dataset.cnoaudio.split("|"), c = st.cfg.courses.find(x => x.id === cid), T = today(), d = dayOf(c, T);
      await saveSess(c, d.id, { kind: "day", date: T, no_audio: [...new Set([...(d.no_audio || []), t])] }); toast("OK: the notes will use the slides and your notes for this class.", true); return render(); }
    const r = e.target.closest("[data-crec]"); if (r && !r.disabled) return st.rec ? stopRec(false) : startRec(r.dataset.crec);
    if (e.target.closest("[data-crecx]")) return stopRec(true);
    const v = e.target.closest("[data-cview]"); if (v) return openPdf(v.dataset.cview);
    const g = e.target.closest("[data-cget]"); if (g) return download(g.dataset.cget).catch(() => toast("Couldn't download", false));
    const x = e.target.closest("[data-cdel]"); if (x) {
      if (!confirm("Remove " + x.dataset.cdel.split("/").pop() + " from MyApp? (Your own copy stays where it is.)")) return;
      await GH.removeFile(x.dataset.cdel, "MyCourses: remove " + x.dataset.cdel.split("/").pop()).catch(() => toast("Couldn't remove", false));
      return show(st.cur.id);
    }
    if (e.target.closest("[data-cpast]")) { st.addPast = true; render(); return document.getElementById("past-form")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    if (e.target.closest("[data-cpastx]")) { st.addPast = null; return render(); }
    const ct = e.target.closest("[data-ctrans]"); if (ct) { st.addPast = ct.dataset.ctrans; render(); return document.getElementById("past-form")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    const rs = e.target.closest("[data-cres]"); if (rs) { st.open = rs.dataset.cres; render(); return document.querySelector(".res-panel")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    const rl = e.target.closest("[data-reslater]"); if (rl) { st.open = "__none__"; const c = st.cur; const x = (st.sess[c.id] || []).find(s => s.id === rl.dataset.reslater);
      if (x && x.status === "needs_resources") { x.status = "later"; } return render(); }
    const rg = e.target.closest("[data-resgo], [data-resskip]"); if (rg) {
      const go = !!rg.dataset.resgo, sid = rg.dataset.resgo || rg.dataset.resskip, note = ($("res-note") || {}).value || "";
      const x = (st.sess[st.cur.id] || []).find(s => s.id === sid);
      if (go && !(x.files || []).length && !confirm("No slides or notes added: make the notes from the recording only?")) return;
      await saveSess(st.cur, sid, { status: go ? "ready" : "skipped", note, asked_at: new Date().toISOString() });
      st.open = null; toast(go ? "Queued ✓ Claude writes this lecture within 4 hours (runs at 7:30, 11:30, 15:30, 19:30)." : "OK, no notes for this class.", true); return render();
    }
    const cp = e.target.closest("[data-ccopy]"); if (cp) { try { await navigator.clipboard.writeText((await transcript(cp.dataset.ccopy)).text); toast("Transcript copied ✓", true); } catch { toast("Couldn't copy", false); } return; }
    const tx = e.target.closest("[data-ctxt]"); if (tx) { const j = await transcript(tx.dataset.ctxt);
      return download(null, `${(j.course_name || st.cur.name).replace(/\s+/g, "_")}_${(j.start || "").slice(0, 10)}.txt`, new Blob([j.text || ""], { type: "text/plain" })); }
  });
  document.addEventListener("submit", e => { if (e.target.id === "past-form") { e.preventDefault(); savePast(e.target).catch(err => toast("Couldn't save: " + err.message, false)); } });
  document.addEventListener("change", e => {
    if (e.target.id === "past-txt") { const n = $("past-txt-n"); if (n) n.textContent = e.target.files[0] ? e.target.files[0].name : ""; }
    if (e.target.id === "c-files") upload([...e.target.files]);
    if (e.target.dataset && e.target.dataset.cphoto && e.target.files.length) addPhotos(e.target.dataset.cphoto, [...e.target.files]);
    if (e.target.dataset && e.target.dataset.resup) resUpload(e.target.dataset.resup, [...e.target.files]);
  });

  return { show, renderNav };
})();
