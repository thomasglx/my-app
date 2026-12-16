/* MyFlashcards (inside MyCourses): one deck per course, one card per block of your notes (state/flashcards/<id>.json,
   built by tools/flashcards_build.py in the private repo). Anki-style review: Again / Hard / Good / Easy; your progress is
   saved in state/flashcards/<id>_progress.json. */
const Flashcards = (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const NEW_PER_DAY = 15, DAY = 864e5;
  const st = { deck: {}, prog: {}, imgs: {}, sess: null, dirty: 0, course: null, browse: null, fb: {} };
  const preview = () => !!window.__MYAPP_PREVIEW__;
  const today = () => new Date().toLocaleDateString("sv-SE");
  const addDays = (d, n) => { const x = new Date(d + "T12:00"); x.setDate(x.getDate() + Math.round(n)); return x.toLocaleDateString("sv-SE"); };
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3000); }

  async function load(cid) {
    if (st.deck[cid]) return;
    if (preview()) { const p = (window.__MYAPP_PREVIEW_CARDS__ || {})[cid] || {}; st.deck[cid] = p.deck || null; st.prog[cid] = p.prog || { cards: {}, days: {} }; return; }
    const [d, p] = await Promise.all([GH.readJson(`state/flashcards/${cid}.json`).catch(() => null), GH.readJson(`state/flashcards/${cid}_progress.json`).catch(() => null)]);
    st.deck[cid] = d; st.prog[cid] = p || { cards: {}, days: {} };
  }
  const P = (cid, id) => (st.prog[cid].cards[id] = st.prog[cid].cards[id] || { type: "new", step: 0, reps: 0, ease: 2.5, ivl: 0, due: "", lapses: 0 });
  const isNew = (cid, c) => { const p = st.prog[cid].cards[c.id]; return !p || !p.type || p.type === "new"; };
  // learning cards are due at a time (minutes), review cards on a day, like Anki
  const isDue = (cid, c) => { const p = st.prog[cid].cards[c.id]; if (!p || isNew(cid, c)) return false;
    return p.type === "review" ? (p.due || "") <= today() : true; };
  function newLeft(cid) { const d = st.prog[cid].days || {}; return Math.max(0, NEW_PER_DAY - ((d[today()] || {}).new || 0)); }

  // counts for Today and the course page (no rendering)
  async function summary(c) { await load(c.id); return summaryOf(c); }
  function summaryOf(c) {
    const deck = st.deck[c.id]; if (!deck || !deck.cards || !st.prog[c.id]) return null;
    return { total: deck.cards.length, due: deck.cards.filter(x => isDue(c.id, x)).length, nw: Math.min(newLeft(c.id), deck.cards.filter(x => isNew(c.id, x)).length) };
  }
  // ---- overview of a course's deck
  async function view(c) {
    st.course = c.id; await load(c.id);
    const deck = st.deck[c.id];
    if (!deck || !deck.cards.length) return `<div class="cbox"><div class="empty">No flashcards yet for ${esc(c.name)}. They are built from the notes: once a lecture is in the notes, its cards appear here.</div></div>`;
    if (st.sess && st.sess.cid === c.id) return studyView(c);
    if (st.browse && st.browse.cid === c.id) return browseView(c);
    const by = n => deck.cards.filter(x => x.lecture === n), T = today();
    const rows = deck.lectures.map(l => { const cs = by(l.n); if (!cs.length) return "";
      const due = cs.filter(x => isDue(c.id, x)).length, nw = cs.filter(x => isNew(c.id, x)).length, known = cs.length - nw;
      const cov = (deck.coverage || {})[l.n], ok = cov && cov.blocks === cs.length;
      return `<div class="row cfile"><span class="cf-n">Lecture ${l.n} · ${esc(l.title)}</span>${cov ? `<span class="pill ${ok ? "ok" : "bad"}" title="${ok ? "Every block of this lecture has its card" : esc("Missing: " + (cov.missing || []).join(" · "))}">${cov.blocks} blocks → ${cs.length} cards ${ok ? "✓" : '<i class="ic ic-warn"></i>'}</span>` : ""}<span class="grow"></span>
        <span class="pill ${due ? "" : "ok"}">${due} due</span><span class="pill">${nw} new</span><span class="muted small">${known}/${cs.length} seen</span>
        <button class="btn mini" data-fcstudy="${l.n}">Study</button></div>`; }).join("");
    const due = deck.cards.filter(x => isDue(c.id, x)).length, nw = Math.min(newLeft(c.id), deck.cards.filter(x => isNew(c.id, x)).length);
    const done = ((st.prog[c.id].days || {})[T] || {}).reviews || 0;
    return `<div class="cbox fc-top"><div><div class="fc-big">${due + nw}</div><div class="muted small">cards for today · ${due} to review, ${nw} new (max ${NEW_PER_DAY} new a day)${done ? ` · ${done} done today` : ""}</div></div>
        <span class="grow"></span><button class="btn" data-fcbrowse>Browse all cards</button><button class="btn primary" data-fcstudy="all" ${due + nw ? "" : "disabled"}>${due + nw ? "Study today's cards" : "Done for today ✓"}</button></div>
      <div class="cbox"><div class="card-h"><h3>Decks</h3><span class="muted small">${deck.cards.length} cards · one per block of your notes</span></div>${rows}</div>
      <div class="hint">A card asks for a whole block of your notes (its definitions, formulas, tables and schemes). Say or write the block, then show the answer and grade yourself honestly: Again (forgot), Hard, Good, Easy.</div>`;
  }

  function start(c, which) {
    const deck = st.deck[c.id]; let pool = deck.cards.filter(x => which === "all" || x.lecture === +which);
    const learn = pool.filter(x => isDue(c.id, x) && P(c.id, x.id).type !== "review");
    const due = pool.filter(x => isDue(c.id, x) && P(c.id, x.id).type === "review").sort((a, b) => (P(c.id, a.id).due).localeCompare(P(c.id, b.id).due));
    const nw = pool.filter(x => isNew(c.id, x)).slice(0, which === "all" ? newLeft(c.id) : Math.max(newLeft(c.id), 5));
    let queue = [...learn, ...due, ...nw];
    if (!queue.length) { // nothing due: you can still go through the deck again (custom study, like Anki's "Study more")
      if (which === "all") return toast("Nothing due today ✓ Open a lecture to study it again.", true);
      queue = pool.slice(); st.cram = true;
    } else st.cram = false;
    st.sess = { cid: c.id, queue, learning: [], cur: null, shown: false, done: 0 };
    pick();
  }
  // next card: a learning card whose minutes are up, else the next new/review card, else the soonest learning card
  // (Anki's "learn ahead"), so you can repeat a card several times in a row until you know it
  function pick() {
    const s = st.sess, now = Date.now();
    s.learning.sort((a, b) => a.at - b.at);
    if (s.learning.length && s.learning[0].at <= now) { s.cur = s.learning.shift().card; return; }
    if (s.queue.length) { s.cur = s.queue.shift(); return; }
    s.cur = s.learning.length ? s.learning.shift().card : null;
  }

  async function imgsOf(card) {
    const srcs = [...card.back.matchAll(/src="([^"]+)"/g)].map(m => m[1]);
    await Promise.all(srcs.map(async s => { const k = `${st.course}/${s}`; if (st.imgs[k] || preview()) return;
      try { st.imgs[k] = URL.createObjectURL(await GH.readBlob(`state/flashcards/${k}`)); } catch { st.imgs[k] = ""; } }));
    return card.back.replace(/src="([^"]+)"/g, (m, s) => `src="${preview() ? `../../myoffers/state/flashcards/${st.course}/${s}` : st.imgs[`${st.course}/${s}`] || ""}"`);
  }

  /* Browse (like Anki's browser): every card of the course, front and back, to check how they were made and leave a
     comment on a card. Comments go to state/flashcards/<id>_feedback.json, read when the flashcards skill is improved. */
  function browseView(c) {
    const deck = st.deck[c.id], L = st.browse.lecture, fb = (st.fb[c.id] || {}).items || [];
    const list = deck.cards.filter(x => L === "all" || x.lecture === +L);
    return `<div class="cbox fc-browse-h"><div class="fc-chips"><button class="pchip ${L === "all" ? "on" : ""}" data-fcbl="all">All · ${deck.cards.length}</button>
        ${deck.lectures.map(l => `<button class="pchip ${String(L) === String(l.n) ? "on" : ""}" data-fcbl="${l.n}">L${l.n} · ${deck.cards.filter(x => x.lecture === l.n).length}</button>`).join("")}</div>
        <span class="grow"></span><button class="btn mini ghost" data-fcbrowsex>✕ Close</button></div>
      ${list.map(x => { const i = deck.cards.indexOf(x) + 1, mine = fb.filter(f => f.card === x.id);
        return `<div class="cbox fc-bcard"><div class="fc-meta"><span>#${i} · Lecture ${x.lecture}${x.topic ? " · " + esc(x.topic) : ""}</span><span class="grow"></span>
            <button class="btn mini ghost" data-fccom="${esc(x.id)}">✎ Comment</button></div>
          <div class="fc-front">${esc(x.front)}</div><div class="fc-back fc-bback" data-fcid="${esc(x.id)}">Loading…</div>
          ${mine.map(f => `<div class="fc-fb">✎ ${esc(f.text)} <span class="muted small">${esc((f.at || "").slice(0, 10))}</span></div>`).join("")}
          ${st.browse.com === x.id ? `<form class="idea-form" data-fccomf="${esc(x.id)}"><input name="t" placeholder="What's wrong or missing on this card?" required autocomplete="off"><button class="btn mini primary">Save</button></form>` : ""}</div>`; }).join("")}`;
  }
  async function paintBrowse() {
    const els = [...document.querySelectorAll(".fc-bback[data-fcid]")]; if (!els.length || !st.browse) return;
    const deck = st.deck[st.browse.cid];
    for (const el of els) { const card = deck.cards.find(x => x.id === el.dataset.fcid); if (card) el.innerHTML = await imgsOf(card); }
  }
  async function loadFb(cid) { if (st.fb[cid] || preview()) { st.fb[cid] = st.fb[cid] || {}; return; } st.fb[cid] = await GH.readJson(`state/flashcards/${cid}_feedback.json`).catch(() => ({})) || {}; }

  function studyView(c) {
    const s = st.sess, card = s.cur;
    if (!card) { const n = s.done; st.sess = null; save(c.id, true); return `<div class="cbox"><div class="empty">Session done ✓ ${n} card${n === 1 ? "" : "s"}.</div><div class="comp-btns"><span class="grow"></span><button class="btn mini" data-fcback>Back to the decks</button></div></div>`; }
    const p = P(c.id, card.id), lec = st.deck[c.id].lectures.find(l => l.n === card.lecture);
    const nxt = g => { const r = sched(p, g); return r.min ? (r.min < 60 ? `${r.min} min` : `${Math.round(r.min / 60)} h`) : r.ivl < 30 ? `${Math.round(r.ivl)} d` : r.ivl < 365 ? `${(r.ivl / 30).toFixed(1).replace(".0", "")} mo` : `${(r.ivl / 365).toFixed(1)} y`; };
    return `<div class="cbox fc-card">
      <div class="fc-meta"><span>Lecture ${card.lecture} · ${esc(lec ? lec.title : "")}</span><span class="grow"></span><span>${s.queue.length + s.learning.length + 1} left${st.cram ? " · extra review" : ""}</span><button class="btn mini ghost" data-fcback>✕ Stop</button></div>
      ${card.topic ? `<div class="fc-topic">${esc(card.topic)}</div>` : ""}
      <div class="fc-front">${esc(card.front)}</div>
      <div class="hint">Recall the whole block: definition, formula and how to read it, table or scheme, the key rule and the trap.</div>
      ${s.shown ? `<div class="fc-back" id="fc-back">Loading…</div>
        <div class="fc-grade"><button class="btn fc-again" data-fcg="0">Again<small>${nxt(0)}</small></button><button class="btn" data-fcg="1">Hard<small>${nxt(1)}</small></button>
          <button class="btn primary" data-fcg="2">Good<small>${nxt(2)}</small></button><button class="btn" data-fcg="3">Easy<small>${nxt(3)}</small></button></div>`
        : `<div class="comp-btns"><span class="grow"></span><button class="btn primary" data-fcshow>Show the answer</button></div>`}</div>`;
  }

  /* Anki's scheduler (default settings):
     - new / learning cards: steps of 1 min and 10 min. Again → back to 1 min · Hard → repeat the step (≈6 min on the first) ·
       Good → next step, after the last one the card graduates to 1 day · Easy → graduates at once to 4 days
     - review cards: Again → relearn in 10 min, ease −20% · Hard → ×1.2, ease −15% · Good → × ease · Easy → × ease × 1.3, ease +15%
     - relearning: Again / Hard → 10 min · Good → back to review (1 day) · Easy → 2 days
     Cards in minutes come back in the same session. */
  const STEPS = [1, 10], RELEARN = [10];
  function sched(p, g) {
    const ease = p.ease || 2.5, ivl = p.ivl || 0, type = p.type || "new", step = p.step || 0;
    if (type === "new" || type === "learn") {
      if (g === 0) return { type: "learn", step: 0, min: STEPS[0], ease, ivl };
      if (g === 1) return { type: "learn", step, min: step === 0 ? Math.round((STEPS[0] + (STEPS[1] || STEPS[0])) / 2) : STEPS[step], ease, ivl };
      if (g === 2) return step + 1 < STEPS.length ? { type: "learn", step: step + 1, min: STEPS[step + 1], ease, ivl } : { type: "review", step: 0, ivl: 1, ease };
      return { type: "review", step: 0, ivl: 4, ease };
    }
    if (type === "relearn") {
      if (g <= 1) return { type: "relearn", step: 0, min: RELEARN[0], ease, ivl };
      return { type: "review", step: 0, ivl: g === 3 ? Math.max(2, ivl + 1) : Math.max(1, ivl), ease };
    }
    if (g === 0) return { type: "relearn", step: 0, min: RELEARN[0], ease: Math.max(1.3, ease - 0.2), ivl: 1, lapse: true };
    if (g === 1) return { type: "review", ivl: Math.max(ivl + 1, ivl * 1.2), ease: Math.max(1.3, ease - 0.15) };
    if (g === 2) return { type: "review", ivl: Math.max(ivl + 1, ivl * ease), ease };
    return { type: "review", ivl: Math.max(ivl + 1, ivl * ease * 1.3), ease: ease + 0.15 };
  }
  function grade(c, g) {
    const s = st.sess, card = s.cur, p = P(c.id, card.id), wasNew = isNew(c.id, card), r = sched(p, g), T = today();
    const day = (st.prog[c.id].days = st.prog[c.id].days || {})[T] = (st.prog[c.id].days || {})[T] || { reviews: 0, new: 0 };
    day.reviews++; if (wasNew) day.new++;
    if (!st.cram || r.type !== "review") {   // extra review of cards not due doesn't change their schedule, except to relearn them
      Object.assign(p, { type: r.type, step: r.step || 0, ease: r.ease, ivl: r.ivl, reps: (p.reps || 0) + 1, last: new Date().toISOString(),
        due: r.min ? new Date(Date.now() + r.min * 6e4).toISOString() : addDays(T, r.ivl) });
      if (r.lapse) p.lapses = (p.lapses || 0) + 1;
    }
    if (r.min) s.learning.push({ card, at: Date.now() + r.min * 6e4 });   // comes back in this session
    s.shown = false; s.done++; pick();
    if (++st.dirty >= 5) save(c.id);
  }
  function save(cid, force) {
    if (preview() || (!st.dirty && !force)) return;
    const mine = st.prog[cid]; st.dirty = 0;
    GH.updateJson(`state/flashcards/${cid}_progress.json`, d => {
      const cards = { ...((d || {}).cards || {}) }; Object.entries(mine.cards).forEach(([k, v]) => { if (!cards[k] || (v.last || "") >= (cards[k].last || "")) cards[k] = v; });
      return { cards, days: { ...((d || {}).days || {}), ...(mine.days || {}) } };
    }, "MyFlashcards: progress").catch(() => toast("Couldn't save your progress (will retry)", false));
  }
  window.addEventListener("pagehide", () => st.course && save(st.course));

  async function paintBack() {
    const el = $("fc-back"); if (!el || !st.sess) return;
    el.innerHTML = await imgsOf(st.sess.cur);
  }
  // events: Courses forwards clicks inside the Flashcards view
  async function click(e, c, rerender) {
    st.rerender = rerender;
    const s = e.target.closest("[data-fcstudy]"); if (s) { await load(c.id); st.browse = null; start(c, s.dataset.fcstudy); return rerender(); }
    if (e.target.closest("[data-fcbrowse]")) { await Promise.all([load(c.id), loadFb(c.id)]); st.browse = { cid: c.id, lecture: "all" }; await rerender(); return paintBrowse(); }
    if (e.target.closest("[data-fcbrowsex]")) { st.browse = null; return rerender(); }
    const bl = e.target.closest("[data-fcbl]"); if (bl) { st.browse.lecture = bl.dataset.fcbl; await rerender(); return paintBrowse(); }
    const cm = e.target.closest("[data-fccom]"); if (cm) { st.browse.com = st.browse.com === cm.dataset.fccom ? null : cm.dataset.fccom; await rerender(); paintBrowse();
      const f = document.querySelector(`[data-fccomf="${cm.dataset.fccom}"] input`); if (f) f.focus(); return; }
    if (e.target.closest("[data-fcback]")) { save(c.id, true); st.sess = null; return rerender(); }
    if (e.target.closest("[data-fcshow]")) { st.sess.shown = true; await rerender(); return paintBack(); }
    const g = e.target.closest("[data-fcg]"); if (g) { grade(c, +g.dataset.fcg); return rerender(); }
  }
  document.addEventListener("submit", async e => {
    const f = e.target.closest && e.target.closest("[data-fccomf]"); if (!f || !st.browse) return; e.preventDefault();
    const cid = st.browse.cid, card = st.deck[cid].cards.find(x => x.id === f.dataset.fccomf), text = new FormData(f).get("t").trim(); if (!text) return;
    const item = { card: card.id, lecture: card.lecture, front: card.front, text, at: new Date().toISOString() };
    st.fb[cid] = st.fb[cid] || {}; st.fb[cid].items = [...(st.fb[cid].items || []), item]; st.browse.com = null;
    const y = window.scrollY; if (st.rerender) Promise.resolve(st.rerender()).then(() => { window.scrollTo(0, y); paintBrowse(); });
    if (!preview()) GH.updateJson(`state/flashcards/${cid}_feedback.json`, d => ({ ...(d || {}), items: [...((d || {}).items || []), item] }), "MyFlashcards: comment on a card")
      .then(() => toast("Comment saved ✓", true)).catch(() => toast("Couldn't save the comment", false));
  });
  document.addEventListener("keydown", e => {
    if (!st.sess || !document.querySelector(".fc-card") || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === " " && !st.sess.shown) { e.preventDefault(); document.querySelector("[data-fcshow]")?.click(); }
    else if (st.sess.shown && /^[1-4]$/.test(e.key)) document.querySelector(`[data-fcg="${+e.key - 1}"]`)?.click();
  });
  return { view, click, paintBack, paintBrowse, summary, summaryOf };
})();
