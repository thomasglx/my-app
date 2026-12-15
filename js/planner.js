/* Planner engine (pure, no I/O): rebuilds today's plan instantly when a task is ticked, a block is added ("I'm busy from…
   to…") or Replan is pressed. Fixed blocks (classes, exams, calls, trips, commutes, meals) never move; the flexible ones
   (study, networking, interview prep, build MyApp, sport, chores…) are laid out again in their order, from now on,
   in the free gaps. Long work blocks can be split around a fixed one; what doesn't fit before bedtime is listed apart. */
const Planner = (() => {
  const FIXED = new Set(["class", "exam", "call", "travel", "commute", "lunch", "dinner", "event", "busy", "sleep"]);
  const SPLIT = new Set(["study", "networking", "interview", "build", "news", "admin", "work"]);
  const m = t => { const [h, mi] = String(t).split(":").map(Number); return h * 60 + (mi || 0); };
  const hm = x => `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  const isFixed = b => b.fixed === true || (b.fixed !== false && FIXED.has(b.kind));

  /* blocks: [{id, start, end, kind, title, fixed?}] for one day; done: {id: ts}; busy: [{id, start, end, title}];
     nowMin: minutes since midnight (null = plan the whole day from its first block); endMin: bedtime. */
  function reflow(blocks, done = {}, busy = [], nowMin = null, endMin = 23 * 60) {
    const all = blocks.map(b => ({ ...b, s: m(b.start), e: m(b.end) })).sort((a, b) => a.s - b.s || a.e - b.e);
    const fixed = all.filter(isFixed).concat(busy.map(b => ({ ...b, kind: "busy", fixed: true, s: m(b.start), e: m(b.end) })));
    fixed.sort((a, b) => a.s - b.s);
    const flex = all.filter(b => !isFixed(b));
    const start = nowMin == null ? (all.length ? Math.min(...all.map(b => b.s)) : 7 * 60) : Math.ceil(nowMin / 5) * 5;
    const out = [], overflow = [];
    // done flexible blocks and flexible blocks already finished before now keep their place (history)
    flex.forEach(b => { if (done[b.id]) out.push({ ...b, done: true, e: nowMin == null ? b.e : Math.min(b.e, Math.max(b.s + 5, start)) }); });
    // a missed break is simply dropped; everything else still has to be done
    const todo = flex.filter(b => !done[b.id] && !(b.kind === "break" && nowMin != null && b.e <= start));
    const busyAt = x => fixed.find(f => f.s <= x && x < f.e);
    const nextFixedAfter = x => fixed.filter(f => f.s >= x).sort((a, b) => a.s - b.s)[0];
    const freeBetween = (a, b) => { let t = 0; for (let x = a; x < b; x += 5) if (!busyAt(x)) t += 5; return t; };
    // chain rule: a block may start earlier than planned only if it was planned right after the previous task
    // (or right after "now"); a block planned for later in the day (the evening networking) keeps its time.
    let cur = start, prevEnd = start;
    const doneFlex = flex.filter(b => done[b.id]);
    if (doneFlex.length && nowMin != null) prevEnd = Math.max(start, ...doneFlex.map(b => b.e));
    for (const b of todo) {
      let need = Math.max(5, b.e - b.s), part = 0;
      // a block already under way only needs the rest of its time
      if (nowMin != null && b.s < start && start < b.e && cur <= start) need = b.e - start;
      const chained = b.s <= cur || freeBetween(prevEnd, b.s) <= 10;
      if (!chained) cur = Math.max(cur, b.s);
      prevEnd = b.e;
      while (need > 0) {
        if (part && need < 15) { need = 0; break; }   // a leftover under 15 min is not worth a separate slot
        let f; while ((f = busyAt(cur))) cur = f.e;
        if (cur >= endMin) break;
        const nf = nextFixedAfter(cur), gapEnd = Math.min(nf ? nf.s : endMin, endMin), gap = gapEnd - cur;
        if (gap >= need) { out.push({ ...b, id: part ? `${b.id}#${part}` : b.id, s: cur, e: cur + need, moved: cur !== b.s }); cur += need; need = 0; break; }
        if (SPLIT.has(b.kind) && gap >= 25) { out.push({ ...b, id: `${b.id}#${part}`, s: cur, e: gapEnd, moved: true, split: true }); need -= gap; part++; cur = gapEnd; continue; }
        cur = nf ? nf.e : endMin;   // too small: jump after the next fixed block
      }
      if (need > 0) overflow.push({ ...b, left: need });
    }
    fixed.forEach(f => out.push({ ...f, done: !!done[f.id] || (nowMin != null && f.e <= start) }));
    out.sort((a, b) => a.s - b.s || a.e - b.e);
    return { blocks: out.map(b => ({ ...b, start: hm(b.s), end: hm(b.e) })), overflow };
  }

  /* The block happening now, and the next one. */
  function nowNext(blocks, nowMin) {
    const live = blocks.filter(b => !b.done);
    const now = live.find(b => m(b.start) <= nowMin && nowMin < m(b.end));
    const next = live.find(b => m(b.start) >= nowMin && b !== now);
    return { now, next };
  }
  /* One day, from everything MyApp knows (used by the app AND by the morning run, so both show the same day):
     plan: day_plan.json; tt: timetable.json; calls: [{pid,name,firm,at}]; st: todo_state.json;
     d: "YYYY-MM-DD"; today: "YYYY-MM-DD"; now: minutes since midnight (only used when d === today). */
  function buildDay(plan, tt, calls, st, d, today, now) {
    st = st || {};
    const cancelled = st.cancelled || {}, done = { ...((st.done || {})[d] || {}) }, notdone = (st.undone || {})[d] || {};
    const moved = st.moved || {};   // {blockId: {date, start, end}}: a block you gave a new date/time
    let blocks = ((((plan || {}).days || {})[d]) || {}).blocks || [];
    blocks = blocks.filter(b => !cancelled[b.id] && !(moved[b.id] && moved[b.id].date !== d) && !["free", "rest"].includes(b.kind));   // free time = blank
    // blocks moved TO this day
    Object.entries(moved).forEach(([id, mv]) => { if (mv.date !== d || cancelled[id]) return;
      const src = Object.values((plan || {}).days || {}).flatMap(x => x.blocks || []).find(b => b.id === id) || (st.added || []).find(b => b.id === id);
      if (src && !blocks.some(b => b.id === id)) blocks = blocks.concat({ ...src, start: mv.start || src.start, end: mv.end || src.end, fixed: !!mv.start });
      else blocks = blocks.map(b => b.id === id ? { ...b, start: mv.start || b.start, end: mv.end || b.end, fixed: !!mv.start || b.fixed } : b);
    });
    // things you added yourself (+ in the calendar)
    (st.added || []).filter(a => a.date === d && !cancelled[a.id] && !(moved[a.id] && moved[a.id].date !== d)).forEach(a => { if (!blocks.some(b => b.id === a.id)) blocks = blocks.concat(a); });
    // YEP is the source of truth for classes and exams (15/12: an old time in the plan made Thomas late): with the YEP
    // timetable, the plan's own class/exam blocks of that day give way to it
    if ((tt || {}).source === "yep" && ((tt || {}).classes || []).some(c => c.date === d))
      blocks = blocks.filter(b => !["class", "exam"].includes(b.kind) || /^cls-/.test(b.id || ""));
    // classes not already in the plan (a class overlapping a fixed block of the plan, e.g. the midterm, is the same thing)
    const fixedPlan = blocks.filter(isFixed);
    ((tt || {}).classes || []).filter(c => c.date === d).forEach(c => {
      const id = `cls-${d}-${c.start}`;
      if (cancelled[id] || fixedPlan.some(b => m(b.start) < m(c.end) && m(c.start) < m(b.end))) return;
      blocks = blocks.concat({ id, start: c.start, end: c.end, kind: /exam/i.test(c.title) ? "exam" : "class", title: c.title, detail: c.room });
    });
    (calls || []).filter(c => c.at.slice(0, 10) === d).forEach(c => { const id = "call-" + c.pid;
      if (cancelled[id] || blocks.some(b => b.id === id)) return; const s = m(c.at.slice(11, 16));
      blocks = blocks.concat({ id, start: hm(s), end: hm(s + 30), kind: "call", title: `Call ${c.name}${c.firm ? " (" + c.firm + ")" : ""}${c.tentative ? " · to confirm" : ""}`, detail: c.tentative ? "You proposed this time; not confirmed yet" : "Prep 10 min before (MyNetworking → Calls)" }); });
    // today: what you marked "Not done" on earlier days comes back as a task to place
    const isToday = d === today, postponed = [];
    if (isToday) Object.entries(st.postponed || {}).forEach(([id, p]) => { if (!cancelled[id] && !done[id] && !blocks.some(b => b.id === id))
      postponed.push({ ...p, id, fixed: false, start: p.start, end: p.end, postponed: true }); });
    // a task whose time passed with no answer stays where it was ("?") so the day doesn't shift; if you never tick it,
    // the morning run counts it as not done and plans it again (schoolwork hours, one-off tasks)
    const passed = new Set();
    if (isToday) blocks.forEach(b => { if (!done[b.id] && !notdone[b.id] && !isFixed(b) && m(b.end) <= now) { done[b.id] = "passed"; passed.add(b.id); } });
    // postponed tasks go after now, in front of the rest
    const pp = postponed.map((p, i) => ({ ...p, start: hm(Math.ceil(now / 5) * 5), end: hm(Math.ceil(now / 5) * 5 + (m(p.end) - m(p.start))) }));
    const r = reflow(pp.concat(blocks), done, (st.busy || {})[d] || [], isToday ? now : null);
    r.blocks.forEach(b => { if (passed.has(b.id)) b.passed = true; if (b.postponed) b.detail = "From " + (b.from || "an earlier day") + (b.detail ? " · " + b.detail : ""); });
    const fx = r.blocks.filter(b => isFixed(b) && !b.done);
    fx.forEach(a => fx.forEach(b => { if (a !== b && m(a.start) < m(b.end) && m(b.start) < m(a.end)) a.clash = (a.clash ? a.clash + ", " : "") + b.title; }));
    return r;
  }
  // MyCalendar and Apple Calendar show only what is fixed: SKEMA classes, exams, calls, travel and what you added yourself
  // (deadlines are all-day). Everything else is in the MyToDo list: you manage your own time.
  const inCalendar = b => ["class", "exam", "call", "travel"].includes(b.kind) || /^add-/.test(b.id || "");
  return { reflow, nowNext, m, hm, isFixed, buildDay, inCalendar };
})();
if (typeof module !== "undefined") module.exports = Planner;
