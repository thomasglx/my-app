/* MyCourses: one tab per course. Record the class (your Mac transcribes it), open the course notes (Word/PDF), and keep the
   transcripts ready for the notes skill. Data in the private repo: state/courses.json (the course list) and
   state/courses/<id>/ (your files) + state/courses/<id>/transcripts/ (written by your Mac). */
const Courses = (() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const CFG = "state/courses.json", TT = "state/timetable.json";
  const st = { cfg: null, tt: null, files: {}, trans: {}, sess: {}, rec: null, cur: null, blobs: {}, open: null, addPast: null };
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }
  const today = () => new Date().toLocaleDateString("sv-SE");
  const fmtD = d => new Date(d + (d.length === 10 ? "T12:00" : "")).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const kb = n => n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB";
  const preview = () => !!window.__MYAPP_PREVIEW__;

  async function load() {
    if (preview()) { const p = window.__MYAPP_PREVIEW_COURSES__ || {}; Object.assign(st, { cfg: p.cfg, tt: p.tt, files: p.files || {}, trans: p.trans || {}, sess: p.sess || {} }); return; }
    const [cfg, tt] = await Promise.all([GH.readJson(CFG), GH.readJson(TT).catch(() => null)]);
    st.cfg = cfg || { courses: [] }; st.tt = tt || { classes: [] };
    await Promise.all(st.cfg.courses.map(async c => {
      const [f, t, ss] = await Promise.all([GH.list(`state/courses/${c.id}`).catch(() => null), GH.list(`state/courses/${c.id}/transcripts`).catch(() => null),
                                            GH.readJson(`state/courses/${c.id}/sessions.json`).catch(() => null)]);
      st.sess[c.id] = (ss && ss.sessions) || [];
      st.files[c.id] = (f || []).filter(x => x.type === "file");
      st.trans[c.id] = (t || []).filter(x => x.type === "file" && x.name.endsWith(".json")).sort((a, b) => b.name.localeCompare(a.name));
    }));
  }

  async function show(id) {
    try { await load(); } catch (e) { $("courses-body").innerHTML = `<div class="empty error">Couldn't load MyCourses: ${esc(e.message)}</div>`; return; }
    const cs = st.cfg.courses;
    st.cur = cs.find(c => c.id === id) || cs.find(c => c.id === st.cur?.id) || cs[0];
    render();
  }

  function classes(c) {
    const rx = new RegExp(c.match || c.name, "i");
    return ((st.tt || {}).classes || []).filter(x => rx.test(x.title || "")).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  }

  async function render() {
    const c = st.cur, cs = st.cfg.courses;
    if (!c) { $("courses-body").innerHTML = `<div class="empty">No course yet.</div>`; return; }
    const tabs = `<div class="tabs course-tabs">${cs.map(x => `<button class="tab${x.id === c.id ? " active" : ""}" data-course="${esc(x.id)}">${esc(x.name)}</button>`).join("")}</div>
      <div class="seg course-mode"><button class="seg-b${st.mode !== "cards" ? " on" : ""}" data-cmode="course">Course</button><button class="seg-b${st.mode === "cards" ? " on" : ""}" data-cmode="cards">Flashcards</button></div>`;
    if (st.mode === "cards") { $("courses-body").innerHTML = tabs + `<div id="fc-area">${await Flashcards.view(c)}</div>`; return; }
    const T = today(), list = classes(c);
    const next = list.find(x => x.date >= T && !/exam/i.test(x.title)), exam = list.find(x => /exam/i.test(x.title) && x.date >= T);
    const files = (st.files[c.id] || []).filter(f => !/\.json$/.test(f.name));
    const sess = (st.sess[c.id] || []).slice().sort((a, b) => b.id.localeCompare(a.id)), ask = st.open === "__none__" ? null : sess.find(x => x.id === st.open) || sess.find(x => x.status === "needs_resources" && x.date === today());
    const trans = st.trans[c.id] || [];
    const recOn = st.rec && st.rec.course === c.id;
    $("courses-body").innerHTML = `
      ${tabs}
      <div class="cbox course-head">
        <div class="ch-info">
          <div class="ch-row"><span class="kf-k">Next class</span><span>${next ? `${esc(fmtD(next.date))} · ${esc(next.start)}–${esc(next.end)}${next.room ? " · " + esc(next.room) : ""}` : `<span class="muted">none in your timetable</span>`}</span></div>
          ${exam ? `<div class="ch-row"><span class="kf-k">Exam</span><span><b>${esc(fmtD(exam.date))} · ${esc(exam.start)}</b></span></div>` : ""}
        </div>
        <div class="ch-rec">
          ${recOn ? `<button class="btn rec-on" data-crec="${esc(c.id)}">■ Stop · <span id="crec-t">0:00</span></button><button class="btn ghost mini" data-crecx title="Discard this recording">✕</button>`
                  : `<button class="btn primary" data-crec="${esc(c.id)}" ${st.rec ? "disabled" : ""}>● Record this class</button>`}
          <div class="hint">${recOn ? "Keep this window open until you press Stop." : "Put the Mac near the teacher. The audio and its transcript go to Documents › SKEMA S3 › Class recordings."}</div>
        </div>
      </div>
      <div class="cbox"><div class="card-h"><h3>Notes</h3><span class="grow"></span>
          <label class="btn mini">+ Add files<input type="file" id="c-files" multiple accept=".pdf,.docx,.doc,.pptx,.xlsx,.md" hidden></label></div>
        ${files.length ? files.map(f => `<div class="row cfile"><span class="cf-ico">${/\.pdf$/i.test(f.name) ? "📕" : /\.docx?$/i.test(f.name) ? "📘" : "📄"}</span>
            <span class="cf-n">${esc(f.name)}</span><span class="muted small">${kb(f.size || 0)}</span><span class="grow"></span>
            ${/\.pdf$/i.test(f.name) ? `<button class="btn mini primary" data-cview="${esc(f.path)}">Open</button>` : ""}<button class="btn mini" data-cget="${esc(f.path)}">Download</button>
            <button class="btn mini ghost" data-cdel="${esc(f.path)}" title="Remove from MyApp">✕</button></div>`).join("")
          : `<div class="empty">No notes yet. Add the Word/PDF made in your notes conversation.</div>`}
      </div>
      ${ask ? resPanel(c, ask) : ""}
      ${st.addPast ? pastForm(c) : ""}
      <div class="cbox"><div class="card-h"><h3>Classes</h3><span class="muted small">${sess.length}</span><span class="grow"></span>
        <button class="btn mini" data-cpast>+ Add a past class</button></div>
        ${sess.length ? sess.map(x => { const tr = trans.find(t => t.name.startsWith(x.id)); return `<div class="row cfile"><span class="cf-ico">🎙</span>
            <span class="cf-n">${esc(fmtD(x.date))} · ${esc(x.start)}${x.minutes ? ` · ${x.minutes} min` : ""}</span>
            <span class="pill ${tr ? "ok" : ""}">${tr ? "✓ transcript" : x.manual ? "no transcript" : "⏳ transcribing on your Mac"}</span>
            <span class="pill">${(x.files || []).length} resource${(x.files || []).length === 1 ? "" : "s"}</span>
            <span class="pill ${x.status === "done" ? "ok" : ""}">${SLBL[x.status] || x.status}</span><span class="grow"></span>
            ${!tr && !["done", "building"].includes(x.status) ? `<button class="btn mini" data-ctrans="${esc(x.id)}">Add transcript</button>` : ""}
            ${!["done", "building"].includes(x.status) ? `<button class="btn mini" data-cres="${esc(x.id)}">Add resources</button>` : ""}
            ${tr ? `<button class="btn mini" data-ccopy="${esc(tr.path)}">Copy text</button><button class="btn mini" data-ctxt="${esc(tr.path)}">.txt</button>` : ""}</div>`; }).join("")
          : `<div class="empty">No class recorded yet. Press ● Record this class at the start of the class.</div>`}
      </div>
      <div class="hint">Coming next in MyCourses: flashcards by session, then graded tests linked to the notes.</div>`;
    if (recOn) tick();
  }


  const SLBL = { later: "waiting for your resources", needs_resources: "waiting for your resources", ready: "notes queued (next run)", building: "notes being written", done: "✓ in the notes", skipped: "no notes" };
  const sessPath = c => `state/courses/${c.id}/sessions.json`;
  function saveSess(c, id, patch) {
    const list = st.sess[c.id] = st.sess[c.id] || [], i = list.findIndex(x => x.id === id);
    if (i < 0) list.push({ id, ...patch }); else list[i] = { ...list[i], ...patch };
    if (preview()) return Promise.resolve();
    return GH.updateJson(sessPath(c), d => { const L = (d.sessions || []).slice(), k = L.findIndex(x => x.id === id);
      if (k < 0) L.push({ id, ...patch }); else L[k] = { ...L[k], ...patch }; return { ...d, sessions: L }; }, `MyCourses: ${c.name} ${id}`);
  }
  // what the notes skill needs besides the recording: the slides, your notes and schemes (photos), anything the teacher stressed
  function resPanel(c, x) {
    return `<div class="cbox res-panel"><div class="card-h"><h3>Add resources · class of ${esc(fmtD(x.date))} · ${esc(x.start)}</h3></div>
      <div class="hint">Everything the notes must be built from: the slides, your handwritten notes and schemes (photos), any code or exercise. You can add more at any time, until you press Make the notes.${x.manual ? "" : ` The transcript is saved on your Mac (Documents › SKEMA S3 › Class recordings › ${esc(c.name)}), whatever you choose.`}</div>
      <div class="res-files">${(x.files || []).map(f => `<span class="pchip">${/\.(jpe?g|png|heic)$/i.test(f) ? "🖼" : "📄"} ${esc(f.split("/").pop())}</span>`).join("") || `<span class="muted small">No file yet</span>`}</div>
      <div class="comp-btns"><label class="btn mini">+ Slides / files<input type="file" data-resup="${esc(x.id)}" multiple accept=".pdf,.pptx,.ppt,.docx,.xlsx,.py,.ipynb,.md,.txt" hidden></label>
        <label class="btn mini">+ Photos of my notes / schemes<input type="file" data-resup="${esc(x.id)}" multiple accept="image/*" hidden></label></div>
      <textarea id="res-note" rows="2" placeholder="Anything else? (what the teacher stressed, exam hints, what to skip…)">${esc(x.note || "")}</textarea>
      <div class="comp-btns"><button class="btn mini ghost" data-resskip="${esc(x.id)}">No notes for this class</button><span class="muted small">${x.status === "ready" ? "Notes queued: you can still add resources before the run." : ""}</span><span class="grow"></span>
        <button class="btn mini ghost" data-reslater="${esc(x.id)}">Later</button>
        <button class="btn mini primary" data-resgo="${esc(x.id)}">Make the notes</button></div></div>`;
  }
  async function resUpload(sid, list) {
    const c = st.cur, x = (st.sess[c.id] || []).find(s => s.id === sid); if (!x) return;
    const got = [...(x.files || [])];
    for (const f of list) {
      if (f.size > 45e6) { toast(`${f.name} is too big (max 45 MB)`, false); continue; }
      toast(`Uploading ${f.name}…`, true);
      const path = `state/courses/${c.id}/sessions/${sid}/${f.name.replace(/[\\/:*?"<>|#]/g, "_")}`;
      try { if (!preview()) await GH.putFile(path, await f.arrayBuffer(), `MyCourses: ${c.name} ${sid} · ${f.name}`); got.push(path); }
      catch (e) { toast(`Couldn't upload ${f.name}: ${e.message}`, false); }
    }
    await saveSess(c, sid, { files: [...new Set(got)] }); toast("Saved ✓", true); render();
  }


  // a class that already happened (or one recorded elsewhere): its date, its transcript (pasted or a file), then its resources
  function pastForm(c) {
    const x = st.addPast && st.addPast !== true ? (st.sess[c.id] || []).find(s => s.id === st.addPast) : null;
    return `<form class="cbox res-panel" id="past-form"><div class="card-h"><h3>${x ? `Transcript · class of ${esc(fmtD(x.date))}` : "Add a past class"}</h3></div>
      ${x ? "" : `<div class="addp-row"><label class="small">Date <input type="date" name="date" value="${today()}" required></label>
        <label class="small">Start <input type="time" name="start" value="09:00" required></label>
        <label class="small">Length (min) <input type="number" name="min" min="0" max="300" placeholder="optional"></label></div>`}
      <div class="hint">Paste the transcript (MacWhisper, Voice Memos, Teams…) or attach it as a .txt file. Leave it empty if you only have the slides and your notes: you add those just after.</div>
      <textarea name="text" rows="6" placeholder="Paste the transcript here"></textarea>
      <div class="comp-btns"><label class="btn mini">Attach a .txt<input type="file" id="past-txt" accept=".txt,.md,.srt,.vtt" hidden></label><span class="muted small" id="past-txt-n"></span>
        <span class="grow"></span><button type="button" class="btn mini ghost" data-cpastx>Cancel</button><button class="btn mini primary">${x ? "Save the transcript" : "Next: add resources"}</button></div></form>`;
  }
  async function savePast(f) {
    const c = st.cur, x = st.addPast && st.addPast !== true ? (st.sess[c.id] || []).find(s => s.id === st.addPast) : null;
    const fd = new FormData(f); let text = String(fd.get("text") || "").trim();
    const file = $("past-txt").files[0]; if (!text && file) text = (await file.text()).trim();
    const date = x ? x.date : fd.get("date"), start = x ? x.start : fd.get("start"), sid = x ? x.id : `${date}T${String(start).replace(":", "h")}`;
    if (!x) await saveSess(c, sid, { date, start, minutes: fd.get("min") ? +fd.get("min") : null, status: "needs_resources", files: [], manual: true, at: new Date().toISOString() });
    if (text && !preview()) {
      const doc = { course: c.id, course_name: c.name, start: `${date}T${start}:00`, duration_min: fd.get("min") ? +fd.get("min") : null, language: "", text, source: "pasted", at: new Date().toISOString() };
      const b = new TextEncoder().encode(JSON.stringify(doc, null, 1));
      await GH.putFile(`state/courses/${c.id}/transcripts/${sid}_manual.json`, b.buffer, `MyCourses: ${c.name} transcript ${sid}`);
    }
    st.addPast = null; st.open = sid; toast(text ? "Transcript saved ✓ Now add the resources." : "Class added ✓ Now add the resources.", true); await show(c.id);
  }

  // ---- recording (same as calls: Safari records, the file goes to Downloads, your Mac picks it up)
  async function startRec(cid) {
    const c = st.cfg.courses.find(x => x.id === cid); if (!c) return;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); }
    catch { return toast("No access to the microphone. Safari → Settings for thomasglx.github.io → Microphone: Allow", false); }
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
    const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48000 } : {});
    st.rec = { course: cid, name: c.name, mr, stream, chunks: [], start: Date.now(), type: mr.mimeType || type };
    mr.ondataavailable = e => { if (e.data && e.data.size) st.rec && st.rec.chunks.push(e.data); };
    mr.start(10000);
    try { st.rec.lock = await navigator.wakeLock?.request("screen"); } catch {}
    window.onbeforeunload = () => "A class is being recorded. Stop it first, or it will be lost.";
    render(); toast("Recording the class. Keep this window open until you press Stop.", true);
  }
  function stopRec(discard) {
    const r = st.rec; if (!r) return;
    r.mr.onstop = discard ? () => toast("Recording discarded.", true) : () => {
      const blob = new Blob(r.chunks, { type: r.type || "audio/mp4" }), ext = /webm/.test(r.type) ? "webm" : "m4a", d = new Date(r.start);
      const p2 = n => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}h${p2(d.getMinutes())}`;
      const nm = r.name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `MyApp-class__${r.course}__${nm}__${stamp}.${ext}`;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
      const c = st.cfg.courses.find(x => x.id === r.course), sid = stamp.replace("_", "T");
      saveSess(c, sid, { date: stamp.slice(0, 10), start: stamp.slice(11).replace("h", ":"), minutes: Math.round((Date.now() - r.start) / 60000), status: "needs_resources", files: [], at: new Date().toISOString() })
        .then(() => { st.open = sid; render(); }).catch(() => {});
      toast(`Saved (${Math.round((Date.now() - r.start) / 60000)} min). Your Mac transcribes it into your Class recordings folder. Add the resources when you have them.`, true);
    };
    try { r.mr.stop(); } catch {}
    r.stream.getTracks().forEach(t => t.stop()); try { r.lock?.release(); } catch {}
    window.onbeforeunload = null; st.rec = null; clearTimeout(tick.t); render();
  }
  function tick() {
    clearTimeout(tick.t); if (!st.rec) return;
    const s = Math.floor((Date.now() - st.rec.start) / 1000), el = $("crec-t");
    if (el) el.textContent = `${Math.floor(s / 3600) ? Math.floor(s / 3600) + ":" : ""}${String(Math.floor(s / 60) % 60).padStart(Math.floor(s / 3600) ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`;
    tick.t = setTimeout(tick, 1000);
  }

  // ---- files
  async function blobOf(path) { if (!st.blobs[path]) st.blobs[path] = GH.readBlob(path); return st.blobs[path]; }
  async function openPdf(path) {
    const name = path.split("/").pop(), w = window.open("", "_blank");
    try { const b = await blobOf(path), u = URL.createObjectURL(new Blob([b], { type: "application/pdf" })); if (w) w.location = u; else location.href = u; }
    catch { if (w) w.close(); toast("Couldn't open " + name, false); }
  }
  async function download(path, name, blob) {
    const b = blob || await blobOf(path), a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = name || path.split("/").pop(); document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 30000);
  }
  async function transcript(path) { const b = await blobOf(path); return JSON.parse(await b.text()); }
  async function upload(list) {
    const c = st.cur; if (!c || !list.length) return;
    for (const f of list) {
      if (f.size > 45e6) { toast(`${f.name} is too big (max 45 MB)`, false); continue; }
      toast(`Uploading ${f.name}…`, true);
      try { await GH.putFile(`state/courses/${c.id}/${f.name.replace(/[\\/:*?"<>|#]/g, "_")}`, await f.arrayBuffer(), `MyCourses: ${c.name} · ${f.name}`); }
      catch (e) { toast(`Couldn't upload ${f.name}: ${e.message}`, false); return; }
    }
    toast("Saved ✓", true); await show(c.id);
  }

  document.addEventListener("click", async e => {
    if (!e.target.closest("#courses")) return;
    const t = e.target.closest("[data-course]"); if (t) { st.cur = st.cfg.courses.find(c => c.id === t.dataset.course); history.replaceState(null, "", "#courses/" + st.cur.id); st.addPast = null; st.open = null; return render(); }
    const m = e.target.closest("[data-cmode]"); if (m) { st.mode = m.dataset.cmode; return render(); }
    if (e.target.closest("#fc-area")) return Flashcards.click(e, st.cur, render);
    const r = e.target.closest("[data-crec]"); if (r) return st.rec ? stopRec(false) : startRec(r.dataset.crec);
    if (e.target.closest("[data-crecx]")) return stopRec(true);
    const v = e.target.closest("[data-cview]"); if (v) return openPdf(v.dataset.cview);
    const g = e.target.closest("[data-cget]"); if (g) return download(g.dataset.cget).catch(() => toast("Couldn't download", false));
    const x = e.target.closest("[data-cdel]"); if (x) {
      if (!confirm("Remove " + x.dataset.cdel.split("/").pop() + " from MyApp? (Your own copy stays where it is.)")) return;
      await GH.removeFile(x.dataset.cdel, "MyCourses: remove " + x.dataset.cdel.split("/").pop()).catch(() => toast("Couldn't remove", false));
      return show(st.cur.id);
    }
    if (e.target.closest("[data-cpast]")) { st.addPast = true; render(); return document.getElementById("past-form")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    if (e.target.closest("[data-cpastx]")) { st.addPast = null; return render(); }
    const ct = e.target.closest("[data-ctrans]"); if (ct) { st.addPast = ct.dataset.ctrans; render(); return document.getElementById("past-form")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    const rs = e.target.closest("[data-cres]"); if (rs) { st.open = rs.dataset.cres; render(); return document.querySelector(".res-panel")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    const rl = e.target.closest("[data-reslater]"); if (rl) { st.open = "__none__"; const c = st.cur; const x = (st.sess[c.id] || []).find(s => s.id === rl.dataset.reslater);
      if (x && x.status === "needs_resources") { x.status = "later"; } return render(); }
    const rg = e.target.closest("[data-resgo], [data-resskip]"); if (rg) {
      const go = !!rg.dataset.resgo, sid = rg.dataset.resgo || rg.dataset.resskip, note = ($("res-note") || {}).value || "";
      const x = (st.sess[st.cur.id] || []).find(s => s.id === sid);
      if (go && !(x.files || []).length && !confirm("No slides or notes added: make the notes from the recording only?")) return;
      await saveSess(st.cur, sid, { status: go ? "ready" : "skipped", note, asked_at: new Date().toISOString() });
      st.open = null; toast(go ? "Queued ✓ Claude writes this lecture within 4 hours (runs at 7:30, 11:30, 15:30, 19:30)." : "OK, no notes for this class.", true); return render();
    }
    const cp = e.target.closest("[data-ccopy]"); if (cp) { try { await navigator.clipboard.writeText((await transcript(cp.dataset.ccopy)).text); toast("Transcript copied ✓", true); } catch { toast("Couldn't copy", false); } return; }
    const tx = e.target.closest("[data-ctxt]"); if (tx) { const j = await transcript(tx.dataset.ctxt);
      return download(null, `${(j.course_name || st.cur.name).replace(/\s+/g, "_")}_${(j.start || "").slice(0, 10)}.txt`, new Blob([j.text || ""], { type: "text/plain" })); }
  });
  document.addEventListener("submit", e => { if (e.target.id === "past-form") { e.preventDefault(); savePast(e.target).catch(err => toast("Couldn't save: " + err.message, false)); } });
  document.addEventListener("change", e => {
    if (e.target.id === "past-txt") { const n = $("past-txt-n"); if (n) n.textContent = e.target.files[0] ? e.target.files[0].name : ""; }
    if (e.target.id === "c-files") upload([...e.target.files]);
    if (e.target.dataset && e.target.dataset.resup) resUpload(e.target.dataset.resup, [...e.target.files]);
  });

  return { show };
})();
