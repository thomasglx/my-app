/* MyTo Do + MyCalendar. The morning run writes the week plan (state/day_plan.json) from your rules, missions, classes,
   calls (MyNetworking), tests and trips. Here the day rebuilds itself instantly (Planner, no AI) when you validate a
   block (✓ done / ✗ not done), cancel it, move it, add something or say you're busy. Every change is also written to
   state/calendar_out.json, which your Mac copies into Apple Calendar (with alerts on your iPhone). */
const Todo = (() => {
  const $ = id => document.getElementById(id);
  const PLAN = "state/day_plan.json", MIS = "state/todo.json", ST = "state/todo_state.json", RULES = "state/planner_rules.json",
        NOTES = "state/todo_notes.json", TT = "state/timetable.json", OUT = "state/calendar_out.json";
  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const tip = text => `<span class="qtip" tabindex="0" data-tip-text="${esc(text)}">?</span>`;
  // a SKEMA instruction for a class (from the WhatsApp groups): a small on the class, the text on hover
  const LISTS = "state/checklists.json";
  /* recruitment actions (tests, HireVue, assessment centres, interviews, offers) from MyOffers: the open ones, one per offer and kind */
  function recActions() {
    const done = (st.oovr || {})._actions || {}, seen = new Set(), by = new Map();
    [...((st.oexp || {}).actions || []), ...((st.olive || {}).actions || [])]
      .filter(a => !a.done && !(done[a.action_id] || {}).done && !seen.has(a.action_id) && seen.add(a.action_id))
      .sort((a, b) => (a.received_at || "").localeCompare(b.received_at || ""))
      .forEach(a => { const k = a.offer_id + ":" + a.type, f = by.get(k); if (!f) by.set(k, { ...a }); else f.deadline = f.deadline || a.deadline; });
    return [...by.values()].sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
  }
  function recBlock() {
    const acts = recActions(); if (!acts.length) return "";
    return `<div class="td-rec"><div class="td-rec-h">Recruitment ${tip("Tests, video interviews, assessment centres and interviews found in your e-mails (MyOffers). Tick when it's done.")}</div>${acts.map(a => {
      let due = "";
      if (a.deadline) { const h = (new Date(a.deadline) - Date.now()) / 3.6e6;
        due = `<span class="rec-due ${h < 48 ? "urgent" : ""}">${h < 0 ? "deadline passed" : h < 24 ? Math.max(1, Math.round(h)) + " h left" : "due " + esc(fmtDay(a.deadline.slice(0, 10)))}</span>`; }
      return `<div class="rec-row"><button class="tick" data-td="recdone" data-id="${esc(a.action_id)}" title="Done">✓</button>
        <span class="rec-t"><b>${esc(a.label)}</b> · ${esc(a.company || "")}${due}</span>${a.email_url ? `<a class="rec-mail" href="${esc(a.email_url)}" target="_blank" rel="noopener" title="Open the e-mail"><i class="ic ic-mail"></i></a>` : ""}</div>`; }).join("")}</div>`;
  }
  /* checklists (things to bring, to pack…): kept apart from the to-do, sent to someone in one click */
  const listText = l => `${l.title}\n` + (l.items || []).filter(i => !i.done).map(i => "• " + i.text).join("\n");
  function listsCard() {
    const ls = (st.lists || {}).lists || [], cur = ls.find(l => st.open === "list:" + l.id);
    const pill = l => { const done = (l.items || []).filter(i => i.done).length;
      return `<button class="cl-pill ${cur === l ? "on" : ""}" data-td="listopen" data-id="${esc(l.id)}">${esc(l.title)} <span class="muted small">${done}/${(l.items || []).length}</span></button>`; };
    return `<div class="cl-bar">${ls.map(pill).join("")}${st.open === "newlist" ? `<form class="idea-form inline" data-form="newlist"><input name="title" placeholder="List name" required autocomplete="off"><button class="btn mini primary">Create</button></form>` : `<button class="cl-pill ghost" data-td="newlistf">+ New list</button>`}</div>
      ${cur ? `<div class="net-card cl-open"><h3>${esc(cur.title)}<button class="td-x" data-td="listx" data-id="${esc(cur.id)}" title="${st.open2 === "listx:" + cur.id ? "Click again to delete this list" : "Delete this list"}">${st.open2 === "listx:" + cur.id ? "Delete?" : "✕"}</button></h3>
        ${(cur.items || []).map(i => `<label class="cl-i ${i.done ? "done" : ""}"><input type="checkbox" data-cl="${esc(cur.id)}" data-i="${esc(i.id)}" ${i.done ? "checked" : ""}> ${esc(i.text)}<button class="mini-x" data-td="clix" data-id="${esc(cur.id)}" data-i="${esc(i.id)}" title="Remove">✕</button></label>`).join("")}
        <form class="idea-form" data-form="clitem" data-id="${esc(cur.id)}"><input name="text" placeholder="Add an item" required autocomplete="off"></form>
        <button class="btn mini" data-td="listsend" data-id="${esc(cur.id)}">Send what's left</button></div>` : ""}`;
  }
  const saveLists = (fn, msg) => { fn(st.lists); render(); return save(LISTS, x => { x = x || {}; x.lists = x.lists || []; fn(x); return x; }, msg); };
  const warn = text => `<span class="qtip qwarn" tabindex="0" data-tip-text="${esc(text)}">!</span>`;
  const nrm = x => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  function noticesFor(b, d) {
    if (!["class", "exam"].includes(b.kind)) return [];
    const t = nrm(b.title);
    return ((st.notices || {}).notices || []).filter(n => {
      const c = nrm(n.course); if (!c || !(t.includes(c) || c.split(" ").filter(w => w.length > 3).slice(0, 2).every(w => t.includes(w)))) return false;
      if (n.date) return n.date === d;
      const at = (n.at || "").slice(0, 10); return at && d >= at && d <= addD(at, 7);
    }).map(n => n.text);
  }
  const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const addD = (s, n) => iso(new Date(new Date(s + "T12:00").getTime() + n * 864e5));
  const today = () => iso(new Date());
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const fmtDay = s => new Date(s + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const monday = s => { const d = new Date(s + "T12:00"); return addD(s, -((d.getDay() + 6) % 7)); };
  // colours = your Apple calendars
  const SCH = ["SKEMA lessons", "#F08A24"], SW = ["work for school", "#B23CC8"], JOB = ["Get a job", "#0099A6"], ME = ["Personal", "#E0B000"];
  const KIND = { class: SCH, exam: ["Exams", "#1C2945"], study: SW, admin: SW,
    news: JOB, interview: JOB, networking: JOB, job: JOB, deadline: ["Deadlines", "#111"], call: ["RDV (calls)", "#D93A2B"], sport: ["SPORT", "#3A7D2C"], build: ["Build MyApp", "#2D5DA8"],
    commute: ME, housework: ME, chores: ME, lunch: ME, dinner: ME, break: ME, rest: ME, free: ME, event: ME, travel: ME, busy: ["Busy", "#888"], other: ME };
  // routine time kept free but never shown: meals, housework, commute home, free time (blank in the calendar)
  const HIDDEN = new Set(["lunch", "dinner", "housework", "chores", "commute", "break", "rest", "free"]);
  const col = k => (KIND[k] || KIND.other)[1];
  const ADD_KINDS = [["event", "Appointment"], ["job", "Interview / test"], ["other", "Personal"]];
  const st = { plan: {}, mis: {}, state: {}, rules: {}, notes: {}, tt: {}, open: null, page: "todo", week: null, pop: null, ask: null };

  async function load() {
    const r = await Promise.all([PLAN, MIS, ST, RULES, NOTES, TT, "state/skema/notices.json", LISTS, "export/offers.json", "state/offers_live.json", "state/overrides.json"].map(p => GH.readJson(p).catch(() => null)));
    [st.plan, st.mis, st.state, st.rules, st.notes, st.tt, st.notices, st.lists, st.oexp, st.olive, st.oovr] = r.map(x => x || {});
    try { await Networking.load(); } catch (e) { /* calls just won't show */ }
  }
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }
  const save = (path, mutate, msg) => GH.updateJson(path, mutate, msg).catch(e => toast("Not saved: " + e.message));
  function allCalls() { try { return Networking.calls() || []; } catch (e) { return []; } }
  const calls = () => allCalls().filter(c => !c.allday);
  const dayCalls = d => allCalls().filter(c => c.allday && c.at === d);   // past calls with no known time: in the all-day row
  const day = d => Planner.buildDay(st.plan, st.tt, calls(), st.state, d, today(), nowMin());
  const allBlock = id => { for (const d of Object.keys((st.plan.days || {}))) { const b = st.plan.days[d].blocks.find(x => x.id === id); if (b) return { ...b, date: d }; }
    const a = (st.state.added || []).find(x => x.id === id); return a || null; };

  /* change the To Do state (instant on screen, then saved; Apple Calendar follows) */
  function setState(fn, msg) { fn(st.state); render(); exportSoon(); return save(ST, x => { fn(x); return x; }, msg); }

  /* What your Mac puts in Apple Calendar: the next 14 days, as rebuilt here */
  let expT = null;
  function exportSoon() { clearTimeout(expT); expT = setTimeout(exportCal, 2500); }
  function exportCal() {
    const t = today(), ev = [];
    for (let i = -120; i < 14; i++) { const d = addD(t, i);   // past events stay in the calendar (ticked or not)
      day(d).blocks.forEach(b => { if (!Planner.inCalendar(b)) return;
        ev.push({ id: b.id, date: d, start: b.start, end: b.end, title: b.title, kind: b.kind, detail: b.detail || "" }); }); }
    (st.mis.missions || []).filter(x => x.deadline && x.deadline >= addD(t, -120) && !(st.state.mission_cancelled || {})[x.id])
      .forEach(x => ev.push({ id: "dl-" + x.id, date: x.deadline, allday: true, title: "" + x.title, kind: "deadline" }));
    allCalls().filter(c => c.allday).forEach(c => ev.push({ id: "call-" + c.pid + "-" + c.at, date: c.at, allday: true, title: `Call ${c.name}${c.firm ? " (" + c.firm + ")" : ""}`, kind: "call" }));
    GH.updateJson(OUT, () => ({ generated_at: new Date().toISOString(), by: "app", events: ev }), "Calendar out (app)").catch(() => {});
  }

  /* ---------- block row + actions ---------- */
  function actions(b, d) {
    const id = esc(b.id.split("#")[0]);
    if (b.kind === "busy") return `<button class="btn mini ghost" data-td="unbusy" data-d="${d}" data-id="${id}" title="Remove">✕</button>`;
    if (b.passed) return `<button class="btn mini" data-td="tick" data-d="${d}" data-id="${id}" title="I did it">✓ Done</button><button class="btn mini ghost" data-td="notdone" data-d="${d}" data-id="${id}" title="Not done: put it back in the plan">✗ Not done</button>`;
    if (b.done) return Planner.isFixed(b) ? "" : `<button class="btn mini ghost" data-td="undo" data-d="${d}" data-id="${id}">Undo</button>`;
    return (Planner.isFixed(b) ? "" : `<button class="btn mini" data-td="tick" data-d="${d}" data-id="${id}" title="Done (also if you finished early)">✓</button>`) +
      `<button class="btn mini ghost" data-td="pop" data-d="${d}" data-id="${id}" title="Move, cancel, tell Claude">⋯</button>`;
  }
  const row = (b, d, cur) => `<div class="tl-row ${b.done && !b.passed ? "done" : ""} ${b.passed ? "passed" : ""} ${cur ? "cur" : ""}"><span class="tl-dot" style="background:${col(b.kind)}"></span>
    <span class="tl-time">${esc(b.start)}–${esc(b.end)}</span><span class="tl-title">${esc(b.title)}${b.moved && !b.done ? ' <span class="tag">moved</span>' : ""}${b.postponed ? ' <span class="tag">postponed</span>' : ""}${b.clash ? ` <span class="tag clash"><i class="ic ic-warn"></i> same time as ${esc(b.clash)}</span>` : ""}${b.detail ? tip(b.detail) : ""}${(w => w.length ? warn(w.join(" · ")) : "")(noticesFor(b, d))}</span>
    <span class="tl-act">${actions(b, d)}</span></div>`;

  /* ---------- MyToDo: today's checklist + missions in 4 blocks ----------
     Today = what to do, ticked when done. Only fixed things have a time (classes, exams, calls, appointments, travel).
     The list comes from the morning run (day_plan.days[d].todo); items not ticked on earlier days come back until done or ✕. */
  const CATS = [["school", "SKEMA courses"], ["job", "Get a job"], ["personal", "Personal"], ["admin", "Administration"]];
  const CATN = Object.fromEntries(CATS);
  const CATS_SHORT = { school: "school", job: "job", personal: "personal", admin: "admin" };
  const fmtShort = (s, ref) => { const n = Math.round((new Date(s + "T12:00") - new Date(ref + "T12:00")) / 864e5);
    return n === 0 ? "today" : n === 1 ? "tmrw" : n > 1 && n < 7 ? new Date(s + "T12:00").toLocaleDateString("en-GB", { weekday: "short" }) : new Date(s + "T12:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
  const misOf = id => (st.mis.missions || []).find(m => m.id === id);
  // older plans have timed blocks only: turn their flexible blocks into to-do items (one per task, no time)
  function legacyTodo(d) {
    const T = { news: ["MyNews + quiz", "job"], networking: ["Networking: today's list in MyNetworking", "job"], interview: ["Interview prep", "job"],
      build: ["Build MyApp", "personal"], sport: ["Sport", "personal"], job: [null, "job"], study: [null, "school"], admin: [null, "admin"] };
    const out = new Map();
    (((st.plan.days || {})[d] || {}).blocks || []).forEach(b => { const t = T[b.kind]; if (!t) return;
      const m = b.for && misOf(b.for), text = t[0] || (m ? m.title : b.title), key = b.kind + ":" + (b.for || text);
      if (b.kind === "sport" && b.title) { if (!out.has(key)) out.set(key, { id: "td-" + d + "-" + b.id, text: b.title.replace(/^Sport: /, ""), cat: "personal" }); return; }
      if (!out.has(key)) out.set(key, { id: "td-" + d + "-" + b.id, text, cat: t[1], mission: b.for || "" }); });
    return [...out.values()];
  }
  const todoOf = d => { const x = (st.plan.days || {})[d] || {}; return (x.todo || legacyTodo(d)).map(t => ({ ...t, date: d })); };
  // recurring work (Thomas, 15/12): ticking it today never closes the mission; everything else is one-off
  const RECUR = /networking|myapp|my app|mynews|quiz|\bread(ing)?\b|lecture|livre|book|sport|routine/i;
  const missionOfTask = t => (t.mission && misOf(t.mission)) || (st.mis.missions || []).find(m => m.title.toLowerCase().trim() === String(t.text || "").toLowerCase().trim());
  const isDone = t => !!(((st.state.done || {})[t.date] || {})[t.id]), isGone = t => !!(st.state.cancelled || {})[t.id];
  function todayList(d) {
    const own = (st.state.todo_added || []).filter(t => t.date === d);
    const mine = [...todoOf(d), ...own];
    // not ticked on the last 7 days: still to do (unless the same task is already in today's list)
    const texts = new Set(mine.map(t => t.text.toLowerCase()));
    const carried = [...Array(7)].map((_, i) => addD(d, -7 + i)).flatMap(dd => [...todoOf(dd), ...(st.state.todo_added || []).filter(t => t.date === dd)])
      .filter(t => !isDone(t) && !isGone(t) && !texts.has(t.text.toLowerCase()) && (texts.add(t.text.toLowerCase()), true)).map(t => ({ ...t, carried: true }));
    const md = st.state.mission_done || {}, mc = st.state.mission_cancelled || {};
    return [...carried, ...mine].filter(t => !isGone(t) && !(t.mission && (mc[t.mission] || (md[t.mission] && !isDone(t) && !RECUR.test(t.text || "")))));
  }
  const tdItem = t => { const m = t.mission && misOf(t.mission), done = isDone(t);
    return `<div class="td-item ${done ? "done" : ""}"><button class="td-check ${done ? "on" : ""}" data-td="${done ? "undo" : "tick"}" data-d="${t.date}" data-id="${esc(t.id)}" title="${done ? "Not done after all" : "Done"}">${done ? "✓" : ""}</button>
      <span class="td-text">${esc(t.text)}${t.carried ? ` <span class="muted small">· since ${esc(fmtShort(t.date, today()))}</span>` : ""}</span>
      <span class="td-cat c-${t.cat || "personal"}">${esc(CATS_SHORT[t.cat] || "personal")}</span>
      <button class="td-x" data-td="tdx" data-id="${esc(t.id)}" title="Not needed: remove">✕</button></div>`; };
  /* Automation ideas: everything you want to add to MyApp, kept in one list (not in the daily to-do) */
  function ideasCard() {
    const dn = st.state.idea_done || {}, all = (st.mis.ideas || []).filter(x => !(st.state.idea_removed || {})[x.id]);
    const open = all.filter(x => !dn[x.id]), done = all.filter(x => dn[x.id]);
    const row = x => `<div class="td-item ${dn[x.id] ? "done" : ""}"><button class="td-check ${dn[x.id] ? "on" : ""}" data-td="${dn[x.id] ? "iundo" : "idone"}" data-id="${esc(x.id)}" title="${dn[x.id] ? "Not done after all" : "Built ✓"}">${dn[x.id] ? "✓" : ""}</button>
      <span class="td-text">${esc(x.text)} <span class="muted small">· ${esc(fmtDay(String(x.at).slice(0, 10)))}</span></span><button class="td-x" data-td="ix" data-id="${esc(x.id)}" title="Remove">✕</button></div>`;
    return `<div class="net-card ideas-card"><h3>Automation ideas <span class="count">${open.length}</span>${tip("Everything you want to add or change in MyApp. Tick it when it's built.")}</h3>
      <form class="idea-form" data-form="idea"><input name="text" placeholder="New idea for MyApp…" required autocomplete="off"><button class="btn mini primary">Add</button></form>
      ${open.map(row).join("") || '<div class="muted small">No idea yet.</div>'}
      ${done.length ? `<details class="td-donebox"><summary>${done.length} built</summary>${done.map(row).join("")}</details>` : ""}</div>`;
  }
  function pTodo() {
    const d = today(), r = day(d);
    const fixed = r.blocks.filter(b => Planner.inCalendar(b));
    const list = todayList(d), open = list.filter(t => !isDone(t)), done = list.filter(isDone);
    const clashes = [...Array(7)].map((_, i) => addD(d, i)).flatMap(dd => day(dd).blocks.filter(b => b.clash && b.kind === "call").map(b => `<div><i class="ic ic-warn"></i> <b>${esc(fmtDay(dd))} ${esc(b.start)}</b>: ${esc(b.title)} is at the same time as ${esc(b.clash)}.</div>`));
    const ms = st.state.mission_done || {}, mc = st.state.mission_cancelled || {};
    const mis = (st.mis.missions || []).filter(x => !ms[x.id] && !mc[x.id]).sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999") || (a.prio || 9) - (b.prio || 9));
    const misRow = x => { const open = st.open === "m:" + x.id, late = x.deadline && x.deadline < d, prog = x.total ? ` <span class="muted small">${x.n || 0}/${x.total}</span>` : "";
      return `<div class="mis-line ${open ? "open" : ""}"><div class="mis-row2">
        <span class="mis-d ${late ? "late" : ""}">${x.deadline ? (late ? "late" : esc(fmtShort(x.deadline, d))) : ""}</span>
        <button class="td-check" data-td="${x.total ? "mstep" : "mdone"}" data-id="${esc(x.id)}" title="${x.total ? "One more done" : "Done"}"></button>
        <button class="mis-t linklike" data-td="mopen" data-id="${esc(x.id)}">${esc(x.title)}${prog}</button>
        <span class="td-cat c-${x.cat || "school"}">${esc(CATS_SHORT[x.cat || "school"])}</span>
        <button class="td-x" data-td="mcancel" data-id="${esc(x.id)}" title="Cancel this mission">✕</button></div>
        ${open ? `<form class="mis-more" data-form="medit" data-id="${esc(x.id)}">${x.steps ? `<div class="mis-steps">${esc(x.steps)}</div>` : ""}
          <label>Title <input name="title" value="${esc(x.title)}"></label>
          <label>Deadline <input type="date" name="deadline" value="${esc(x.deadline || "")}"></label>
          <label>Block <select name="cat">${CATS.map(([k, l]) => `<option value="${k}" ${(x.cat || "school") === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <button class="btn mini primary">Save</button></form>` : ""}</div>`; };
    const wk = addD(d, 7), lateM = mis.filter(x => x.deadline && x.deadline < d), soon = mis.filter(x => x.deadline && x.deadline >= d && x.deadline <= wk),
          later = mis.filter(x => x.deadline && x.deadline > wk), nodate = mis.filter(x => !x.deadline);
    const first = [...lateM, ...soon], shown = first.slice(0, 6), extra = first.slice(6);
    const misBox = `<div class="net-card mis-one"><h3>Missions <span class="count">${mis.length}</span>${lateM.length ? `<span class="mis-late">${lateM.length} late</span>` : ""}</h3>
      ${shown.map(misRow).join("") || '<div class="muted small">Nothing due this week.</div>'}
      ${extra.length ? `<details><summary>${extra.length} more this week</summary>${extra.map(misRow).join("")}</details>` : ""}
      ${later.length ? `<details ${st.open && later.some(x => st.open === "m:" + x.id) ? "open" : ""}><summary>Later (${later.length})</summary>${later.map(misRow).join("")}</details>` : ""}
      ${nodate.length ? `<details ${st.open && nodate.some(x => st.open === "m:" + x.id) ? "open" : ""}><summary>No date (${nodate.length})</summary>${nodate.map(misRow).join("")}</details>` : ""}
      ${st.open === "addm" ? `<form class="busy-form" data-form="addm"><input name="title" placeholder="Mission (short)" required><input name="deadline" type="date"><select name="cat">${CATS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select><button class="btn mini primary">Add</button></form>` : `<button class="linkbtn" data-td="addm">+ Add a mission</button>`}</div>`;
    const pending = (st.notes.notes || []).filter(n => n.status === "pending");
    const answered = (st.notes.notes || []).filter(n => n.status === "done" && n.answer && Date.now() - new Date(n.done_at || n.at) < 2 * 864e5).slice(-5).reverse();
    // today's fixed things (classes, exams, calls, appointments) as a vertical reminder on the right
    const nowM = nowMin(), mm = t => { const [h, m] = String(t || "0:0").split(":").map(Number); return h * 60 + m; };
    // consecutive classes of the same course = one block (09:45–16:30 · 4 classes)
    const merged = []; fixed.forEach(b => { const p = merged[merged.length - 1];
      if (p && b.kind === "class" && p.kind === "class" && p.title === b.title && mm(b.start) - mm(p.end) <= 20) { merged[merged.length - 1] = { ...p, end: b.end, n: (p.n || 1) + 1 }; }
      else merged.push({ ...b }); });
    merged.forEach(b => { if (b.n) b.detail = [b.detail, b.n + " classes"].filter(Boolean).join(" · "); });
    const sched = `<div class="net-card td-sched"><h3>Schedule</h3>
      ${merged.map(b => { const past = mm(b.end) <= nowM, cur = mm(b.start) <= nowM && nowM < mm(b.end);
        return `<div class="sc-row ${past ? "past" : ""} ${cur ? "cur" : ""}"><div class="sc-time">${esc(b.start)}<span>${esc(b.end)}</span></div>
          <span class="sc-bar" style="background:${col(b.kind)}"></span>
          <div class="sc-main"><div class="sc-title">${esc(b.title)}${(w => w.length ? warn(w.join(" · ")) : "")(noticesFor(b, d))}</div>
          ${b.detail ? `<div class="sc-sub">${esc(b.detail)}</div>` : ""}${cur ? `<div class="sc-now">now</div>` : ""}
          ${b.clash ? `<div class="tag clash"><i class="ic ic-warn"></i> same time as ${esc(b.clash)}</div>` : ""}</div></div>`; }).join("") || '<div class="muted small">Nothing fixed today.</div>'}</div>`;
    return `<div class="td-grid">
      <div class="td-top"><div class="net-card td-today"><h3>Today · ${esc(fmtDay(d))} <span class="count">${done.length}/${open.length + done.length}</span></h3>
        ${clashes.length ? `<div class="clash-box">${clashes.join("")}</div>` : ""}
        ${recBlock()}
        <div class="td-list">${open.map(tdItem).join("") || '<div class="empty">Nothing left for today.</div>'}</div>
        ${done.length ? `<details class="td-donebox"><summary>${done.length} done today</summary>${done.map(tdItem).join("")}</details>` : ""}
        ${st.open === "addt" ? `<form class="busy-form" data-form="addt"><input name="text" placeholder="Task" required><select name="cat">${CATS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select><button class="btn mini primary">Add</button></form>` : ""}
        ${st.open === "addt" ? "" : `<button class="linkbtn" data-td="addt">+ Add a task</button>`}</div>
      ${sched}</div>
      ${misBox}
      ${listsCard()}
      ${pending.length ? `<div class="net-card"><h3>Sent to Claude <span class="count">${pending.length}</span>${tip("Claude applies it within a minute (your Mac must be on).")}</h3>${pending.map(n => `<div class="mis-row"><span class="mis-t">${esc(n.text)}</span></div>`).join("")}</div>` : ""}
      ${answered.length ? `<div class="net-card"><h3>Claude did</h3>${answered.map(n => `<div class="mis-row"><span class="mis-t"><b>${esc(n.answer)}</b>${tip("You wrote: " + n.text)}</span></div>`).join("")}</div>` : ""}
      <details class="net-card"><summary><b>Your rules</b>${tip("The planner follows these. Edit anything and save.")}</summary><textarea id="td-rules" rows="24">${esc(st.rules.rules || "")}</textarea><button class="btn mini primary" data-td="rules">Save rules</button></details>
    </div>`;
  }

  /* ---------- MyCalendar: one week, Monday → Sunday ---------- */
  function pCal() {
    const w0 = st.week || monday(today()), days = [...Array(7)].map((_, i) => addD(w0, i));
    const H0 = 6, H1 = 24, px = 56;
    const dl = (st.mis.missions || []).filter(x => x.deadline && !(st.state.mission_cancelled || {})[x.id]);
    // all-day row (deadlines, older calls): same height for every day of the week so the hours stay aligned
    const nAll = Math.max(1, ...days.map(d => dl.filter(x => x.deadline === d).length + dayCalls(d).length)), allH = nAll * 18 + 8;
    const cols = days.map(d => {
      const r = { ...day(d) }; r.blocks = r.blocks.filter(b => Planner.inCalendar(b));
      const undone = ((st.state.undone || {})[d]) || {};
      // blocks at the same time sit side by side (a call during your commute stays visible)
      const lane = new Map(), groups = [];
      r.blocks.forEach(b => { const s = Planner.m(b.start), e = Planner.m(b.end);
        let g = groups.find(g => g.some(x => Planner.m(x.start) < e && s < Planner.m(x.end)));
        if (!g) { g = []; groups.push(g); }
        let l = 0; while (g.some(x => lane.get(x) === l && Planner.m(x.start) < e && s < Planner.m(x.end))) l++;
        lane.set(b, l); g.push(b); });
      const lanesOf = b => Math.max(...groups.find(g => g.includes(b)).map(x => lane.get(x))) + 1;
      const blocks = r.blocks.map(b => { const s = Planner.m(b.start), e = Planner.m(b.end); if (e <= H0 * 60) return "";
        const top = Math.max(0, (s - H0 * 60) / 60 * px) + 1, h = Math.max(16, (e - Math.max(s, H0 * 60)) / 60 * px - 3);
        const n = lanesOf(b), w = 100 / n, left = lane.get(b) * w;
        const bid = b.id.split("#")[0], no = !!undone[bid] || b.postponedFrom, yes = b.done && !b.passed;
        // ✗ / ✓ on every block of today and earlier: tell MyApp if you did it (not ticked = not done, planned again)
        const tk = false && d <= today() && b.kind !== "busy" ? `<span class="cal-tk">${no ? `<span class="tk-st no">✗</span>` : yes ? `<span class="tk-st yes">✓</span>` : `<button class="tkb" data-td="notdone" data-d="${d}" data-id="${esc(bid)}" title="Not done">✕</button><button class="tkb" data-td="tick" data-d="${d}" data-id="${esc(bid)}" title="Done">✓</button>`}</span>` : "";
        return `<div class="cal-b ${yes ? "done" : ""} ${no ? "notdone" : ""} ${b.passed && !no ? "passed" : ""} ${b.clash ? "clash" : ""} ${h < 30 ? "short" : ""}" style="top:${top}px;height:${h}px;left:calc(${left}% + 2px);width:calc(${w}% - 4px);right:auto;background:${col(b.kind)}" data-td="pop" data-d="${d}" data-id="${esc(bid)}">
          ${tk}<b>${esc(b.start)}</b> ${esc(b.title)}${(w => w.length ? warn(w.join(" · ")) : "")(noticesFor(b, d))}</div>`; }).join("");
      const dd = dl.filter(x => x.deadline === d).map(x => `<div class="cal-dl" title="${esc(x.title)}"><i class="ic ic-flag"></i> ${esc(x.title)}</div>`).join("")
        + dayCalls(d).map(c => `<div class="cal-dl call" title="${esc(c.name + (c.firm ? " · " + c.firm : ""))}"><i class="ic ic-phone"></i> ${esc(c.name)}</div>`).join("");
      return `<div class="cal-col"><div class="cal-h ${d === today() ? "today" : ""}">${esc(fmtDay(d))}</div><div class="cal-all" style="height:${allH}px">${dd}</div><div class="cal-body" style="height:${(H1 - H0) * px}px">${blocks}</div></div>`;
    }).join("");
    const hours = [...Array(H1 - H0)].map((_, i) => `<div class="cal-hr" style="top:${i * px}px">${String(H0 + i).padStart(2, "0")}:00</div>`).join("");
    const legend = [...new Map(["class", "exam", "call", "deadline", "travel"].map(k => KIND[k]).map(k => [k[0], k[1]])).entries()].map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join("");
    const addForm = st.open === "add" ? `<form class="busy-form add-form" data-form="add"><input name="title" placeholder="What" required>
      <input name="date" type="date" required value="${esc(days.includes(today()) ? today() : w0)}"><input name="start" type="time" required><input name="end" type="time" required>
      <select name="kind">${ADD_KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select><button class="btn mini primary">Add</button></form>` : "";
    return `<div class="cal-top"><div class="cal-nav"><button class="btn mini ghost" data-td="wk" data-n="-7">←</button><button class="btn mini ghost" data-td="wk" data-n="0">This week</button><button class="btn mini ghost" data-td="wk" data-n="7">→</button>
      <b>${esc(fmtDay(w0))} – ${esc(fmtDay(addD(w0, 6)))}</b></div><button class="btn mini primary" data-td="add">+ Add</button></div>${addForm}
      <div class="cal-legend">${legend}</div><div class="cal-wrap"><div class="cal-hours" style="height:${(H1 - H0) * px}px;margin-top:${26 + allH}px">${hours}</div><div class="cal-grid">${cols}</div></div>`;
  }

  /* ---------- popover on a block: done / not done / move / cancel / tell Claude ---------- */
  function popHtml() {
    if (!st.pop) return "";
    const { d, id } = st.pop, b = day(d).blocks.find(x => x.id.split("#")[0] === id) || allBlock(id);
    if (!b) return "";
    const past = d < today() || (d === today() && Planner.m(b.end) <= nowMin());
    return `<div class="pop-wrap" data-td="popclose"><div class="pop" data-stop="1">
      <div class="kicker">${esc(fmtDay(d))} · ${esc(b.start)}–${esc(b.end)}</div><h3>${esc(b.title)}</h3>${b.detail ? `<p class="small">${esc(b.detail)}</p>` : ""}
      <div class="pop-btns">${Planner.isFixed(b) && b.kind !== "event" ? "" : `<button class="btn mini primary" data-td="tick" data-d="${d}" data-id="${esc(id)}">✓ Done</button>`}
        ${past && !Planner.isFixed(b) ? `<button class="btn mini" data-td="notdone" data-d="${d}" data-id="${esc(id)}">✗ Not done</button>` : ""}
        <button class="btn mini" data-td="move">Move…</button>
        <button class="btn mini ghost" data-td="claude" data-target="${esc("block:" + d + ":" + id + ":" + b.title)}">Tell Claude</button>
        <button class="btn mini ghost danger" data-td="bcancel" data-d="${d}" data-id="${esc(id)}">✕ Cancel</button></div>
      ${st.pop.move ? `<form class="busy-form" data-form="move"><input type="date" name="date" value="${d}" required><input type="time" name="start" value="${esc(b.start)}"><input type="time" name="end" value="${esc(b.end)}"><button class="btn mini primary">Move</button>${tip("Keep the times to let the planner place it that day; change them to fix the time.")}</form>` : ""}
      <button class="btn mini ghost pop-x" data-td="popclose">Close</button></div></div>`;
  }
  /* ---------- Tell Claude box ---------- */
  function askHtml() {
    if (!st.ask) return "";
    return `<div class="pop-wrap" data-td="askclose"><div class="pop" data-stop="1"><h3>Tell Claude</h3>
      <form data-form="ask"><textarea name="text" rows="4" required></textarea><div class="pop-btns"><button class="btn mini primary">Send</button><button type="button" class="btn mini ghost" data-td="askclose">Cancel</button></div></form></div></div>`;
  }

  function render() {
    const body = $(st.page === "calendar" ? "cal-body" : "todo-body");
    try { body.innerHTML = (st.page === "calendar" ? pCal() : pTodo()) + popHtml() + askHtml(); }
    catch (e) { console.error(e); body.innerHTML = `<div class="empty error">This page hit a bug: ${esc(e.message)}. Send me a screenshot.</div>`; }
    const ta = body.querySelector("[data-form=ask] textarea"); if (ta) ta.focus();
  }

  function postponeLater(d, id) {   // "Not done" on an earlier day → comes back today
    const b = day(d).blocks.find(x => x.id.split("#")[0] === id) || allBlock(id) || {};
    return x => { (x.postponed = x.postponed || {})[id] = { title: b.title, kind: b.kind, start: b.start, end: b.end, detail: b.detail || "", from: fmtDay(d) };
      if (x.done && x.done[d]) delete x.done[d][id]; };
  }

  document.addEventListener("click", async e => {
    if (!e.target.closest) return;
    const b = e.target.closest("[data-td]"); if (!b || !b.closest("#todo, #calendar")) return;
    // a click inside the popover box itself (not on one of its buttons) must not close it
    if (b.classList.contains("pop-wrap") && e.target.closest("[data-stop]")) return;
    e.preventDefault();
    const a = b.dataset.td, d = b.dataset.d || today(), id = b.dataset.id;
    if (a === "recdone") { const all = [...((st.oexp || {}).actions || []), ...((st.olive || {}).actions || [])], x = all.find(y => y.action_id === id);
      const ids = x ? [...new Set(all.filter(y => y.offer_id === x.offer_id && y.type === x.type).map(y => y.action_id))] : [id];
      const val = { done: true, set_at: new Date().toISOString() };
      st.oovr = st.oovr || {}; st.oovr._actions = { ...(st.oovr._actions || {}), ...Object.fromEntries(ids.map(i => [i, val])) }; render();
      return GH.updateJson("state/overrides.json", o => ({ ...o, _actions: { ...((o || {})._actions || {}), ...Object.fromEntries(ids.map(i => [i, val])) } }), "MyApp: " + (x ? x.company + " " + x.label : "action") + " done").then(() => toast("Done ✓", true)).catch(er => toast("Not saved: " + er.message)); }
    if (a === "listopen") { st.open = st.open === "list:" + id ? null : "list:" + id; return render(); }
    if (a === "newlistf") { st.open = "newlist"; render(); const n = document.querySelector('[data-form="newlist"] input'); if (n) n.focus(); return; }
    if (a === "listx") { if (st.open2 !== "listx:" + id) { st.open2 = "listx:" + id; render(); return setTimeout(() => { if (st.open2 === "listx:" + id) { st.open2 = null; render(); } }, 3000); }
      st.open = st.open2 = null; return saveLists(x => { x.lists = (x.lists || []).filter(l => l.id !== id); }, "Checklists: list deleted"); }
    if (a === "clix") { const i = b.dataset.i; return saveLists(x => { const l = (x.lists || []).find(y => y.id === id); if (l) l.items = (l.items || []).filter(y => y.id !== i); }, "Checklists: item removed"); }
    if (a === "listsend" || a === "listcopy") { const l = ((st.lists || {}).lists || []).find(y => y.id === id); if (!l) return; const t = listText(l);
      if (a === "listsend" && navigator.share) { try { await navigator.share({ title: l.title, text: t }); } catch (er) { /* closed */ } return; }
      try { await navigator.clipboard.writeText(t); toast("List copied: paste it in WhatsApp or Messages", true); } catch (er) { toast("Copy failed"); } return; }
    if (a === "tick") { st.pop = null;
      const t = todayList(d).find(y => y.id === id), m = t && missionOfTask(t), close = m && !m.recurring && !RECUR.test(m.title + " " + (t.text || ""));
      return setState(x => { x.done = x.done || {}; (x.done[d] = x.done[d] || {})[id] = new Date().toISOString(); if (x.postponed) delete x.postponed[id]; if (x.undone && x.undone[d]) delete x.undone[d][id];
        if (close) { (x.mission_done = x.mission_done || {})[m.id] = new Date().toISOString(); (x.mission_done_by = x.mission_done_by || {})[id] = m.id; } }, "To Do: done " + id + (close ? " (mission closed)" : "")); }
    if (a === "undo") return setState(x => { if (x.done && x.done[d]) delete x.done[d][id];
      const mid = (x.mission_done_by || {})[id]; if (mid) { if (x.mission_done) delete x.mission_done[mid]; delete x.mission_done_by[id]; } }, "To Do: undo " + id);
    if (a === "idone") return setState(x => { (x.idea_done = x.idea_done || {})[id] = new Date().toISOString(); }, "To Do: idea built");
    if (a === "iundo") return setState(x => { if (x.idea_done) delete x.idea_done[id]; }, "To Do: idea reopened");
    if (a === "ix") return setState(x => { (x.idea_removed = x.idea_removed || {})[id] = new Date().toISOString(); }, "To Do: idea removed");
    if (a === "tdx") return setState(x => { (x.cancelled = x.cancelled || {})[id] = new Date().toISOString(); }, "To Do: removed " + id);
    if (a === "addt") { st.open = st.open === "addt" ? null : "addt"; return render(); }
    if (a === "notdone") { st.pop = null;
      // recorded as not done (the morning run plans it again); a one-off task from an earlier day also comes back today
      const mark = x => { x.undone = x.undone || {}; (x.undone[d] = x.undone[d] || {})[id] = new Date().toISOString(); if (x.done && x.done[d]) delete x.done[d][id]; };
      if (d === today()) return setState(mark, "To Do: not done " + id);
      return setState(x => { mark(x); postponeLater(d, id)(x); }, "To Do: postponed " + id); }
    if (a === "unbusy") return setState(x => { x.busy = x.busy || {}; x.busy[d] = (x.busy[d] || []).filter(y => y.id !== id); }, "To Do: busy removed");
    if (a === "pop") { st.pop = { d, id }; return render(); }
    if (a === "popclose") { st.pop = null; return render(); }
    if (a === "move") { st.pop.move = true; return render(); }
    if (a === "bcancel") { if (!confirm("Confirm the cancellation of this block?")) return; st.pop = null;
      return setState(x => { (x.cancelled = x.cancelled || {})[id] = new Date().toISOString(); if (x.postponed) delete x.postponed[id]; }, "To Do: cancelled " + id); }
    if (a === "mdone") return setState(x => { (x.mission_done = x.mission_done || {})[id] = new Date().toISOString(); }, "To Do: mission done");
    if (a === "mcancel") { if (!confirm("Confirm the cancellation of this mission?")) return;
      return setState(x => { (x.mission_cancelled = x.mission_cancelled || {})[id] = new Date().toISOString(); }, "To Do: mission cancelled"); }
    if (a === "mopen") { st.open = st.open === "m:" + id ? null : "m:" + id; return render(); }
    if (a === "addm") { st.open = st.open === "addm" ? null : "addm"; render(); const n = document.querySelector('[data-form="addm"] input'); if (n) n.focus(); return; }
    if (a === "mstep") { const m = misOf(id); if (!m) return; const n = Math.min(m.total, (m.n || 0) + 1);
      st.mis.missions = st.mis.missions.map(x => x.id === id ? { ...x, n } : x); if (n >= m.total) setState(x => { (x.mission_done = x.mission_done || {})[id] = new Date().toISOString(); }, "To Do: mission done"); else render();
      toast(`${m.title}: ${n}/${m.total}`, true);
      return save(MIS, x => ({ ...x, missions: (x.missions || []).map(y => y.id === id ? { ...y, n } : y) }), `To Do: ${m.title} ${n}/${m.total}`); }
    if (a === "busy" || a === "add") { st.open = st.open === a ? null : a; return render(); }
    if (a === "wk") { const n = +b.dataset.n; st.week = n ? addD(st.week || monday(today()), n) : monday(today()); return render(); }
    if (a === "replan") { render(); exportSoon(); return toast("Day rebuilt from now", true); }
    if (a === "claude") { st.pop = null; st.ask = b.dataset.target; return render(); }
    if (a === "askclose") { st.ask = null; return render(); }
    if (a === "rules") { const v = $("td-rules").value; st.rules.rules = v; await save(RULES, x => ({ ...x, rules: v, updated_at: new Date().toISOString() }), "To Do: rules edited"); return toast("Rules saved", true); }
  });
  document.addEventListener("change", e => {
    const c = e.target.closest && e.target.closest("[data-cl]"); if (!c || !c.closest("#todo")) return;
    const lid = c.dataset.cl, iid = c.dataset.i, on = c.checked;
    saveLists(x => { const l = (x.lists || []).find(y => y.id === lid), i = l && (l.items || []).find(y => y.id === iid); if (i) i.done = on; }, "Checklists: " + (on ? "ticked" : "unticked"));
  });
  document.addEventListener("submit", async e => {
    const f = e.target.closest("[data-form]"); if (!f || !f.closest("#todo, #calendar")) return;
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f)), d = today();
    if (f.dataset.form === "busy") {
      if (v.end <= v.start) return toast("The end must be after the start");
      const blk = { id: "busy-" + Date.now(), start: v.start, end: v.end, title: v.label };
      st.open = null; return setState(x => { x.busy = x.busy || {}; x.busy[d] = [...(x.busy[d] || []), blk]; }, "To Do: busy " + v.start);
    }
    if (f.dataset.form === "add") {
      if (v.end <= v.start) return toast("The end must be after the start");
      const blk = { id: "add-" + Date.now(), date: v.date, start: v.start, end: v.end, title: v.title, kind: v.kind, fixed: v.kind === "event" || v.kind === "other" };
      st.open = null; return setState(x => { x.added = [...(x.added || []), blk]; }, "Calendar: added " + v.title);
    }
    if (f.dataset.form === "move") {
      const { d: from, id } = st.pop, b = day(from).blocks.find(x => x.id.split("#")[0] === id) || allBlock(id) || {};
      const timeChanged = v.start !== b.start || v.end !== b.end;
      const mv = { date: v.date, ...(timeChanged ? { start: v.start, end: v.end } : {}) };
      st.pop = null; return setState(x => { (x.moved = x.moved || {})[id] = mv; if (x.postponed) delete x.postponed[id]; }, "To Do: moved " + id);
    }
    if (f.dataset.form === "ask") {
      const n = { id: "tn-" + Date.now(), at: new Date().toISOString(), target: st.ask, text: v.text.trim(), status: "pending" };
      st.ask = null; st.notes.notes = [...(st.notes.notes || []), n]; render();
      await save(NOTES, x => ({ ...x, notes: [...(x.notes || []), n] }), "To Do: note to Claude");
      return toast("Request sent to Claude", true);
    }
    if (f.dataset.form === "medit") {
      const id = f.dataset.id, ch = { title: (v.title || "").trim() || (misOf(id) || {}).title, deadline: v.deadline || "", cat: v.cat || "school" };
      st.mis.missions = (st.mis.missions || []).map(x => x.id === id ? { ...x, ...ch } : x); st.open = null; render(); exportSoon();
      return save(MIS, x => ({ ...x, missions: (x.missions || []).map(m => m.id === id ? { ...m, ...ch } : m) }), "To Do: mission edited");
    }
    if (f.dataset.form === "idea") {
      const i = { id: "i-" + Date.now(), text: v.text.trim(), at: new Date().toISOString() };
      st.mis.ideas = [...(st.mis.ideas || []), i]; render();
      const n = document.querySelector('[data-form="idea"] input'); if (n) n.focus();
      return save(MIS, x => ({ ...x, ideas: [...(x.ideas || []), i] }), "To Do: idea added");
    }
    if (f.dataset.form === "newlist") {
      const l = { id: "cl-" + Date.now(), title: v.title.trim(), items: [], created: new Date().toISOString() };
      st.open = "list:" + l.id; return saveLists(x => { x.lists = [...(x.lists || []), l]; }, "Checklists: " + l.title);
    }
    if (f.dataset.form === "clitem") {
      const id = f.dataset.id, it = { id: "it-" + Date.now(), text: v.text.trim(), done: false };
      await saveLists(x => { const l = (x.lists || []).find(y => y.id === id); if (l) l.items = [...(l.items || []), it]; }, "Checklists: item added");
      const n = document.querySelector(`[data-form="clitem"][data-id="${id}"] input`); if (n) n.focus(); return;
    }
    if (f.dataset.form === "addt") {
      const t = { id: "own-" + Date.now(), date: d, text: v.text.trim(), cat: v.cat || "personal" };
      st.open = null; return setState(x => { x.todo_added = [...(x.todo_added || []), t]; }, "To Do: task added");
    }
    if (f.dataset.form === "addm") {
      const m = { id: "m-" + Date.now(), title: v.title.trim(), deadline: v.deadline || "", prio: 2, cat: v.cat || "school" };
      st.open = null; st.mis.missions = [...(st.mis.missions || []), m]; render(); exportSoon();
      return save(MIS, x => ({ ...x, missions: [...(x.missions || []), m] }), "To Do: mission added");
    }
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && (st.pop || st.ask)) { st.pop = null; st.ask = null; render(); } });
  setInterval(() => { if (document.hidden || st.pop || st.ask || st.open) return; if (($("todo") && !$("todo").hidden) || ($("calendar") && !$("calendar").hidden)) render(); }, 60000);

  /* something changed in another tab (a call booked in MyNetworking…): rebuild the calendar and send it to Apple Calendar */
  async function touch() {
    if (!st.plan.days) { const r = await Promise.all([PLAN, MIS, ST, TT, "state/skema/notices.json"].map(p => GH.readJson(p).catch(() => null))); [st.plan, st.mis, st.state, st.tt, st.notices] = r.map(x => x || {}); }
    exportCal();
    if (($("todo") && !$("todo").hidden) || ($("calendar") && !$("calendar").hidden)) render();
  }
  async function show(page) { st.page = page; if (!st.plan.days) { await load(); exportSoon(); } render(); }
  async function refresh() { await load(); render(); exportSoon(); }
  const signature = () => JSON.stringify([st.plan && st.plan.generated_at, (st.mis.missions || []).length, JSON.stringify(st.state).length]);
  return { show, refresh, signature, touch };
})();
