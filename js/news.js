/* MyNews: the morning brief written by the 6:00 run (state/news/<date>.json), its quiz (20 questions, one or more
   right answers), a search across every past brief, /per story and a Tell Claude box. */
const News = (() => {
  const $ = id => document.getElementById(id);
  const IDX = "state/news/index.json", FB = "state/news_feedback.json", QR = "state/news_quiz.json", NOTES = "state/news_notes.json", CM = "state/news_comments.json";
  const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").split(/\n\s*\n/).map(p => {
    const L = p.split("\n");
    if (L.every(l => /^\s*(- |→ |• )/.test(l))) return `<ul>${L.map(l => `<li>${l.replace(/^\s*(- |→ |• )/, "")}</li>`).join("")}</ul>`;
    return `<p>${p.replace(/\n/g, "<br>")}</p>`; }).join("");
  const fmtDay = s => new Date(s + "T12:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const st = { idx: null, brief: null, quiz: null, fb: {}, qr: {}, date: null, q: "", mode: "read", qi: 0, ans: {}, sel: new Set(), cm: [], cmOpen: null };
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }
  const save = (p, f, m) => GH.updateJson(p, f, m).catch(e => toast("Not saved: " + e.message));

  async function load() {
    const [idx, fb, qr, cm] = await Promise.all([IDX, FB, QR, CM].map(p => GH.readJson(p).catch(() => null)));
    st.cm = (cm || {}).comments || [];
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
      return `<div class="nw-hit" data-nw="open" data-d="${b.date}"><b>${esc(fmtDay(b.date))}</b> · ${esc(b.title || "")}<div class="nw-snip">…${snip}…</div></div>`;
    });
  }

  function vote(id) { const v = st.fb[`${st.date}:${id}`]; return `<span class="nw-vote"><button class="${v === 1 ? "on" : ""}" data-nw="up" data-id="${esc(id)}" title="More like this"><i class="ic ic-up"></i></button><button class="${v === -1 ? "on" : ""}" data-nw="down" data-id="${esc(id)}" title="Less like this"><i class="ic ic-down"></i></button></span>`; }

  /* ---------- comments: select a passage you don't understand → Comment; then "Ask Claude" sends them all at once.
     They are answered by a scheduled Claude run (Opus, on your subscription: no API), then show under the passage. */
  const mine = () => st.cm.filter(c => c.date === st.date && c.status !== "deleted");
  function marks(html) {   // highlight each commented passage in the text (first match in its story)
    mine().forEach(c => { const q = esc(c.quote || "").trim(); if (q.length < 3) return;
      const i = html.indexOf(q); if (i < 0) return;
      html = html.slice(0, i) + `<mark class="nw-cm ${c.status}" data-nw="cm" data-id="${esc(c.id)}" title="${c.status === "answered" ? "Claude answered: click" : c.status === "asked" ? "Sent to Claude" : "Your comment (not sent yet)"}">${q}</mark>` + html.slice(i + q.length); });
    return html;
  }
  function cmCard(c) {
    return `<div class="nw-cmc ${c.status}" id="cmc-${esc(c.id)}"><div class="nw-cmq">“${esc(c.quote)}”</div>${c.question ? `<div class="nw-cmmy"><b>You:</b> ${esc(c.question)}</div>` : ""}
      ${c.status === "answered" ? `<div class="nw-cma">${md(c.answer || "")}</div>` : `<div class="muted small">${c.status === "asked" ? "Sent to Claude · answered at the next run" : "Not sent yet"}</div>`}
      <div class="nw-cmb">${c.status === "draft" ? `<button class="btn mini ghost" data-nw="cmdel" data-id="${esc(c.id)}">Remove</button>` : ""}<button class="btn mini ghost" data-nw="cmgo" data-id="${esc(c.id)}">See in the text</button></div></div>`;
  }
  function cmPanel() {
    const cs = mine(); if (!cs.length) return "";
    const dr = cs.filter(c => c.status === "draft"), ask = cs.filter(c => c.status === "asked"), ans = cs.filter(c => c.status === "answered");
    return `<details class="net-card nw-cmp" ${st.cmOpen || dr.length ? "open" : ""}><summary><b>Your comments</b> <span class="count">${cs.length}</span>${ans.length ? ` <span class="tag ok">${ans.length} answered</span>` : ""}${ask.length ? ` <span class="tag">${ask.length} with Claude</span>` : ""}</summary>
      ${dr.length ? `<div class="nw-cmask"><span>${dr.length} comment${dr.length > 1 ? "s" : ""} not sent yet</span><button class="btn mini primary" data-nw="cmask">Ask Claude (${dr.length})</button></div>` : ""}
      ${[...dr, ...ask, ...ans].map(cmCard).join("")}</details>`;
  }
  function pRead() {
    const b = st.brief;
    if (!b) return `<div class="empty">No brief yet. The first one arrives after the 6:00 run once your Mac sends the newsletters and market data.</div>`;
    const src = n => (b.sources || []).find(s => s.n === n);
    const done = st.qr.results[b.date];
    return `<article class="nw">
      <div class="nw-mast"><div class="nw-logo">MyNews</div><div class="nw-meta">${b.edition === "weekend" ? "Weekend edition" : "Morning brief"} · ${esc(fmtDay(b.date))} · about ${b.read_minutes || 30} min</div>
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
      ${b.quality ? `<p class="nw-q">Quality: ${b.quality.articles_read ?? "?"} articles read · ${b.quality.sources ?? (b.sources || []).length} sources · ${(b.quality.unchecked || []).length ? "not verified: " + esc(b.quality.unchecked.join("; ")) : "everything checked against its source"}</p>` : ""}
    </article>`;
  }

  /* quiz: one question at a time, tick every right answer; exact match = 1 point */
  function pQuiz() {
    const qs = (st.quiz || {}).questions || [];
    if (st.qi >= qs.length) {
      const score = qs.filter((q, i) => same(st.ans[i], q.correct)).length;
      return `<div class="net-card qz"><h3>Score: ${score}/20</h3><p>${score >= 16 ? "Very good." : score >= 12 ? "Good. Reread the stories you missed." : "Reread the brief: the questions you missed come back in a few days."}</p>
        ${qs.map((q, i) => same(st.ans[i], q.correct) ? "" : `<div class="qz-miss"><b>${esc(q.q)}</b><div>Right: ${q.correct.map(c => esc(q.options[c])).join(" · ")}</div><div>${esc(q.explain)}</div></div>`).join("")}
        <button class="btn mini" data-nw="read">Back to the brief</button></div>`;
    }
    const q = qs[st.qi], answered = st.ans[st.qi];
    return `<div class="net-card qz"><div class="kicker">QUESTION ${st.qi + 1}/20${q.past ? " · REVIEW" : ""} <span class="qtip" tabindex="0" data-tip-text="One or more right answers: tick all of them.">?</span></div><h3>${esc(q.q)}</h3>
      ${q.options.map((o, i) => { const on = answered ? answered.includes(i) : st.sel.has(i), ok = q.correct.includes(i);
        return `<button class="qz-opt ${on ? "on" : ""} ${answered ? (ok ? "ok" : on ? "bad" : "") : ""}" data-nw="opt" data-i="${i}" ${answered ? "disabled" : ""}>${esc(o)}</button>`; }).join("")}
      ${answered ? `<div class="qz-exp ${same(answered, q.correct) ? "ok" : "bad"}"><b>${same(answered, q.correct) ? "Right." : "Not quite."}</b> ${esc(q.explain)} ${q.story && !String(q.story).startsWith("past") ? `<a href="#" data-nw="goto" data-id="${esc(q.story)}">Read the story</a>` : ""}</div>
        <button class="btn mini primary" data-nw="next">${st.qi === 19 ? "See my score" : "Next"}</button>` : `<button class="btn mini primary" data-nw="check" ${st.sel.size ? "" : "disabled"}>Check</button>`}</div>`;
  }
  const same = (a, b) => !!a && a.length === b.length && [...a].sort().join() === [...b].sort().join();

  function pastList() {
    const brs = st.idx.briefs.slice(0, 30);
    return `<details class="net-card nw-past"><summary><b>Past briefs</b> <span class="count">${st.idx.briefs.length}</span></summary>${brs.map(b => `<div class="nw-hit" data-nw="open" data-d="${b.date}"><b>${esc(fmtDay(b.date))}</b>${st.qr.results[b.date] ? ` <span class="tag">quiz ${st.qr.results[b.date].score}/20</span>` : ""}</div>`).join("")}</details>
      <details class="net-card"><summary><b>Tell Claude about MyNews</b></summary><textarea id="nw-note" rows="3"></textarea><button class="btn mini primary" data-nw="note">Send</button></details>`;
  }

  function render() {
    const body = $("news-body"), hits = results();
    try {
      body.innerHTML = (st.q.trim().length >= 2 ? `<div class="net-card"><h3>${hits.length} brief${hits.length === 1 ? "" : "s"} mention "${esc(st.q)}"</h3>${hits.join("") || '<div class="empty">Nothing found.</div>'}</div>` : "")
        + (st.mode === "quiz" ? pQuiz() : cmPanel() + marks(pRead())) + pastList();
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
    if (a === "cm" || a === "cmgo") { const id = b.dataset.id;
      if (a === "cm") {   // like a comment in Word: the answer opens in the right margin, level with the passage
        document.querySelectorAll(".nw-pop").forEach(x => x.remove());
        const c = st.cm.find(x => x.id === id); if (!c) return;
        const pop = document.createElement("div"); pop.className = "nw-pop"; pop.innerHTML = `<button class="nw-popx" title="Close (Esc)">✕</button>` + cmCard(c);
        const r = b.getBoundingClientRect(), art = b.closest(".nw").getBoundingClientRect(), room = document.documentElement.clientWidth - art.right - 28;
        if (room >= 260) { pop.style.top = (window.scrollY + r.top - 6) + "px"; pop.style.left = (window.scrollX + art.right + 14) + "px"; pop.style.width = Math.min(380, room) + "px"; }
        else { pop.style.top = (window.scrollY + r.bottom + 8) + "px"; pop.style.left = (window.scrollX + art.left + 12) + "px"; pop.style.width = (art.width - 24) + "px"; }   // narrow screen: under the passage
        const close = () => { pop.remove(); document.removeEventListener("keydown", esc_); };
        const esc_ = e => { if (e.key === "Escape") close(); };
        pop.querySelector(".nw-popx").onclick = close; document.addEventListener("keydown", esc_); document.body.appendChild(pop);
        if (room >= 260) { const over = pop.getBoundingClientRect().bottom - (window.innerHeight - 12); if (over > 0) pop.style.top = (parseFloat(pop.style.top) - Math.min(over, r.top - 12)) + "px"; }   // keep it on screen
        return; }
      const m = document.querySelector(`mark[data-id="${id}"]`); return m ? m.scrollIntoView({ behavior: "smooth", block: "center" }) : toast("This passage is no longer in the text"); }
    if (a === "cmdel") { const id = b.dataset.id; st.cm = st.cm.filter(c => c.id !== id); render(); return save(CM, x => ({ ...x, comments: (x.comments || []).filter(c => c.id !== id) }), "MyNews: comment removed"); }
    if (a === "cmask") { const ids = new Set(mine().filter(c => c.status === "draft").map(c => c.id)), at = new Date().toISOString();
      st.cm.forEach(c => { if (ids.has(c.id)) { c.status = "asked"; c.asked_at = at; } }); render(); toast(`${ids.size} sent to Claude: answered at the next run`, true);
      return save(CM, x => ({ ...x, comments: (x.comments || []).map(c => ids.has(c.id) ? { ...c, status: "asked", asked_at: at } : c) }), "MyNews: ask Claude"); }
    if (a === "note") { const t = $("nw-note").value.trim(); if (!t) return; const n = { id: "nn-" + Date.now(), at: new Date().toISOString(), text: t, status: "pending" };
      $("nw-note").value = ""; await save(NOTES, x => ({ ...x, notes: [...(x.notes || []), n] }), "MyNews: note to Claude"); return toast("Sent: the next brief takes it into account", true); }
  });
  document.addEventListener("input", e => { if (e.target.id === "news-search") { st.q = e.target.value; render(); } });
  // select text in the brief → a "Comment" button appears next to it
  document.addEventListener("selectionchange", () => {
    const sel = window.getSelection(), btn = $("nw-cmbtn");
    const t = sel && sel.toString().trim(), node = sel && sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    const inside = node && node.closest && node.closest(".nw");
    if (!t || t.length < 3 || t.length > 600 || !inside) { if (btn) btn.hidden = true; return; }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    let x = btn; if (!x) { x = document.createElement("button"); x.id = "nw-cmbtn"; x.className = "btn mini primary nw-cmbtn"; x.textContent = "Comment"; document.body.appendChild(x);
      x.addEventListener("mousedown", ev => ev.preventDefault()); x.addEventListener("click", openComment); }
    x.hidden = false; x.style.top = (window.scrollY + r.bottom + 6) + "px"; x.style.left = (window.scrollX + Math.max(8, r.left)) + "px";
    x.dataset.quote = t.replace(/\s+/g, " "); const story = node.closest(".nw-story"); x.dataset.story = story ? story.id.replace(/^nw-/, "") : "";
  });
  function openComment() {
    const x = $("nw-cmbtn"), quote = x.dataset.quote, story = x.dataset.story; x.hidden = true;
    let d = $("nw-cmdlg"); if (!d) { d = document.createElement("dialog"); d.id = "nw-cmdlg"; d.className = "cl-dialog"; document.body.appendChild(d); }
    d.innerHTML = `<div class="cl-head"><div><div class="company">Comment</div><div class="title">What don't you understand here? (optional: leave empty to get the passage explained)</div></div><button class="icon-btn" data-x>✕</button></div>
      <div class="nw-cmq">“${esc(quote)}”</div><textarea id="nw-cmtext" rows="3" placeholder="e.g. Why does a hold keep the franc softer?"></textarea>
      <div class="cl-btns"><button class="btn" data-save="draft">Save · ask later</button><button class="btn primary" data-save="asked">Ask Claude now</button></div>`;
    d.onclick = ev => { if (ev.target === d || ev.target.closest("[data-x]")) d.close();
      const sv = ev.target.closest("[data-save]"); if (!sv) return;
      const c = { id: "c-" + Date.now().toString(36), date: st.date, story, quote, question: $("nw-cmtext").value.trim(), status: sv.dataset.save, at: new Date().toISOString() };
      d.close(); st.cm.push(c); window.getSelection().removeAllRanges(); render();
      save(CM, x0 => ({ ...x0, comments: [...((x0 || {}).comments || []), c] }), "MyNews: comment");
      toast(c.status === "asked" ? "Sent to Claude: answered at the next run" : "Saved: press Ask Claude when you're done", true); };
    d.showModal(); $("nw-cmtext").focus();
  }

  async function show() { if (!st.idx) await load(); render(); }
  async function refresh() { st.date = null; await load(); render(); }
  const signature = () => JSON.stringify([(st.idx || {}).briefs && st.idx.briefs.length, st.date]);
  return { show, refresh, signature };
})();
