/* MyFlashcards (inside MyCourses): one deck per course, one card per block of your notes (state/flashcards/<id>.json,
   built by tools/flashcards_build.py in the private repo). Anki-style review: Again / Hard / Good / Easy; your progress is
   saved in state/flashcards/<id>_progress.json. */
const Flashcards = (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const NEW_PER_DAY = 15, DAY = 864e5;
  const st = { deck: {}, prog: {}, imgs: {}, sess: null, dirty: 0, course: null };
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
  const P = (cid, id) => (st.prog[cid].cards[id] = st.prog[cid].cards[id] || { reps: 0, ease: 2.5, ivl: 0, due: "", lapses: 0 });
  const isNew = (cid, c) => !(st.prog[cid].cards[c.id] || {}).reps;
  const isDue = (cid, c) => { const p = st.prog[cid].cards[c.id]; return p && p.reps && p.due <= today(); };
  function newLeft(cid) { const d = st.prog[cid].days || {}; return Math.max(0, NEW_PER_DAY - ((d[today()] || {}).new || 0)); }

  // ---- overview of a course's deck
  async function view(c) {
    st.course = c.id; await load(c.id);
    const deck = st.deck[c.id];
    if (!deck || !deck.cards.length) return `<div class="cbox"><div class="empty">No flashcards yet for ${esc(c.name)}. They are built from the notes: once a lecture is in the notes, its cards appear here.</div></div>`;
    if (st.sess && st.sess.cid === c.id) return studyView(c);
    const by = n => deck.cards.filter(x => x.lecture === n), T = today();
    const rows = deck.lectures.map(l => { const cs = by(l.n); if (!cs.length) return "";
      const due = cs.filter(x => isDue(c.id, x)).length, nw = cs.filter(x => isNew(c.id, x)).length, known = cs.length - nw;
      return `<div class="row cfile"><span class="cf-n">Lecture ${l.n} · ${esc(l.title)}</span><span class="grow"></span>
        <span class="pill ${due ? "" : "ok"}">${due} due</span><span class="pill">${nw} new</span><span class="muted small">${known}/${cs.length} seen</span>
        <button class="btn mini" data-fcstudy="${l.n}">Study</button></div>`; }).join("");
    const due = deck.cards.filter(x => isDue(c.id, x)).length, nw = Math.min(newLeft(c.id), deck.cards.filter(x => isNew(c.id, x)).length);
    const done = ((st.prog[c.id].days || {})[T] || {}).reviews || 0;
    return `<div class="cbox fc-top"><div><div class="fc-big">${due + nw}</div><div class="muted small">cards for today · ${due} to review, ${nw} new (max ${NEW_PER_DAY} new a day)${done ? ` · ${done} done today` : ""}</div></div>
        <span class="grow"></span><button class="btn primary" data-fcstudy="all" ${due + nw ? "" : "disabled"}>${due + nw ? "Study today's cards" : "Done for today ✓"}</button></div>
      <div class="cbox"><div class="card-h"><h3>Decks</h3><span class="muted small">${deck.cards.length} cards · one per block of your notes</span></div>${rows}</div>
      <div class="hint">A card asks for a whole block of your notes (its definitions, formulas, tables and schemes). Say or write the block, then show the answer and grade yourself honestly: Again (forgot), Hard, Good, Easy.</div>`;
  }

  function start(c, which) {
    const deck = st.deck[c.id]; let pool = deck.cards.filter(x => which === "all" || x.lecture === +which);
    const due = pool.filter(x => isDue(c.id, x)).sort((a, b) => (P(c.id, a.id).due).localeCompare(P(c.id, b.id).due));
    const nw = pool.filter(x => isNew(c.id, x)).slice(0, which === "all" ? newLeft(c.id) : Math.max(newLeft(c.id), 5));
    const queue = [...due, ...nw];
    if (!queue.length) { // studying a lecture with nothing due: review it all anyway
      if (which === "all") return toast("Nothing due today ✓", true);
      queue.push(...pool);
    }
    st.sess = { cid: c.id, queue, i: 0, shown: false, done: 0, total: queue.length };
  }

  async function imgsOf(card) {
    const srcs = [...card.back.matchAll(/src="([^"]+)"/g)].map(m => m[1]);
    await Promise.all(srcs.map(async s => { const k = `${st.course}/${s}`; if (st.imgs[k] || preview()) return;
      try { st.imgs[k] = URL.createObjectURL(await GH.readBlob(`state/flashcards/${k}`)); } catch { st.imgs[k] = ""; } }));
    return card.back.replace(/src="([^"]+)"/g, (m, s) => `src="${preview() ? `../../myoffers/state/flashcards/${st.course}/${s}` : st.imgs[`${st.course}/${s}`] || ""}"`);
  }

  function studyView(c) {
    const s = st.sess, card = s.queue[s.i];
    if (!card) { const n = s.done; st.sess = null; save(c.id, true); return `<div class="cbox"><div class="empty">Session done ✓ ${n} card${n === 1 ? "" : "s"}.</div><div class="comp-btns"><span class="grow"></span><button class="btn mini" data-fcback>Back to the decks</button></div></div>`; }
    const p = P(c.id, card.id), lec = st.deck[c.id].lectures.find(l => l.n === card.lecture);
    const nxt = g => { const r = sched(p, g); return r.ivl < 1 ? "again now" : r.ivl < 30 ? `${Math.round(r.ivl)} d` : `${Math.round(r.ivl / 30)} mo`; };
    return `<div class="cbox fc-card">
      <div class="fc-meta"><span>Lecture ${card.lecture} · ${esc(lec ? lec.title : "")}</span><span class="grow"></span><span>${s.i + 1} / ${s.queue.length}</span><button class="btn mini ghost" data-fcback>✕ Stop</button></div>
      ${card.topic ? `<div class="fc-topic">${esc(card.topic)}</div>` : ""}
      <div class="fc-front">${esc(card.front)}</div>
      <div class="hint">Recall the whole block: definition, formula and how to read it, table or scheme, the key rule and the trap.</div>
      ${s.shown ? `<div class="fc-back" id="fc-back">Loading…</div>
        <div class="fc-grade"><button class="btn fc-again" data-fcg="0">Again<small>${nxt(0)}</small></button><button class="btn" data-fcg="1">Hard<small>${nxt(1)}</small></button>
          <button class="btn primary" data-fcg="2">Good<small>${nxt(2)}</small></button><button class="btn" data-fcg="3">Easy<small>${nxt(3)}</small></button></div>`
        : `<div class="comp-btns"><span class="grow"></span><button class="btn primary" data-fcshow>Show the answer</button></div>`}</div>`;
  }

  // Anki's SM-2, simplified: Again = see it again in this session and tomorrow; Hard ×1.2; Good × ease; Easy × ease × 1.3
  function sched(p, g) {
    let { ease, ivl, reps } = p; ease = ease || 2.5;
    if (g === 0) return { ease: Math.max(1.3, ease - 0.2), ivl: 0, reps: 0, again: true };
    if (g === 1) return { ease: Math.max(1.3, ease - 0.15), ivl: Math.max(1, (ivl || 1) * 1.2), reps: reps + 1 };
    if (g === 2) return { ease, ivl: reps === 0 ? 1 : reps === 1 ? 3 : Math.max(ivl + 1, ivl * ease), reps: reps + 1 };
    return { ease: ease + 0.15, ivl: reps === 0 ? 4 : Math.max(ivl + 1, ivl * ease * 1.3), reps: reps + 1 };
  }
  function grade(c, g) {
    const s = st.sess, card = s.queue[s.i], p = P(c.id, card.id), wasNew = !p.reps, r = sched(p, g), T = today();
    const day = (st.prog[c.id].days = st.prog[c.id].days || {})[T] = (st.prog[c.id].days || {})[T] || { reviews: 0, new: 0 };
    day.reviews++; if (wasNew) day.new++;
    Object.assign(p, { ease: r.ease, ivl: r.ivl, reps: r.reps, due: r.again ? addDays(T, 1) : addDays(T, r.ivl), last: new Date().toISOString() });
    if (r.again) { p.lapses = (p.lapses || 0) + 1; s.queue.push(card); }   // comes back at the end of this session
    s.i++; s.shown = false; s.done++;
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
    el.innerHTML = await imgsOf(st.sess.queue[st.sess.i]);
  }
  // events: Courses forwards clicks inside the Flashcards view
  async function click(e, c, rerender) {
    const s = e.target.closest("[data-fcstudy]"); if (s) { await load(c.id); start(c, s.dataset.fcstudy); return rerender(); }
    if (e.target.closest("[data-fcback]")) { save(c.id, true); st.sess = null; return rerender(); }
    if (e.target.closest("[data-fcshow]")) { st.sess.shown = true; await rerender(); return paintBack(); }
    const g = e.target.closest("[data-fcg]"); if (g) { grade(c, +g.dataset.fcg); return rerender(); }
  }
  document.addEventListener("keydown", e => {
    if (!st.sess || !document.querySelector(".fc-card") || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === " " && !st.sess.shown) { e.preventDefault(); document.querySelector("[data-fcshow]")?.click(); }
    else if (st.sess.shown && /^[1-4]$/.test(e.key)) document.querySelector(`[data-fcg="${+e.key - 1}"]`)?.click();
  });
  return { view, click, paintBack };
})();
