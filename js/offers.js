/* MyOffers section: reads export/offers.json, shows offer blocks, writes manual changes to state/overrides.json */
const Offers = (() => {
  const EXPORT = "export/offers.json", OVERRIDES = "state/overrides.json";
  // Cover letters: MyApp asks (cl_requests.json), your Mac writes them with Claude (cover_letters.json + PDF in state/cover_letters/)
  const CL_FILE = "state/cover_letters.json", CL_REQ = "state/cl_requests.json";
  const STALE_HOURS = 24;

  const STATUS = {
    apply:          { label: "Apply",          cls: "st-apply" },
    not_interested: { label: "Not interested", cls: "st-na" },
    applied:        { label: "Applied",        cls: "st-applied" },
    online_test:    { label: "Online test",    cls: "st-test" },
    interview:      { label: "Interview",      cls: "st-interview" },
    offer:          { label: "Offer 🎉",       cls: "st-offer" },
    rejected:       { label: "Rejected",       cls: "st-rejected" },
    not_applicable: { label: "Not applicable", cls: "st-na" },
    closed:         { label: "Closed",         cls: "st-closed" },
  };
  const TABS = [
    { id: "todo",     label: "To apply",    match: s => s === "apply" },
    { id: "progress", label: "In progress", match: s => ["applied", "online_test", "interview", "offer"].includes(s) },
    { id: "done",     label: "Closed",      match: s => ["rejected", "not_applicable", "not_interested", "closed"].includes(s) },
    { id: "all",      label: "All",         match: () => true },
  ];
  const BANDS = { A: "Equity & buy-side", B: "Credit & fixed income", C: "Deals & other", D: "Private banking", E: "Risk" };
  const BAND_RANGE = { A: "P1–P2", B: "P3–P4", C: "P5–P6", D: "P7", E: "P8" };
  const SOURCE_LABEL = { gmail: "Gmail", manual: "Set by you", tracker: "Your tracker", discord: "Discord ✅", default: "MyOffers bot" };

  const state = { exp: null, overrides: {}, tab: "todo", bands: new Set(), market: "", q: "", top: false, sort: "priority" };
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ------------------------------------------------------------ data
  async function load() {
    const injected = window.__MYAPP_PREVIEW__; // local preview only, never in the published app
    if (injected) { state.exp = injected.exp; state.overrides = injected.overrides || {}; state.fit = injected.fit || {}; return; }
    const [exp, ov, live, cl, clr] = await Promise.all([GH.readJson(EXPORT), GH.readJson(OVERRIDES), GH.readJson("state/offers_live.json").catch(() => null),
      GH.readJson(CL_FILE).catch(() => null), GH.readJson(CL_REQ).catch(() => null)]);
    state.live = live || {}; state.cl = cl || {}; state.clReq = (clr || {}).requests || {};
    state.fit = await GH.readJson("state/offer_fit.json").catch(() => null) || {};
    if (!exp) throw new Error("export/offers.json not found in MyOffers yet.");
    if ((exp.schema_version || 1) < 3) console.warn("MyOffers export is an older version: priorities are estimated, no actions.");
    state.exp = exp; state.overrides = ov || {};
  }

  /* What to display for one offer: the bot's export, plus manual changes not yet seen by the bot. */
  function view(o) {
    const ov = state.overrides[o.offer_id] || {};
    const nm = (state.overrides._names || {})[o.offer_id] || {};
    const v = { ...o, company: nm.company || o.company, title: nm.title || o.title, pending: false };
    // recruiter e-mails read by your Mac in the last minutes (before the next full run)
    const lv = ((state.live || {}).status || {})[o.offer_id];
    const RANK = { apply: 0, closed: 0, not_applicable: 0, not_interested: 0, applied: 1, online_test: 2, interview: 3, rejected: 4, offer: 5 };
    if (lv && lv.at > (o.status_at || "") && (RANK[lv.status] ?? 0) >= (RANK[o.status] ?? 0) && lv.status !== o.status && !(ov.set_at && ov.set_at > lv.at)) {
      Object.assign(v, { status: lv.status, status_source: "gmail", status_at: lv.at.slice(0, 10), status_evidence: lv.evidence });
    }
    if (ov.status && ov.set_at && ov.set_at > (state.exp.generated_at || "") && ov.status !== o.status && !(lv && lv.at > ov.set_at)) {
      Object.assign(v, { status: ov.status, status_source: "manual", status_at: ov.set_at.slice(0, 10),
                         status_evidence: "Set manually in the app", pending: true });
    }
    if (!v.level) { // older data without priorities: estimate from the role family
      v.level = { 1: 2, 2: 3, 3: 5, 4: 7, 5: 6, 6: 8 }[v.family] || 6;
      v.band = { 1: "A", 2: "A", 3: "B", 4: "B", 5: "C", 6: "C", 7: "D", 8: "E" }[v.level];
    }
    v.review = (v.status_evidence || "").startsWith("REVIEW:");
    return v;
  }

  /* Save under a section of overrides.json ("_names", "_actions") */
  async function saveIn(section, id, value, label) {
    const prev = (state.overrides[section] || {})[id];
    state.overrides[section] = { ...(state.overrides[section] || {}), [id]: value };
    render();
    if (window.__MYAPP_PREVIEW__) return toast("Preview: not saved");
    try {
      await GH.updateJson(OVERRIDES, data => ({ ...data, [section]: { ...(data[section] || {}), [id]: value } }), `MyApp: ${label}`);
      toast("Saved ✓");
    } catch (e) {
      if (prev) state.overrides[section][id] = prev; else delete state.overrides[section][id];
      render(); toast("Not saved: " + e.message, true);
    }
  }

  async function save(offerId, patch, label) {
    const set_at = new Date().toISOString();
    const prev = state.overrides[offerId];
    state.overrides[offerId] = { ...(prev || {}), ...patch, set_at };
    render();
    if (window.__MYAPP_PREVIEW__) return toast("Preview: not saved");
    try {
      await GH.updateJson(OVERRIDES, data => ({ ...data, [offerId]: { ...(data[offerId] || {}), ...patch, set_at } }),
                          `MyApp: ${label}`);
      toast("Saved ✓");
    } catch (e) {
      if (prev) state.overrides[offerId] = prev; else delete state.overrides[offerId];
      render(); toast("Not saved: " + e.message, true);
    }
  }

  // ------------------------------------------------------------ helpers
  const fmtDate = iso => {
    if (!iso) return "";
    const d = new Date(iso.length <= 10 ? iso + "T12:00" : iso);
    return isNaN(d) ? iso.slice(0, 10) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  };
  const fmtDateTime = iso => {
    const d = new Date(iso); if (isNaN(d)) return iso || "?";
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + ", " +
           d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  };
  const hoursSince = iso => (Date.now() - new Date(iso).getTime()) / 3.6e6;
  const sourceName = s => (s || "").replace(/^Career page · /, "").replace(/ · .*$/, "")
    .replace("Welcome to the Jungle", "WTTJ").replace(/^gmail$/, "Gmail").replace(/^tracker$/, "Tracker");
  function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }
  // Display-only clean-up of noisy titles/locations coming from e-mail alerts
  function cleanTitle(t, company) {
    t = String(t || "");
    const c = (company || "").trim();
    if (c.length > 2) { const i = t.toLowerCase().indexOf(c.toLowerCase()); if (i > 12) t = t.slice(0, i); }
    return t.replace(/\s+·.*$/, "").replace(/\s+(Actively recruiting|Be an early applicant).*$/i, "").trim() || String(company || "");
  }
  const cleanLoc = l => String(l || "").replace(/\s*\d+\s+connections?.*$/i, "").replace(/\s+(Actively recruiting|Be an early applicant|Promoted).*$/i, "").replace(/^(.+?), \1(, \1)?$/, "$1").trim();
  function viaLabel(v) {
    const h = hostOf(v.apply_url);
    if (!h) return "";
    if (h.includes("welcometothejungle")) return "via WTTJ";
    if (h.includes("linkedin") || h.includes("lnkd.in")) return "via LinkedIn";
    if (h.includes("jobteaser")) return "via JobTeaser";
    return "firm's site";
  }

  // ------------------------------------------------------------ "New" = posted in the last 5 days
  // posted date: firm's date (ISO, dd/mm/yyyy or "Posted N Days Ago"); else the day MyOffers found it,
  // except offers from the first big import (that day says nothing about freshness)
  let importDay = null;
  function postedDate(v) {
    const p = String(v.posted_at || "").trim(), seen = v.first_seen || "";
    let m;
    if (/^\d{4}-\d{2}-\d{2}/.test(p)) return new Date(p.slice(0, 10) + "T12:00:00Z");
    if ((m = p.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return new Date(`${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}T12:00:00Z`);
    if (seen && (m = p.match(/(\d+)\+? days? ago/i))) return new Date(Date.parse(seen) - m[1] * 864e5);
    if (seen && /today|just now|hours? ago/i.test(p)) return new Date(seen);
    if (seen && /yesterday/i.test(p)) return new Date(Date.parse(seen) - 864e5);
    if (importDay === null) importDay = state.exp.offers.map(o => (o.first_seen || "").slice(0, 10)).filter(Boolean).sort()[0] || "";
    if (seen && seen.slice(0, 10) !== importDay) return new Date(seen);
    return null;
  }
  const isNewOffer = v => { const d = postedDate(v); return !!d && Date.now() - d < 5 * 864e5; };

  // ------------------------------------------------------------ render
  function filtered() {
    const tab = TABS.find(t => t.id === state.tab);
    const q = state.q.toLowerCase();
    return state.exp.offers.map(view).filter(v => !hiddenByFit(v) &&
      tab.match(v.status) &&
      (!state.bands.size || state.bands.has(v.band)) &&
      (!state.market || v.market === state.market) &&
      (!state.top || v.tier === 1) &&
      (!q || (v.company + " " + v.title + " " + v.location).toLowerCase().includes(q)));
  }
  function sorted(items) {
    if (state.sort !== "newest") return items;
    const t = v => { const d = postedDate(v); return d ? +d : -Infinity; };
    return items.slice().sort((a, b) => t(b) - t(a));
  }

  function renderHead() {
    const e = state.exp, h = hoursSince(e.last_successful_run || e.generated_at);
    $("freshness").innerHTML = `Updated ${esc(fmtDateTime(e.last_successful_run || e.generated_at))}` +
      (e.sources_ok != null ? ` · ${e.sources_ok} sources read · ${e.sources_failed} failed` : "");
    let b = "";
    if (h > STALE_HOURS) b += `<div class="banner red">⚠️ No update from the MyOffers bot for ${Math.floor(h)} h. ` +
      `Check Discord for an alert, or the Actions tab of the MyOffers repo on GitHub.</div>`;
    (e.alerts || []).forEach(a => (b += `<div class="banner amber">⚠️ ${esc(a)}</div>`));
    $("banners").innerHTML = b;
    $("freshness").classList.toggle("stale", h > STALE_HOURS);
  }

  function renderToolbar() {
    const all = state.exp.offers.map(view).filter(v => !hiddenByFit(v));
    $("tabs").innerHTML = TABS.map(t => {
      const n = all.filter(v => t.match(v.status)).length;
      return `<button class="tab ${t.id === state.tab ? "on" : ""}" data-tab="${t.id}">${t.label}<span>${n}</span></button>`;
    }).join("");
    $("band-filter").innerHTML = Object.entries(BANDS).map(([b, name]) =>
      `<button class="band-chip ${state.bands.has(b) ? "on" : ""}" data-band="${b}">${name} <i>${BAND_RANGE[b]}</i></button>`).join("");
    const markets = [...new Set(all.map(v => v.market).filter(m => m && m !== "?"))].sort();
    const sel = $("market");
    if (sel.options.length !== markets.length + 1) {
      sel.innerHTML = `<option value="">All locations</option>` + markets.map(m => `<option>${esc(m)}</option>`).join("");
      sel.value = state.market;
    }
    $("nav-count").textContent = all.filter(v => v.status === "apply").length || "";
  }

  function card(v) {
    const st = STATUS[v.status] || STATUS.apply;
    const isNew = v.status === "apply" && isNewOffer(v);
    const posted = /^\d{4}-\d{2}-\d{2}/.test(v.posted_at || "") ? v.posted_at : "";
    const when = v.status === "apply" ? (posted ? `posted ${fmtDate(posted)}` : `found ${fmtDate(v.first_seen)}`)
      : `${st.label.replace(" 🎉", "").toLowerCase()} ${fmtDate(v.status_at || v.first_seen)}`;
    const loc = cleanLoc(v.location) || (v.market && v.market !== "?" ? v.market : "");
    const via = viaLabel(v);
    // "Not interested" is the ✕ bubble on the card, not a menu item (still shown when an offer already has it)
    const options = Object.entries(STATUS).filter(([k]) => k !== "not_interested" || v.status === k).map(([k, s]) =>
      `<option value="${k}" ${k === v.status ? "selected" : ""}>${s.label}</option>`).join("");
    return `
    <article class="card lvl-${esc(v.level)} ${st.cls}-card" data-id="${esc(v.offer_id)}">
      ${v.status === "apply" ? `<button class="card-x" data-notint="${esc(v.offer_id)}" title="Not interested: remove this offer">✕</button>` : ""}
      <div class="card-top">
        <span class="prio lvl-${esc(v.level)}" title="${esc((v.priority_label || "").replace(/^[A-E]\d · /, ""))}">P${esc(v.level)}</span>
        ${v.tier === 1 ? `<span class="tag star" title="Top firm">★ Top firm</span>` : ""}
        ${isNew ? `<span class="tag new" title="Posted in the last 5 days">New</span>` : ""}
        ${v.republished ? `<span class="tag" title="Republished">🔁</span>` : ""}
        ${v.review ? `<span class="tag review">Needs review</span>` : ""}
        <button class="icon-btn edit" title="Edit firm / role name" data-edit="${esc(v.offer_id)}">✎</button>
        <span class="cl-slot">${clButton(v)}</span>
      </div>
      <div class="company">${esc(v.company || "Unknown firm")}</div>
      <div class="title">${esc(cleanTitle(v.title, v.company))}</div>
      <div class="meta">${[loc, when, v.apply_url ? via : ""].filter(Boolean).map(esc).join(" · ")}</div>
      ${v.status === "apply" && (fitOf(v.offer_id) || {}).verdict === "doubt" ? `<div class="fit-doubt" title="Checked against your Internship target">⚠ ${esc(fitOf(v.offer_id).reason)}</div>` : ""}
      <div class="card-bottom">
        <select class="status-pill ${st.cls}" data-status="${esc(v.offer_id)}" aria-label="Status (click to change)">${options}</select>
        <span class="info" tabindex="0" data-tip="${esc(v.offer_id)}" aria-label="Where this status comes from" title="${v.pending ? "Saved, syncing at the next bot run" : ""}">?</span>
        <span></span>
        <span class="right">${v.apply_url ? `<a class="btn open" href="${esc(v.apply_url)}" target="_blank" rel="noopener">Open offer ↗</a>` : ""}</span>
      </div>
    </article>`;
  }

  // ------------------------------------------------------------ fit check (your Mac reads each offer against your Internship target)
  const fitOf = id => (((state.fit || {}).manual) || {})[id] || (((state.fit || {}).verdicts) || {})[id];   // your own decision wins
  const hiddenByFit = v => (state.fit || {}).hide && v.status === "apply" && (fitOf(v.offer_id) || {}).verdict === "reject";

  // ------------------------------------------------------------ cover letters
  const clOf = id => ((state.cl || {}).letters || {})[id];
  const clState = id => {
    const r = (state.clReq || {})[id], s = ((state.cl || {}).status || {})[id], l = clOf(id);
    if (r && (!s || s.at < r.at)) return { k: "writing" };
    if (s && s.state === "need_text" && (!l || s.at > l.at)) return { k: "need_text", s };
    if (s && s.state === "error" && (!l || s.at > l.at)) return { k: "error", s };
    if (s && s.state === "writing" && (!l || s.at > l.at)) return { k: "writing" };
    return { k: l ? "done" : "none" };
  };
  function clButton(v) {
    if (!["apply", "applied"].includes(v.status) && !clOf(v.offer_id)) return "";
    const c = clState(v.offer_id), id = esc(v.offer_id);
    if (c.k === "writing") return `<span class="cl-chip wait" title="Your Mac is writing it with Claude (about 1–2 min)">Writing letter…</span>`;
    if (c.k === "need_text") return `<button class="cl-chip warn" data-clpaste="${id}" title="${esc(c.s.msg || "")}">Offer text needed</button>`;
    if (c.k === "error") return `<button class="cl-chip warn" data-clnew="${id}" title="${esc(c.s.msg || "")}">Retry letter</button>`;
    if (c.k === "done") return `<button class="cl-chip done" data-clview="${id}" title="Read your cover letter">📄 Cover letter</button>`;
    return `<button class="cl-chip" data-clnew="${id}" title="Write the cover letter for this offer (about 1–2 min)">+ Cover letter</button>`;
  }
  async function clRequest(id, extra, label) {
    const req = { at: new Date().toISOString(), ...extra };
    state.clReq = { ...(state.clReq || {}), [id]: req }; render();
    if (window.__MYAPP_PREVIEW__) return toast("Preview: not saved");
    try {
      await GH.updateJson(CL_REQ, d => ({ ...d, requests: { ...((d || {}).requests || {}), [id]: req } }), "MyApp: cover letter " + label);
      toast("Writing your letter… about 1–2 min");
      clPoll();
    } catch (e) { delete state.clReq[id]; render(); toast("Not saved: " + e.message, true); }
  }
  let clTimer = 0;
  function clPoll() {   // every 15 s while a letter is being written
    clearTimeout(clTimer);
    clTimer = setTimeout(async () => {
      try {
        const [cl, clr] = await Promise.all([GH.readJson(CL_FILE).catch(() => null), GH.readJson(CL_REQ).catch(() => null)]);
        const before = JSON.stringify([state.cl, state.clReq]);
        state.cl = cl || {}; state.clReq = (clr || {}).requests || {};
        if (JSON.stringify([state.cl, state.clReq]) !== before) {
          render();
          const dlg = $("cl-dialog"); if (dlg && dlg.open && dlg.dataset.id) fillCl(dlg.dataset.id);
        }
      } catch {}
      if (Object.keys(state.clReq || {}).length || Object.values((state.cl || {}).status || {}).some(x => x.state === "writing")) clPoll();
    }, 15000);
  }
  function clDialog() {
    let d = $("cl-dialog"); if (d) return d;
    d = document.createElement("dialog"); d.id = "cl-dialog"; d.className = "cl-dialog";
    document.body.appendChild(d);
    d.addEventListener("click", async e => {
      if (e.target === d || e.target.closest("[data-clclose]")) return d.close();
      const id = d.dataset.id, o = state.exp.offers.find(x => x.offer_id === id), name = o ? o.company : "";
      if (e.target.closest("[data-clredo]")) {
        const note = d.querySelector("#cl-note").value.trim(); if (!note) return toast("Write what to change first", true);
        clRequest(id, { note, permanent: d.querySelector("#cl-perm").checked }, "redo " + name); d.close();
      }
      if (e.target.closest("[data-clsend]")) {
        const text = d.querySelector("#cl-text").value.trim(); if (text.length < 200) return toast("Paste the whole offer (description, missions, profile)", true);
        clRequest(id, { text }, "pasted " + name); d.close();
      }
      if (e.target.closest("[data-clpdf]")) {
        const l = clOf(id);
        try { const b = await GH.readBlob("state/cover_letters/" + l.file.replace(/\.docx$/, ".pdf")); window.open(URL.createObjectURL(b), "_blank"); }
        catch { toast("The PDF is still being made (about 1 min after the letter). Try again shortly.", true); }
      }
      if (e.target.closest("[data-clcopy]")) {
        const l = clOf(id); navigator.clipboard.writeText([l.salutation, ...(l.paragraphs || []), l.closing, "Thomas Galoux"].filter(Boolean).join("\n\n")).then(() => toast("Letter copied"));
      }
    });
    return d;
  }
  function fillCl(id) {
    const d = clDialog(), l = clOf(id), o = state.exp.offers.find(x => x.offer_id === id), v = o ? view(o) : {};
    d.dataset.id = id;
    const c = clState(id);
    const head = `<div class="cl-head"><div><div class="company">${esc(v.company || "")}</div><div class="title">${esc(cleanTitle(v.title, v.company))}</div></div><button class="icon-btn" data-clclose title="Close">✕</button></div>`;
    if (!l || c.k === "need_text") {
      const li = /linkedin/.test(hostOf(v.apply_url) || "") || (v.source || "").includes("LinkedIn");
      d.innerHTML = head + `<p class="cl-msg">${esc((c.s && c.s.msg) || "MyApp couldn't read this offer by itself.")}</p>` +
        (li ? `<p class="cl-hint">Easiest: click <b>Open offer ↗</b> and keep the LinkedIn page open a few seconds. Your Safari script reads it and the letter starts by itself.</p>` : "") +
        `<p class="cl-hint">Or paste the whole offer here:</p><textarea id="cl-text" rows="10" placeholder="Paste the offer (title, missions, profile, location, start date…)"></textarea>
        <div class="cl-btns"><button class="btn primary" data-clsend>Write my letter</button></div>`;
      return d;
    }
    const busy = c.k === "writing";
    d.innerHTML = head +
      `<div class="cl-file">${esc(l.file.replace(/\.docx$/, ".pdf"))} · ${esc(fmtDateTime(l.at))}${l.version > 1 ? ` · version ${l.version}` : ""}${l.template ? ` · ${esc(l.template)} template` : ""}</div>` +
      (busy ? `<div class="cl-busy">Rewriting with your note… about 1–2 min</div>` : "") +
      `<div class="cl-letter">${(l.address || []).map(a => `<div class="cl-addr">${esc(a)}</div>`).join("")}` +
      `<p>${esc(l.salutation || "")}</p>${(l.paragraphs || []).map(x => `<p>${esc(x)}</p>`).join("")}<p>${esc(l.closing || "")}</p><p>Thomas Galoux</p></div>` +
      (l.notes ? `<div class="cl-notes"><b>To check:</b> ${esc(l.notes)}</div>` : "") +
      `<div class="cl-btns"><button class="btn primary" data-clpdf>Open PDF</button><button class="btn" data-clcopy>Copy text</button></div>` +
      `<div class="cl-redo"><label for="cl-note"><b>Redo with a note</b></label>
        <textarea id="cl-note" rows="2" placeholder="e.g. shorter · stress my private debt internship · say I'm available from May"></textarea>
        <label class="cl-perm"><input type="checkbox" id="cl-perm"> Apply to all future letters</label>
        <button class="btn" data-clredo ${busy ? "disabled" : ""}>Redo</button></div>`;
    return d;
  }
  function openCl(id) { const d = fillCl(id); if (!d.open) d.showModal(); }
  /* "+ Cover letter": a box with the offer's full text. If MyApp already has it (LinkedIn page you opened, offer page read by your Mac)
     it is already in the box; otherwise paste it. Then your Mac writes the letter with your Cover letter prompt + this text. */
  async function offerTextFor(o) {
    const ids = [o.apply_url || "", ...([].concat(o.source_urls || []))].map(u => (String(u).match(/\/jobs\/view\/(\d+)|currentJobId=(\d+)/) || []).slice(1).find(Boolean)).filter(Boolean);
    for (const f of [...ids.map(i => "li-" + i), o.offer_id]) {
      try { const d = await GH.readJson("state/offer_texts/" + f + ".json"); if (d && (d.t || "").length > 300) return { text: d.t, src: d.src || "the LinkedIn page you opened" }; } catch {}
    }
    return null;
  }
  async function openNewCl(id) {
    const d = clDialog(), o = state.exp.offers.find(x => x.offer_id === id), v = o ? view(o) : {};
    d.dataset.id = id;
    const head = `<div class="cl-head"><div><div class="company">${esc(v.company || "")}</div><div class="title">${esc(cleanTitle(v.title, v.company))}</div></div><button class="icon-btn" data-clclose title="Close">✕</button></div>`;
    d.innerHTML = head + `<p class="cl-hint">Looking for the offer's text…</p>`; if (!d.open) d.showModal();
    const got = o ? await offerTextFor(o) : null;
    const li = /linkedin/.test(hostOf(v.apply_url) || "") || (v.source || "").includes("LinkedIn");
    d.innerHTML = head + (got
      ? `<p class="cl-msg">✓ MyApp has the full offer (${esc(got.src)}). Check it, add anything missing, then write.</p>`
      : `<p class="cl-msg">Paste the whole offer below (missions, profile, team, location, start date). Your letter is written from it and your Cover letter prompt.</p>` +
        (li ? `<p class="cl-hint">Tip: copy it from the LinkedIn offer page (Open offer ↗, select the description, ⌘C).</p>` : "")) +
      `<textarea id="cl-text" rows="14" placeholder="Paste the offer here">${esc(got ? got.text : "")}</textarea>
      <div class="cl-btns"><button class="btn primary" data-clsend>Write my letter</button></div>`;
    const ta = d.querySelector("#cl-text"); if (ta && !got) ta.focus();
  }

  function renderList() {
    const items = sorted(filtered());
    if (!items.length) { $("list").innerHTML = `<div class="empty">Nothing here.</div>`; return; }
    if (state.sort === "newest") { $("list").innerHTML = `<div class="grid">${items.map(card).join("")}</div>`; return; }
    let html = "", band = null;
    for (const v of items) {
      if (v.band !== band) {
        if (band !== null) html += `</div>`;
        band = v.band;
        const n = items.filter(x => x.band === band).length;
        html += `<h2 class="band-head">${esc(BANDS[band] || "")}<span class="range">${BAND_RANGE[band] || ""}</span>` +
                `<span class="count">${n}</span></h2><div class="grid">`;
      }
      html += card(v);
    }
    $("list").innerHTML = html + `</div>`;
  }

  // ------------------------------------------------------------ actions (test, HireVue, assessment centre, interview, offer)
  function openActions() {
    const done = state.overrides._actions || {};
    const all = [...(state.exp.actions || []), ...((state.live || {}).actions || [])];
    const seen = new Set(), byKind = new Map();
    // one card per offer and kind (a reminder = the same test): keep the first, with any deadline found
    all.filter(a => !a.done && !(done[a.action_id] || {}).done && !seen.has(a.action_id) && seen.add(a.action_id))
      .sort((a, b) => (a.received_at || "").localeCompare(b.received_at || ""))
      .forEach(a => { const k = a.offer_id + ":" + a.type, f = byKind.get(k); if (!f) byKind.set(k, { ...a }); else f.deadline = f.deadline || a.deadline; });
    return [...byKind.values()].sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
  }
  function renderActions() {
    const acts = openActions();
    $("nav-actions").textContent = acts.length || "";
    if (!acts.length) { $("actions").innerHTML = ""; return; }
    $("actions").innerHTML = `<h2 class="actions-head">Action needed<span class="count">${acts.length}</span></h2>` +
      `<div class="actions-grid">` + acts.map(a => {
        let dl = `<span class="deadline none">No deadline found, check the e-mail</span>`;
        if (a.deadline) {
          const h = (new Date(a.deadline) - Date.now()) / 3.6e6;
          const left = h < 0 ? "deadline passed" : h < 24 ? `${Math.max(1, Math.round(h))} h left` : `${Math.floor(h / 24)} day${h >= 48 ? "s" : ""} left`;
          dl = `<span class="deadline ${h < 48 ? "urgent" : ""}">Due ${esc(fmtDateTime(a.deadline))} · ${left}</span>`;
        }
        return `<article class="action">
          <div class="action-type">${esc(a.label)}</div>
          <div class="company">${esc(a.company || "Unknown firm")}</div>
          <div class="title">${esc(cleanTitle(a.title, a.company))}</div>
          ${dl}
          <div class="action-btns">
            ${a.email_url ? `<a class="btn ghost" href="${esc(a.email_url)}" target="_blank" rel="noopener">Open e-mail ↗</a>` : ""}
            <button class="btn primary" data-done="${esc(a.action_id)}">Done ✓</button>
          </div>
        </article>`;
      }).join("") + `</div>`;
  }

  function render() { if (!state.exp) return; renderHead(); renderActions(); renderToolbar(); renderList(); }

  // ------------------------------------------------------------ tooltip, toast, events
  function tipHtml(v) {
    const src = SOURCE_LABEL[v.status_source] || v.status_source || "MyOffers bot";
    const ev = (v.status_evidence || "").replace(/^REVIEW:\s*/, "");
    return `<div class="tip-row"><b>Source:</b> ${esc(src)}${v.pending ? " (syncing at the next bot run)" : ""}</div>` +
      (v.status_at ? `<div class="tip-row"><b>Date:</b> ${esc(fmtDate(v.status_at))}</div>` : "") +
      (ev ? `<div class="tip-row">${esc(ev)}</div>` : "") +
      (v.review ? `<div class="tip-row warn">The bot isn't sure which offer this e-mail belongs to. Set the status yourself if it's wrong.</div>` : "") +
      (v.source ? `<div class="tip-row muted">Offer found on ${esc(sourceName(v.source))}</div>` : "");
  }
  function showTip(el) {
    const o = state.exp.offers.find(x => x.offer_id === el.dataset.tip); if (!o) return;
    const t = $("tooltip"); t.innerHTML = tipHtml(view(o)); t.hidden = false;
    const r = el.getBoundingClientRect(), w = t.offsetWidth;
    t.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
    t.style.top = (r.bottom + 8 + window.scrollY) + "px";
  }
  function hideTip() { $("tooltip").hidden = true; }

  let toastTimer;
  function toast(msg, bad) {
    const t = $("toast"); t.textContent = msg; t.className = "toast" + (bad ? " bad" : ""); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), bad ? 6000 : 2200);
  }

  function bind() {
    $("actions").addEventListener("click", e => {
      const b = e.target.closest("[data-done]"); if (!b) return;
      const all = [...(state.exp.actions || []), ...((state.live || {}).actions || [])];
      const a = all.find(x => x.action_id === b.dataset.done);
      // the invitation and its reminders are one card: mark them all done at once
      const ids = a ? [...new Set(all.filter(x => x.offer_id === a.offer_id && x.type === a.type).map(x => x.action_id))] : [b.dataset.done];
      const value = { done: true, set_at: new Date().toISOString() };
      ids.forEach(id => { state.overrides._actions = { ...(state.overrides._actions || {}), [id]: value }; });
      render();
      if (window.__MYAPP_PREVIEW__) return;
      GH.updateJson(OVERRIDES, data => ({ ...data, _actions: { ...(data._actions || {}), ...Object.fromEntries(ids.map(id => [id, value])) } }), `MyApp: ${a ? a.company + " " + a.label : "action"} done`)
        .then(() => toast("Saved ✓")).catch(err => toast("Not saved: " + err.message, true));
    });
    $("tabs").addEventListener("click", e => { const b = e.target.closest("[data-tab]"); if (b) { state.tab = b.dataset.tab; render(); } });
    $("band-filter").addEventListener("click", e => {
      const b = e.target.closest("[data-band]"); if (!b) return;
      state.bands.has(b.dataset.band) ? state.bands.delete(b.dataset.band) : state.bands.add(b.dataset.band); render();
    });
    $("search").addEventListener("input", e => { state.q = e.target.value; renderList(); });
    $("market").addEventListener("change", e => { state.market = e.target.value; render(); });
    $("top-only").addEventListener("change", e => { state.top = e.target.checked; render(); });
    $("sort").addEventListener("change", e => { state.sort = e.target.value; renderList(); });
    $("list").addEventListener("change", e => {
      const s = e.target.closest("[data-status]"); if (!s) return;
      const o = state.exp.offers.find(x => x.offer_id === s.dataset.status);
      save(s.dataset.status, { status: s.value }, `${o ? o.company : ""} → ${STATUS[s.value].label}`);
    });
    $("list").addEventListener("mouseover", e => { const i = e.target.closest("[data-tip]"); if (i) showTip(i); });
    $("list").addEventListener("mouseout", e => { if (e.target.closest("[data-tip]")) hideTip(); });
    $("list").addEventListener("focusin", e => { const i = e.target.closest("[data-tip]"); if (i) showTip(i); });
    $("list").addEventListener("focusout", hideTip);
    $("list").addEventListener("click", e => {
      const i = e.target.closest("[data-tip]"); if (i) { $("tooltip").hidden ? showTip(i) : hideTip(); return; } // tap on iPhone
      const nx = e.target.closest("[data-notint]");
      if (nx) { const o = state.exp.offers.find(x => x.offer_id === nx.dataset.notint); return save(nx.dataset.notint, { status: "not_interested" }, `${o ? o.company : ""} → Not interested`); }
      const ed = e.target.closest("[data-edit]"); if (ed) return openRename(ed.dataset.edit);
      const cv = e.target.closest("[data-clview], [data-clpaste]"); if (cv) return openCl(cv.dataset.clview || cv.dataset.clpaste);
      const cn = e.target.closest("[data-clnew]"); if (cn) return openNewCl(cn.dataset.clnew);
    });
    window.addEventListener("scroll", hideTip, { passive: true });
  }

  function openRename(id) {
    const o = state.exp.offers.find(x => x.offer_id === id); if (!o) return;
    const v = view(o), d = $("rename-dialog");
    $("rename-company").value = v.company; $("rename-title").value = v.title;
    d.returnValue = ""; d.showModal();
    d.onclose = () => {
      if (d.returnValue !== "save") return;
      const company = $("rename-company").value.trim(), title = $("rename-title").value.trim();
      if (company === v.company && title === v.title) return;
      saveIn("_names", id, { company, title, set_at: new Date().toISOString() }, `rename ${company}`);
    };
  }

  let bound = false;
  async function show() {
    if (!bound) { bind(); bound = true; }
    if (!state.exp) $("list").innerHTML = `<div class="empty">Loading…</div>`;
    await load();
    render();
    if (Object.keys(state.clReq || {}).length) clPoll();
  }

  const signature = () => state.exp ? `${state.exp.generated_at}|${state.exp.offers.length}|${JSON.stringify(state.overrides).length}` : "";
  // every minute while MyOffers is on screen: recruiter e-mails your Mac just read (rejection, test, interview…)
  setInterval(async () => {
    if (document.hidden || !state.exp || window.__MYAPP_PREVIEW__ || !location.hash.startsWith("#offers") && location.hash) return;
    try {
      const live = await GH.readJson("state/offers_live.json");
      if (live && JSON.stringify(live) !== JSON.stringify(state.live || {})) { state.live = live; render(); }
    } catch {}
  }, 60000);
  return { show, render, hasData: () => !!state.exp, signature };
})();
