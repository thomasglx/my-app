/* MyNews: the morning brief written by the 6:00 run (state/news/<date>.json), its quiz (20 questions, one or more
   right answers), a search across every past brief, 👍/👎 per story and a Tell Claude box. */
const News = (() => {
  const $ = id => document.getElementById(id);
  const IDX = "state/news/index.json", FB = "state/news_feedback.json", QR = "state/news_quiz.json", NOTES = "state/news_notes.json";
  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").split(/\n\s*\n/).map(p => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("");
  const fmtDay = s => new Date(s + "T12:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const st = { idx: null, brief: null, quiz: null, fb: {}, qr: {}, date: null, q: "", mode: "read", qi: 0, ans: {}, sel: new Set() };
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }
  const save = (p, f, m) => GH.updateJson(p, f, m).catch(e => toast("Not saved: " + e.message));

  async function load() {
    const [idx, fb, qr] = await Promise.all([IDX, FB, QR].map(p => GH.readJson(p).catch(() => null)));
    st.idx = idx || { briefs: [] }; st.fb = (fb || {}).votes || {}; st.qr = qr || { results: {}, missed: [] };
    st.qr.results = st.qr.results || {}; st.qr.missed = st.qr.missed || [];
    if (!st.date && st.idx.briefs.length) st.date = st.idx.briefs[0].date;
    if (st.date) await openBrief(st.date, true);
  }
  async function openBrief(d, quiet) {
    st.date = d; st.mode = "read";
    [st.brief, st.quiz] = await Promise.all([GH.readJson(`state/news/${d}.json`).catch(() => null), GH.readJson(`state/news/${d}.quiz.json`).catch(() => null)]);
    if (!quiet) render();
  }

  /* search: every brief's full text is in the index */
  function results() {
    const q = st.q.trim().toLowerCase(); if (q.length < 2) return [];
    return st.idx.briefs.filter(b => (b.text || "").toLowerCase().includes(q) || (b.title || "").toLowerCase().includes(q)).map(b => {
      const t = b.text || "", i = t.toLowerCase().indexOf(q), a = Math.max(0, i - 80);
      const snip = i < 0 ? "" : esc(t.slice(a, i)) + "<mark>" + esc(t.slice(i, i + q.length)) + "</mark>" + esc(t.slice(i + q.length, i + q.length + 120));
      return `<div class="nw-hit" data-nw="open" data-d="${b.date}"><b>${esc(fmtDay(b.date))}</b> · ${esc(b.title || "")}<div class="muted small">…${snip}…</div></div>`;
    });
  }

  function vote(id) { const v = st.fb[`${st.date}:${id}`]; return `<span class="nw-vote"><button class="${v === 1 ? "on" : ""}" data-nw="up" data-id="${esc(id)}" title="More like this">👍</button><button class="${v === -1 ? "on" : ""}" data-nw="down" data-id="${esc(id)}" title="Less like this">👎</button></span>`; }

  function pRead() {
    const b = st.brief;
    if (!b) return `<div class="empty">No brief yet. The first one arrives after the 6:00 run once your Mac sends the newsletters and market data.</div>`;
    const src = n => (b.sources || []).find(s => s.n === n);
    const done = st.qr.results[b.date];
    return `<article class="nw">
      <div class="nw-mast"><div class="nw-logo">MyNews</div><div class="muted">${b.edition === "weekend" ? "Weekend edition" : "Morning brief"} · ${esc(fmtDay(b.date))} · about ${b.read_minutes || 30} min</div>
        <div class="nw-top-btns"><button class="btn mini" data-nw="pdf">PDF</button>${st.quiz ? `<button class="btn mini primary" data-nw="quiz">${done ? `Quiz: ${done.score}/20 · redo` : "Take the quiz (20)"}</button>` : ""}</div></div>
      <h2 class="nw-kick">The 5 things to know today</h2>
      <ol class="nw-top5">${(b.top5 || []).map(t => `<li><b>${esc(t.h)}</b><div>${esc(t.text)}</div></li>`).join("")}</ol>
      <h2 class="nw-h">Markets</h2>
      <div class="nw-mk">${(b.markets || []).map(m => `<div class="nw-mrow"><div class="nw-mname"><b>${esc(m.name)}</b><span>${esc(m.last)}</span><span class="${String(m.chg).startsWith("+") ? "up" : String(m.chg).match(/^[-−]/) ? "down" : ""}">${esc(m.chg)}</span></div>
        <div class="small"><b>What:</b> ${esc(m.what)}<br><b>Moves:</b> ${esc(m.impacts)}<br><b>Today:</b> ${esc(m.why)}</div></div>`).join("")}</div>
      ${b.learn ? `<div class="nw-learn"><div class="kicker">LEARN ONE THING</div><h3>${esc(b.learn.title)}</h3>${md(b.learn.body)}${b.learn.example ? `<p><b>On a screen:</b> ${esc(b.learn.example)}</p>` : ""}</div>` : ""}
      ${(b.sections || []).map(s => `<h2 class="nw-h nw-${esc(s.id)}">${esc(s.title)}</h2>${(s.stories || []).map(x => `<section class="nw-story" id="nw-${esc(x.id)}"><h3>${esc(x.h)} ${vote(x.id)}</h3>${md(x.body)}
        ${x.context ? `<div class="nw-ctx"><div class="kicker">CONTEXT</div>${md(x.context)}</div>` : ""}
        <div class="nw-src">${(x.src || []).map(n => { const s0 = src(n); return s0 ? `<a href="${esc(s0.url)}" target="_blank" rel="noopener">[${n}] ${esc(s0.outlet)}</a>` : ""; }).join(" ")}</div></section>`).join("")}`).join("")}
      ${(b.agenda || []).length ? `<h2 class="nw-h">Agenda</h2><div class="nw-ag">${b.agenda.map(a => `<div><b>${esc(a.when)}</b><span>${esc(a.what)}</span></div>`).join("")}</div>` : ""}
      <h2 class="nw-h">Sources</h2><div class="nw-sources small">${(b.sources || []).map(s => `<div>[${s.n}] ${esc(s.outlet)}: <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a></div>`).join("")}</div>
      ${b.quality ? `<p class="muted small">Quality: ${b.quality.articles_read ?? "?"} articles read · ${b.quality.sources ?? (b.sources || []).length} sources · ${(b.quality.unchecked || []).length ? "not verified: " + esc(b.quality.unchecked.join("; ")) : "everything checked against its source"}</p>` : ""}
    </article>`;
  }

  /* quiz: one question at a time, tick every right answer; exact match = 1 point */
  function pQuiz() {
    const qs = (st.quiz || {}).questions || [];
    if (st.qi >= qs.length) {
      const score = qs.filter((q, i) => same(st.ans[i], q.correct)).length;
      return `<div class="net-card qz"><h3>Score: ${score}/20</h3><p class="muted">${score >= 16 ? "Very good." : score >= 12 ? "Good. Reread the stories you missed." : "Reread the brief: the questions you missed come back in a few days."}</p>
        ${qs.map((q, i) => same(st.ans[i], q.correct) ? "" : `<div class="qz-miss"><b>${esc(q.q)}</b><div class="small">Right: ${q.correct.map(c => esc(q.options[c])).join(" · ")}</div><div class="muted small">${esc(q.explain)}</div></div>`).join("")}
        <button class="btn mini" data-nw="read">Back to the brief</button></div>`;
    }
    const q = qs[st.qi], answered = st.ans[st.qi];
    return `<div class="net-card qz"><div class="muted small">Question ${st.qi + 1}/20 · one or more right answers${q.past ? " · from a past brief" : ""}</div><h3>${esc(q.q)}</h3>
      ${q.options.map((o, i) => { const on = answered ? answered.includes(i) : st.sel.has(i), ok = q.correct.includes(i);
        return `<button class="qz-opt ${on ? "on" : ""} ${answered ? (ok ? "ok" : on ? "bad" : "") : ""}" data-nw="opt" data-i="${i}" ${answered ? "disabled" : ""}>${esc(o)}</button>`; }).join("")}
      ${answered ? `<div class="qz-exp ${same(answered, q.correct) ? "ok" : "bad"}"><b>${same(answered, q.correct) ? "Right." : "Not quite."}</b> ${esc(q.explain)} ${q.story && !String(q.story).startsWith("past") ? `<a href="#" data-nw="goto" data-id="${esc(q.story)}">Read the story</a>` : ""}</div>
        <button class="btn mini primary" data-nw="next">${st.qi === 19 ? "See my score" : "Next"}</button>` : `<button class="btn mini primary" data-nw="check" ${st.sel.size ? "" : "disabled"}>Check</button>`}</div>`;
  }
  const same = (a, b) => !!a && a.length === b.length && [...a].sort().join() === [...b].sort().join();

  function pastList() {
    const brs = st.idx.briefs.slice(0, 30);
    return `<details class="net-card nw-past"><summary><b>Past briefs</b> <span class="muted small">${st.idx.briefs.length}</span></summary>${brs.map(b => `<div class="nw-hit" data-nw="open" data-d="${b.date}"><b>${esc(fmtDay(b.date))}</b>${st.qr.results[b.date] ? ` <span class="tag">quiz ${st.qr.results[b.date].score}/20</span>` : ""}<div class="muted small">${esc((b.top || []).slice(0, 2).join(" · "))}</div></div>`).join("")}</details>
      <details class="net-card"><summary><b>Tell Claude about MyNews</b> <span class="muted small">(more of this, less of that, a topic to follow…)</span></summary><textarea id="nw-note" rows="3" placeholder="e.g. More on Swiss watchmakers; less US politics; explain the yield curve again"></textarea><button class="btn mini primary" data-nw="note">Send</button></details>`;
  }

  function render() {
    const body = $("news-body"), hits = results();
    try {
      body.innerHTML = (st.q.trim().length >= 2 ? `<div class="net-card"><h3>${hits.length} brief${hits.length === 1 ? "" : "s"} mention "${esc(st.q)}"</h3>${hits.join("") || '<div class="empty">Nothing found.</div>'}</div>` : "")
        + (st.mode === "quiz" ? pQuiz() : pRead()) + pastList();
    } catch (e) { console.error(e); body.innerHTML = `<div class="empty error">This page hit a bug: ${esc(e.message)}.</div>`; }
  }

  document.addEventListener("click", async e => {
    const b = e.target.closest && e.target.closest("[data-nw]"); if (!b || !b.closest("#news")) return;
    e.preventDefault();
    const a = b.dataset.nw;
    if (a === "open") { st.q = ""; $("news-search").value = ""; await openBrief(b.dataset.d); return window.scrollTo(0, 0); }
    if (a === "pdf") { try { const bl = await GH.readBlob(`state/news/pdf/${st.date} MyNews.pdf`); window.open(URL.createObjectURL(new Blob([bl], { type: "application/pdf" })), "_blank"); } catch (x) { toast("PDF not available"); } return; }
    if (a === "quiz") { st.mode = "quiz"; st.qi = 0; st.ans = {}; st.sel = new Set(); render(); return window.scrollTo(0, 0); }
    if (a === "read") { st.mode = "read"; return render(); }
    if (a === "opt") { const i = +b.dataset.i; st.sel.has(i) ? st.sel.delete(i) : st.sel.add(i); return render(); }
    if (a === "check") {
      const q = st.quiz.questions[st.qi]; st.ans[st.qi] = [...st.sel]; st.sel = new Set(); render();
      if (!same(st.ans[st.qi], q.correct)) { const m = { date: st.date, i: st.qi, q: q.q, at: new Date().toISOString() }; st.qr.missed.push(m); save(QR, x => ({ ...x, missed: [...(x.missed || []), m] }), "MyNews: missed question"); }
      return;
    }
    if (a === "next") {
      st.qi++;
      if (st.qi >= 20) { const score = st.quiz.questions.filter((q, i) => same(st.ans[i], q.correct)).length, r = { score, at: new Date().toISOString() };
        st.qr.results[st.date] = r; save(QR, x => ({ ...x, results: { ...(x.results || {}), [st.date]: r } }), `MyNews: quiz ${score}/20`); }
      render(); return window.scrollTo(0, 0);
    }
    if (a === "goto") { st.mode = "read"; render(); setTimeout(() => $("nw-" + b.dataset.id)?.scrollIntoView({ behavior: "smooth" }), 30); return; }
    if (a === "up" || a === "down") {
      const k = `${st.date}:${b.dataset.id}`, v = a === "up" ? 1 : -1, nv = st.fb[k] === v ? 0 : v;
      st.fb[k] = nv; render(); return save(FB, x => ({ ...x, votes: { ...(x.votes || {}), [k]: nv } }), "MyNews: vote");
    }
    if (a === "note") { const t = $("nw-note").value.trim(); if (!t) return; const n = { id: "nn-" + Date.now(), at: new Date().toISOString(), text: t, status: "pending" };
      $("nw-note").value = ""; await save(NOTES, x => ({ ...x, notes: [...(x.notes || []), n] }), "MyNews: note to Claude"); return toast("Sent: the next brief takes it into account", true); }
  });
  document.addEventListener("input", e => { if (e.target.id === "news-search") { st.q = e.target.value; render(); } });

  async function show() { if (!st.idx) await load(); render(); }
  async function refresh() { st.date = null; await load(); render(); }
  const signature = () => JSON.stringify([(st.idx || {}).briefs && st.idx.briefs.length, st.date]);
  return { show, refresh, signature };
})();
