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
  return { reflow, nowNext, m, hm, isFixed };
})();
if (typeof module !== "undefined") module.exports = Planner;
