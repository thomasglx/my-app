#!/usr/bin/env node
/* Everything the 6:00 planning run needs, from all MyApp tabs, in one JSON:
   rules, missions, To Do state (done / busy / not done), notes to Claude, classes, booked calls (MyNetworking),
   networking load today, cover letters / applications with a deadline (MyOffers), trips.
   Usage: node tools/planner_inputs.js <path to the MyOffers repo> [YYYY-MM-DD]. No personal data in this file. */
const fs = require("fs"), path = require("path");
const repo = process.argv[2] || "../MyOffers";
const today = process.argv[3] || new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
eval(fs.readFileSync(path.join(__dirname, "../js/net-engine.js"), "utf8") + ";global.NetEngine = NetEngine;");
const rd = (f, d = {}) => { try { return JSON.parse(fs.readFileSync(path.join(repo, f), "utf8")); } catch { return d; } };
const base = rd("export/networking.json"), ov = rd("state/networking_overrides.json"), offers = rd("export/offers.json");
const m = NetEngine.build(base, ov, offers, today, rd("state/networking_inbox_mac.json", null), rd("state/networking_threads.json"), null, rd("state/networking_advice.json", null));
const calls = m.P.filter(p => p.st.stage === "call" && p.st.s.callBooked && /T\d\d:\d\d/.test(p.st.s.callBooked.call_at || ""))
  .map(p => ({ id: "call-" + p.id, name: p.name, firm: p.firm || "", at: p.st.s.callBooked.call_at, format: p.st.s.callBooked.format || "" }))
  .concat(NetEngine.proposals(m, today, (rd("state/networking_overrides.json").proposals_done) || {}).map(x => ({ id: "call-" + x.p.id, pid: x.p.id, name: x.p.name, firm: x.p.firm || "", at: x.at, tentative: true })));
const t = m.today;
const netLoad = { replies: t.replies.length, first_messages: t.first.length, followups: t.followups.length, firms_to_request: t.firms.length, thanks: m.P.filter(p => p.st.stage === "thanks").length };
const applied = rd("state/applied.json"), cl = rd("state/cl_requests.json");
// What wasn't ticked: past blocks (and today's already over) never ticked ✓ → not done. Schoolwork hours count per mission ("for").
const plan = rd("state/day_plan.json"), tst = rd("state/todo_state.json"), nowP = new Date().toLocaleTimeString("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
const ROUTINE = new Set(["news", "build", "networking", "interview", "lunch", "dinner", "commute", "housework", "sport", "class", "exam", "call", "travel", "event", "busy"]);
const mins = b => (+b.end.slice(0, 2) * 60 + +b.end.slice(3)) - (+b.start.slice(0, 2) * 60 + +b.start.slice(3));
const progress = {}, unticked = [];
Object.entries((plan.days || {})).forEach(([d, v]) => (v.blocks || []).forEach(b => {
  const over = d < today || (d === today && b.end <= nowP), done = !!(((tst.done || {})[d] || {})[b.id]), cancelled = !!(tst.cancelled || {})[b.id];
  if (b.kind === "study") { const k = b.for || "unassigned", pr = progress[k] = progress[k] || { done_h: 0, not_done_h: 0, planned_ahead_h: 0 };
    if (cancelled) return; if (done) pr.done_h += mins(b) / 60; else if (over) pr.not_done_h += mins(b) / 60; else pr.planned_ahead_h += mins(b) / 60; }
  if (over && !done && !cancelled && !ROUTINE.has(b.kind)) unticked.push({ date: d, id: b.id, kind: b.kind, title: b.title, for: b.for || "", hours: mins(b) / 60 });
}));
// to-do items of earlier days never ticked: the app keeps showing them until done or removed (don't repeat them)
const todo_carried = Object.entries(plan.days || {}).filter(([d]) => d < today).flatMap(([d, v]) => (v.todo || []).map(t => ({ ...t, date: d })))
  .concat((tst.todo_added || []).filter(t => t.date < today))
  .filter(t => !(((tst.done || {})[t.date] || {})[t.id]) && !(tst.cancelled || {})[t.id]);
const out = {
  todo_carried,
  schoolwork_progress: progress,     // per mission id: hours done (ticked), not done (to plan again), already planned ahead
  not_done: unticked,                // one-off blocks never ticked: plan them again

  today, rules: rd("state/planner_rules.json").rules || "", missions: rd("state/todo.json"), todo_state: rd("state/todo_state.json"),
  notes: (rd("state/todo_notes.json").notes || []).filter(n => n.status !== "done"),
  classes: (rd("state/timetable.json").classes || []).filter(c => c.date >= today),
  calls, networking_today: netLoad,
  cover_letters_requested: Object.values(cl.requests || cl || {}).filter(x => x && typeof x === "object" && !x.done).length,
  applications_recent: Object.keys(applied || {}).length,
  previous_plan: rd("state/day_plan.json"),
};
process.stdout.write(JSON.stringify(out, null, 1));
