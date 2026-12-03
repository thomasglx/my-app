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
  const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const addD = (s, n) => iso(new Date(new Date(s + "T12:00").getTime() + n * 864e5));
  const today = () => iso(new Date());
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const fmtDay = s => new Date(s + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const monday = s => { const d = new Date(s + "T12:00"); return addD(s, -((d.getDay() + 6) % 7)); };
  // colours = your Apple calendars
  const SCH = ["SKEMA lessons", "#F08A24"], SW = ["work for school", "#B23CC8"], JOB = ["Get a job", "#0099A6"], ME = ["Personal", "#E0B000"];
  const KIND = { class: SCH, exam: ["Exams", "#1C2945"], study: SW, admin: SW,
    news: JOB, interview: JOB, networking: JOB, job: JOB, deadline: JOB, call: ["RDV (calls)", "#D93A2B"], sport: ["SPORT", "#3A7D2C"], build: ["Build MyApp", "#2D5DA8"],
    commute: ME, housework: ME, chores: ME, lunch: ME, dinner: ME, break: ME, rest: ME, free: ME, event: ME, travel: ME, busy: ["Busy", "#888"], other: ME };
  // routine time kept free but never shown: meals, housework, commute home, free time (blank in the calendar)
  const HIDDEN = new Set(["lunch", "dinner", "housework", "chores", "commute", "break", "rest", "free"]);
  const col = k => (KIND[k] || KIND.other)[1];
  const ADD_KINDS = [["event", "Personal appointment (fixed time)"], ["study", "Schoolwork"], ["job", "Get a job (application, test, prep)"], ["sport", "Sport"], ["build", "Build MyApp"], ["housework", "Housework"], ["other", "Personal"]];
  const st = { plan: {}, mis: {}, state: {}, rules: {}, notes: {}, tt: {}, open: null, page: "todo", week: null, pop: null, ask: null };

  async function load() {
    const r = await Promise.all([PLAN, MIS, ST, RULES, NOTES, TT].map(p => GH.readJson(p).catch(() => null)));
    [st.plan, st.mis, st.state, st.rules, st.notes, st.tt] = r.map(x => x || {});
    try { await Networking.load(); } catch (e) { /* calls just won't show */ }
  }
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }
  const save = (path, mutate, msg) => GH.updateJson(path, mutate, msg).catch(e => toast("Not saved: " + e.message));
  function calls() { try { return Networking.calls() || []; } catch (e) { return []; } }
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
    for (let i = 0; i < 14; i++) { const d = addD(t, i);
      day(d).blocks.forEach(b => { if (b.passed || (b.done && !Planner.isFixed(b))) return;
        ev.push({ id: b.id, date: d, start: b.start, end: b.end, title: b.title, kind: b.kind, detail: b.detail || "" }); }); }
    (st.mis.missions || []).filter(x => x.deadline && x.deadline >= t && !(st.state.mission_done || {})[x.id] && !(st.state.mission_cancelled || {})[x.id])
      .forEach(x => ev.push({ id: "dl-" + x.id, date: x.deadline, allday: true, title: "⚑ " + x.title, kind: "deadline" }));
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
    <span class="tl-time">${esc(b.start)}–${esc(b.end)}</span><span class="tl-title">${esc(b.title)}${b.moved && !b.done ? ' <span class="tag">moved</span>' : ""}${b.postponed ? ' <span class="tag">postponed</span>' : ""}${b.clash ? ` <span class="tag clash">⚠ same time as ${esc(b.clash)}</span>` : ""}${b.detail ? tip(b.detail) : ""}</span>
    <span class="tl-act">${actions(b, d)}</span></div>`;

  /* ---------- MyTo Do ---------- */
  function pTodo() {
    const d = today(), r = day(d), nn = Planner.nowNext(r.blocks, nowMin());
    const big = b => b ? `<div class="now-t" style="border-color:${col(b.kind)}"><div class="now-h">${esc(b.start)}–${esc(b.end)}</div><div class="now-title">${esc(b.title)}${b.detail ? tip(b.detail) : ""}</div></div>` : `<div class="muted">Nothing planned.</div>`;
    const clashes = [...Array(7)].map((_, i) => addD(d, i)).flatMap(dd => day(dd).blocks.filter(b => b.clash && b.kind === "call").map(b => `<div>⚠ <b>${esc(fmtDay(dd))} ${esc(b.start)}</b>: ${esc(b.title)} is at the same time as ${esc(b.clash)}.</div>`));
    const busyForm = st.open === "busy" ? `<form class="busy-form" data-form="busy"><input name="label" placeholder="What" required>
      <input name="start" type="time" required value="${Planner.hm(Math.ceil(nowMin() / 15) * 15 % 1440)}"><input name="end" type="time" required><button class="btn mini primary">Add</button></form>` : "";
    const ms = st.state.mission_done || {}, mc = st.state.mission_cancelled || {};
    const mis = (st.mis.missions || []).filter(x => !ms[x.id] && !mc[x.id]).sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999") || (a.prio || 9) - (b.prio || 9));
    const misRow = x => { const open = st.open === "m:" + x.id;
      return `<div class="mis-line p${x.prio || 3} ${open ? "open" : ""}"><div class="mis-row">
        <span class="mis-d">${x.deadline ? esc(fmtDay(x.deadline)) : "No date"}</span>
        <button class="mis-t linklike" data-td="mopen" data-id="${esc(x.id)}">${esc(x.title)}</button>
        ${x.hours ? `<span class="mis-h">≈${esc(x.hours)}h</span>` : `<button class="btn mini ghost ask" data-td="mopen" data-id="${esc(x.id)}">How long?</button>`}
        <span class="tl-act"><button class="btn mini" data-td="mdone" data-id="${esc(x.id)}" title="Done">✓</button><button class="btn mini ghost" data-td="claude" data-target="${esc("mission:" + x.id + ":" + x.title)}" title="Tell Claude">✨</button><button class="btn mini ghost" data-td="mcancel" data-id="${esc(x.id)}" title="Cancel this mission">✕</button></span></div>
        ${open ? `<form class="mis-more" data-form="medit" data-id="${esc(x.id)}">${x.steps ? `<div class="mis-steps">${esc(x.steps)}</div>` : ""}
          <label>Deadline <input type="date" name="deadline" value="${esc(x.deadline || "")}"></label>
          <label>Time it takes <input type="number" name="hours" min="0.5" step="0.5" value="${esc(x.hours || "")}"> h</label>
          <label>Priority <select name="prio">${[1, 2, 3].map(p => `<option value="${p}" ${+x.prio === p ? "selected" : ""}>P${p}</option>`).join("")}</select></label>
          <button class="btn mini primary">Save</button></form>` : ""}</div>`; };
    const cl = calls().filter(c => c.at.slice(0, 10) >= d).sort((a, b) => a.at.localeCompare(b.at));
    const pending = (st.notes.notes || []).filter(n => n.status === "pending");
    const answered = (st.notes.notes || []).filter(n => n.status === "done" && n.answer && Date.now() - new Date(n.done_at || n.at) < 2 * 864e5).slice(-5).reverse();
    return `<div class="td-grid">
      <div class="net-card td-now"><div class="now-pair"><div><div class="kicker">NOW</div>${big(nn.now)}</div><div><div class="kicker">NEXT</div>${big(nn.next)}</div></div>
        ${clashes.length ? `<div class="clash-box">${clashes.join("")}</div>` : ""}
        <div class="td-btns"><button class="btn mini primary" data-td="replan">↻ Replan</button><button class="btn mini" data-td="busy">I'm busy from… to…</button><button class="btn mini ghost" data-td="claude" data-target="day:${d}">✨ Tell Claude</button></div>${busyForm}</div>
      <div class="net-card"><h3>Today · ${esc(fmtDay(d))}${tip("Tick ✓ when a task is done (also if you finish early): the rest of the day moves up. A task whose time passed asks ✓ Done / ✗ Not done; ✗ puts it back in the next free slot. ⋯ to move it to another day, cancel it or tell Claude.")}</h3>
        ${r.blocks.map(b => row(b, d, nn.now && b.id === nn.now.id)).join("") || '<div class="empty">No plan for today yet.</div>'}
        ${r.overflow.length ? `<div class="overflow">Doesn't fit today, moved to tomorrow: ${r.overflow.map(o => `<b>${esc(o.title)}</b>`).join(", ")}</div>` : ""}</div>
      <div class="net-card"><h3>Missions by deadline <span class="count">${mis.length}</span>${tip("Click a mission to see its steps, change its deadline or say how long it takes: the planner uses that time to place the work blocks.")}</h3>${mis.map(misRow).join("") || '<div class="empty">No missions.</div>'}
        ${st.open === "addm" ? `<form class="busy-form" data-form="addm"><input name="title" placeholder="Mission" required><input name="deadline" type="date"><input name="hours" type="number" min="0.5" step="0.5" placeholder="hours"><select name="prio"><option value="1">P1</option><option value="2" selected>P2</option><option value="3">P3</option></select><button class="btn mini primary">Add</button></form>` : `<button class="btn mini ghost" data-td="addm">+ Add a mission</button>`}</div>
      <div class="net-card"><h3>Calls & trips${tip("Calls come from MyNetworking only. Trips come from your tickets in Gmail.")}</h3>${cl.map(c => `<div class="mis-row"><span class="mis-d">${esc(fmtDay(c.at.slice(0, 10)))} ${esc(c.at.slice(11, 16))}</span><span class="mis-t">${esc(c.name)}${c.firm ? ` · ${esc(c.firm)}` : ""}</span></div>`).join("") || '<div class="muted small">No call booked.</div>'}
        ${(st.mis.trips || []).map(t => `<div class="mis-row"><span class="mis-d">✈︎ Trip</span><span class="mis-t">${esc(t.title)}${tip(t.out + " · back " + t.back)}</span></div>`).join("")}</div>
      ${pending.length ? `<div class="net-card"><h3>Sent to Claude <span class="count">${pending.length}</span>${tip("Claude applies it within a minute (your Mac must be on).")}</h3>${pending.map(n => `<div class="mis-row"><span class="mis-t">${esc(n.text)}</span></div>`).join("")}</div>` : ""}
      ${answered.length ? `<div class="net-card"><h3>✨ Claude did</h3>${answered.map(n => `<div class="mis-row"><span class="mis-t"><b>${esc(n.answer)}</b>${tip("You wrote: " + n.text)}</span></div>`).join("")}</div>` : ""}
      <details class="net-card"><summary><b>Your rules</b>${tip("The planner follows these. Edit anything and save.")}</summary><textarea id="td-rules" rows="24">${esc(st.rules.rules || "")}</textarea><button class="btn mini primary" data-td="rules">Save rules</button></details>
    </div>`;
  }

  /* ---------- MyCalendar: one week, Monday → Sunday ---------- */
  function pCal() {
    const w0 = st.week || monday(today()), days = [...Array(7)].map((_, i) => addD(w0, i));
    const H0 = 6, H1 = 24, px = 56;
    const dl = (st.mis.missions || []).filter(x => x.deadline && !(st.state.mission_cancelled || {})[x.id]);
    const cols = days.map(d => {
      const r = { ...day(d) }; r.blocks = r.blocks.filter(b => !HIDDEN.has(b.kind));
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
        const tk = d <= today() && b.kind !== "busy" ? `<span class="cal-tk">${no ? `<span class="tk-st no">✗</span>` : yes ? `<span class="tk-st yes">✓</span>` : `<button class="tkb" data-td="notdone" data-d="${d}" data-id="${esc(bid)}" title="Not done">✕</button><button class="tkb" data-td="tick" data-d="${d}" data-id="${esc(bid)}" title="Done">✓</button>`}</span>` : "";
        return `<div class="cal-b ${yes ? "done" : ""} ${no ? "notdone" : ""} ${b.passed && !no ? "passed" : ""} ${b.clash ? "clash" : ""} ${h < 30 ? "short" : ""}" style="top:${top}px;height:${h}px;left:calc(${left}% + 2px);width:calc(${w}% - 4px);right:auto;background:${col(b.kind)}" data-td="pop" data-d="${d}" data-id="${esc(bid)}">
          ${tk}<b>${esc(b.start)}</b> ${esc(b.title)}</div>`; }).join("");
      const dd = dl.filter(x => x.deadline === d).map(x => `<div class="cal-dl" title="${esc(x.title)}">⚑ ${esc(x.title)}</div>`).join("");
      return `<div class="cal-col"><div class="cal-h ${d === today() ? "today" : ""}">${esc(fmtDay(d))}</div><div class="cal-all">${dd}</div><div class="cal-body" style="height:${(H1 - H0) * px}px">${blocks}</div></div>`;
    }).join("");
    const hours = [...Array(H1 - H0)].map((_, i) => `<div class="cal-hr" style="top:${i * px}px">${String(H0 + i).padStart(2, "0")}:00</div>`).join("");
    const legend = [...new Map(Object.values(KIND).reverse().map(k => [k[0], k[1]])).entries()].reverse().map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join("");
    const addForm = st.open === "add" ? `<form class="busy-form add-form" data-form="add"><input name="title" placeholder="What" required>
      <input name="date" type="date" required value="${esc(days.includes(today()) ? today() : w0)}"><input name="start" type="time" required><input name="end" type="time" required>
      <select name="kind">${ADD_KINDS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select><button class="btn mini primary">Add</button></form>` : "";
    return `<div class="cal-top"><div class="cal-nav"><button class="btn mini ghost" data-td="wk" data-n="-7">←</button><button class="btn mini ghost" data-td="wk" data-n="0">This week</button><button class="btn mini ghost" data-td="wk" data-n="7">→</button>
      <b>${esc(fmtDay(w0))} – ${esc(fmtDay(addD(w0, 6)))}</b></div><button class="btn mini primary" data-td="add">+ Add</button></div>${addForm}
      <div class="cal-legend">${legend}</div><div class="cal-wrap"><div class="cal-hours" style="height:${(H1 - H0) * px}px">${hours}</div><div class="cal-grid">${cols}</div></div>`;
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
        <button class="btn mini ghost" data-td="claude" data-target="${esc("block:" + d + ":" + id + ":" + b.title)}">✨ Tell Claude</button>
        <button class="btn mini ghost danger" data-td="bcancel" data-d="${d}" data-id="${esc(id)}">✕ Cancel</button></div>
      ${st.pop.move ? `<form class="busy-form" data-form="move"><input type="date" name="date" value="${d}" required><input type="time" name="start" value="${esc(b.start)}"><input type="time" name="end" value="${esc(b.end)}"><button class="btn mini primary">Move</button>${tip("Keep the times to let the planner place it that day; change them to fix the time.")}</form>` : ""}
      <button class="btn mini ghost pop-x" data-td="popclose">Close</button></div></div>`;
  }
  /* ---------- Tell Claude box ---------- */
  function askHtml() {
    if (!st.ask) return "";
    return `<div class="pop-wrap" data-td="askclose"><div class="pop" data-stop="1"><h3>✨ Tell Claude</h3>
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
    if (a === "tick") { st.pop = null; return setState(x => { x.done = x.done || {}; (x.done[d] = x.done[d] || {})[id] = new Date().toISOString(); if (x.postponed) delete x.postponed[id]; if (x.undone && x.undone[d]) delete x.undone[d][id]; }, "To Do: done " + id); }
    if (a === "undo") return setState(x => { if (x.done && x.done[d]) delete x.done[d][id]; }, "To Do: undo " + id);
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
    if (a === "busy" || a === "addm" || a === "add") { st.open = st.open === a ? null : a; return render(); }
    if (a === "wk") { const n = +b.dataset.n; st.week = n ? addD(st.week || monday(today()), n) : monday(today()); return render(); }
    if (a === "replan") { render(); exportSoon(); return toast("Day rebuilt from now", true); }
    if (a === "claude") { st.pop = null; st.ask = b.dataset.target; return render(); }
    if (a === "askclose") { st.ask = null; return render(); }
    if (a === "rules") { const v = $("td-rules").value; st.rules.rules = v; await save(RULES, x => ({ ...x, rules: v, updated_at: new Date().toISOString() }), "To Do: rules edited"); return toast("Rules saved", true); }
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
      const id = f.dataset.id, ch = { deadline: v.deadline || "", hours: v.hours ? +v.hours : "", prio: +v.prio || 2 };
      st.mis.missions = (st.mis.missions || []).map(x => x.id === id ? { ...x, ...ch } : x); st.open = null; render(); exportSoon();
      return save(MIS, x => ({ ...x, missions: (x.missions || []).map(m => m.id === id ? { ...m, ...ch } : m) }), "To Do: mission edited");
    }
    if (f.dataset.form === "addm") {
      const m = { id: "m-" + Date.now(), title: v.title, deadline: v.deadline || "", hours: v.hours ? +v.hours : "", prio: +v.prio || 2 };
      st.open = null; st.mis.missions = [...(st.mis.missions || []), m]; render(); exportSoon();
      return save(MIS, x => ({ ...x, missions: [...(x.missions || []), m] }), "To Do: mission added");
    }
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && (st.pop || st.ask)) { st.pop = null; st.ask = null; render(); } });
  setInterval(() => { if (document.hidden || st.pop || st.ask || st.open) return; if (($("todo") && !$("todo").hidden) || ($("calendar") && !$("calendar").hidden)) render(); }, 60000);

  /* something changed in another tab (a call booked in MyNetworking…): rebuild the calendar and send it to Apple Calendar */
  async function touch() {
    if (!st.plan.days) { const r = await Promise.all([PLAN, MIS, ST, TT].map(p => GH.readJson(p).catch(() => null))); [st.plan, st.mis, st.state, st.tt] = r.map(x => x || {}); }
    exportCal();
    if (($("todo") && !$("todo").hidden) || ($("calendar") && !$("calendar").hidden)) render();
  }
  async function show(page) { st.page = page; if (!st.plan.days) { await load(); exportSoon(); } render(); }
  async function refresh() { await load(); render(); exportSoon(); }
  const signature = () => JSON.stringify([st.plan && st.plan.generated_at, (st.mis.missions || []).length, JSON.stringify(st.state).length]);
  return { show, refresh, signature, touch };
})();
