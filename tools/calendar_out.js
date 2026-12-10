#!/usr/bin/env node
/* Writes <MyOffers>/state/calendar_out.json: the next 14 days exactly as MyToDo / MyCalendar show them (same Planner code),
   for the Mac to copy into Apple Calendar. The app rewrites it after every change; the morning run calls this after the plan.
   Usage: node tools/calendar_out.js <path to MyOffers> [YYYY-MM-DD]. No personal data in this file. */
const fs = require("fs"), path = require("path");
const repo = process.argv[2] || "../MyOffers";
const today = process.argv[3] || new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
const Planner = require("../js/planner.js");
eval(fs.readFileSync(path.join(__dirname, "../js/net-engine.js"), "utf8") + ";global.NetEngine = NetEngine;");
const rd = (f, d = {}) => { try { return JSON.parse(fs.readFileSync(path.join(repo, f), "utf8")); } catch { return d; } };
const m = NetEngine.build(rd("export/networking.json"), rd("state/networking_overrides.json"), rd("export/offers.json"), today, rd("state/networking_inbox_mac.json", null), rd("state/networking_threads.json"), null, rd("state/networking_advice.json", null));
const calls = m.P.filter(p => p.st.stage === "call" && p.st.s.callBooked && /T\d\d:\d\d/.test(p.st.s.callBooked.call_at || ""))
  .map(p => ({ pid: p.id, name: p.name, firm: p.firm || "", at: p.st.s.callBooked.call_at }))
  .concat(NetEngine.proposals(m, today, (rd("state/networking_overrides.json").proposals_done) || {}).map(x => ({ pid: x.p.id, name: x.p.name, firm: x.p.firm || "", at: x.at, tentative: true })))
  .concat(NetEngine.pastCalls(m, today, 120).filter(c => !c.allday));
const callsAllDay = NetEngine.pastCalls(m, today, 120).filter(c => c.allday);
const plan = rd("state/day_plan.json"), tt = rd("state/timetable.json"), st = rd("state/todo_state.json"), mis = rd("state/todo.json");
const add = (s, n) => { const d = new Date(s + "T12:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const ev = [];
for (let i = -120; i < 14; i++) { const d = add(today, i);   // the past stays: what you had last week is still in the calendar
  Planner.buildDay(plan, tt, calls, st, d, today, 0).blocks.forEach(b => { if (!Planner.inCalendar(b)) return;
    ev.push({ id: b.id, date: d, start: b.start, end: b.end, title: b.title, kind: b.kind, detail: b.detail || "" }); }); }
(mis.missions || []).filter(x => x.deadline && x.deadline >= add(today, -120) && !(st.mission_cancelled || {})[x.id])
  .forEach(x => ev.push({ id: "dl-" + x.id, date: x.deadline, allday: true, title: "⚑ " + x.title, kind: "deadline" }));
callsAllDay.forEach(c => ev.push({ id: "call-" + c.pid + "-" + c.at, date: c.at, allday: true, title: `Call ${c.name}${c.firm ? " (" + c.firm + ")" : ""}`, kind: "call" }));
fs.writeFileSync(path.join(repo, "state/calendar_out.json"), JSON.stringify({ generated_at: new Date().toISOString(), by: "morning run", events: ev }, null, 1));
console.log("calendar_out:", ev.length, "events");
