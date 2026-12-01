/* To Do + Calendar. The 6:00 run writes the week plan (state/day_plan.json) from your rules, missions, classes,
   calls (MyNetworking), tests and deadlines (MyOffers, mail) and trips (Gmail). In the app the day is rebuilt instantly
   when you tick a task, add "I'm busy from… to…" or press Replan (Planner.reflow, no AI, no cost).
   Tell Claude notes are handled by the next Claude run. */
const Todo = (() => {
  const $ = id => document.getElementById(id);
  const PLAN = "state/day_plan.json", MIS = "state/todo.json", ST = "state/todo_state.json", RULES = "state/planner_rules.json",
        NOTES = "state/todo_notes.json", TT = "state/timetable.json";
  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const today = () => iso(new Date());
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const fmtDay = s => new Date(s + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const KIND = {   // colour = your Apple calendars
    class: ["SKEMA lessons", "#F08A24"], exam: ["SKEMA lessons", "#D9480F"], study: ["work for school", "#B23CC8"], interview: ["work for school", "#B23CC8"],
    networking: ["work for school", "#8E44AD"], build: ["Build MyApp", "#2D5DA8"], news: ["time for me/commute", "#E0B000"],
    commute: ["time for me/commute", "#E0B000"], chores: ["time for me/commute", "#C9A400"], lunch: ["time for me/commute", "#C9A400"],
    dinner: ["time for me/commute", "#C9A400"], break: ["time for me/commute", "#C9A400"], rest: ["time for me/commute", "#C9A400"],
    sport: ["SPORT", "#3A7D2C"], call: ["RDV", "#D93A2B"], event: ["RDV", "#D93A2B"], travel: ["RDV", "#D93A2B"], busy: ["RDV", "#888"],
    admin: ["work for school", "#8E44AD"], deadline: ["Deadlines", "#111"], other: ["Personnel", "#4A90D9"] };
  const col = k => (KIND[k] || KIND.other)[1];
  const st = { plan: null, mis: null, state: null, rules: null, notes: null, tt: null, open: null, page: "todo" };

  async function load() {
    const r = await Promise.all([PLAN, MIS, ST, RULES, NOTES, TT].map(p => GH.readJson(p).catch(() => null)));
    [st.plan, st.mis, st.state, st.rules, st.notes, st.tt] = r.map(x => x || {});
    try { await Networking.load(); } catch (e) { /* calls just won't show */ }
  }
  const save = (path, mutate, msg) => GH.updateJson(path, mutate, msg).catch(e => toast("Not saved: " + e.message));
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }

  /* Calls booked in MyNetworking (the only source for calls) */
  function calls() { try { return Networking.calls() || []; } catch (e) { return []; } }

  /* One day's blocks: the plan from the run + classes + calls, then rebuilt from now. */
  function dayBlocks(d) {
    const plan = (((st.plan.days || {})[d]) || {}).blocks || [];
    const have = new Set(plan.map(b => b.id));
    const extra = [];
    (st.tt.classes || []).filter(c => c.date === d).forEach((c, i) => { const id = `cls-${d}-${c.start}`; if (!have.has(id) && !plan.some(b => b.start === c.start && Planner.isFixed(b))) extra.push({ id, start: c.start, end: c.end, kind: /exam/i.test(c.title) ? "exam" : "class", title: c.title, detail: c.room }); });
    calls().filter(c => c.at.slice(0, 10) === d).forEach(c => { const id = "call-" + c.pid; if (!have.has(id)) { const s = Planner.m(c.at.slice(11, 16)); extra.push({ id, start: Planner.hm(s), end: Planner.hm(s + 30), kind: "call", title: `Call ${c.name}${c.firm ? " (" + c.firm + ")" : ""}`, detail: "Prep 10 min before in MyNetworking → Calls" }); } });
    const done = { ...(((st.state.done || {})[d]) || {}) }, busy = ((st.state.busy || {})[d]) || [], undone = ((st.state.undone || {})[d]) || {};
    // a task whose time has passed without a tick counts as done (greyed, "Not done?" brings it back into the day)
    const passed = new Set();
    if (d === today()) plan.forEach(b => { if (!done[b.id] && !undone[b.id] && !Planner.isFixed(b) && Planner.m(b.end) <= nowMin()) { done[b.id] = "passed"; passed.add(b.id); } });
    const r = Planner.reflow(plan.concat(extra), done, busy, d === today() ? nowMin() : null);
    r.blocks.forEach(b => { if (passed.has(b.id)) b.passed = true; });
    // two fixed things at the same time (a call during an event or a class): flag it, you decide
    const fx = r.blocks.filter(b => Planner.isFixed(b) && !b.done);
    fx.forEach(a => fx.forEach(b => { if (a !== b && Planner.m(a.start) < Planner.m(b.end) && Planner.m(b.start) < Planner.m(a.end))
      a.clash = (a.clash ? a.clash + ", " : "") + b.title; }));
    return r;
  }

  /* ---------- To Do page ---------- */
  function pTodo() {
    const d = today(), r = dayBlocks(d), nn = Planner.nowNext(r.blocks, nowMin());
    const gen = st.plan.generated_at ? `Plan built ${new Date(st.plan.generated_at).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : "No plan yet: the first one is built by the 6:00 run";
    const big = b => b ? `<div class="now-t" style="border-color:${col(b.kind)}"><div class="now-h">${esc(b.start)}–${esc(b.end)}</div><div class="now-title">${esc(b.title)}</div>${b.detail ? `<div class="muted small">${esc(b.detail)}</div>` : ""}</div>` : `<div class="muted">Nothing planned.</div>`;
    const row = b => `<div class="tl-row ${b.done ? "done" : ""} ${nn.now && b.id === nn.now.id ? "cur" : ""}"><span class="tl-dot" style="background:${col(b.kind)}"></span>
      <span class="tl-time">${esc(b.start)}–${esc(b.end)}</span><span class="tl-title">${esc(b.title)}${b.moved && !b.done ? ' <span class="tag">moved</span>' : ""}${b.split ? ' <span class="tag">part</span>' : ""}${b.clash ? ` <span class="tag clash">⚠ same time as ${esc(b.clash)}${b.kind === "call" && /class|exam|event/.test(b.clash) ? "" : ""}</span>` : ""}${b.detail ? `<span class="muted small"> · ${esc(b.detail)}</span>` : ""}</span>
      <span class="tl-act">${b.kind === "busy" ? `<button class="btn mini ghost" data-td="unbusy" data-id="${esc(b.id)}">✕</button>` : b.passed ? `<button class="btn mini ghost" data-td="notdone" data-id="${esc(b.id)}" title="You didn't do it: put it back in today's plan">Not done?</button>` : b.done ? `<button class="btn mini ghost" data-td="undo" data-id="${esc(b.id.split("#")[0])}">Undo</button>` : `<button class="btn mini" data-td="tick" data-id="${esc(b.id.split("#")[0])}">✓</button>`}<button class="btn mini ghost" data-td="note" data-target="${esc("block:" + d + ":" + b.id.split("#")[0] + ":" + b.title)}" title="Tell Claude about this">💬</button></span></div>`;
    const busyForm = st.open === "busy" ? `<form class="busy-form" data-form="busy"><input name="label" placeholder="What (e.g. last-minute meeting)" required>
      <input name="start" type="time" required value="${Planner.hm(Math.ceil(nowMin() / 15) * 15 % 1440)}"><input name="end" type="time" required><button class="btn mini primary">Add & rebuild</button></form>` : "";
    const mis = (st.mis.missions || []).filter(x => !(st.state.mission_done || {})[x.id]).sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999") || (a.prio || 9) - (b.prio || 9));
    const misRow = x => `<div class="mis-row p${x.prio || 3}"><span class="mis-d">${x.deadline ? esc(fmtDay(x.deadline)) : "No date"}</span><span class="mis-t"><b>${esc(x.title)}</b>${x.steps ? `<div class="muted small">${esc(x.steps)}</div>` : ""}</span>
      <span class="tl-act"><button class="btn mini" data-td="mdone" data-id="${esc(x.id)}">Done ✓</button><button class="btn mini ghost" data-td="note" data-target="${esc("mission:" + x.id + ":" + x.title)}">💬</button></span></div>`;
    const cl = calls().filter(c => c.at.slice(0, 10) >= d).sort((a, b) => a.at.localeCompare(b.at));
    const trips = (st.mis.trips || []);
    const pending = (st.notes.notes || []).filter(n => n.status !== "done");
    const clashes = [...Array(7)].map((_, i) => iso(new Date(Date.now() + i * 864e5))).flatMap(dd => dayBlocks(dd).blocks.filter(b => b.clash && b.kind === "call").map(b => `<div>⚠ <b>${esc(fmtDay(dd))} ${esc(b.start)}</b>: ${esc(b.title)} is at the same time as ${esc(b.clash)}. Step out, or move the call in MyNetworking.</div>`));
    return `<div class="td-grid">
      <div class="net-card td-now"><h3>Now <span class="muted small">${esc(gen)}</span></h3><div class="now-pair"><div><div class="kicker">NOW</div>${big(nn.now)}</div><div><div class="kicker">NEXT</div>${big(nn.next)}</div></div>
        ${clashes.length ? `<div class="clash-box">${clashes.join("")}</div>` : ""}<div class="td-btns"><button class="btn mini primary" data-td="replan">↻ Replan</button><button class="btn mini" data-td="busy">I'm busy from… to…</button><button class="btn mini ghost" data-td="note" data-target="day:${d}">💬 Tell Claude</button></div>${busyForm}</div>
      <div class="net-card"><h3>Today · ${esc(fmtDay(d))}</h3>${r.blocks.map(row).join("") || '<div class="empty">No plan for today yet.</div>'}
        ${r.overflow.length ? `<div class="overflow">Doesn't fit today (moved to tomorrow by the next run): ${r.overflow.map(o => `<b>${esc(o.title)}</b> (${o.left} min)`).join(", ")}</div>` : ""}</div>
      <div class="net-card"><h3>Missions by deadline <span class="count">${mis.length}</span></h3>${mis.map(misRow).join("") || '<div class="empty">No missions.</div>'}
        ${st.open === "addm" ? `<form class="busy-form" data-form="addm"><input name="title" placeholder="Mission" required><input name="deadline" type="date"><input name="steps" placeholder="Steps (optional)"><select name="prio"><option value="1">P1</option><option value="2" selected>P2</option><option value="3">P3</option></select><button class="btn mini primary">Add</button></form>` : `<button class="btn mini ghost" data-td="addm">+ Add a mission</button>`}</div>
      <div class="net-card"><h3>Planned calls & trips</h3>${cl.map(c => `<div class="mis-row"><span class="mis-d">${esc(fmtDay(c.at.slice(0, 10)))} ${esc(c.at.slice(11, 16))}</span><span class="mis-t"><b>${esc(c.name)}</b>${c.firm ? ` · ${esc(c.firm)}` : ""}</span></div>`).join("") || '<div class="muted small">No call booked in MyNetworking.</div>'}
        ${trips.map(t => `<div class="mis-row"><span class="mis-d">✈︎</span><span class="mis-t"><b>${esc(t.title)}</b><div class="muted small">${esc(t.out)} · back ${esc(t.back)}</div></span></div>`).join("")}</div>
      ${pending.length ? `<div class="net-card"><h3>Sent to Claude <span class="count">${pending.length}</span></h3>${pending.map(n => `<div class="mis-row"><span class="mis-t">${esc(n.text)}<div class="muted small">${esc(n.target || "")} · handled at the next run</div></span></div>`).join("")}</div>` : ""}
      <details class="net-card"><summary><b>Your rules</b> <span class="muted small">(the planner follows these; edit anything)</span></summary><textarea id="td-rules" rows="22">${esc(st.rules.rules || "")}</textarea><button class="btn mini primary" data-td="rules">Save rules</button></details>
    </div>`;
  }

  /* ---------- Calendar page: 7 days ---------- */
  function pCal() {
    const t0 = new Date(), days = [...Array(7)].map((_, i) => iso(new Date(t0.getTime() + i * 864e5)));
    const H0 = 6, H1 = 24, px = 44;
    const dl = (st.mis.missions || []).filter(x => x.deadline);
    const cols = days.map(d => {
      const r = dayBlocks(d);
      const blocks = r.blocks.map(b => { const s = Planner.m(b.start), e = Planner.m(b.end); if (e <= H0 * 60) return "";
        const top = Math.max(0, (s - H0 * 60) / 60 * px), h = Math.max(14, (e - Math.max(s, H0 * 60)) / 60 * px - 2);
        return `<div class="cal-b ${b.done ? "done" : ""} ${b.clash ? "clash" : ""}" style="top:${top}px;height:${h}px;background:${col(b.kind)}" data-td="note" data-target="${esc("block:" + d + ":" + b.id + ":" + b.title)}" title="${esc(b.start + "–" + b.end + " " + b.title + (b.detail ? " · " + b.detail : ""))}\n💬 click to tell Claude"><b>${esc(b.start)}</b> ${esc(b.title)}</div>`; }).join("");
      const dd = dl.filter(x => x.deadline === d).map(x => `<div class="cal-dl">⚑ ${esc(x.title)}</div>`).join("");
      return `<div class="cal-col"><div class="cal-h ${d === today() ? "today" : ""}">${esc(fmtDay(d))}</div><div class="cal-all">${dd}</div><div class="cal-body" style="height:${(H1 - H0) * px}px">${blocks}</div></div>`;
    }).join("");
    const hours = [...Array(H1 - H0)].map((_, i) => `<div class="cal-hr" style="top:${i * px}px">${String(H0 + i).padStart(2, "0")}:00</div>`).join("");
    const legend = [...new Set(Object.values(KIND).map(k => k[0] + "|" + k[1]))].filter((v, i, a) => a.findIndex(x => x.split("|")[0] === v.split("|")[0]) === i)
      .map(v => `<span><i style="background:${v.split("|")[1]}"></i>${esc(v.split("|")[0])}</span>`).join("");
    return `<div class="cal-legend">${legend}</div><div class="cal-wrap"><div class="cal-hours" style="height:${(H1 - H0) * px}px">${hours}</div><div class="cal-grid">${cols}</div></div>
      <p class="muted small">Same colours as your Apple calendars. Click a block to tell Claude about it. Your Apple Calendar gets these events once the Mac update is installed.</p>`;
  }

  function render() {
    const body = $(st.page === "calendar" ? "cal-body" : "todo-body");
    try { body.innerHTML = st.page === "calendar" ? pCal() : pTodo(); }
    catch (e) { console.error(e); body.innerHTML = `<div class="empty error">This page hit a bug: ${esc(e.message)}. Send me a screenshot.</div>`; }
  }

  async function note(target) {
    const text = prompt("Tell Claude (e.g. \"move this to Friday\", \"this deadline is 12/12\", \"I'm sick today, push everything\"):");
    if (!text || !text.trim()) return;
    const n = { id: "tn-" + Date.now(), at: new Date().toISOString(), target, text: text.trim(), status: "pending" };
    st.notes.notes = [...(st.notes.notes || []), n]; render();
    await save(NOTES, d => ({ ...d, notes: [...(d.notes || []), n] }), "To Do: note to Claude");
    toast("Sent to Claude: handled at the next run", true);
  }

  document.addEventListener("click", async e => {
    const b = e.target.closest && e.target.closest("[data-td]"); if (!b || !b.closest("#todo, #calendar")) return;
    e.preventDefault();
    const a = b.dataset.td, d = today(), id = b.dataset.id;
    const setState = (fn, msg) => { fn(st.state); render(); return save(ST, x => { fn(x); return x; }, msg); };
    if (a === "tick") return setState(x => { x.done = x.done || {}; (x.done[d] = x.done[d] || {})[id] = new Date().toISOString(); }, "To Do: done " + id);
    if (a === "undo") return setState(x => { if (x.done && x.done[d]) delete x.done[d][id]; }, "To Do: undo " + id);
    if (a === "notdone") return setState(x => { x.undone = x.undone || {}; (x.undone[d] = x.undone[d] || {})[id] = new Date().toISOString(); }, "To Do: not done " + id);
    if (a === "unbusy") return setState(x => { x.busy = x.busy || {}; x.busy[d] = (x.busy[d] || []).filter(y => y.id !== id); }, "To Do: busy removed");
    if (a === "mdone") return setState(x => { (x.mission_done = x.mission_done || {})[id] = new Date().toISOString(); }, "To Do: mission done");
    if (a === "busy" || a === "addm") { st.open = st.open === a ? null : a; return render(); }
    if (a === "replan") { render(); return toast("Day rebuilt from now", true); }
    if (a === "note") return note(b.dataset.target);
    if (a === "rules") { const v = $("td-rules").value; st.rules.rules = v; await save(RULES, x => ({ ...x, rules: v, updated_at: new Date().toISOString() }), "To Do: rules edited"); return toast("Rules saved: the next plan follows them", true); }
  });
  document.addEventListener("submit", e => {
    const f = e.target.closest("[data-form]"); if (!f || !f.closest("#todo")) return;
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f)), d = today();
    if (f.dataset.form === "busy") {
      if (v.end <= v.start) return toast("The end must be after the start");
      const blk = { id: "busy-" + Date.now(), start: v.start, end: v.end, title: v.label };
      st.open = null; st.state.busy = st.state.busy || {}; st.state.busy[d] = [...(st.state.busy[d] || []), blk]; render();
      return save(ST, x => { x.busy = x.busy || {}; x.busy[d] = [...(x.busy[d] || []), blk]; return x; }, "To Do: busy " + v.start);
    }
    if (f.dataset.form === "addm") {
      const m = { id: "m-" + Date.now(), title: v.title, deadline: v.deadline || "", steps: v.steps || "", prio: +v.prio || 2 };
      st.open = null; st.mis.missions = [...(st.mis.missions || []), m]; render();
      return save(MIS, x => ({ ...x, missions: [...(x.missions || []), m] }), "To Do: mission added");
    }
  });
  // keep "Now" current
  setInterval(() => { if (!document.hidden && ($("todo") && !$("todo").hidden || $("calendar") && !$("calendar").hidden) && st.plan) render(); }, 60000);

  async function show(page) { st.page = page; if (!st.plan) await load(); render(); }
  async function refresh() { await load(); render(); }
  const signature = () => JSON.stringify([st.plan && st.plan.generated_at, (st.mis.missions || []).length, JSON.stringify(st.state).length]);
  return { show, refresh, signature };
})();
