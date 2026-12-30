/* Networking section. Everything is an event attached to a person; NetEngine computes the rest.
   Data (private MyOffers repo):
   - export/networking.json            people, events, firms, network, tasks (from the bot / Excel import)
   - state/networking_overrides.json   what you do in the app: events, new people, edits, settings, advice
   - state/networking_prompts.json     the prompts, with every version
   - state/networking_profiles.json    LinkedIn profile text pasted per person */
const Networking = (() => {
  const DATA = "export/networking.json", OVR = "state/networking_overrides.json",
        PROMPTS = "state/networking_prompts.json", PROFILES = "state/networking_profiles.json", OFFERS = "export/offers.json", INBOX = "state/networking_inbox_mac.json", DRAFTS = "state/networking_drafts.json", DREQ = "state/networking_draft_requests.json", ADVICE = "state/networking_advice.json", THREADS = "state/networking_threads.json", OTHERS = "state/networking_linkedin_others.json", OUTBOX = "state/networking_outbox.json", NOTES = "state/networking_notes.json";
  // links to LinkedIn open in Safari, not in a new MyApp window (a plain link with target _blank, as if you clicked it)
  function openOut(url) { const a = document.createElement("a"); a.href = url; a.target = "_blank"; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove(); }
  const PAGES = [["today", "Today"], ["claude", "Claude's changes"], ["requests", "Requests"], ["replies", "Replies"], ["cold", "Cold messages"],
                 ["calls", "Calls"], ["tasks", "Tasks"], ["advice", "Call advice"], ["network", "People"],
                 ["interview", "Interview questions"], ["retrieve", "Profiles to complete"], ["prompts", "Prompts"], ["stats", "Stats"], ["settings", "Settings"]];
  const KIND = { first: "first_message", followup: "followup", reply: "reply", thanks: "thanks", keep_warm: "keep_warm" };
  const st = { base: null, ov: {}, inbox: null, prompts: null, profiles: null, offers: null, m: null, page: "today", q: "",
               open: null, netTab: "people", stageF: "", promptSel: "first_message", drafts: {} };
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const preview = () => !!window.__MYAPP_PREVIEW_NET__;
  const todayIso = () => preview() ? window.__MYAPP_PREVIEW_NET__.today : NetEngine.isoDay(new Date());
  const nowIso = () => preview() ? window.__MYAPP_PREVIEW_NET__.today + "T" + new Date().toTimeString().slice(0, 5) : new Date().toISOString();
  const fmt = iso => { if (!iso) return ""; const x = new Date(String(iso).length > 10 ? iso : iso + "T12:00"); return isNaN(x) ? iso : x.toLocaleDateString("en-GB", { day: "numeric", month: "short" }); };
  const fmtT = iso => { if (/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""))) return new Date(iso + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) + " (time not set)";
    const x = new Date(iso); return isNaN(x) ? "" : x.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
  const uid = () => "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const searchUrl = name => "https://www.linkedin.com/search/results/people/?keywords=" + encodeURIComponent(name);
  // People page of the firm, already filtered on the role you aim at there: the role of its open offer in MyOffers, else your main track
  const roleWords = t => { t = String(t || "").toLowerCase();
    return /equity research|recherche action|analyste financier actions/.test(t) ? "equity research" : /portfolio|gérant|gerant|gestion/.test(t) ? "portfolio manager"
      : /private debt|dette privée|direct lending/.test(t) ? "private debt" : /credit|crédit/.test(t) ? "credit analyst" : /m&a|fusions|corporate finance/.test(t) ? "M&A"
      : /private equity|capital[- ]investissement|lbo/.test(t) ? "private equity" : /structured|structur|leveraged|acquisition finance/.test(t) ? "structured finance" : /ecm|dcm|capital markets/.test(t) ? "capital markets" : /risk|risque/.test(t) ? "risk" : "analyst"; };
  const aliasMatch = (f, x) => (f.aliases || [f.firm]).some(a => NetEngine.firmMatch(x, a)) || (f.brand && NetEngine.firmMatch(x, f.brand + (f.section === "Asset Management" ? " Asset Management" : "")));
  const firmRole = f => { const o = ((st.offers || {}).offers || []).find(o => o.status === "apply" && aliasMatch(f, o.company)); return roleWords(o ? o.title : f.type); };
  /* "People · analyst" opens LinkedIn already filtered (Current company + Location) when MyApp knows the ids: they are learned
     the first time you filter a people search yourself (your Safari script saves them in state/networking_li_filters.json).
     Filters known ⇒ only the role in the search bar. Not known yet ⇒ "brand section city" in the search bar. */
  const GEO = { Paris: "106383538", Luxembourg: "104042105" };
  const geoOf = city => { if (!city) return ""; const g = Object.entries((st.liFilters || {}).geos || {}).find(([, v]) => NetEngine.norm(String(v.label || "").split(",")[0]) === NetEngine.norm(city));
    return g ? g[0] : GEO[city] || ""; };
  const companyOf = f => { const c = Object.entries((st.liFilters || {}).companies || {}).find(([, v]) => aliasMatch(f, v.label || "")); return c ? c[0] : ""; };
  const peopleUrl = f => {
    const kw = firmRole(f), geo = geoOf(f.city), comp = companyOf(f), S = "https://www.linkedin.com/search/results/people/?";
    const facet = (k, v) => v ? "&" + k + "=" + encodeURIComponent(JSON.stringify([v])) : "";
    if (comp) return S + "keywords=" + encodeURIComponent(kw) + "&origin=FACETED_SEARCH" + facet("geoUrn", geo) + facet("currentCompany", comp);
    if (f.linkedin) return f.linkedin.replace(/\/$/, "") + "/people/?keywords=" + encodeURIComponent(kw);
    const words = [f.brand || f.firm, f.section, geo ? "" : f.city].filter(Boolean).join(" ");
    return S + "keywords=" + encodeURIComponent(words) + (geo ? "&origin=FACETED_SEARCH" + facet("geoUrn", geo) : "");
  };
  const peopleTip = f => companyOf(f) ? `Opens already filtered: ${firmRole(f)} · current company · ${f.city}` : `Search: ${[f.brand, f.section, geoOf(f.city) ? "" : f.city].filter(Boolean).join(" ")}${geoOf(f.city) ? " · location " + f.city : ""}. Filter once by Current company: MyApp remembers it.`;
  const profileUrl = p => p.linkedin || searchUrl(p.name.replace(/\(.*?\)/g, "").trim() + (p.firm ? " " + p.firm : ""));
  const CH = { linkedin: "LinkedIn", whatsapp: "WhatsApp", sms: "SMS", imessage: "iMessage", email: "E-mail", phone: "Phone" };

  // ------------------------------------------------------------ data
  async function load() {
    const inj = window.__MYAPP_PREVIEW_NET__;
    // your day (classes, exams, calls, fixed blocks), shown on the right of Today and Calls
    [st.plan, st.tt, st.tdState] = await Promise.all(["state/day_plan.json", "state/timetable.json", "state/todo_state.json"].map(f => GH.readJson(f).catch(() => null)));
    if (inj) { Object.assign(st, { notes: inj.notes || [], advice: inj.advice || null, base: inj.base, ov: inj.ov || {}, prompts: inj.prompts, profiles: inj.profiles || {}, offers: inj.offers, inbox: inj.inbox || null, ai: inj.ai || {}, threads: inj.threads || {}, others: inj.others || {}, offerOv: inj.offerOv || {}, liFilters: inj.liFilters || {} });
      [st.appliedList, st.careers] = await Promise.all([GH.readJson("state/applied.json").catch(() => []), GH.readJson("state/detect.json").catch(() => ({}))]); return model(); }
    st.loadedAt = Date.now();
    let [base, ov, prompts, offers, inbox, aid, prof, adv] = await Promise.all([GH.readJson(DATA), GH.readJson(OVR), GH.readJson(PROMPTS), GH.readJson(OFFERS), GH.readJson(INBOX).catch(() => null), GH.readJson(DRAFTS).catch(() => null), GH.readJson(PROFILES).catch(() => null), GH.readJson(ADVICE).catch(() => null)]);
    [st.threads, st.others] = await Promise.all([GH.readJson(THREADS).catch(() => null), GH.readJson(OTHERS).catch(() => null)]);
    st.threads = st.threads || {}; st.others = st.others || {};
    // conversations seen live that the Mac hasn't filed yet stay on screen
    Object.entries(st.threadMem || {}).forEach(([id, t]) => { if ((t.at || "") > ((st.threads[id] || {}).at || "")) st.threads[id] = t; });
    if (!base) throw new Error("export/networking.json not found yet.");
    if ((base.schema_version || 1) < 2) throw new Error("The networking data is in the old format. It needs a re-import (schema 2).");
    // live messages seen in the last minutes that the Mac hasn't filed yet stay on screen
    const filed = new Set(((inbox || {}).events || []).map(e => e.id)), keep = (st.liveMem || []).filter(e => !filed.has(e.id) && Date.now() - new Date(e.at) < 864e5);
    if (keep.length) inbox = { ...(inbox || {}), events: [...((inbox || {}).events || []), ...keep] };
    Object.assign(st, { base, ov: ov || {}, prompts: prompts || { prompts: [] }, offers, inbox, ai: cleanAi((aid || {}).drafts || {}), profiles: prof || {}, advice: adv });
    st.notes = ((await GH.readJson(NOTES).catch(() => null)) || {}).notes || [];
    st.offerOv = (await GH.readJson("state/overrides.json").catch(() => null)) || {};
    st.liFilters = (await GH.readJson("state/networking_li_filters.json").catch(() => null)) || {};
    [st.appliedList, st.careers] = await Promise.all([GH.readJson("state/applied.json").catch(() => []), GH.readJson("state/detect.json").catch(() => ({}))]);
    st.lastOv = clone(st.ov);
    persistAuto();
    model();
  }
  // the name on their LinkedIn profile wins over the Excel one ("Duong Do" → "Camille Do"); the old name stays searchable
  const nameKey = x => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "");
  function model() {
    st.m = NetEngine.build(st.base, st.ov, st.offers, todayIso(), st.inbox, st.threads, st.others, st.advice);
    if (st.profiles) st.m.P.forEach(p => { const t = (st.profiles[p.id] || {}).text; if (!t) return;
      const n = String(t).split("\n").map(x => x.trim()).find(Boolean) || "";
      const toks = x => String(x).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z]+/).filter(Boolean);
      const core = String(p.name).split(/,|\s[-–(]|\(/)[0].trim(), oldT = new Set(toks(p.name));
      // only when LinkedIn brings a real new word and nothing gets shorter: "Duong Do" → "Camille Do", "Ouanis Z." → "Ouanis Zouhair"; never "Louis Marie" → "Louis M"
      if (n && n.length <= 40 && /^[\p{L}' .-]+$/u.test(n) && nameKey(n) !== nameKey(p.name) && n.length >= core.length && toks(n).some(w => w.length > 1 && !oldT.has(w))) { p.aka = p.name; p.name = n; } });
    return st.m;
  }

  /* Writes are queued so two quick clicks never overwrite each other. */
  let chain = Promise.resolve();
  function save(path, mutate, label, rollback) {
    if (preview()) return;
    if (path === OVR && !/^undo/.test(label || "")) remember(label);
    chain = chain.then(() => GH.updateJson(path, mutate, "MyApp: " + label)).catch(e => { if (rollback) rollback(); render(); toast("Not saved: " + e.message); });
    // a call booked, moved, done or missed here changes your calendar: MyCalendar and Apple Calendar follow at once
    if (path === OVR && typeof Todo !== "undefined") chain = chain.then(() => Todo.touch()).catch(() => {});
  }

  /* Numbers and e-mails read in messages are written onto the person once, so your Mac can use them too
     (Contacts, WhatsApp / iMessage / e-mail matching). ✕ next to the number removes it again. */
  function persistAuto() {
    if (preview() || !st.m || !st.m.auto) return;
    const ppl = {}, add = {};
    st.m.auto.filter(x => ["phone", "email"].includes(x.kind)).forEach(x => {
      const isNew = !!(st.ov.people_new || {})[x.pid], cur = isNew ? st.ov.people_new[x.pid] : (st.ov.people || {})[x.pid] || {};
      if (cur[x.kind]) return;
      (isNew ? add : ppl)[x.pid] = { ...((isNew ? add : ppl)[x.pid] || cur), [x.kind]: x.value };
    });
    if (!Object.keys(ppl).length && !Object.keys(add).length) return;
    st.ov.people = { ...(st.ov.people || {}), ...ppl }; st.ov.people_new = { ...(st.ov.people_new || {}), ...add }; st.lastOv = clone(st.ov);
    save(OVR, d => {
      const P = { ...(d.people || {}) }, N = { ...(d.people_new || {}) };
      Object.entries(ppl).forEach(([id, v]) => { P[id] = { ...(P[id] || {}), phone: (P[id] || {}).phone || v.phone, email: (P[id] || {}).email || v.email }; if (!P[id].phone) delete P[id].phone; if (!P[id].email) delete P[id].email; });
      Object.entries(add).forEach(([id, v]) => { if (N[id]) N[id] = { ...N[id], phone: N[id].phone || v.phone || "", email: N[id].email || v.email || "" }; });
      return { ...d, people: P, people_new: N };
    }, "undo-free: contact details from messages");
  }

  /* ---- Undo (⌘Z or the Undo button): every change to your networking data can be reversed, last first.
     Each change is stored as its exact opposite, so undoing never erases what the Mac or Claude added meanwhile. */
  const clone = o => JSON.parse(JSON.stringify(o || {}));
  const undoStack = [];
  st.lastOv = null;
  function diffOv(prev, cur) {
    const inv = [];
    new Set([...Object.keys(prev), ...Object.keys(cur)]).forEach(k => {
      const a = prev[k], b = cur[k];
      if (JSON.stringify(a) === JSON.stringify(b)) return;
      if (Array.isArray(a) || Array.isArray(b)) {
        const A = a || [], B = b || [], idOf = x => (x && typeof x === "object") ? x.id : JSON.stringify(x);
        const ia = new Set(A.map(idOf)), ib = new Set(B.map(idOf));
        inv.push({ k, type: "list", added: B.filter(x => !ia.has(idOf(x))).map(idOf), removed: A.filter(x => !ib.has(idOf(x))) });
      } else if (a && b && typeof a === "object" && typeof b === "object") {
        const sub = {};
        new Set([...Object.keys(a), ...Object.keys(b)]).forEach(j => { if (JSON.stringify(a[j]) !== JSON.stringify(b[j])) sub[j] = a[j] === undefined ? { del: true } : { val: a[j] }; });
        inv.push({ k, type: "map", sub });
      } else inv.push({ k, type: "val", val: a });
    });
    return inv;
  }
  function applyInv(d, inv) {
    d = { ...d };
    inv.forEach(x => {
      if (x.type === "list") {
        const idOf = v => (v && typeof v === "object") ? v.id : JSON.stringify(v), gone = new Set(x.added);
        const keep = (d[x.k] || []).filter(v => !gone.has(idOf(v))), have = new Set(keep.map(idOf));
        d[x.k] = [...keep, ...x.removed.filter(v => !have.has(idOf(v)))];
      } else if (x.type === "map") {
        const m = { ...(d[x.k] || {}) };
        Object.entries(x.sub).forEach(([j, v]) => { if (v.del) delete m[j]; else m[j] = v.val; });
        d[x.k] = m;
      } else if (x.val === undefined) delete d[x.k]; else d[x.k] = x.val;
    });
    return d;
  }
  function remember(label) {
    if (!st.lastOv) { st.lastOv = clone(st.ov); return; }
    const inv = diffOv(st.lastOv, st.ov);
    st.lastOv = clone(st.ov);
    if (!inv.length) return;
    undoStack.push({ inv, label: label || "last change", at: Date.now() });
    if (undoStack.length > 30) undoStack.shift();
    showUndo(label);
  }
  function showUndo(label) {
    let b = document.getElementById("undo-bar");
    if (!b) {
      b = document.createElement("div"); b.id = "undo-bar";
      b.style.cssText = "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:9999;background:#22313f;color:#fff;border-radius:12px;padding:9px 12px 9px 16px;display:flex;gap:14px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,.25);font-size:14px";
      document.body.appendChild(b);
      b.addEventListener("click", e => { if (e.target.closest("[data-undo]")) undo(); });
    }
    b.innerHTML = `<span>${esc(String(label || "Change saved").replace(/^MyApp: /, ""))}</span><button data-undo class="btn mini" style="background:#fff;color:#22313f">Undo ⌘Z</button>`;
    b.hidden = false; clearTimeout(showUndo.t); showUndo.t = setTimeout(() => (b.hidden = true), 8000);
  }
  function undo() {
    const u = undoStack.pop();
    if (!u) return toast("Nothing to undo", false);
    st.ov = applyInv(st.ov, u.inv); st.lastOv = clone(st.ov); model(); render();
    if (!$("person-wrap").hidden && $("person").dataset.pid) openPerson($("person").dataset.pid);
    const b = document.getElementById("undo-bar"); if (b) b.hidden = true;
    toast("Undone: " + u.label, true);
    save(OVR, d => applyInv(d, u.inv), "undo " + u.label);
  }
  document.addEventListener("keydown", e => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
    if (document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName)) return;   // ⌘Z inside a text box stays a text undo
    if (!location.hash.startsWith("#networking")) return;
    e.preventDefault(); undo();
  });
  function addEvents(list, label) {
    st.ov.events = [...(st.ov.events || []), ...list]; model(); render();
    save(OVR, d => ({ ...d, events: [...(d.events || []), ...list] }), label,
      () => { const ids = new Set(list.map(e => e.id)); st.ov.events = st.ov.events.filter(e => !ids.has(e.id)); model(); });
  }
  const ev = (person, type, extra = {}) => ({ id: uid(), person, type, at: nowIso(), source: "app", ...extra });
  function setOv(key, id, value, label) {
    st.ov[key] = { ...(st.ov[key] || {}), [id]: value }; model(); render();
    save(OVR, d => ({ ...d, [key]: { ...(d[key] || {}), [id]: value } }), label);
  }
  function patchPerson(id, patch, label) {
    const isNew = !!(st.ov.people_new || {})[id];
    if (isNew) setOv("people_new", id, { ...st.ov.people_new[id], ...patch }, label);
    else setOv("people", id, { ...((st.ov.people || {})[id] || {}), ...patch }, label);
  }
  function newPerson(p, events, label) {
    st.ov.people_new = { ...(st.ov.people_new || {}), [p.id]: p };
    st.ov.events = [...(st.ov.events || []), ...events]; model(); render();
    save(OVR, d => ({ ...d, people_new: { ...(d.people_new || {}), [p.id]: p }, events: [...(d.events || []), ...events] }), label);
  }
  const idFromUrl = url => { const m = String(url).match(/linkedin\.com\/in\/([^/?#]+)/i); return m ? "li-" + decodeURIComponent(m[1]).toLowerCase() : null; };
  const nameFromUrl = url => { const m = String(url).match(/\/in\/([^/?#]+)/); return m ? decodeURIComponent(m[1]).replace(/-[0-9a-f]{5,}$/i, "").split("-").filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(" ") : ""; };
  const person = id => st.m.P.find(p => p.id === id);

  /* Older drafts may hold a code fence (```tu) and Claude's JSON after the message: keep only the message, and the tu/vous it really uses */
  function cleanAi(all) {
    const out = {};
    Object.entries(all || {}).forEach(([k, d]) => {
      if (!d || d.no_reply) { out[k] = d; return; }
      let t = String(d.text || ""), form = d.form;
      const js = t.search(/\n\s*\{\s*"text"\s*:/); if (js > 0) t = t.slice(0, js);
      const fence = t.match(/^```(tu|vous|en)\b/); if (fence) form = fence[1];
      t = t.split("\n").filter(l => !/^\s*```/.test(l)).join("\n").trim();
      if (!fence && /\b(tu|te|toi|ton|ta|tes)\b/i.test(t) && !/\b(vous|votre|vos)\b/i.test(t)) form = "tu";
      out[k] = { ...d, text: t, form };
    });
    return out;
  }
  // interviews to date, without the ones you removed (✕ here or in MyOffers → Action needed)
  const ivList = () => { const rm = st.ov.iv_removed || {}, acts = (st.offerOv || {})._actions || {};
    const wrongOffer = new Set(((st.offers || {}).actions || []).filter(x => (acts[x.action_id] || {}).wrong).map(x => x.offer_id));
    return (st.m.today.interviews || []).filter(x => !rm[x.offer.offer_id] && !wrongOffer.has(x.offer.offer_id)); };
  // ------------------------------------------------------------ message drafts
  function promptOf(id) { const p = (st.prompts.prompts || []).find(x => x.id === id); return p ? p.versions[p.versions.length - 1].text : ""; }
  // the best Claude draft for this person and kind: the scheduled / API draft for this exact situation,
  // or a newer one rewritten from your note or comment
  function bestAi(p, kind) {
    if (/^task_/.test(kind)) return (st.ai || {})[p.id + ":" + kind] || null;
    const dk = p.st && NetEngine.draftKey(p);
    let ai = dk && dk.split(":")[1] === kind && (st.ai || {})[dk];
    if (!ai && dk && kind === "thanks") {          // one thank-you per call: accept the latest one written after the recap
      const rc = recapsOf(p)[0];
      ai = Object.entries(st.ai || {}).filter(([k, v]) => k.startsWith(p.id + ":thanks:") && rc && (v.at || "") >= rc.at).map(([, v]) => v).sort((a, b) => (b.at || "").localeCompare(a.at || ""))[0];
    }
    const nd = (st.ai || {})[p.id + ":" + kind + ":note"];
    if (nd && (nd.at || "") > ((p.st.s.lastContact || {}).at || "") && (!ai || (nd.at || "") > (ai.at || ""))) ai = nd;
    return ai && !ai.no_reply ? ai : null;
  }
  const draftSlot = (p, kind) => { const dk = p.st && NetEngine.draftKey(p); return dk && dk.split(":")[1] === kind ? dk : p.id + ":" + kind + ":note"; };
  function draftFor(p, kind, form) {
    const key = p.id + ":" + kind, ai = bestAi(p, kind), c = st.drafts[key];
    const fromNote = ai && ai.by === "claude-note";
    const fresh = ai && (!c || !c.ai || c.ai.at !== ai.at);          // a Claude draft this composer hasn't shown yet
    // a new Claude draft replaces what's on screen, unless you edited it yourself (a draft rewritten from your comment always wins)
    if (fresh && (!c || c.text === c.original || fromNote) && (!form || !c || form === ai.form || fromNote))
      return (st.drafts[key] = { form: ai.form || form || NetEngine.form(p), text: ai.text, original: ai.text, ai });
    if (c && (!form || c.form === form)) return c;
    if (ai && form === ai.form) return (st.drafts[key] = { form, text: ai.text, original: ai.text, ai });
    form = form || NetEngine.form(p);
    if (/^task_/.test(kind)) { const text = form === "en" ? `Hello ${p.name.split(" ")[0]},\n\n\n\nBest regards,\nThomas Galoux` : `Bonjour ${form === "tu" ? p.name.split(" ")[0] : (p.civility || "") + " " + p.name.split(" ").slice(-1)[0]},\n\n\n\nBonne journée,\nThomas Galoux`;
      return (st.drafts[key] = { form, text: text.replace("Bonjour  ", "Bonjour "), original: text }); }
    const t = NetEngine.templates(promptOf(KIND[kind]));
    const tpl = t[form] || t.vous || t.tu || Object.values(t)[0] || "";
    const text = NetEngine.fill(tpl, p);
    return (st.drafts[key] = { form, text, original: text });
  }
  /* ---- Sending from MyApp. iMessage: sent by your Mac (20 s to cancel). WhatsApp / e-mail: the app opens with the text ready,
     you press Enter / Send. LinkedIn: the text is copied and the conversation opens, you press ⌘V then Enter (nothing types in LinkedIn for you).
     In every case MyApp sees the sent message by itself afterwards (Mac reads WhatsApp/iMessage; Safari reads the LinkedIn conversation). */
  const intl = ph => { let d = String(ph || "").replace(/[^\d+]/g, ""); if (d.startsWith("00")) d = "+" + d.slice(2); if (/^0\d{9}$/.test(d)) d = "+33" + d.slice(1); return d; };
  function liUrl(p, kind) {
    const th = (st.threads || {})[p.id], lr = p.st.s.lastRecv;
    return (th && th.thread) || (lr && lr.thread_url) || (["first", "followup"].includes(kind) ? profileUrl(p) : "https://www.linkedin.com/messaging/");
  }
  // one Send button: the channels, the recommended one first (the one you use most with them); a channel you can't use is greyed
  // WhatsApp / iMessage / e-mail: your Mac sends it (20 s to cancel). LinkedIn: copied + the conversation opens (you paste, nothing automatic)
  const mobileOf = p => { const ph0 = intl(p.phone); return ph0 && !/^\+33[1-59]/.test(ph0) ? ph0 : ""; };
  const defSubject = (p, kind) => kind === "thanks" ? "Merci · Thomas Galoux" : "Thomas Galoux · MSc FMI SKEMA";
  function sendMenu(p, ch) {
    const ph = mobileOf(p), rec = ch === "sms" ? "imessage" : ch;
    const opts = [
      { k: "whatsapp", act: "send-wa", label: "WhatsApp", ok: !!ph, how: "sent at once", no: "no mobile number" },
      { k: "imessage", act: "send-im", label: "iMessage", ok: !!ph, how: "sent at once", no: "no mobile number" },
      { k: "email", act: "send-em", label: "E-mail", ok: !!p.email, how: "sent at once", no: "no address yet" },
      { k: "linkedin", act: "send-li", label: "LinkedIn", ok: true, how: "copies and opens your conversation", no: "" }];
    const r = opts.find(o => o.k === rec && o.ok) || opts.find(o => o.k === "linkedin");
    const list = [r, ...opts.filter(o => o !== r)];
    return `<details class="sendm"><summary class="btn primary">Send</summary><div class="sendm-list">${list.map(o => o.ok
      ? `<button class="sm-o ${o === r ? "rec" : ""}" data-act="${o.act}"><b>${o.label}</b><span>${o === r ? "Recommended · " : ""}${o.how}</span></button>`
      : `<div class="sm-o off"><b>${o.label}</b><span>${o.no}</span></div>`).join("")}</div></details>`;
  }
  function queueOut(p, text, kind, channel, subject) {
    const to = channel === "email" ? p.email : intl(p.phone), lab = { imessage: "iMessage", whatsapp: "WhatsApp", email: "E-mail" }[channel];
    const item = { id: uid(), channel, person: p.id, name: p.name, to, text, kind, at: nowIso(), ...(subject ? { subject } : {}) };
    save(OUTBOX, d => ({ ...(d || {}), items: [...((d && d.items) || []), item] }), lab + " to " + p.name);
    addEvents([ev(p.id, "copied", { kind, text, channel })], "queued " + lab);
    showUndo(lab + " to " + p.name + " leaves in 20 s");
    const b = document.getElementById("undo-bar");
    b.querySelector("[data-undo]").outerHTML = `<button class="btn mini" data-cancelsend="${esc(item.id)}" style="background:#fff;color:#22313f">Cancel sending</button>`;
  }
  function queueIMessage(p, text, kind) { return queueOut(p, text, kind, "imessage");
    const item = { id: uid(), person: p.id, name: p.name, to: intl(p.phone), text, kind, at: nowIso() };
    save(OUTBOX, d => ({ ...(d || {}), items: [...((d && d.items) || []), item] }), "iMessage to " + p.name);
    addEvents([ev(p.id, "copied", { kind, text, channel: "imessage" })], "queued iMessage");
    let b = document.getElementById("undo-bar");
    showUndo("iMessage to " + p.name + " leaves in 20 s");
    b = document.getElementById("undo-bar");
    b.querySelector("[data-undo]").outerHTML = `<button class="btn mini" data-cancelsend="${esc(item.id)}" style="background:#fff;color:#22313f">Cancel sending</button>`;
  }
  document.addEventListener("click", e => {
    const c = e.target.closest("[data-cancelsend]"); if (!c) return;
    const id = c.dataset.cancelsend;
    save(OUTBOX, d => ({ ...(d || {}), items: ((d && d.items) || []).filter(x => x.id !== id) }), "cancel iMessage");
    document.getElementById("undo-bar").hidden = true; toast("Cancelled: nothing was sent", true);
  });
  function composer(p, kind, task) {
    const prev = st.drafts[p.id + ":" + kind];
    const d = draftFor(p, kind, prev ? prev.form : null) ;
    const form = d.form || NetEngine.form(p);
    const miss = NetEngine.unresolved(d.text);
    const ch = task ? (task.kind === "email" && p.email ? "email" : p.st.bestChannel) : kind === "reply" || kind === "keep_warm" ? p.st.bestChannel : "linkedin";
    const lr = p.st.s.lastRecv;
    const theirs = kind !== "reply" || !lr ? "" : lr.text ? `<div class="their"><span>${esc(CH[lr.channel] || "")} · ${fmtT(lr.at)}</span>${esc(lr.text)}</div>`
      : lr.digest ? `<div class="their"><span>LinkedIn · ${fmtT(lr.at)}</span>LinkedIn's e-mail doesn't include the text. <a href="${esc(lr.thread_url || "https://www.linkedin.com/messaging/")}" target="_blank" rel="noopener">Open the conversation ↗</a></div>` : "";
    const rc = kind === "thanks" ? recapsOf(p)[0] : null;
    void recapThanks; const recapBox = "" && rc ? `<div class="their rc-remind"><span>From the call recap · ${fmt(rc.at)}</span>${recapKeys(rc.text).slice(0, 3).map(k => "• " + esc(k)).join("<br>")}${recapThanks(rc.text) ? `<details><summary>Thank-you in the recap (section B)</summary><div class="rc-p" style="white-space:pre-wrap">${esc(recapThanks(rc.text))}</div></details>` : ""}</div>` : "";
    const taskBox = "" && task ? `<div class="their"><span>Task${task.src === "call" ? " from your call" : task.src === "conversation" ? " from your conversation" : ""}</span>${esc(task.text)}${task.why ? `<br><span class="muted">${esc(task.why)}</span>` : ""}</div>` : "";
    const dk0 = NetEngine.draftKey(p), noRep = kind === "reply" && dk0 && (st.ai || {})[dk0] && (st.ai || {})[dk0].no_reply ? (st.ai || {})[dk0] : null;
    const noRepBox = noRep ? `<div class="their rc-remind"><span>Claude · no reply needed</span>${esc(noRep.why || "Their message closes the exchange.")}<div class="comp-btns"><span class="grow"></span><button class="btn mini primary" data-act="handled">No reply needed ✓</button></div></div>` : "";
    const coldAsk = ["first", "followup"].includes(kind) && asked.has(dk0 || "");
    return `<div class="composer" data-pid="${esc(p.id)}" data-kind="${kind}"${task ? ` data-task-id="${esc(task.id)}"` : ""}>${theirs}${noRepBox}${recapBox}${taskBox}
      ${(task && !d.ai) || noteWaiting(p, kind) || asked.has(dk0 || "") ? `<div class="comp-wait">Claude is writing this message (about a minute)…</div>` : ""}
      ${ch === "email" || (task && task.kind === "email") ? `<input class="comp-subj" placeholder="Subject" value="${esc(d.subject || defSubject(p, kind))}">` : ""}
      <textarea class="comp-text" rows="${Math.min(22, d.text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 78)), 1))}">${esc(d.text)}</textarea>
      ${miss.length ? `<div class="comp-miss">To fill: ${miss.map(esc).join(" · ")}</div>` : ""}
      ${noteWaiting(p, kind) ? `<div class="note-wait">Claude is rewriting this message from your comment…</div>` : ""}
      <form class="note-form comment" data-notefor="${esc(p.id)}" data-notekind="${kind}" hidden><textarea name="text" rows="2" placeholder="What's wrong? e.g. He speaks English, write it in English · Mention that we met at his presentation in Mr. Wuh's course" required></textarea>
        <div class="comp-btns"><span class="muted small">Claude rewrites the message and updates the card (about a minute)</span><span class="grow"></span><button class="btn mini primary">Send to Claude</button></div></form>
      <div class="comp-btns">
        <details class="cmore"><summary title="More">···</summary><div class="cmore-list">
          ${["tu", "vous", "en"].map(f => `<button class="${form === f ? "on" : ""}" data-form="${f}">${f === "en" ? "English" : f === "tu" ? "Tutoyer" : "Vouvoyer"}</button>`).join("")}
          <button data-notecomment="${esc(p.id)}:${kind}">Tell Claude what to change</button>
          ${kind === "reply" ? `<button data-act="handled">No reply needed</button>` : ""}
          <button data-act="sent" data-ch="${esc(ch)}">Already sent</button></div></details>
        <span class="grow"></span>
        ${sendMenu(p, ch)}
      </div></div>`;
  }

  // ------------------------------------------------------------ building blocks
  const card = (title, count, body, cls = "") => count === 0 && /class="empty-s"/.test(body) && body.length < 400
    ? `<div class="net-empty-line">✓ <b>${title}</b> · ${body.replace(/<[^>]+>/g, "")}</div>`
    : `<section class="net-card ${cls}">${title ? `<h3>${title}${count !== null && count !== undefined ? `<span class="count">${count}</span>` : ""}</h3>` : ""}${body}</section>`;
  const empty = t => `<div class="empty-s">${t}</div>`;
  const when = due => { const T = todayIso(); return !due ? "" : due < T ? `<span class="late">${NetEngine.diff(due, T)} d late</span>` : due === T ? `<span class="due">today</span>` : `<span class="soon">${fmt(due)}</span>`; };
  const pname = p => `<a class="pname" data-person="${esc(p.id)}">${esc(p.name)}</a>`;
  const prow = (p, sub, side = "", key = "") => `<div class="row ${st.open === key ? "is-open" : ""}"><div class="row-main click" data-person="${esc(p.id)}"><div class="row-title">${pname(p)}${p.firm || p.title ? ` <span class="muted">· ${esc(p.firm || p.title)}</span>` : ""}</div>${sub ? `<div class="row-sub">${sub}</div>` : ""}</div><div class="row-side">${side}</div></div>`;
  const writeBtn = (p, kind, label = "Write") => { const k = p.id + ":" + kind; return `<button class="btn mini ${st.open === k ? "" : "primary"}" data-open="${esc(k)}">${st.open === k ? "Close" : label}</button>`; };
  const REASONS = [["friend", "Friend"], ["classmate", "Classmate"], ["family", "Family"], ["elsewhere", "Handled elsewhere (call, WhatsApp…)"],
                   ["finished", "Conversation finished"], ["not relevant", "Not relevant for my search"]];
  const needBtn = (p, task) => { const k = p.id + ":" + task + ":skip"; return `<button class="btn mini ghost" data-open="${esc(k)}">${st.open === k ? "Close" : "No need"}</button>`; };
  const needForm = (p, task) => `<form class="noneed" data-pid="${esc(p.id)}" data-skiptask="${task}">
      <div class="noneed-q">Why no ${task === "reply" || task === "talking" ? "reply" : "message"} to ${esc(p.name)}?</div>
      <div class="chips">${REASONS.map(([v, l]) => `<label class="chip"><input type="radio" name="reason" value="${esc(v)}"><span>${esc(l)}</span></label>`).join("")}</div>
      <div class="ai-line"><span class="ai-badge">Claude · AI</span><textarea name="text" rows="2" placeholder="Tell Claude (optional): e.g. reach him again in 2 months"></textarea></div>
      <div class="comp-btns">${tip("One click on a reason saves it (write to Claude first if you want). Friend, classmate, family and \"not relevant\" stop all reminders. What you write goes to Claude: \"reach him in 2 months\" sets the date on his card, and that day a message based on your conversation is ready.")}<span class="grow"></span><button class="btn mini ghost">Send to Claude only</button></div></form>`;
  // ✕ on a referred person: why no request (one click saves)
  const REF_REASONS = [["withdrew", "I withdrew my request (LinkedIn: wait 3 weeks)"], ["elsewhere", "Contacted another way (e-mail, call…)"], ["not relevant", "Not relevant anymore"], ["wrong", "Wrong person / can't find them"]];
  const refForm = p => `<form class="noneed refx" data-pid="${esc(p.id)}">
      <div class="noneed-q">Why no request to ${esc(p.name)}?</div>
      <div class="chips">${REF_REASONS.map(([v, l]) => `<label class="chip"><input type="radio" name="reason" value="${esc(v)}"><span>${esc(l)}</span></label>`).join("")}</div>
      <textarea name="text" rows="2" placeholder="Details (optional): saved in the contact card"></textarea>
      <div class="comp-btns"><span class="muted small">One click on a reason saves it. ⌘Z undoes.</span><span class="grow"></span><button class="btn mini ghost">Save text only</button></div></form>`;
  /* What Claude lacks to do a good job for this person, with the one-click fix. A row with a need turns red. */
  const hasProfile = p => !st.profiles || (st.profiles[p.id]?.text || "").length >= 800;
  function needs(p, kind) {
    const out = [], miss = ((st.ov.reader_missing || {})[p.id]) || [], s = p.st.s || {};
    const fixProfile = { what: "their LinkedIn profile (experience)", btn: `<button class="btn mini need-fix" data-out="${esc(profileUrl(p))}">Open profile ↗</button>` };
    const fixConv = { what: "their full message", btn: `<button class="btn mini need-fix" data-out="${esc(liUrl(p, "reply"))}">Open conversation ↗</button>` };
    if (["first", "followup", "reply", "keep_warm", "call"].includes(kind) && !hasProfile(p)) out.push(fixProfile);
    if (kind === "reply" && ((s.lastRecv && !s.lastRecv.text) || miss.includes("message"))) out.push(fixConv);
    if (kind === "thanks" && !recapsOf(p).length) out.push({ what: "the call recap", btn: `<button class="btn mini need-fix" data-person="${esc(p.id)}">Add the recap</button>` });
    if (kind === "call" && s.callBooked && !p.phone && !/linkedin|teams|zoom|meet|whatsapp/i.test(s.callBooked.format || "") && (miss.includes("phone") || /t[ée]l[ée]phone|phone|appel/i.test(s.callBooked.format || "")))
      out.push({ what: "their phone number", btn: `<button class="btn mini need-fix" data-person="${esc(p.id)}">Add the number</button>` });
    return out;
  }
  // what Claude lacks: a small tag + the fix button; the whole row turns red only when it's urgent (late reply, call today)
  const redden = (html, nd, urgent) => !nd.length ? html : html.replace('class="row ', urgent ? 'class="row need ' : 'class="row needsoft ')
    .replace('<div class="row-side">', `<div class="row-side">${nd.map(n => n.btn).join("")}`)
    .replace('</div></div><div class="row-side">', `<div class="need-line">Claude needs ${nd.map(n => esc(n.what)).join(" and ")}</div></div></div><div class="row-side">`);
  const msgRow = (p, kind, sub, task = kind) => {
    const k = p.id + ":" + kind, ks = p.id + ":" + task + ":skip";
    return redden(prow(p, sub, (kind === "first" ? "" : when(p.st.due)) + needBtn(p, task) + writeBtn(p, kind), st.open === ks ? ks : k), needs(p, kind), kind === "reply" && p.st.due && p.st.due < todayIso()) + (st.open === k ? composer(p, kind) : "") + (st.open === ks ? needForm(p, task) : "");
  };
  const kpi = (label, val, sub = "", cls = "") => `<div class="kpi ${cls}"><div class="kpi-label">${label}</div><div class="kpi-val">${val}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ""}</div>`;
  const gauge = (n, max) => { const pct = Math.min(100, Math.round(100 * n / max)); return `<div class="gauge"><i style="width:${pct}%" class="${pct >= 90 ? "hot" : ""}"></i></div>`; };
  function counters() {
    const c = st.m.counters, S = st.m.S;
    return `<div class="kpis four">
      <div class="kpi"><div class="kpi-label">Requests today</div><div class="kpi-val">${c.reqToday}<span>/ ${S.requestsDayMax}</span></div>${gauge(c.reqToday, S.requestsDayMax)}<div class="kpi-sub">${c.reqLeft} more allowed today</div></div>
      <div class="kpi"><div class="kpi-label">Requests, 7 days</div><div class="kpi-val">${c.req7d}<span>/ ${S.requests7dMax}</span></div>${gauge(c.req7d, S.requests7dMax)}<div class="kpi-sub">rolling week</div></div>
      <div class="kpi"><div class="kpi-label">LinkedIn messages today</div><div class="kpi-val">${c.sentToday}<span>/ ${S.messagesDayMax}</span></div>${gauge(c.sentToday, S.messagesDayMax)}<div class="kpi-sub">${c.msgLeft} left</div></div>
      ${kpi("Calls booked", st.m.P.filter(p => p.st.stage === "call").length)}
    </div>`;
  }
  // a firm of the day: name, team and city; how many requests are pending; click the card = LinkedIn people, already filtered
  function firmBlock(f) {
    const key = "firm:" + f.firm_id, pend = f.at.filter(p => /request|pending|invit/i.test(p.st.stage + " " + p.st.label)).length;
    const parts = String(f.firm || "").split(" · "), sub = (parts.length > 1 ? parts.slice(1) : [f.section || f.type, f.city].filter(Boolean)).map(esc).join(" · ");
    return `<div class="firm-tile ${st.open === key ? "is-open" : ""}"><a class="ft-main" href="${esc(peopleUrl(f))}" target="_blank" rel="noopener" title="${esc(peopleTip(f))}">
        <div class="ft-name">${esc(parts[0])}</div><div class="ft-sub">${sub}</div>
        <div class="ft-st">${f.newWave ? "nobody accepted: new wave" : pend ? `${pend} pending` : f.at.length ? `${f.at.length} in your network` : "nobody yet"}</div></a>
      <button class="btn mini ft-done" data-firmdone="${esc(f.firm_id || f.firm)}" title="You sent your requests at this firm: it leaves today's list">Requests sent</button></div>`;
  }
  const addForm = f => `<form class="addp" data-firm="${esc(f ? f.firm_id : "")}">
      <div class="addp-hint">Not needed any more: send your requests on LinkedIn, then open your <a href="https://www.linkedin.com/mynetwork/invitation-manager/sent/" target="_blank" rel="noopener">Sent invitations ↗</a> once and MyApp adds them all. Use this only for someone the sync missed.</div>
      ${[0, 1].map(i => `<div class="addp-row"><input name="url${i}" placeholder="https://www.linkedin.com/in/…" autocomplete="off"><input name="name${i}" placeholder="Full name (auto)"><select name="sen${i}"><option value="senior"${i === 0 ? " selected" : ""}>Senior</option><option value="junior"${i === 1 ? " selected" : ""}>Junior</option></select></div>`).join("")}
      ${f ? "" : `<div class="addp-row"><input name="firm" placeholder="Firm"><input name="by" placeholder="Referred by (optional)"></div>`}
      <div class="comp-btns"><span class="grow"></span><button class="btn mini primary" type="submit">Request sent ✓</button></div></form>`;

  // ------------------------------------------------------------ pages
  const P = {};

  // one line: is everything synced, when did the last message arrive; details only when something is wrong
  function freshness() {
    const d = st.m.device; if (!d) return "Networking · Mac sync not installed";
    const mins = Math.round((Date.now() - new Date(d.last_run)) / 6e4);
    const ago = mins < 2 ? "just now" : mins < 60 ? `${mins} min ago` : mins < 2880 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
    const lastIn = st.m.events.filter(e => e.type === "message_received" && !e.approx).reduce((m, e) => e.at > m ? e.at : m, "");
    return `Networking · Mac synced ${ago}${lastIn ? ` · last message received ${fmtT(lastIn)}` : ""}`;
  }
  function deviceBar() {
    const d = st.m.device;
    if (!d) return `<div class="device off">Mac sync not installed yet: replies on WhatsApp, SMS and calls aren't read automatically.</div>`;
    const mins = Math.round((Date.now() - new Date(d.last_run)) / 6e4);
    const ago = mins < 2 ? "just now" : mins < 60 ? `${mins} min ago` : mins < 2880 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
    const good = v => /^(ok|no key|paused)/.test(String(v)) || (!/error|failed|refused|denied/i.test(String(v)) && / ok\b/.test(String(v)));
    const LBL = { linkedin: "LinkedIn", sms: "SMS", whatsapp: "WhatsApp", calls: "Calls", profiles: "Profiles", live: "Live LinkedIn", drafts_api: "Reply drafts",
                  offers_live: "Recruiter e-mails", cover_letters: "Cover letters", cl_files: "Cover letter files", captures: "Safari captures" };
    const src = Object.entries(d.sources || {}).filter(([k]) => k !== "contacts" && !(k === "profiles" && String(d.sources[k]).startsWith("no key"))).map(([k, v]) => `<span class="${good(v) ? "ok" : "bad"}" title="${esc(v)}">${esc(LBL[k] || k)} ${good(v) ? "✓" : '<i class="ic ic-warn"></i>'}</span>`).join("");
    const stale = mins > 180, bad = Object.entries(d.sources || {}).filter(([k, v]) => k !== "contacts" && !good(v) && !(k === "profiles" && String(v).startsWith("no key")));
    if (!stale && !bad.length) return `<details class="device ok-line"><summary>✓ Everything synced</summary>${src}</details>`;
    return `<div class="device ${stale ? "stale" : ""}">${stale ? `<i class="ic ic-warn"></i> Mac synced ${ago}: Mac off or asleep? New replies may be missing. ` : ""}${bad.map(([k, v]) => `<span class="bad" title="${esc(v)}"><i class="ic ic-warn"></i> ${esc(LBL[k] || k)}: ${esc(String(v).replace(/^error:?\s*/, "").slice(0, 70))}</span>`).join(" ")}</div>`;
  }

  /* Retrieve data: everyone active who still has no profile, most urgent first, with what People Data Labs will do for them. */
  /* "See more": the first n rows, the rest behind a button */
  const more = (key, rows, n = 5) => rows.length <= n || (st.more || {})[key] ? rows.join("") + (rows.length > n ? `<button class="btn mini ghost more-btn" data-more="${key}">Show less</button>` : "")
    : rows.slice(0, n).join("") + `<button class="btn mini ghost more-btn" data-more="${key}">See ${rows.length - n} more…</button>`;
  /* What you promised during calls: section C ("À faire") of each recap, last 30 days, minus thank-yous (handled apart) */
  // "27/11 : relancer…", "05/12 : candidatures…" → a real due date (this year, or next year if it's more than 4 months back)
  function dueIn(text) {
    const m = String(text || "").match(/^\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/); if (!m) return "";
    const T = todayIso(), y0 = +T.slice(0, 4), mo = +m[2], d = +m[1]; if (mo < 1 || mo > 12 || d < 1 || d > 31) return "";
    let y = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : y0;
    let iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (!m[3] && NetEngine.diff(iso, T) > 120) iso = `${y + 1}${iso.slice(4)}`;
    return iso;
  }
  /* ------------------------------------------------------------ planned tasks
     A task = one precise action for one contact (message, e-mail, CV, apply at a named firm), with a date or an event:
     they accept your request (message the day after) / you apply to an offer in MyOffers. Sources: your call recaps (advice.todo),
     Claude reading your conversations and "No need" reasons (ov.reader_tasks), tasks you add (ov.tasks_new).
     Your date changes: ov.task_due. Done / removed: ov.promises_done. On its date a task feeds Today with Claude's draft. */
  const APPLIED = ["applied", "online_test", "interview", "offer"];
  function offerState(id) {
    const o = (st.offerOv || {})[id]; if (o && o.status) return { status: o.status, at: o.set_at || "" };
    const x = ((st.offers || {}).offers || []).find(z => z.offer_id === id); return { status: x ? x.status : "", at: x ? x.status_at || "" : "" };
  }
  const taskKind = t => t.kind || (/e-?mail/i.test(t.text) ? "email" : /^(apply|postul)/i.test(t.text) ? "apply" : "message");
  function tasks(withDone) {
    const done = st.ov.promises_done || {}, moved = st.ov.task_due || {}, T = todayIso(), seen = new Set();
    return [...((st.advice && st.advice.todo) || []), ...(st.ov.reader_tasks || []), ...(st.ov.tasks_new || [])]
      .filter(t => t && t.id && !seen.has(t.id) && seen.add(t.id) && (withDone || !done[t.id]) && person(t.person))
      .map(t => {
        const p = person(t.person), tr = t.trigger || null;
        let fired = "", wait = "";
        if (tr && tr.on === "accepted") {
          if (p.st.s.acc) fired = NetEngine.addDays(NetEngine.day(p.st.s.acc.at), 1);       // never the day they accept
          else wait = `When ${p.name} accepts your request`;
        }
        if (tr && tr.on === "applied") {
          const o = offerState(tr.offer_id);
          if (APPLIED.includes(o.status)) fired = o.at ? NetEngine.day(o.at) : T; else wait = `When you've applied to the ${tr.label || "offer"}`;
        }
        const due = moved[t.id] || (tr ? fired : t.due || "");
        const ref = t.referrer && person(t.referrer);
        const fs = taskKind(t) === "apply" ? firmsOf(t) : [], allSent = fs.length > 0 && fs.every(f => firmSent(t, f));   // every firm applied to: the task closes itself
        const dn = done[t.id] ? String(done[t.id]) : allSent ? "auto" + T : "";
        return { id: t.id, done: dn ? (dn.startsWith("x") ? "removed" : "done") : "", doneAt: dn.replace(/^(x|auto)/, "").slice(0, 10), pid: t.person, p, text: t.text, why: t.why || "", kind: taskKind(t), due, wait: due ? "" : wait, trigger: tr, referrer: ref ? ref.name : "",
                 prio: +t.priority || 2, src: t.source === "claude-reader" ? "conversation" : t.recap_id ? "call" : "you" };
      })
      .filter(t => withDone || !t.done)
      .sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999") || a.prio - b.prio);
  }
  const dueTasks = () => tasks().filter(t => t.due && t.due <= todayIso());
  // people with a task message due today: the task replaces their cold / keep-in-touch message (no double message)
  const taskPeople = () => new Set(dueTasks().filter(t => t.kind !== "apply").map(t => t.pid));
  const laterTaskPeople = () => new Set(tasks().filter(t => t.kind !== "apply" && (!t.due || t.due > todayIso())).map(t => t.pid));
  const tkind = t => "task_" + t.id;
  // Today: the action (write, done); ✕ last, at the far right. Dates are changed in the Tasks table.
  // "Apply spontaneously to DNCA, Comgest, Carmignac, Mandarine…" → "Spontaneous: DNCA, Comgest +4"
  const shortTask = x => { const m = String(x || "").match(/apply spontaneously to (.+)$/i); if (!m) return x;
    const f = m[1].split(/,\s*|\s+and\s+|\s+et\s+/).map(y => y.trim()).filter(Boolean); return `Spontaneous: ${f.slice(0, 2).join(", ")}${f.length > 2 ? " +" + (f.length - 2) : ""}`; };
  const taskRow = t => {
    const p = t.p, wk = t.pid + ":" + tkind(t), sub = [t.referrer ? `Cite ${esc(t.referrer)}` : "", t.why ? `<span class="muted">${esc(t.why)}</span>` : ""].filter(Boolean).join(" · ");
    const nd = t.kind !== "apply" ? needs(p, "first") : [];
    const act = t.kind === "apply" ? `<a class="btn mini primary" href="#offers">Open</a>` : `<button class="btn mini ${st.open === wk ? "" : "primary"}" data-open="${esc(wk)}">${st.open === wk ? "Close" : t.kind === "email" ? "Write e-mail" : "Write"}</button>`;
    return redden(`<div class="row ${st.open === wk ? "is-open" : ""}"><div class="row-main"><div class="row-title" title="${esc(t.text)}">${esc(shortTask(t.text))}</div>
      <div class="row-sub">${pname(p)}${p.firm ? " · " + esc(p.firm) : ""}${sub && t.kind !== "apply" ? " · " + sub : ""}</div></div><div class="row-side">${when(t.due)}${act}<button class="btn mini" data-promise="${esc(t.id)}" title="You did it">Done</button><button class="btn mini ghost" data-promisex="${esc(t.id)}" title="Not needed any more: it leaves the list">Not needed</button></div></div>`, nd)
      + (st.open === wk ? composer(p, tkind(t), t) : "");
  };
  // the date cell of the Tasks table: click it to change the date
  const dateCell = t => {
    const T = todayIso(), k = "tdate:" + t.id;
    if (st.open === k) return `<input type="date" class="dt tdate-in" data-tdue="${esc(t.id)}" value="${esc(t.due || "")}">${t.trigger && t.due ? `<button class="linkb small" data-tset="${esc(t.id)}" data-d="">back to the event</button>` : ""}`;
    const lab = t.done ? fmt(t.doneAt) : t.due ? (t.due < T ? `${fmt(t.due)} · ${NetEngine.diff(t.due, T)} d late` : t.due === T ? "Today" : fmt(t.due)) : t.wait ? t.wait.replace(/^When /, "When ") : "No date";
    return t.done ? `<span class="muted">${esc(lab)}</span>` : `<button class="tdate ${t.due && t.due <= T ? "due" : !t.due ? "none" : ""}" data-open="${esc(k)}" title="Change the date">${esc(lab)}</button>`;
  };
  const TFILT = [["open", "All open"], ["due", "Due"], ["soon", "Upcoming"], ["event", "Waiting for an event"], ["nodate", "No date"], ["done", "Done"]];
  P.tasks = () => {
    const T = todayIso(), f = st.tfilt || "open", q = (st.tq || "").toLowerCase();
    const all = tasks(true), cnt = {
      open: x => !x.done, due: x => !x.done && x.due && x.due <= T, soon: x => !x.done && x.due > T,
      event: x => !x.done && !x.due && x.wait, nodate: x => !x.done && !x.due && !x.wait, done: x => !!x.done };
    const rows = all.filter(cnt[f]).filter(x => !q || (x.text + " " + x.p.name + " " + (x.p.aka || "") + " " + (x.p.firm || "")).toLowerCase().includes(q))
      .sort((a, b) => f === "done" ? b.doneAt.localeCompare(a.doneAt) : (a.due || "9999").localeCompare(b.due || "9999"));
    const tr = x => `<tr class="${x.due && x.due <= T && !x.done ? "t-due" : ""}"><td class="t-task">${x.prio === 1 && !x.done ? `<span class="prio-h">●</span>` : ""}${esc(x.text)}${x.done === "removed" ? ` <span class="muted small">(removed)</span>` : ""}</td>
      <td>${pname(x.p)}<div class="muted small">${esc(x.p.firm || "")}</div></td><td class="t-date">${dateCell(x)}</td>
      <td class="muted small">${esc(x.src === "call" ? "Call" : x.src === "conversation" ? "Conversation" : "Note")}</td>
      <td class="t-x">${x.done ? "" : `<button class="tx" data-promisex="${esc(x.id)}" title="Remove this task">✕</button>`}</td></tr>`;
    return `<div class="tfilters">${TFILT.map(([k, l]) => `<button class="chipb ${f === k ? "on" : ""}" data-tfilt="${k}">${l} <span>${all.filter(cnt[k]).length}</span></button>`).join("")}
        <input class="tq" data-tq placeholder="Filter by contact or task…" value="${esc(st.tq || "")}">${tip("Each task is one action for one contact. On its date it goes to Today with the message ready: you act there. Click a date to change it. ✕ removes a task.")}</div>
      <section class="net-card"><table class="ttable"><thead><tr><th>Task</th><th>Contact</th><th>Date</th><th>From</th><th></th></tr></thead>
      <tbody>${rows.map(tr).join("") || `<tr><td colspan="5" class="muted">Nothing here.</td></tr>`}</tbody></table></section>`;
  };
  // contact card: the next task for this person
  function nextTaskLine(p) {
    const t = tasks().filter(x => x.pid === p.id).sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"))[0];
    if (!t) return "";
    return `<div class="ptask">Next task: <b>${esc(t.text)}</b> · ${t.due ? (t.due <= todayIso() ? "due today" : fmt(t.due)) : esc(t.wait || "no date")}</div>`;
  }

  // Today's limits as small boxes; a box turns red when you go over your own limit
  // grey explanations live behind a : hover (or tap) to read them
  const tip = text => `<span class="qtip" tabindex="0" data-tip-text="${esc(text)}">?</span>`;
  const statBoxes = () => { const c = st.m.counters, S = st.m.S, calls = st.m.P.filter(p => p.st.stage === "call").length;
    const box = (label, n, max, href) => `<${href ? `a href="${href}"` : "div"} class="sbox ${max && n > max ? "over" : max && n >= max ? "full" : ""}"><div class="sbox-v">${n}${max ? `<small>/${max}</small>` : ""}</div><div class="sbox-l">${label}</div></${href ? "a" : "div"}>`;
    return `<div class="sboxes">${box("Cold messages today", c.sentToday, S.messagesDayMax)}${box("Requests today", c.reqToday, S.requestsDayMax)}${box("Requests · 7 days", c.req7d, S.requests7dMax)}${box("Calls booked", calls, 0, "#networking/calls")}</div>`; };
  const line = () => { const c = st.m.counters, S = st.m.S, calls = st.m.P.filter(p => p.st.stage === "call").length;
    return `<div class="limits-line">Cold messages <b>${c.sentToday}/${S.messagesDayMax}</b> today · Requests <b>${c.reqToday}/${S.requestsDayMax}</b> today, <b>${c.req7d}/${S.requests7dMax}</b> over 7 days${calls ? ` · <a href="#networking/calls">${calls} call${calls > 1 ? "s" : ""} booked</a>` : ""}</div>`; };

  /* Assisted tour: opens the next profile without a profile yet in your LinkedIn window, every 30-90 s (random), max 40 a day.
     The Safari script saves each page; your Mac files it on the card. You can stop at any time; it stops by itself if you close the LinkedIn window. */
  // a different limit every day (8 to 20), fixed for the day: a constant number would itself be a pattern
  const tourMax = () => { const d = todayIso(); let h = 0; for (const c of d + "myapp") h = (h * 31 + c.charCodeAt(0)) >>> 0; return 8 + (h % 13); };
  const tourCount = () => { try { const x = JSON.parse(localStorage.getItem("myapp.tour") || "{}"); return x.day === todayIso() ? x.n : 0; } catch { return 0; } };
  const tourBump = () => { try { localStorage.setItem("myapp.tour", JSON.stringify({ day: todayIso(), n: tourCount() + 1 })); } catch {} };
  function tourQueue() {
    const prof = st.profiles || {}, seen = st.tourSeen || (st.tourSeen = new Set());
    const { q } = captureQueue();
    return q.filter(p => p.linkedin && !seen.has(p.id) && !prof[p.id]?.text);
  }
  /* The tour is run by your Mac (MyApp, as a Dock app, can't steer a Safari window): MyApp writes the list to state/tour.json,
     your Mac opens the next profile in one Safari window every 1-3 minutes, your Safari script saves it. */
  const TOUR = "state/tour.json";
  async function tourStart() {
    if (tourCount() >= tourMax()) return toast(`Daily limit reached (${tourMax()}).`, false);
    const q = tourQueue().slice(0, tourMax() - tourCount()); if (!q.length) return toast("Every profile is done.", true);
    const doc = { on: true, started: nowIso(), max: tourMax(), queue: q.map(p => ({ id: p.id, name: p.name, u: p.linkedin })), opened: [], next_now: true };
    st.tour = { doc, log: [] }; render();
    try { await GH.updateJson(TOUR, () => doc, "Tour started"); toast("Tour started: your Mac opens the first profile in Safari within a minute", true); }
    catch (e) { st.tour = null; render(); return toast("Not started: " + e.message, false); }
    st.tour.poll = setInterval(tourCheck, 15000);
  }
  async function tourStop(msg) {
    if (!st.tour) return; clearInterval(st.tour.poll); st.tourDone = st.tour.log; st.tour = null; render();
    GH.updateJson(TOUR, d => ({ ...(d || {}), on: false, next_now: false }), "Tour stopped").catch(() => {});
    if (msg) toast(msg, true);
  }
  function tourNext() { if (!st.tour) return; GH.updateJson(TOUR, d => ({ ...(d || {}), next_now: true }), "Tour: next").then(() => toast("Next profile within a minute", true)).catch(() => {}); }
  // what the Mac opened, then ✓ saved once the profile is on the card (✗ after 5 minutes)
  async function tourCheck() {
    const t = st.tour; if (!t) return;
    const [doc, prof] = await Promise.all([GH.readJson(TOUR).catch(() => null), GH.readJson(PROFILES).catch(() => null)]);
    if (doc) t.doc = doc;
    if (prof) st.profiles = prof;
    const opened = (t.doc.opened || []);
    t.log = opened.map(o => { const old = (t.log || []).find(x => x.id === o.id && x.at === o.at); if (old && old.state !== "wait") return old;
      const pr = (st.profiles || {})[o.id], ok = pr && pr.text && (pr.at || "") >= o.at.slice(0, 16);
      if (ok && (!old || old.state === "wait")) toast(`✓ ${o.name}: profile saved`, true);
      return { ...o, state: ok ? "ok" : Date.now() - new Date(o.at) > 5 * 60000 ? "fail" : "wait" }; });
    opened.forEach(o => { if (!st.tourSeen) st.tourSeen = new Set(); st.tourSeen.add(o.id); });
    try { localStorage.setItem("myapp.tour", JSON.stringify({ day: todayIso(), n: opened.filter(o => NetEngine.day(o.at) === todayIso()).length })); } catch {}
    if (!t.doc.on) { clearInterval(t.poll); st.tourDone = t.log; st.tour = null; toast(t.doc.ended === "limit" ? "Tour: daily limit reached" : "Tour finished", true); }
    render();
  }
  const tourLogHtml = log => (log || []).length ? `<div class="tour-log">${log.slice(0, 12).map(x => `<div class="tl-row ${x.state}">${x.state === "ok" ? "✓" : x.state === "fail" ? "✗" : "…"} <b>${esc(x.name)}</b>
    <span class="muted small">${x.state === "ok" ? "saved" : x.state === "fail" ? "not saved: is it open in Safari (not the LinkedIn app)?" : "opened, waiting for your Mac to save it"}</span></div>`).join("")}</div>` : "";
  const tourCard = () => {
    const n = tourQueue().length, done = tourCount();
    if (st.tour) return card("Assisted tour", null, `<div class="tour on"><div><b>Running</b> · ${(st.tour.log || []).length} opened · ${(st.tour.doc.queue || []).length} left<br><span class="muted small">Your Mac opens the next profile in Safari every 1–3 minutes.</span></div>
      <div class="tour-btns"><button class="btn mini primary" data-tour="next" ${done >= tourMax() || !n ? "disabled" : ""}>Next ›</button><button class="btn mini" data-tour="stop">Stop</button></div></div>${tourLogHtml(st.tour.log)}`);
    return card("Assisted tour", null, `<div class="tour"><div>Your Mac opens the next profile in Safari every 1–3 minutes, ${tourMax()} a day at most. Your Safari script saves each one.<br><span class="muted small">${done}/${tourMax()} opened today.</span></div>
      <button class="btn mini primary" data-tour="start" ${done >= tourMax() || !n ? "disabled" : ""}>Start the tour</button></div>${tourLogHtml(st.tourDone)}`);
  };

  P.retrieve = () => {
    const prof = st.profiles || {}, t = st.m.today;
    const urgentSet = new Set([...t.replies, ...t.nudges, ...t.first, ...t.dormant, ...t.followups, ...t.keepWarm, ...st.m.P.filter(p => p.st.stage === "thanks")].map(p => p.id));
    const all = st.m.P.filter(p => CAPTURE_STAGES.includes(p.st.stage) && !prof[p.id]?.text)
      .sort((a, b) => (urgentSet.has(b.id) - urgentSet.has(a.id)) || CAPTURE_STAGES.indexOf(a.st.stage) - CAPTURE_STAGES.indexOf(b.st.stage));
    const pdl = String(((st.inbox || {}).device || {}).sources?.profiles || ""), m = pdl.match(/(\d+) today, (\d+)\/(\d+)/);
    const usedToday = m ? +m[1] : 0, usedMonth = m ? +m[2] : 0, perMonth = m ? +m[3] : 95, perDay = 30;
    let rank = 0;
    const plan = p => {
      const tried = prof[p.id]?.tried || [];
      if (!p.linkedin) return ["No LinkedIn URL", "bookmark"];
      if (tried.includes("pdl")) return ["Not in People Data Labs", "bookmark"];
      if (!/^ok/.test(pdl)) return ["People Data Labs not running", "bookmark"];
      rank++;
      if (usedMonth + rank > perMonth) return ["", "bookmark"];
      const day = Math.ceil((rank + usedToday) / perDay) - 1;
      return [day <= 0 ? "People Data Labs: today" : day === 1 ? "People Data Labs: tomorrow" : `People Data Labs: in ${day} days`, "auto"];
    };
    const rows = all.map(p => ({ p, urgent: urgentSet.has(p.id), plan: plan(p) }));
    const you = rows.filter(r => r.plan[1] === "bookmark"), auto = rows.filter(r => r.plan[1] === "auto");
    const row = r => prow(r.p, `${esc(r.p.st.label)}${r.urgent ? ` · <b>needed for today</b>` : ""}${r.plan[0] ? ` · <span class="muted">${esc(r.plan[0])}</span>` : ""}`,
      `<a class="btn mini ${r.plan[1] === "bookmark" ? "primary" : "ghost"}" href="${esc(profileUrl(r.p))}" target="_blank" rel="noopener">Open on LinkedIn ↗</a>`);
    const urgentN = rows.filter(r => r.urgent).length, left = Math.max(0, perMonth - usedMonth);
    const head = `<div class="hint"><b>${rows.length} profiles to complete</b>, ${urgentN} of them needed for today's messages (first). Opening a profile in Safari for 2 seconds saves it. ${left ? `People Data Labs also fetches up to ${perDay} a day by itself (${left} left this month).` : "People Data Labs' free quota is used up this month, so they all need you."}</div>`;
    return head + tourCard() + card("Open them yourself", you.length, you.map(row).join("") || empty("Nobody: People Data Labs covers everyone left.")) +
      (auto.length ? card("People Data Labs will fetch them", auto.length, auto.map(row).join("")) : "");
  };


  /* ------------------------------------------------------------ Today = a deck of cards
     One card = one person = one action, in the order to do things. Only ready cards are in the deck:
     what Claude still lacks (a profile, their full message) becomes one "Prep" card first, fixed in one click.
     → Send · ← Later (tomorrow) · ✕ Skip. Keyboard: → ← ↓, Enter edits. */
  const DECK_T = { referred: "Recommended to you", intro: "Ask for an introduction", reply: "Reply", thanks: "Thank-you note", followup: "Follow-up", first: "First message", keep_warm: "Keep in touch", task: "Task", copied: "Did you send it?", other: "New message", reschedule: "Find another moment" };
  const deckLaterKey = it => it.p.id + ":" + it.kind;
  const deckGone = () => { try { const x = JSON.parse(localStorage.getItem("myapp.deckgone") || "{}"); return x.day === todayIso() ? x.k : []; } catch { return []; } };
  const deckGoneAdd = k => { try { localStorage.setItem("myapp.deckgone", JSON.stringify({ day: todayIso(), k: [...deckGone(), k] })); } catch {} };
  const deckDone = () => { try { const x = JSON.parse(localStorage.getItem("myapp.deck") || "{}"); return x.day === todayIso() ? x.n : 0; } catch { return 0; } };
  const deckBump = () => { try { localStorage.setItem("myapp.deck", JSON.stringify({ day: todayIso(), n: deckDone() + 1 })); } catch {} };
  // the channel: a reply goes back where they wrote; a first message / follow-up on LinkedIn; a thank-you where the call happened,
  // unless they kept writing on LinkedIn after it
  function deckChannel(p, kind) {
    const s = p.st.s || {}, lr = s.lastRecv, mob = mobileOf(p);
    const norm = c => c === "sms" ? "imessage" : c === "phone" ? (mob ? "whatsapp" : "linkedin") : c || "linkedin";
    if (kind === "reply" && lr) return { ch: norm(lr.channel), direct: true };
    if (kind === "first" || kind === "followup") return { ch: "linkedin", direct: true };
    if (kind === "thanks") {
      const call = s.callDone || {}, cch = norm(call.channel || "");
      const liAfter = lr && lr.channel === "linkedin" && call.at && lr.at > call.at;
      return { ch: liAfter ? "linkedin" : ["whatsapp", "imessage"].includes(cch) ? cch : mob ? "whatsapp" : "linkedin", direct: false };
    }
    return { ch: norm(p.st.bestChannel), direct: false };
  }
  function deckItems() {
    const t = st.m.today, tp = taskPeople(), lp = laterTaskPeople(), ok = p => free(p) && !tp.has(p.id), later = st.ov.deck_later || {}, T = todayIso();
    const it = [];
    t.copies.filter(p => Date.now() - new Date(p.st.s.copied.at) > 2 * 3600e3).forEach(p => it.push({ p, kind: "copied", why: `You copied a message ${fmt(p.st.s.copied.at)} but MyApp didn't see it leave` }));
    t.replies.filter(free).forEach(p => it.push({ p, kind: "reply", why: p.st.s.lastRecv && p.st.s.lastRecv.text ? "“" + p.st.s.lastRecv.text.replace(/\s+/g, " ").slice(0, 140) + (p.st.s.lastRecv.text.length > 140 ? "…" : "") + "”" : p.st.info }));
    dueTasks().forEach(x => { const p = person(x.pid); if (p) it.push({ p, kind: "task", task: x, why: "" }); });
    (t.reschedule || []).filter(free).forEach(p => it.push({ p, kind: "keep_warm", label: "reschedule", why: p.st.info }));
    t.thanks.filter(free).forEach(p => it.push({ p, kind: "thanks", why: "Your call " + (p.st.s.callDone ? fmt(p.st.s.callDone.at) : "") }));
    const cold = [...t.followups.filter(ok).map(p => ({ p, kind: "followup", why: p.st.info })), ...t.first.filter(ok).filter(p => !lp.has(p.id)).map(p => ({ p, kind: "first", why: p.st.info })),
                  ...t.dormant.filter(ok).map(p => ({ p, kind: "first", why: p.st.info }))].sort((a, b) => !!b.p.introduced_by - !!a.p.introduced_by).slice(0, st.m.counters.msgLeft);
    it.push(...cold);
    t.keepWarm.filter(ok).filter(p => !lp.has(p.id)).forEach(p => it.push({ p, kind: "keep_warm", why: p.st.info }));
    (t.referred || []).forEach(p => it.push({ p, kind: "referred", why: "" }));
    (t.introAsk || []).forEach(p => it.push({ p, kind: "intro", why: "" }));
    otherMsgs().forEach(p => it.push({ p, kind: "other", why: p.st.s.lastRecv && p.st.s.lastRecv.text ? "“" + p.st.s.lastRecv.text.replace(/\s+/g, " ").slice(0, 140) + "”" : "" }));
    const seen = new Set(deckGone());
    return it.filter(x => { const k = deckLaterKey(x); if (seen.has(k) || (later[k] && later[k] > T)) return false; seen.add(k); return true; });
  }
  // a card is ready when its message is: no missing profile / message / recap, Claude not rewriting it, nothing left to fill
  function deckReady(x) {
    if (x.kind === "intro") { const r = person(x.p.introduced_by_id) || st.m.P.find(q => NetEngine.nameKey(q.name) === NetEngine.nameKey(x.p.introduced_by));
      return r && draftFor(r, "task_intro_" + x.p.id).ai ? { ok: true } : { ok: false, writing: true }; }
    if (["copied", "other", "referred"].includes(x.kind)) return { ok: true };
    if (x.kind === "task" && !["message", "email"].includes(x.task.kind)) return { ok: true };
    const kind = x.kind === "task" ? tkind(x.task) : x.kind, nd = x.kind === "task" ? [] : needs(x.p, x.kind);
    if (nd.length) return { ok: false, need: nd };
    const d = draftFor(x.p, kind), dk = NetEngine.draftKey(x.p);
    if (noteWaiting(x.p, kind) || asked.has(dk || "") || (x.kind === "task" && !d.ai)) return { ok: false, writing: true };
    if (NetEngine.unresolved(d.text).length && !d.ai) return { ok: false, writing: true };
    return { ok: true };
  }
  // Today: blocks (Replies, Thank-you notes, Tasks, Follow-ups, Cold messages, Requests), hottest first; a block opens its deck of cards
  const BLOCKS = [["reply", "Replies"], ["thanks", "Thank-you notes"], ["task", "Tasks"], ["follow", "Follow-ups"], ["cold", "Cold messages"], ["requests", "Requests"]];
  const blockOf = x => x.kind === "referred" || x.kind === "intro" ? "requests" : x.kind === "reply" || x.kind === "other" ? "reply" : x.kind === "thanks" ? "thanks" : x.kind === "task" || x.kind === "copied" ? "task"
    : x.kind === "followup" || x.kind === "keep_warm" ? "follow" : "cold";
  function deckState() {
    const all = deckItems().map(x => ({ ...x, r: deckReady(x), b: blockOf(x) })), ready = all.filter(x => x.r.ok);
    const prep = all.filter(x => !x.r.ok && x.r.need && x.r.need.some(n => /profile|message/.test(n.what)));
    const recap = all.filter(x => !x.r.ok && x.r.need && x.r.need.some(n => /recap/.test(n.what))), writing = all.filter(x => !x.r.ok && x.r.writing);
    const T = todayIso(), fdone = st.ov.firm_done || {}, reqLater = (st.ov.deck_later || {})["requests"];
    // today's firms are kept as they were this morning, each with its count of requests sent today (your Connect clicks):
    // a firm shows 0 / 2, 1 / 2, then ✓; the card ends when they're all ✓
    let snap = null; try { snap = JSON.parse(localStorage.getItem("myapp.reqday") || "null"); } catch {}
    if (!snap || snap.day !== T) { snap = { day: T, firms: (st.m.today.firms || []).map(f => ({ id: f.firm_id || f.firm, firm: f.firm, brand: f.brand || "", aliases: f.aliases || [], url: peopleUrl(f) })) };
      try { localStorage.setItem("myapp.reqday", JSON.stringify(snap)); } catch {} }
    const sentAt = f => st.m.P.filter(p => p.firm && p.st.s.req && NetEngine.day(p.st.s.req.at) === T
      && firmLike(p.firm, f)).length;
    // "CA Indosuez Wealth Management" is CA Indosuez: the firm's name (or an alias) starting their employer's name
    const firmLike = (x, f) => { const n = " " + NetEngine.norm(x) + " ";
      return [String(f.firm).split(" · ")[0], f.brand, ...(f.aliases || [])].filter(Boolean).map(a => NetEngine.norm(a)).some(a => a.length >= 3 && (n.startsWith(" " + a + " ") || NetEngine.firmMatch(x, a))); };
    const allFirms = snap.firms.map(f => ({ ...f, n: fdone[f.id] === T ? 2 : Math.min(2, sentAt(f)) }));
    const firms = reqLater && reqLater > T ? [] : allFirms.some(f => f.n < 2) ? allFirms : [];
    return { all, ready, prep, recap, writing, firms };
  }
  P.today = () => {
    const D = deckState(), { ready, prep, firms } = D;
    const warn = st.m.device && Date.now() - new Date(st.m.device.last_run) > 3 * 3600e3 ? `<div class="deck-warn">Your Mac hasn't synced since ${esc(fmtT(st.m.device.last_run))}: new replies may be missing</div>` : "";
    // pages you just opened: your Mac files them within a minute or two; meanwhile they leave the bar (no asking twice)
    let op = {}; try { op = JSON.parse(localStorage.getItem("myapp.prepOpened") || "{}"); } catch {}
    const fresh = id => op[id] && Date.now() - op[id] < 15 * 6e4, saving = prep.filter(x => fresh(x.p.id)), todo = prep.filter(x => !fresh(x.p.id));
    const prepBar = todo.length ? `<div class="dk-prepbar"><span>${todo.length} message${todo.length > 1 ? "s" : ""} wait${todo.length > 1 ? "" : "s"} for a LinkedIn page</span>
      <button class="dk-pill" data-prepids="${esc(todo.slice(0, 5).map(x => x.p.id).join(","))}" data-openall="${esc(JSON.stringify(todo.slice(0, 5).map(x => x.r.need.some(n => /profile/.test(n.what)) ? profileUrl(x.p) : liUrl(x.p, "reply"))))}">Open ${todo.length > 5 ? "the first 5" : todo.length > 1 ? "them" : "it"}</button></div>`
      : saving.length ? `<div class="dk-prepbar"><span class="muted">Saving ${saving.length} profile${saving.length > 1 ? "s" : ""}… (about a minute)</span></div>` : "";
    const cnt = k => ready.filter(x => x.b === k).length + (k === "requests" && firms.length ? 1 : 0);
    if (st.deckBlock && !cnt(st.deckBlock === "all" ? "" : st.deckBlock) && !(st.deckBlock === "all" && (ready.length || firms.length))) st.deckBlock = null;
    if (st.deckBlock) return deckView(D);
    const sub = k => { const xs = ready.filter(x => x.b === k);
      if (k === "requests") { const names = [...xs.map(x => x.p.name.split(" ")[0]), ...firms.map(f => String(f.firm).split(" · ")[0])]; return names.length ? names.slice(0, 3).map(esc).join(", ") + (names.length > 3 ? "…" : "") : "Done"; }
      return xs.length ? xs.slice(0, 2).map(x => esc(x.p.name.split(" ")[0])).join(", ") + (xs.length > 2 ? "…" : "") : "Done"; };
    const any = ready.length + firms.length, open = BLOCKS.filter(([k]) => cnt(k)), done = BLOCKS.filter(([k]) => !cnt(k));
    const go = `<span class="dk-go">→</span>`;
    const rows = open.map(([k, label]) => `<button class="dk-row" data-block="${k}"><span class="dk-rn">${cnt(k)}</span><span class="dk-rt"><b>${label}</b><span>${sub(k)}</span></span>${go}</button>`).join("");
    const doneLine = done.length ? `<div class="dk-doneline">${done.map(([, l]) => `<span>✓ ${l}</span>`).join("")}</div>` : "";
    return `<div class="tw">${warn}<div class="tw-main">${prepBar}${rows}${doneLine}
      ${any ? `<button class="dk-all wide" data-block="all">Do everything in order →</button>` : `<div class="dk-alldone">${deckDone() ? deckDone() + " done today. " : ""}Nothing left for now.</div>`}</div>
      <div class="tw-side">${daySide()}${callsSide()}${limitsSide()}${weekSide()}</div></div>`;
  };
  // people who, in the last 10 days, wrote to you about a call ("dispo à 11h30", "je peux t'appeler", their number) and have no
  // time booked. Your own messages asking for a call don't count (17/12: Pierre Boyer showed up from your follow-up).
  const CAL_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>`;
  function toSchedule() {
    const T = todayIso(), schedX = st.ov.sched_x || {}, tbc = NetEngine.proposals(st.m, T, st.ov.proposals_done);
    const CALLW = /\b(call|calls|appel|appeler|s'appeler|t'appeler|vous appeler|s’appeler|t’appeler|dispo|disponible|disponibilités|créneau|téléphone|numéro|whatsapp|caler|calons|cale|échanger|discuter|avec plaisir|semaine prochaine|happy to|next week)\b|(?:\+33|0)\s*[67](?:[\s.]*\d\d){4}/i;
    return st.m.P.filter(p => !["call", "call_log", "thanks", "closed"].includes(p.st.stage) && !p.passive && !schedX[p.id] && !tbc.some(x => x.p.id === p.id)
      && !(p.st.s.callDone && NetEngine.diff(NetEngine.day(p.st.s.callDone.at), T) < 10)).map(p => {
        const m = p.evs.filter(e => e.type === "message_received" && e.text && NetEngine.diff(NetEngine.day(e.at), T) <= 10);
        const hit = m.filter(e => CALLW.test(e.text)).slice(-1)[0];
        return hit && { p, e: m.slice(-1)[0] };
      }).filter(Boolean);
  }
  // the right column (Today, Calls): your day, your calls, your LinkedIn volume, your week
  const hmNow = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  function daySide() {
    if (typeof Planner === "undefined" || !st.plan) return "";
    let b = []; try { b = Planner.buildDay(st.plan, st.tt, calls().filter(c => !c.allday), st.tdState, todayIso(), todayIso(), hmNow()).blocks || []; } catch (e) { console.error(e); }
    b = b.filter(x => Planner.isFixed(x) || ["class", "exam", "call"].includes(x.kind)).sort((a, c) => Planner.m(a.start) - Planner.m(c.start));
    const now = hmNow(), rows = b.map(x => `<div class="sd-r ${Planner.m(x.end) <= now ? "past" : ""}"><span>${esc(x.start)}</span><b>${esc(String(x.title || "").replace(/\s*\(.*\)$/, ""))}</b></div>`).join("");
    return `<a class="sd-card" href="#todo"><div class="sd-h">${esc(new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" }))}</div>${rows || `<div class="sd-e">Nothing fixed today</div>`}</a>`;
  }
  function callsSide() {
    const T = todayIso(), up = calls().filter(c => !c.allday && !c.tentative && c.at.slice(0, 10) >= T).sort((a, b) => a.at.localeCompare(b.at)).slice(0, 3);
    const sch = st.m.P.filter(p => p.st.stage === "call" && !(p.st.s.callBooked && /T\d\d/.test(p.st.s.callBooked.call_at || ""))).length + toSchedule().length;
    if (!up.length && !sch) return "";
    const rows = up.map(c => `<div class="sd-r"><span>${esc(c.at.slice(0, 10) === T ? c.at.slice(11, 16) : new Date(c.at).toLocaleDateString("en-GB", { weekday: "short" }) + " " + c.at.slice(11, 16))}</span><b>${esc(c.name)}</b></div>`).join("");
    return `<a class="sd-card" href="#networking/calls"><div class="sd-h">Calls</div>${rows}${sch ? `<div class="sd-l"><span>To schedule</span><span>${sch}</span></div>` : ""}</a>`;
  }
  function limitsSide() {
    const c = st.m.counters, S = st.m.S;
    const bar = (l, n, max) => `<div class="sd-l"><span>${l}</span><span class="${n > max ? "over" : ""}">${n} / ${max}</span></div><div class="sd-bar"><i style="width:${Math.min(100, Math.round(100 * n / Math.max(1, max)))}%"></i></div>`;
    return `<div class="sd-card"><div class="sd-h">LinkedIn today</div>${bar("Cold messages", c.sentToday, S.messagesDayMax)}${bar("Requests", c.reqToday, S.requestsDayMax)}<div class="sd-l sm"><span>Requests · 7 days</span><span class="${c.req7d > S.requests7dMax ? "over" : ""}">${c.req7d} / ${S.requests7dMax}</span></div></div>`;
  }
  function weekSide() {
    const T = todayIso(), d = new Date(T + "T12:00:00"), mon = new Date(d - ((d.getDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
    const ev = st.m.P.flatMap(p => p.evs.map(e => ({ ...e, pid: p.id }))).filter(e => e.at && NetEngine.day(e.at) >= mon);
    const ppl = t => new Set(ev.filter(e => e.type === t).map(e => e.pid)).size;
    return `<div class="sd-card"><div class="sd-h">This week</div><div class="sd-l"><span>Replies received</span><span>${ppl("message_received")}</span></div><div class="sd-l"><span>Accepted requests</span><span>${ppl("accepted")}</span></div><div class="sd-l"><span>Calls done</span><span>${st.m.P.filter(p => p.st.s.callDone && NetEngine.day(p.st.s.callDone.at) >= mon && NetEngine.day(p.st.s.callDone.at) <= T).length}</span></div></div>`;
  }
  function deckView(D) {
    const k = st.deckBlock, order = BLOCKS.map(b => b[0]);
    const list = (k === "all" ? D.ready.slice().sort((a, b) => order.indexOf(a.b) - order.indexOf(b.b)) : D.ready.filter(x => x.b === k));
    const showReq = (k === "requests" || k === "all") && D.firms.length && !list.length ? true : false;
    const reqLeft = (k === "requests" || k === "all") && D.firms.length ? 1 : 0;
    const total = (st.deckTotal && st.deckTotal.k === k) ? st.deckTotal.n : (st.deckTotal = { k, n: list.length + reqLeft }).n;
    const left = list.length + reqLeft, pos = Math.max(1, total - left + 1);
    const cardHtml = list.length ? deckCard(list[0]) : reqCard(D.firms);
    const ck = list.length ? deckLaterKey(list[0]) : "requests";
    let html = cardHtml;
    if (ck !== st.deckKey && st.deckAnim) { st.deckAnim = false; html = html.replace('class="dk-card', 'class="dk-card anim'); }
    st.deckKey = ck;
    const behind = left > 1 ? `<div class="dk-card ghost g1"></div>${left > 2 ? `<div class="dk-card ghost g2"></div>` : ""}` : "";
    return `<div class="deck"><div class="deck-top"><a class="dk-back" data-block="">‹ Today</a><span>${pos} / ${total}</span></div>
      <div class="deck-bar"><i style="width:${Math.round(100 * (pos - 1) / Math.max(1, total))}%"></i></div><div class="dk-stack">${behind}${html}</div></div>`;
  }
  // Requests: one card, the firms of the day; → opens their LinkedIn searches (one tab each, spaced). Your script records each
  // Connect you click, and a firm leaves the list once its requests are sent: nothing to tick here.
  function reqCard(firms) {
    const left = firms.filter(f => f.n < 2), urls = left.map(f => f.url), opened = st.reqOpened === todayIso();
    const dup = f => firms.filter(g => String(g.firm).split(" · ")[0] === String(f.firm).split(" · ")[0]).length > 1;
    return `<div class="dk-card" data-k="requests"><div class="dk-type">Requests</div>
      <div class="dk-firms">${firms.map(f => `<div class="dk-firm-row ${f.n >= 2 ? "ok" : ""}"><span class="dk-av sq">${esc(String(f.firm).charAt(0))}</span><b>${esc(String(f.firm).split(" · ")[0])}${dup(f) ? ` <span class="dk-team">${esc(String(f.firm).split(" · ").slice(1).join(" · "))}</span>` : ""}</b><span class="dk-fn">${f.n >= 2 ? "✓" : f.n + " / 2"}</span></div>`).join("")}</div>
      <div class="dk-why" style="margin-top:12px">1 senior + 1 analyst at each</div><div class="grow"></div>
      ${roundBtns(`<button class="dk-r" data-deck="later" data-k="requests"><b>←</b><small>Later</small></button>`, `<button class="dk-r" data-deck="later" data-k="requests"><b>✕</b><small>${opened ? "Stop" : "Skip"}</small></button>`,
        `<button class="dk-r go" data-openall="${esc(JSON.stringify(urls))}" data-reqopen="1"><b>${opened ? "↻" : "→"}</b><small>${opened ? "Reopen" : "Open"}</small></button>`)}</div>`;
  }
  const roundBtns = (a, b, c) => `<div class="dk-rb">${a}${b}${c}</div>`;
  // "DNCA FINANCE" → "DNCA Finance", "MARKET SECURITIES (FRANCE) SA" → "Market Securities (France) SA": short words (acronyms) stay in capitals
  const firmCase = f => f === f.toUpperCase() && /[A-Z]{4}/.test(f) ? f.replace(/[A-ZÀ-Ý]+/g, w => /^(DE|LA|LE|DU|OF|THE|AND|ET|DES|LES|D|L)$/.test(w) ? w.toLowerCase() : w.length <= 4 ? w : w.charAt(0) + w.slice(1).toLowerCase()) : f;
  const avatarSmall = p => `<span class="dk-av">${esc(p.name.replace(/\(.*?\)/g, "").split(/\s+/).filter(w => /^\p{L}/u.test(w)).map(w => w[0]).slice(0, 2).join("").toUpperCase())}</span>`;
  function deckCard(x) {
    const p = x.p, title = x.label === "reschedule" ? DECK_T.reschedule : DECK_T[x.kind] || "Message";
    return deckCardInner(x, p, title).replace('<div class="dk-card"', `<div class="dk-card" data-k="${esc(deckLaterKey(x))}"`);
  }
  function deckCardInner(x, p, title) {
    const who = `<div class="dk-who" data-person="${esc(p.id)}">${avatarSmall(p)}<div><div class="dk-name">${esc(p.name)}</div><div class="dk-firm">${esc(firmCase(p.firm || String(p.title || "").split(/,|\s[-|]\s/)[0]))}</div></div></div>`;
    const later = `<button class="dk-r" data-deck="later" data-k="${esc(deckLaterKey(x))}"><b>←</b><small>Later</small></button>`;
    const go = (attrs, label) => `<button class="dk-r go" ${attrs} data-deckgo="1"><b>→</b><small>${label}</small></button>`;
    const skipB = (attrs, label = "Skip") => `<button class="dk-r" ${attrs} data-deckskip="1"><b>✕</b><small>${label}</small></button>`;
    // what they wrote: their latest message(s) since your last one, like the conversation on the contact card
    const theirs = () => { const ev = (p.evs || []).filter(e => /message_(sent|received)/.test(e.type) && (e.text || "").trim()).sort((a, b) => a.at.localeCompare(b.at));
      let i = ev.length; while (i > 0 && ev[i - 1].type === "message_received") i--;
      const k = e => e.text.replace(/\s+/g, " ").trim(), raw = ev.slice(i);
      const m = raw.filter((e, j) => !raw.some((o, l) => l !== j && k(o).length > k(e).length && k(o).includes(k(e)))).slice(-3); if (!m.length) return "";   // a notice repeating a message: once
      const ini = esc(p.name.split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase());
      return `<div class="dk-thread">${m.map((e, j) => `<div class="dk-tm">${j < m.length - 1 ? `<i class="dk-tl"></i>` : ""}<span class="dk-tb">${ini}</span><div><div class="dk-td">${esc(fmt(e.at))} · ${esc(CH[e.channel] || "LinkedIn")}</div><div class="dk-tx">${esc(e.text.replace(/\n{2,}/g, "\n").trim().slice(0, 400))}</div></div></div>`).join("")}</div>`; };
    if (x.kind === "referred") { const by = p.introduced_by;
      return `<div class="dk-card"><div class="dk-type">${title}</div>${who}<div class="dk-why">Recommended by <b>${esc(by)}</b>${p.introduced_why ? ` · ${esc(p.introduced_why)}` : ""}</div><div class="grow"></div>
      ${roundBtns(later, skipB(`data-open="${esc(p.id + ":referral:skip")}"`), go(`data-out="${esc(profileUrl(p))}"`, "Open"))}${st.open === p.id + ":referral:skip" ? refForm(p) : ""}</div>`; }
    if (x.kind === "intro") return introCard(x, p, title, later, skipB);
    if (x.kind === "copied") return `<div class="dk-card"><div class="dk-type">${title}</div>${who}<div class="dk-why">You copied a message ${esc(fmt(p.st.s.copied.at))}: MyApp didn't see it leave</div><div class="grow"></div>
      ${roundBtns(later, skipB(`data-act="notsent" data-pid="${esc(p.id)}"`, "No"), go(`data-act="confirm" data-pid="${esc(p.id)}"`, "Sent"))}</div>`;
    if (x.kind === "other") return `<div class="dk-card"><div class="dk-type">${title}</div>${who}${theirs() || `<div class="dk-why">Open the conversation to read it</div>`}<div class="grow"></div>
      ${roundBtns(later, skipB(`data-act="other-x" data-pid="${esc(p.id)}"`, "Seen"), go(`data-out="${esc(liUrl(p, "reply"))}"`, "Open"))}</div>`;
    if (x.kind === "task" && !["message", "email"].includes(x.task.kind)) return `<div class="dk-card"><div class="dk-type">${title}</div>${who}<div class="dk-big sm">${esc(shortTask(x.task.text))}</div>${x.task.due && x.task.due < todayIso() ? `<div class="dk-why"><span class="late">${NetEngine.diff(x.task.due, todayIso())} d late</span></div>` : ""}<div class="grow"></div>
      ${roundBtns(later, skipB(`data-promisex="${esc(x.task.id)}"`), go(`data-promise="${esc(x.task.id)}"`, "Done"))}</div>`;
    const kind = x.kind === "task" ? tkind(x.task) : x.kind, d = draftFor(p, kind), c = deckChannel(p, x.kind === "task" ? (x.task.kind === "email" ? "email" : "keep_warm") : x.kind);
    if (x.kind === "task" && x.task.kind === "email" && p.email) { c.ch = "email"; c.direct = true; }
    const ACT = { linkedin: "send-li", whatsapp: "send-wa", imessage: "send-im", email: "send-em" };
    const send = c.direct ? go(`data-act="${ACT[c.ch] || "send-li"}"`, "Send") : deckSendMenu(p, c.ch);
    const skipKey = p.id + ":" + (x.kind === "task" ? "task" : x.kind) + ":skip";
    const skip = x.kind === "task" ? skipB(`data-promisex="${esc(x.task.id)}"`) : `<button class="dk-r" data-open="${esc(skipKey)}" data-deckskip="1"><b>✕</b><small>Skip</small></button>`;
    const top = x.kind === "reply" ? theirs() : x.kind === "task" ? `<div class="dk-why">${esc(shortTask(x.task.text))}</div>` : "";
    return `<div class="dk-card"><div class="dk-type">${title}</div>${who}${top}
      <div class="composer dk-comp" data-pid="${esc(p.id)}" data-kind="${esc(kind)}"${x.task ? ` data-task-id="${esc(x.task.id)}"` : ""}>
        ${c.ch === "email" ? `<input class="comp-subj" placeholder="Subject" value="${esc(d.subject || defSubject(p, kind))}">` : ""}
        <textarea class="comp-text dk-msg" rows="${Math.max(7, Math.min(20, d.text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 62)), 1)))}">${esc(d.text)}</textarea>
        ${st.open === skipKey ? needForm(p, skipKey.split(":")[1]) : ""}
        ${roundBtns(later, skip, send)}</div></div>`;
  }
  // referred, LinkedIn didn't work: a message to the person who referred them, asking for an introduction (sent on their usual channel)
  function introCard(x, p, title, later, skipB) {
    const r = person(p.introduced_by_id) || st.m.P.find(q => NetEngine.nameKey(q.name) === NetEngine.nameKey(p.introduced_by));
    if (!r) return `<div class="dk-card"><div class="dk-type">${title}</div><div class="dk-why">${esc(p.name)}: ${esc(p.introduced_by)} isn't in your contacts</div></div>`;
    // tu or vous: what you actually wrote to them last (a call recap or a message), else the usual rule
    const mine = (r.evs || []).filter(e => e.type === "message_sent" && e.text).map(e => e.text).pop() || "";
    const f = /\bvous\b/i.test(mine) ? "vous" : /\b(toi|ton|ta|tes|tu|te)\b/i.test(mine) ? "tu" : /^[A-Za-z ,.'!?]+$/.test(mine.slice(0, 60)) && mine ? "en" : NetEngine.form(r), first = r.name.split(" ")[0], last = r.name.split(" ").slice(-1)[0], tp = p.name.replace(/\s*\(.*\)\s*/, "");
    const text = f === "en" ? `Hello ${first},\n\nFollowing your advice, I tried to reach ${tp} on LinkedIn, but my request went unanswered.\n\nWould you be open to introducing us? A word from you would make all the difference.\n\nThank you again,\n\nThomas Galoux`
      : f === "vous" ? `Bonjour ${/^(Mme|Madame)/.test(r.civility || "") ? "Madame" : "Monsieur"} ${last},\n\nSuite à votre conseil, j'ai essayé de contacter ${tp} sur LinkedIn, mais ma demande est restée sans réponse.\n\nAccepteriez-vous de nous mettre en relation ? Un mot de votre part ferait sûrement la différence.\n\nMerci encore,\n\nThomas Galoux`
      : `Bonjour ${first},\n\nSuite à ton conseil, j'ai essayé de contacter ${tp} sur LinkedIn, mais ma demande est restée sans réponse.\n\nSerait-ce possible que tu nous mettes en relation ? Un mot de ta part ferait sûrement la différence.\n\nMerci encore,\n\nThomas Galoux`;
    const ik = "task_intro_" + p.id, ai = draftFor(r, ik), d = ai.ai ? ai : { text };
    return `<div class="dk-card" data-introfor="${esc(p.id)}"><div class="dk-type">${title}</div>
      <div class="dk-who" data-person="${esc(r.id)}">${avatarSmall(r)}<div><div class="dk-name">${esc(r.name)}</div><div class="dk-firm">${esc(firmCase(r.firm || ""))}</div></div></div>
      <div class="dk-why">To meet <b>${esc(tp)}</b>${p.firm ? ` (${esc(firmCase(p.firm))})` : ""}: your LinkedIn request didn't work</div>
      <div class="composer dk-comp" data-pid="${esc(r.id)}" data-kind="${esc(ik)}"><textarea class="comp-text dk-msg" rows="12">${esc(d.text)}</textarea>
      ${roundBtns(later, skipB(`data-introskip="${esc(p.id)}"`), deckSendMenu(r, deckChannel(r, "keep_warm").ch))}</div></div>`;
  }
  function deckSendMenu(p, rec) {
    const mob = mobileOf(p), opts = [["linkedin", "send-li", "LinkedIn", true], ["whatsapp", "send-wa", "WhatsApp", !!mob], ["imessage", "send-im", "iMessage", !!mob], ["email", "send-em", "E-mail", !!p.email]];
    const r = opts.find(o => o[0] === rec && o[3]) || opts[0], list = [r, ...opts.filter(o => o !== r)];
    return `<details class="dk-send"><summary class="dk-r go"><b>→</b><small>Send</small></summary><div class="dk-menu">${list.map(o => o[3]
      ? `<button class="${o === r ? "rec" : ""}" data-act="${o[1]}" data-deckgo="1">${o[2]}</button>` : `<div class="off">${o[2]}</div>`).join("")}</div></details>`;
  }


  P.todayList = () => {
    const t = st.m.today, out = [deviceBar(), line()], ar = archInfo();
    let snooze = 0; try { snooze = +localStorage.getItem("myapp-arch-later") || 0; } catch (e) {}
    // safety net: a real recorded call (10+ min) with no recap 6 h later is flagged at the top, so nothing gets lost silently
    const noRecap = st.m.P.map(p => ({ p, e: p.evs.filter(e => e.type === "call_done" && e.channel === "recording" && (e.duration || 0) >= 600
        && Date.now() - new Date(e.at) > 6 * 3600e3 && Date.now() - new Date(e.at) < 14 * 864e5).slice(-1)[0] }))
      .filter(x => x.e && !recapsOf(x.p).some(r => String(r.at) >= String(x.e.at).slice(0, 10)));
    if (noRecap.length) out.splice(1, 0, `<div class="device warn"><i class="ic ic-warn"></i> Recap missing for ${noRecap.map(x => `<a href="#" data-person="${esc(x.p.id)}">${esc(x.p.name)}</a> (call ${esc(fmt(x.e.at))}, ${Math.round(x.e.duration / 60)} min)`).join(", ")}. It should have been written by now: tell Claude in the chat.</div>`);
    if (ar.old && Date.now() - snooze > 3 * 864e5) out.splice(1, 0, `<div class="device arch-nudge">${ar.days === null ? "No LinkedIn archive imported yet." : `Your LinkedIn archive is ${ar.days} days old.`} Update it so your history stays exact. <button class="btn mini primary" data-arch="open">Update ↗</button><button class="btn mini ghost" data-arch="later">Later</button></div>`);
    const rep = [...t.copies.filter(p => Date.now() - new Date(p.st.s.copied.at) > 2 * 3600e3).map(p => prow(p, `You copied a ${esc(p.st.s.copied.kind || "")} message ${fmt(p.st.s.copied.at)}: did you send it?`,
      `<button class="btn mini ghost" data-act="notsent" data-pid="${esc(p.id)}">Not sent</button><button class="btn mini primary" data-act="confirm" data-pid="${esc(p.id)}">Yes, sent</button>`)),
      ...t.replies.filter(free).map(p => msgRow(p, "reply", `${chan(p.st.s.lastRecv.channel)} ${esc(p.st.info)}`))];
    const dt = dueTasks(), resch = (t.reschedule || []).filter(free).map(p => msgRow(p, "keep_warm", esc(p.st.info) + " · find another moment"));
    const th = t.thanks.filter(free).map(p => msgRow(p, "thanks", esc(p.st.info)));
    const left = st.m.counters.msgLeft, tp = taskPeople(), lp = laterTaskPeople(), ok = p => free(p) && !tp.has(p.id);
    const cold = [...t.followups.filter(ok).map(p => msgRow(p, "followup", esc(p.st.info))), ...t.first.filter(ok).filter(p => !lp.has(p.id)).map(p => msgRow(p, "first", esc(p.st.info))),
                  ...t.dormant.filter(ok).map(p => msgRow(p, "first", esc(p.st.info)))];
    const warm = t.keepWarm.filter(ok).filter(p => !lp.has(p.id)).map(p => msgRow(p, "keep_warm", esc(p.st.info)));
    const oth = otherMsgs().map(p => prow(p, snipT(p.st.s.lastRecv) + ` · ${esc(fmtT(p.st.s.lastRecv.at))}`,
      `<a class="btn mini primary" href="${esc(liUrl(p, "reply"))}" target="_blank" rel="noopener">Open ↗</a>${p.passive ? `<button class="btn mini ghost" data-act="track" data-pid="${esc(p.id)}">Track</button>` : ""}<button class="btn mini ghost" data-act="other-x" data-pid="${esc(p.id)}" title="Seen, nothing to do">Seen</button>`));
    const waiting = st.m.P.filter(p => !free(p)).length;
    // one list, in the order to do things: replies (owed), tasks, thank-yous, cold messages (within today's limit), keep in touch, other messages
    const grp = (label, rows, key, n = 5) => rows.length ? `<div class="tg-h">${label}<span>${rows.length}</span></div>` + more(key, rows, n) : "";
    const coldRows = cold.slice(0, left);
    const body = grp("Replies", rep, "t-rep", 8) + grp("Tasks", [...dt.map(taskRow), ...resch], "t-task", 5) + grp("Thank-you notes", th, "t-th", 5)
      + grp("Cold messages", coldRows, "t-cold", 5) + (cold.length > left ? `<div class="hint">${left ? cold.length - left + " more wait for tomorrow" : `Daily limit reached (${st.m.S.messagesDayMax}): the rest waits for tomorrow`}.</div>` : "")
      + grp("Keep in touch", warm, "t-warm", 3) + grp("Other LinkedIn messages", oth, "t-oth", 3)
      + (waiting ? `<div class="hint">${waiting} message${waiting > 1 ? "s are" : " is"} being rewritten by Claude from your comment (<a href="#networking/claude">Claude's changes</a>).</div>` : "");
    const n = rep.length + dt.length + resch.length + th.length + coldRows.length + warm.length + oth.length;
    out.push(card("Today", n, body || empty("Nothing left for today.")));
    return out.join("");
  };
  // a message you commented on leaves Today until Claude has rewritten it
  const free = p => !(st.notes || []).some(n => n.person === p.id && n.status === "pending" && n.on_draft);
  P.claude = () => changesCard() || `<div class="page-intro">What Claude did with your notes and comments shows here. Write a note on any contact card (Claude · AI box), or <i class="ic ic-chat"></i> Comment a message.</div>` + empty("Nothing new: everything is checked.");
  const snipT = e => e && e.text ? `“${esc(e.text.replace(/\s+/g, " ").slice(0, 110))}${e.text.length > 110 ? "…" : ""}”` : `<span class="muted">LinkedIn notice: open the conversation once to load the text</span>`;
  const otherMsgs = () => st.m.P.filter(p => p.st.stage === "other_msg").sort((a, b) => b.st.s.lastRecv.at.localeCompare(a.st.s.lastRecv.at));
  function trackPerson(id) {
    const p = person(id); if (!p) return;
    const np = { id: p.id, name: p.name, title: p.title || "", firm: p.firm || "", linkedin: p.linkedin || "", lang: p.lang || "FR", seniority: "", origin: "connection", notes: [] };
    newPerson(np, [], "track " + p.name); toast(`${p.name} is now tracked.`, true);
    if (!$("person-wrap").hidden) openPerson(id);
  }
  const chan = c => `<span class="chan chan-${esc(c || "linkedin")}">${esc(CH[c] || "LinkedIn")}</span>`;

  function netRow(n) {
    const k = "net:" + n.key, fake = netPerson(n), ks = fake.id + ":dormant:skip";
    return `<div class="row ${st.open === k || st.open === ks ? "is-open" : ""}"><div class="row-main"><div class="row-title">${esc(n.name)} <span class="muted">· old connection</span></div><div class="row-sub">${esc(n.headline.slice(0, 110))}</div></div>
      <div class="row-side"><button class="btn mini ghost" data-open="${esc(ks)}">${st.open === ks ? "Close" : "No need"}</button><button class="btn mini primary" data-open="${esc(k)}">${st.open === k ? "Close" : "Write"}</button></div></div>
      ${st.open === k ? netComposer(n) : ""}${st.open === ks ? needForm(fake, "dormant").replace('class="noneed"', `class="noneed" data-net="${esc(n.key)}"`) : ""}`;
  }
  const netPerson = n => ({ id: "net-" + n.key.replace(/\s+/g, "-"), name: n.name, title: n.headline, firm: "", alumni: n.school || "", lang: "FR", seniority: "", origin: "network", notes: [] });
  function netComposer(n) {
    const fake = { id: "net-" + n.key.replace(/\s+/g, "-"), name: n.name, title: n.headline, firm: "", alumni: n.school, lang: "FR", seniority: "", st: { s: {}, bestChannel: "linkedin" } };
    return composer(fake, "first").replace('data-kind="first"', `data-kind="first" data-net="${esc(n.key)}"`);
  }

  /* LinkedIn archive: the full export (messages, requests, acceptances) re-imported by the Mac → exact history.
     The button opens LinkedIn's download page; the Mac imports the file as soon as it lands in Downloads. */
  const ARCH_URL = "https://www.linkedin.com/mypreferences/d/download-my-data";
  function archInfo() {
    const li = st.base.linkedin_import || {}, days = li.at ? Math.floor((Date.now() - new Date(li.at)) / 864e5) : null;
    const mac = String(((st.m.device || {}).sources || {}).archive || "");
    return { li, days, mac, old: days === null || days >= 14 };
  }
  function archiveBlock() {
    const a = archInfo(), open = st.open === "arch";
    const when = a.days === null ? "Never imported" : `Last archive: ${fmt(a.li.at)} (${a.days === 0 ? "today" : a.days === 1 ? "yesterday" : a.days + " days ago"})`;
    const mac = /found/.test(a.mac) ? `<span class="rc-ok small">Archive found in Downloads: importing…</span>`
      : /^error/.test(a.mac) ? `<span class="bad small"><i class="ic ic-warn"></i> ${esc(a.mac.replace(/^error:?\s*/, ""))}</span>` : "";
    return `<div class="arch-line"><span class="muted small">${when}</span>${mac}<button class="btn mini ${a.old ? "primary" : ""}" data-arch="open">Update with a LinkedIn archive ↗</button>${tip("Re-imports your full LinkedIn history: exact message dates and texts, requests sent, acceptances. It fixes anything the live sync missed. Do it every 2 weeks.")}</div>` +
      (open ? `<ol class="arch-steps small">
        <li>On the LinkedIn page that just opened, click <b>Request new archive</b> (the larger one, with connections and messages).</li>
        <li>Wait for LinkedIn's e-mail (up to 24 h).</li>
        <li>Download the file from the e-mail and leave it in <b>Downloads</b>. Your Mac imports it within 2 minutes and notifies you.</li></ol>
        <button class="btn mini ghost" data-arch="close">Close</button>` : "");
  }

  P.requests = () => {
    const t = st.m.today, T = todayIso();
    const fdone = st.ov.firm_done || {};
    const firms = t.firms.filter(f => fdone[f.firm_id || f.firm] !== T);          // just clicked: gone at once (the engine keeps it out 14 days)
    const wait = t.firmsWaiting || [];
    const cool = t.cooling.filter(p => NetEngine.diff(T, p.st.due) <= 14);         // only the ones coming back within 2 weeks
    const lastSync = [(st.ov.list_sync || {}).sent, (st.ov.list_sync || {}).conn, st.ov.sent_sync_at].filter(Boolean).sort().pop();
    const addCard = card("Add someone yourself", null, `<div class="hint">For someone who is not in the list above (a person met elsewhere, a referral…): paste their LinkedIn link.</div><button class="btn mini ${st.open === "firm:" ? "" : "primary"}" data-open="firm:">${st.open === "firm:" ? "Close" : "Add a person"}</button>${st.open === "firm:" ? addForm(null) : ""}`);
    const syncCard = card("Sync with LinkedIn", null, `<div class="hint">Automatic: open one of these pages in Safari and scroll to the bottom. MyApp updates your requests and new connections within seconds. Requests you send with Connect are also recorded at once.</div>
        <div class="sync-links"><a class="btn mini" href="https://www.linkedin.com/mynetwork/invitation-manager/sent/" target="_blank" rel="noopener">Sent invitations ↗</a><a class="btn mini" href="https://www.linkedin.com/mynetwork/invite-connect/connections/" target="_blank" rel="noopener">Connections ↗</a>
        <span class="${st.syncResult ? "rc-ok small" : "muted small"}">${st.syncResult || (lastSync ? "Last sync " + fmtT(lastSync) : "Never synced")}</span></div>${syncMissingHtml()}<div class="arch-sep"></div>${archiveBlock()}`);
    return card(`Firms for today${tip(`Click a firm: LinkedIn opens on its people, already filtered. Send 1 or 2 requests (1 senior, 1 junior), then press Requests sent. Order: referred in a call, open offer, recent application, your ranking. ${t.firmsPerDay} firms a day.`)}`, firms.length,
        (firms.length ? `<div class="firm-grid">${firms.map(firmBlock).join("")}</div>` : empty(`Done for today: ${t.firmsDoneToday} firm${t.firmsDoneToday > 1 ? "s" : ""}. New list tomorrow.`)) +
        (wait.length ? `<details class="firm-wait"><summary>${wait.length} firm${wait.length > 1 ? "s" : ""} waiting for acceptances</summary>${wait.map(f => `<div class="row"><div class="row-main"><div class="row-title">${esc(f.firm)}</div><div class="row-sub">sent ${esc(fmt(f.sentOn))} · back ${esc(fmt(NetEngine.addDays(f.sentOn, 14)))} if nobody accepts</div></div><div class="row-side"><button class="btn mini ghost" data-firmundo="${esc((f.ids || [f.firm_id || f.firm]).join("|"))}">Undo</button></div></div>`).join("")}</details>` : "")) +
      `<div class="pair">${addCard}${syncCard}</div>` +
      card("Referred in calls", t.referred.length, t.referred.map(p => { const k = p.id + ":referral:skip";
        return prow(p, `Referred by ${esc(p.introduced_by)}`, `<a class="btn mini ghost" href="${esc(profileUrl(p))}" target="_blank" rel="noopener">Profile ↗</a><button class="btn mini primary" data-act="req-sent" data-pid="${esc(p.id)}">Request sent ✓</button><button class="btn mini ghost" data-open="${esc(k)}" title="Not sending a request">${st.open === k ? "Close" : "✕"}</button>`, k) + (st.open === k ? refForm(p) : ""); }).join("") || empty("None.")) +
      (cool.length ? card("Invite again soon", cool.length, `<div class="hint">You withdrew a request to them. They come back under "Referred in calls" 6 months later; shown here 2 weeks before.</div>` + cool.map(p => prow(p, `Referred by ${esc(p.introduced_by)}`, `<span class="soon">from ${fmt(p.st.due)}</span>`)).join("")) : "") +
      card("Withdraw (3+ weeks)", st.m.P.filter(p => p.st.stage === "withdraw").length, st.m.P.filter(p => p.st.stage === "withdraw").map(p => prow(p, esc(p.st.info), `<button class="btn mini" data-act="withdrawn" data-pid="${esc(p.id)}">Withdrawn ✓</button>`)).join("") || empty("None."));
  };

  P.replies = () => {
    // Everyone who already answered you at least once (not cold), on any app: what waits for you, and what you answered
    const T = todayIso();
    const wait = st.m.P.filter(p => p.st.stage === "reply").sort((a, b) => (b.st.s.lastRecv.at || "").localeCompare(a.st.s.lastRecv.at || ""));
    const answered = st.m.P.filter(p => !p.passive && p.st.stage !== "reply" && !["personal", "closed"].includes(p.st.stage) && p.st.s.lastRecv && p.st.s.lastSent
        && p.st.s.lastSent.at > p.st.s.lastRecv.at && NetEngine.diff(NetEngine.day(p.st.s.lastSent.at), T) <= 14)
      .sort((a, b) => b.st.s.lastSent.at.localeCompare(a.st.s.lastSent.at));
    const tag = p => p.st.s.callDone ? `<span class="stage-chip">after call</span>` : p.st.s.callBooked ? `<span class="stage-chip">call booked</span>` : `<span class="stage-chip">before call</span>`;
    const snip = e => e && e.text ? `“${esc(e.text.replace(/\s+/g, " ").slice(0, 110))}${e.text.length > 110 ? "…" : ""}”` : `<span class="muted">(text not loaded: open the conversation once)</span>`;
    const row = p => msgRow(p, "reply", `${chan(p.st.s.lastRecv.channel)} ${tag(p)} ${fmtT(p.st.s.lastRecv.at)} · ${snip(p.st.s.lastRecv)}`);
    const arow = p => prow(p, `${chan(p.st.s.lastSent.channel)} ${tag(p)} you answered ${fmtT(p.st.s.lastSent.at)} · ${snip(p.st.s.lastSent)}`, `<span class="muted small">waiting for them</span>`);
    return `<div class="page-intro">Everyone who has answered you, on any app (LinkedIn, WhatsApp, iMessage), before or after a call. Cold contacts who haven't answered yet are in Cold messages.</div>` +
      card("Waiting for your answer", wait.length, wait.map(row).join("") || empty("Nobody waiting for your answer."), "accent") +
      card("Answered · waiting for them", answered.length, more("rep-answered", answered.map(arow), 5) || empty("Nothing in the last 2 weeks."));
  };

  P.cold = () => {
    const all = st.m.P, T = todayIso();
    const first = all.filter(p => p.st.stage === "first" && !p.st.paused);
    const fu = all.filter(p => p.st.stage === "followup" && !p.st.paused), fuDue = fu.filter(p => p.st.due <= T), fuNext = fu.filter(p => p.st.due > T).sort((a, b) => a.st.due.localeCompare(b.st.due));
    const dorm = all.filter(p => p.st.stage === "dormant").sort((a, b) => NetEngine.levelOf(a.title) - NetEngine.levelOf(b.title));
    const kw = all.filter(p => p.st.stage === "keep_warm").sort((a, b) => (a.st.due || "9").localeCompare(b.st.due || "9"));
    return `<div class="net-grid"><div class="net-col">` +
      card("First messages", first.length, more("cold-first", first.map(p => msgRow(p, "first", esc(p.st.info) + (p.st.due > T ? ` · from ${fmt(p.st.due)}` : ""))), 8) || empty("Nobody new.")) +
      card(`Follow-ups due`, fuDue.length, more("cold-fu", fuDue.map(p => msgRow(p, "followup", esc(p.st.info)))) || empty("None due.")) +
      card("Keep warm", kw.filter(p => p.st.due <= T).length, more("cold-kw", kw.map(p => p.st.due <= T ? msgRow(p, "keep_warm", esc(p.st.info)) : prow(p, esc(p.st.info), when(p.st.due))))) +
      `</div><div class="net-col">` +
      card("Connected, never messaged", dorm.length, more("cold-dorm", dorm.map(p => msgRow(p, "first", esc(p.st.info))))) +
      card("Next follow-ups", fuNext.length, more("cold-fun", fuNext.map(p => prow(p, esc(p.st.info), when(p.st.due))))) +
      `</div></div>`;
  };

  const sheetOf = p => p.evs.filter(e => e.type === "note" && e.kind === "call_sheet").slice(-1)[0];
  function sheetLine(p, at) {
    const sh = sheetOf(p);
    // a call moved to another time keeps its sheet (same person, written in the last 30 days)
    if (sh && (!sh.call_at || sh.call_at === (at || "").slice(0, 16) || sh.at >= p.st.s.callBooked.at || NetEngine.diff(NetEngine.day(sh.at), todayIso()) <= 30))
      return `<details class="tl-doc sheet"><summary><i class="ic ic-file"></i> Call sheet${sh.file ? ` <button class="btn mini ghost" data-sheet="${esc(sh.file)}">Word ↓</button>` : ""}</summary><div class="tl-t">${recapHtml(sh.text)}</div></details>`;
    if (!at || NetEngine.diff(todayIso(), at.slice(0, 10)) > 4) return `<div class="muted small">Call sheet: written 4 days before the call.</div>`;
    if (st.profiles && !(st.profiles[p.id]?.text || "").length) return `<div class="muted small">Call sheet: open their LinkedIn profile in Safari and scroll to the bottom first; the sheet follows at the next run.</div>`;
    return `<div class="muted small"><i class="ic ic-file"></i> Call sheet coming ${tip("Claude writes it at the next run (8:00, 12:00, 16:00 or 20:00), once their LinkedIn profile is saved.")}</div>`;
  }
  async function openSheet(name) {
    try { const b = await GH.readBlob("state/callsheets/" + name); const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([b], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })); a.download = name; a.click(); }
    catch { toast("Word file not available yet", false); }
  }
  document.addEventListener("click", e => { const b = e.target.closest("[data-out]"); if (!b || !b.closest("#networking")) return; e.preventDefault(); e.stopPropagation(); openOut(b.dataset.out); }, true);
  document.addEventListener("click", e => { const b = e.target.closest("[data-sheet]"); if (b) { e.preventDefault(); e.stopPropagation(); openSheet(b.dataset.sheet); } }, true);
  // Calls: the next call big (Record + Call sheet, rare actions in ···); what's left to schedule; the past small, on a grey timeline
  P.calls = () => {
    const all = st.m.P, T = todayIso();
    const up = all.filter(p => p.st.stage === "call").sort((a, b) => (a.st.s.callBooked.call_at || "9").localeCompare(b.st.s.callBooked.call_at || "9"));
    const timed = up.filter(p => /T\d\d:\d\d/.test(p.st.s.callBooked.call_at || "")), noTime = up.filter(p => !timed.includes(p));
    const log = all.filter(p => p.st.stage === "call_log");
    const done = all.filter(p => p.st.s.callDone).sort((a, b) => b.st.s.callDone.at.localeCompare(a.st.s.callDone.at));
    const tm = at => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const dayL = d => d === T ? "Today" : NetEngine.diff(T, d) === 1 ? "Tomorrow" : new Date(d + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
    const inH = at => { const m = Math.round((new Date(at) - Date.now()) / 6e4); return m < -5 ? "now" : m < 60 ? `in ${Math.max(0, m)} min` : m < 24 * 60 ? `in ${Math.round(m / 60)} h` : ""; };
    const recd = st.m.P.map(p => ({ p, e: p.evs.filter(e => e.type === "call_done" && e.channel === "recording" && Date.now() - new Date(e.at) < 48 * 3600e3).slice(-1)[0] }))
      .filter(x => x.e && !recapsOf(x.p).some(r => String(r.at) >= String(x.e.at).slice(0, 10)));
    const tbc = NetEngine.proposals(st.m, T, st.ov.proposals_done);
    const out = [];
    // 1. the next call
    const n = timed[0];
    if (n) {
      const at = n.st.s.callBooked.call_at, sh = sheetOf(n), mk = "callmore:" + n.id, ck = "calldt:" + n.id, sk = "sheet:" + n.id, recOn = st.rec && st.rec.pid === n.id;
      out.push(`<div class="cl-hero"><details class="cl-more" ${st.open === mk ? "open" : ""}><summary data-open="${esc(mk)}">···</summary><div class="cl-menu">
          <button data-open="${esc(ck)}">Change time</button><button data-act="call-missed" data-pid="${esc(n.id)}">Didn't happen</button><button data-act="call-done" data-pid="${esc(n.id)}">Mark as done</button></div></details>
        <div class="cl-k">Next call</div><div class="cl-w">${esc(dayL(NetEngine.day(at)))} ${esc(tm(at))}<span>${esc(inH(at))}</span></div>
        <div class="cl-n" data-person="${esc(n.id)}">${esc(n.name)}</div><div class="cl-f">${esc(firmCase(n.firm || n.title || ""))}</div>
        ${st.open === ck ? `<div class="cl-dt"><input type="datetime-local" class="dt" data-calldt="${esc(n.id)}" value="${esc(at.slice(0, 16))}"></div>` : ""}
        <div class="cl-bt">${recPill(n.id, recOn)}${sh ? `<button class="pill-2 ${st.open === sk ? "on" : ""}" data-open="${esc(sk)}">Call sheet</button>` : `<span class="cl-soon">Call sheet coming</span>`}</div></div>
        ${sh && st.open === sk ? `<div class="cl-sheet">${sh.file ? `<button class="btn mini ghost" data-sheet="${esc(sh.file)}">Word ↓</button>` : ""}${recapHtml(sh.text)}</div>` : ""}`);
    }
    // later booked calls: one line each
    const later = timed.slice(1);
    if (later.length) out.push(`<div class="cl-h">Then</div><div class="cl-card">${later.map(p => { const at = p.st.s.callBooked.call_at;
      return `<div class="cl-r"><div class="cl-rt"><b>${esc(tm(at))}</b><span>${esc(dayL(NetEngine.day(at)))}</span></div><div class="cl-g"><div class="cl-rn" data-person="${esc(p.id)}">${esc(p.name)} <span>· ${esc(firmCase(p.firm || ""))}</span></div></div></div>`; }).join("")}</div>`);
    // 2. to schedule: they agreed, no time yet; times you proposed, not confirmed
    // a call talked about in the last 10 days ("dispo à 11h30", "envoie-moi ton numéro", "on s'appelle"…) with no time booked
    const talk = toSchedule();
    const sched = [...noTime.map(p => ({ p, k: "set" })), ...talk.map(x => ({ p: x.p, k: "talk", e: x.e })), ...tbc.map(x => ({ p: x.p, k: "tbc", x }))];
    // one line each: Write (Claude's message to fix the call), the calendar (you set the day and time yourself), ✕ (no call)
    if (sched.length) out.push(`<div class="cl-h">To schedule</div><div class="cl-card">${sched.map(({ p, k, x }) => {
      const ck = "calldt:" + p.id, wk = "schedw:" + p.id, task = { id: "sched_" + p.id, kind: "message", text: "Fix the call" };
      const xBtn = k === "tbc" ? `<button class="cl-x" data-tbcx="${esc(x.key)}" title="Remove">✕</button>` : k === "talk" ? `<button class="cl-x" data-schedx="${esc(p.id)}" title="Remove">✕</button>` : `<button class="cl-x" data-act="call-missed" data-pid="${esc(p.id)}" title="Remove">✕</button>`;
      return `<div class="cl-r cl-sr"><div class="cl-g"><div class="cl-rn" data-person="${esc(p.id)}">${esc(p.name)} <span>· ${esc(firmCase(p.firm || ""))}</span></div></div>
        ${xBtn}<button class="cl-cal ${st.open === ck ? "on" : ""}" data-open="${esc(ck)}" title="Set the day and time">${CAL_SVG}</button><button class="cl-w ${st.open === wk ? "on" : ""}" data-open="${esc(wk)}">${st.open === wk ? "Close" : "Write"}</button></div>
        ${st.open === ck ? `<div class="cl-dt"><input type="datetime-local" class="dt" data-calldt="${esc(p.id)}"></div>` : ""}
        ${st.open === wk ? `<div class="cl-comp">${composer(p, "task_sched", task)}</div>` : ""}`; }).join("")}</div>`);
    // did it happen? / recorded, recap coming
    const chk = [...log.map(p => ({ p, t: "Did it happen? " + fmtT(p.st.s.callBooked.call_at), b: `<button class="pill-2" data-act="call-missed" data-pid="${esc(p.id)}">No</button><button class="pill-2" data-act="call-done" data-pid="${esc(p.id)}">Yes</button>` })),
      ...recd.map(({ p, e }) => ({ p, t: `Recorded ${fmtT(e.at)} · recap coming`, b: `<button class="pill-2" data-act="rec-undo" data-pid="${esc(p.id)}" data-eid="${esc(e.id)}">Didn't happen</button>` }))];
    if (chk.length) out.push(`<div class="cl-h">To check</div><div class="cl-card">${chk.map(c => `<div class="cl-r"><div class="cl-g"><div class="cl-rn" data-person="${esc(c.p.id)}">${esc(c.p.name)}</div><div class="cl-s">${esc(c.t)}</div></div>${c.b}</div>`).join("")}</div>`);
    if (!out.length) out.push(`<div class="cl-empty">No call booked.</div>`);
    // 3. past: small, grey timeline
    const q = (st.cdq || "").toLowerCase(), list = done.filter(p => !q || (p.name + " " + (p.firm || "")).toLowerCase().includes(q)), shown = st.open === "cl-all" || q ? list : list.slice(0, 6);
    out.push(`<div class="cl-past-h">Past</div><div class="cl-tl">${shown.map(p => { const rc = recapsOf(p)[0];
      return `<div class="cl-pr"><span class="d">${esc((p.st.s.callDone.approx ? "~" : "") + fmt(p.st.s.callDone.at))}</span><span class="x" data-person="${esc(p.id)}"><b>${esc(p.name)}</b> · ${esc(firmCase(p.firm || ""))}</span>${rc ? `<a data-recapof="${esc(p.id)}">Recap ›</a>` : `<a class="miss" data-recapof="${esc(p.id)}">No recap</a>`}</div>`; }).join("") || `<div class="cl-pr"><span class="x">${q ? "No call matches." : "None yet."}</span></div>`}</div>
      <div class="cl-foot">${list.length > 6 && st.open !== "cl-all" && !q ? `<a data-open="cl-all">${list.length - 6} more</a> · ` : ""}<input class="cl-q" data-cdq placeholder="search" value="${esc(st.cdq || "")}"></div>`);
    return `<div class="tw"><div class="cl">${out.join("")}</div><div class="tw-side">${daySide()}</div></div>`;
  };
  // the same Record button everywhere (Calls, Courses): red pill, first in the card; Stop at the same place while recording
  const recPill = (pid, on) => on ? `<button class="rec-pill on" data-rec="${esc(pid)}"><i></i>Stop</button>` : `<button class="rec-pill" data-rec="${esc(pid)}" ${st.rec ? "disabled" : ""}><i></i>Record</button>`;

  /* Advice from the call recaps: the "Retour Conseils" block ([Catégorie] lines), else the "Conseils" bullets */
  function adviceFromRecaps() {
    const out = [];
    st.m.P.forEach(p => recapsOf(p).forEach(r => {
      const L = String(r.text || "").replace(/```/g, "").split("\n").map(x => x.trim());
      let i = L.findIndex(x => /RETOUR CONSEILS\s*—/i.test(x)), items = [];
      const isEnd = x => /^#*\s*[A-H]\.\s/.test(x) || /^Calls ·/.test(x) || /^(Journal de progression|Point fort|Axe\b|Grille|Feedback)/i.test(x);
      if (i >= 0) {
        for (const x0 of L.slice(i + 1)) {
          const x = x0.replace(/^[-•→]\s*/, "");
          if (isEnd(x0) || isEnd(x)) break;
          if (!x) continue;
          const m = x.match(/^\[([^\]]+)\]\s*(.*)$/);
          if (m) items.push({ theme: m[1], text: m[2] });
          else if (items.length && (/^[a-zà-ÿ(«"0-9]/.test(x) || x.length < 28)) items[items.length - 1].text += " " + x;   // wrapped line
          else items.push({ theme: "", text: x });
        }
      } else {
        recapKeys(r.text.replace(/\{\/?r\}/g, "")).forEach(t => items.push({ theme: "", text: t }));
      }
      const guess = t => /candidat|postul|stage|\bcv\b|entretien|recrut/i.test(t) ? "Candidature" : /contact|réseau|networking|écrire|linkedin|mise en relation|citer/i.test(t) ? "Networking"
        : /pitch|thèse|catalyseur/i.test(t) ? "Pitch" : /modèl|excel|cash|valoris|analyse|rapport|gouvernance|cfa|certif|portefeuille/i.test(t) ? "Technique" : "Carrière";
      items.forEach((a, k) => out.push({ id: r.id + ":" + k, pid: p.id, from: p.name, firm: p.firm, at: r.at, theme: (a.theme || guess(a.text)).trim(), text: a.text.replace(/\{\/?[rgb]\}/g, "").trim() }));
    }));
    return out;
  }

  /* Call advice: the database rebuilt by Claude from all recaps (one concrete action each, merged, scored), by category,
     sorted by impact then ease. ✕ removes one for good; Send to TO DO when you decide to act on it. */
  const CATS = ["Analyse & recherche", "Compétences & outils", "Pitch & entretiens", "Candidatures & timing", "Networking", "Carrière & choix de poste", "Formations & lectures", "Marchés & secteurs"];
  const EASE = { today: ["Today", 0], week: ["This week", 1], long: ["Long term", 2] }, IMP = { 3: "High impact", 2: "Medium", 1: "Low" };
  const srcLinks = a => (a.sources || []).map(x => `<a class="pname" data-recapof="${esc(x.person)}">${esc(x.name || "")}</a>`).join(", ");
  P.advice = () => {
    const db = st.advice, hidden = st.ov.advice_hidden || {}, todo = st.ov.advice_todo || {};
    if (!db || !(db.advice || []).length) return `<div class="page-intro">The advice database is being built from your ${st.m.P.filter(p => recapsOf(p).length).length} call recaps. It appears after the next run (8:00, 12:00, 16:00, 20:00).</div>`;
    const list = db.advice.filter(a => !hidden[a.id]).sort((a, b) => b.impact - a.impact || EASE[a.ease][1] - EASE[b.ease][1] || (b.sources || []).length - (a.sources || []).length);
    const cats = st.advCat ? [st.advCat] : CATS;
    const row = a => `<div class="row adv"><div class="row-main"><div class="row-title">${esc(a.text)}</div>
        <div class="row-sub"><span class="imp imp-${a.impact}">${IMP[a.impact]}</span><span class="ease">${EASE[a.ease][0]}</span>${(a.sources || []).length > 1 ? `<span class="rep">said by ${a.sources.length}</span>` : ""} ${srcLinks(a)}</div>
        ${a.why ? `<div class="row-sub small muted">${esc(a.why)}</div>` : ""}</div>
        <div class="row-side"><button class="btn mini ${todo[a.id] ? "" : "ghost"}" data-advice="${esc(a.id)}" data-auto="1">${todo[a.id] ? "In TO DO ✓" : "Send to TO DO"}</button><button class="btn mini ghost" data-advhide="${esc(a.id)}" title="Remove this advice">✕</button></div></div>`;
    return `<div class="page-intro">${list.length} pieces of advice from your call recaps, sorted by impact, then how fast you can apply them. Updated after each new recap (${fmtT(db.at)}).</div>
      <div class="seg wrap"><button class="seg-b ${!st.advCat ? "on" : ""}" data-advcat="">All <span>${list.length}</span></button>${CATS.map(c => `<button class="seg-b ${st.advCat === c ? "on" : ""}" data-advcat="${esc(c)}">${esc(c)} <span>${list.filter(a => a.category === c).length}</span></button>`).join("")}</div>` +
      cats.map(c => { const it = list.filter(a => a.category === c); return it.length ? card(esc(c), it.length, more("adv-" + c, it.map(row), st.advCat ? 99 : 5)) : ""; }).join("");
  };
  /* Interview questions database, by role (from the recaps): your prep material */
  const ROLES = ["Sell-side ER", "Buy-side analyst", "Assistant PM", "PM", "PE", "Private debt", "Credit analyst", "M&A", "ECM", "DCM", "TS", "Private banking", "General"];
  P.interview = () => {
    const qs = ((st.advice || {}).interview || []).filter(q => !(st.ov.iv_hidden || {})[q.id]);
    if (!qs.length) return `<div class="page-intro">The interview-question database is being built from your call recaps. It appears after the next run.</div>`;
    const roles = ROLES.filter(r => qs.some(q => q.role === r)), sel = st.ivRole && roles.includes(st.ivRole) ? [st.ivRole] : roles;
    return `<div class="page-intro">Every interview question, test or case people told you about, by role, with what the interviewer looks for. ${qs.length} so far.</div>
      <div class="seg wrap"><button class="seg-b ${!st.ivRole ? "on" : ""}" data-ivrole="">All <span>${qs.length}</span></button>${roles.map(r => `<button class="seg-b ${st.ivRole === r ? "on" : ""}" data-ivrole="${esc(r)}">${esc(r)} <span>${qs.filter(q => q.role === r).length}</span></button>`).join("")}</div>` +
      sel.map(r => card(esc(r), qs.filter(q => q.role === r).length, qs.filter(q => q.role === r).map(q => `<div class="row"><div class="row-main"><div class="row-title">${esc(q.question)}</div>
        ${q.tip ? `<div class="row-sub"><i class="ic ic-bulb"></i> ${esc(q.tip)}</div>` : ""}<div class="row-sub small">${srcLinks(q)}</div></div>
        <div class="row-side"><button class="btn mini ghost" data-ivhide="${esc(q.id)}" title="Remove">✕</button></div></div>`).join(""))).join("");
  };

  P.network = () => {
    const q = st.q.toLowerCase(), T0 = todayIso();
    if (st.netTab === "firms") return tabs() + P.requests();     // the former Requests page: your firms, referrals, sync, withdrawals
    if (st.netTab === "connections") {
      // every LinkedIn connection you don't track: only the LinkedIn conversation is kept for them
      const lastAt = p => (p.st.s.lastRecv || {}).at || (p.st.s.lastSent || {}).at || "";
      const list = passiveP().filter(p => !q || (p.name + " " + (p.aka || "") + " " + p.title).toLowerCase().includes(q))
        .sort((a, b) => a.st.prio - b.st.prio || lastAt(b).localeCompare(lastAt(a)) || a.name.localeCompare(b.name));
      return tabs() + `<div class="hint">People you don't track. Only their LinkedIn conversation is kept. Click someone to see it, or to start tracking them.</div>
        <table class="ftable"><thead><tr><th>Name</th><th>Headline</th><th>Last message</th><th>Status</th></tr></thead><tbody>` +
        list.slice(0, 200).map(p => `<tr data-person="${esc(p.id)}" class="click"><td class="b">${esc(p.name)}</td><td>${esc((p.title || "").slice(0, 90))}</td><td>${esc(fmt(lastAt(p)))}</td>
          <td><span class="fstat ${p.st.stage === "other_msg" ? "on" : ""}">${esc(p.st.stage === "other_msg" ? "Wrote to you" : "Connection")}</span></td></tr>`).join("") +
        `</tbody></table>${list.length > 200 ? `<div class="hint center">Showing 200 of ${list.length}. Use the search.</div>` : ""}`;
    }
    const TP = trackedP();
    // 4 simple groups instead of 15 stages
    const GROUPS = [["act", "To act on", ["reply", "talking", "call", "call_log", "thanks", "first", "followup", "dormant", "to_contact", "withdraw"]],
                    ["wait", "Waiting", ["pending", "keep_warm", "third"]], ["closed", "Closed", ["closed", "withdrawn"]], ["personal", "Not targeted", ["personal", "other_msg"]]];
    const grp = GROUPS.find(g => g[0] === st.stageF);
    // what's next with each person, in two words, and when
    const TODO = { reply: "Reply", talking: "Wait reply", first: "First message", dormant: "First message", followup: "Follow-up", thanks: "Thank-you", keep_warm: "Keep warm",
                   call: "Call", call_log: "Confirm call", reschedule: "Reschedule", pending: "Wait accept", withdraw: "Withdraw", to_contact: "Send request", third: "E-mail (hold)",
                   withdrawn: "Invite later", closed: "–", personal: "–", other_msg: "Reply" };
    const todo = p => p.wait_until && p.wait_until > T0 ? "Wait" : TODO[p.st.stage] || p.st.label;
    const nextAt = p => p.wait_until && p.wait_until > T0 ? p.wait_until : p.st.stage === "call" ? NetEngine.day(p.st.s.callBooked.call_at) || "" : p.st.due || "";
    const COLS = [["name", "Name", p => p.name], ["firm", "Firm", p => p.firm || ""], ["todo", "To do", p => String(p.st.prio).padStart(3, "0")], ["next", "When", p => nextAt(p) || "9999"], ["last", "Last contact", p => p.st.lastContactAt || ""], ["ch", "Channel", p => p.st.bestChannel || ""]];
    const sortBy = COLS.find(c => c[0] === st.sortBy), dir = st.sortDir === "desc" ? -1 : 1;
    const list = TP.filter(p => (!grp || grp[2].includes(p.st.stage)) && (!q || (p.name + " " + (p.aka || "") + " " + p.firm + " " + p.title).toLowerCase().includes(q)))
      .sort(sortBy ? (a, b) => { const x = String(sortBy[2](a)), y = String(sortBy[2](b)); return (!x) - (!y) || dir * x.localeCompare(y); } : (a, b) => a.st.prio - b.st.prio || (b.st.lastContactAt || "").localeCompare(a.st.lastContactAt || ""));
    return tabs() +
      `<div class="seg wrap"><button class="seg-b ${!grp ? "on" : ""}" data-stage="">All <span>${TP.length}</span></button>${GROUPS.map(g => `<button class="seg-b ${grp && grp[0] === g[0] ? "on" : ""}" data-stage="${g[0]}">${g[1]} <span>${TP.filter(p => g[2].includes(p.st.stage)).length}</span></button>`).join("")}</div>
      <table class="ftable"><thead><tr>${COLS.map(c => `<th class="sortable" data-sort="${c[0]}">${c[1]}${st.sortBy === c[0] ? (dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("")}</tr></thead><tbody>` +
      list.map(p => `<tr data-person="${esc(p.id)}" class="click"><td class="b">${esc(p.name)}</td><td>${esc(p.firm || "")}</td><td><span class="stage-chip" title="${esc(p.st.label + (p.st.info ? " · " + p.st.info : ""))}">${esc(todo(p))}</span></td>
        <td>${nextAt(p) ? when(nextAt(p)) : ""}</td><td>${esc(fmt(p.st.lastContactAt))}</td><td>${esc(CH[p.st.bestChannel] || p.st.bestChannel)}</td></tr>`).join("") + `</tbody></table>`;
  };
  const tabs = () => `<div class="tabs net-tabs"><button class="tab ${st.netTab === "people" ? "on" : ""}" data-nettab="people">People you track <span>${trackedP().length}</span></button><button class="tab ${st.netTab === "firms" ? "on" : ""}" data-nettab="firms">Firms</button><button class="tab ${st.netTab === "connections" ? "on" : ""}" data-nettab="connections">LinkedIn connections <span>${passiveP().length}</span></button></div>`;
  const trackedP = () => st.m.P.filter(p => !p.passive), passiveP = () => st.m.P.filter(p => p.passive);

  P.prompts = () => {
    const list = st.prompts.prompts || [], cur = list.find(p => p.id === st.promptSel) || list[0];
    if (!cur) return empty("No prompts yet.");
    const v = cur.versions[cur.versions.length - 1];
    return `<div class="page-intro">The instructions behind every message and document. Edit one and everything made after uses the new version. Code blocks (\`\`\`tu, \`\`\`vous, \`\`\`en) are the templates used for drafts.</div>
      <div class="prompt-grid"><div class="prompt-list">${list.map(p => `<button class="prompt-item ${p.id === cur.id ? "on" : ""}" data-prompt="${esc(p.id)}"><b>${esc(p.name)}</b><span>${esc(p.used_for)}</span><span class="muted small">v${p.versions.length} · ${fmt(p.versions[p.versions.length - 1].at)}</span></button>`).join("")}</div>
      <div class="prompt-edit"><textarea id="prompt-text" spellcheck="false">${esc(v.text)}</textarea>
        <div class="comp-btns"><span class="muted small">Version ${cur.versions.length}, ${esc(v.by)} · ${fmtT(v.at)}</span><span class="grow"></span><button class="btn mini primary" data-act="prompt-save">Save as new version</button></div>
        ${cur.versions.length > 1 ? `<div class="sub-head">Earlier versions</div>` + cur.versions.slice(0, -1).map((x, i) => `<div class="row"><div class="row-main"><div class="row-title">v${i + 1} · ${fmtT(x.at)} · ${esc(x.by)}</div></div><div class="row-side"><button class="btn mini ghost" data-restore="${i}">Restore</button></div></div>`).reverse().join("") : ""}
      </div></div>`;
  };

  /* Stats: "This week" starts again at zero every Monday; "Since the start" keeps the totals (what you did, what MyApp did for you) */
  P.stats = () => {
    const T = todayIso(), f = NetEngine.funnel(st.m, T, 60), wk = f.rows[f.rows.length - 1], S = st.m.S;
    const pct = (a, b) => b ? Math.round(100 * a / b) + "%" : "–";
    const START = "2026-11-16";                                         // the week you started networking with MyApp
    const sum = k => f.rows.filter(r => r.week >= START).reduce((n, r) => n + r[k], 0);
    const E = st.m.events, inWeek = e => (e.at || "") >= wk.week;
    const sent = (pred) => E.filter(e => e.type === "message_sent" && !e.approx && pred(e)).length;
    const notes = (st.notes || []).filter(n => n.status === "done"), aiDrafts = Object.values(st.ai || {});
    const recaps = E.filter(e => e.kind === "recap"), sheets = E.filter(e => e.kind === "call_sheet");
    const block = (title, x) => card(title, null, `<div class="kpis">${x.map(([l, v, sub]) => kpi(l, v, sub || "")).join("")}</div>`);
    const week = block(`This week · from Monday ${fmt(wk.week)}`, [
      ["Requests sent", wk.requests], ["Accepted", wk.accepted, pct(wk.accepted, wk.requests) + " of this week's requests"],
      ["First messages", wk.first], ["Messages sent", sent(e => e.at >= wk.week)], ["Replies received", wk.replies],
      ["Calls booked", wk.booked], ["Calls done", wk.calls]]);
    const you = block(`Since the start (${fmt(START)}) · what you did`, [
      ["Requests sent", sum("requests")], ["Accepted", sum("accepted"), pct(sum("accepted"), sum("requests"))], ["Messages sent", sent(e => e.at >= START)],
      ["Replies received", sum("replies")], ["Calls done", sum("calls")], ["People tracked", trackedP().length]]);
    const app = block("Since the start · what MyApp did for you", [
      ["Messages drafted by Claude", aiDrafts.length], ["Call sheets", sheets.length], ["Call recaps", recaps.length],
      ["Notes applied by Claude", notes.length], ["Profiles saved", Object.keys(st.profiles || {}).length]]);
    const rows = f.rows.filter(r => r.week >= "2026-11-23").reverse().map(r => `<tr><td class="b">${fmt(r.week)} – ${fmt(NetEngine.addDays(r.week, 6))}</td><td>${r.requests}</td><td>${r.accepted} <span class="muted">${pct(r.accepted, r.requests)}</span></td><td>${r.first}</td><td>${r.replies} <span class="muted">${pct(r.replies, r.first)}</span></td><td>${r.booked}</td><td>${r.calls}</td></tr>`).join("");
    const seg = Object.entries(f.seg).map(([k, [n, a]]) => kpi(`Acceptance · ${k}`, pct(a, n), `${a} of ${n} requests`)).join("");
    return `<div class="page-intro">This week starts again at zero every Monday. The totals since the start stay.</div>` + week + you + app +
      card("Week by week", null, `<table class="ftable"><thead><tr><th>Week</th><th>Requests</th><th title="Share of that week's requests accepted so far">Accepted so far</th><th>First messages</th><th>Replies</th><th>Calls booked</th><th>Calls done</th></tr></thead><tbody>${rows}</tbody></table>`) +
      `<div class="kpis three">${seg}</div>`;
  };

  P.settings = () => { const S = st.m.S; return `<div class="page-intro">Your limits and what you share with people. Saved in your private repo.</div>` +
      card("Limits", null, `<form id="settings-form" class="settings">${[["requestsDayMax", "Requests per day"], ["requests7dMax", "Requests per 7 days"], ["messagesDayMax", "Cold LinkedIn messages per day"], ["followupDays", "Follow-up after (days)"], ["keepWarmDays", "Keep warm after (days)"]]
        .map(([k, l]) => `<label>${l}<input type="number" min="0" name="${k}" value="${S[k]}"></label>`).join("")}<button class="btn mini primary">Save</button></form>`) +
      card("Your hooks", null, `<form id="hooks-form"><div class="addp-hint">What you share with people: one per line, <b>Label: word, word</b>. Shown as "In common with you" on each contact card and given to Claude for drafts. Stays in your private repo.</div>
        <textarea class="ptext" name="hooks" rows="10" placeholder="SKEMA: skema">${esc(((st.ov.settings || {}).hooks || []).join("\n"))}</textarea><div class="comp-btns"><span class="grow"></span><button class="btn mini primary">Save</button></div></form>`); };

  /* Recap text (render_recap format) → structured, coloured HTML: {r}red{/r} {g}green{/g} {b}blue{/b}, #…#### headings, → bullets, | tables */
  const rcInline = t => esc(t).replace(/\{(r|g|b)\}([\s\S]*?)\{\/\1\}/g, (_, c, x) => `<span class="rc-${c}">${x}</span>`)
    .replace(/\{\/?[rgb]\}/g, "").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  function recapHtml(t) {
    const out = []; let rows = [];
    const flush = () => { if (rows.length) out.push(`<table class="rc-tab">${rows.map(r => `<tr>${r.map(c => `<td>${rcInline(c)}</td>`).join("")}</tr>`).join("")}</table>`); rows = []; };
    for (const raw of String(t || "").split("\n")) {
      const l = raw.replace(/\s+$/, ""), s0 = l.trim();
      if (s0.startsWith("|")) { const c = s0.replace(/^\||\|$/g, "").split("|").map(x => x.trim()); if (!c.every(x => /^-+$/.test(x))) rows.push(c); continue; }
      flush();
      if (!s0 || s0 === "!legend" || /^Code couleur/.test(s0)) continue;
      const h = s0.match(/^(#{1,4}) (.*)$/);
      if (h) { out.push(`<div class="rc-h${h[1].length}">${rcInline(h[2])}</div>`); continue; }
      const lead = (l.match(/^ */) || [""])[0].length;
      if (s0.startsWith("→")) out.push(`<div class="rc-li" style="margin-left:${8 + Math.floor(lead / 2) * 14}px">→ ${rcInline(s0.slice(1).trim())}</div>`);
      else out.push(`<div class="rc-p">${rcInline(s0)}</div>`);
    }
    flush();
    return out.join("");
  }
  /* key points of a recap = its red items (what Thomas marks "très important") */
  const recapKeys = t => {
    const red = [...String(t || "").matchAll(/\{r\}([\s\S]*?)\{\/r\}/g)].map(m => m[1].replace(/\s+/g, " ").trim()).filter(x => x.length > 3 && !/très important/.test(x));
    if (red.length) return red;
    // recaps imported from PDFs have no colour marks: take the "Conseils" block, else the start of "Ce qu'il m'a appris"
    const L = String(t || "").split("\n").map(x => x.trim());
    for (const head of [/^#*\s*Conseils\b/i, /^#*\s*Ce qu.il m.a appris/i]) {
      const i = L.findIndex(x => head.test(x)); if (i < 0) continue;
      const out = [];
      for (const x of L.slice(i + 1)) {
        if (x.startsWith("→")) { out.push(x.slice(1).trim()); continue; }
        if (out.length && x && !/^[a-zà-ÿ(«"]/.test(x)) break;              // next heading
        if (out.length && x) out[out.length - 1] += " " + x;                // wrapped line
      }
      if (out.length) return out;
    }
    return [];
  };
  const recapThanks = t => { const m = String(t || "").match(/(?:^|\n)#*\s*B\.\s[^\n]*\n([\s\S]*?)(?=\n#*\s*C\.\s|\n##\s|$)/); return m ? m[1].replace(/\{\/?[rgb]\}|\*\*/g, "").split("\n").map(x => x.trim()).filter(Boolean).join("\n") : ""; };
  // one short line: up to the first ";" / " : " if that is long enough, then cut at ~95 characters on a word
  const short = (t, n = 95) => { let x = String(t).split(/ ; | — /)[0]; if (x.length > n) x = x.slice(0, n).replace(/\s+\S*$/, "") + "…"; return x; };
  const recapsOf = p => p.evs.filter(e => e.type === "note" && e.kind === "recap").slice().reverse();
  /* ---- updates implied by messages (phone, e-mail, call time, people they suggest) */
  const suggs = () => (st.m && st.m.auto) || [];
  const SG_ICON = { phone: '<i class="ic ic-phone"></i>', email: '<i class="ic ic-mail"></i>', note: '<i class="ic ic-note"></i>', call: '<i class="ic ic-cal"></i>', referral: '<i class="ic ic-user"></i>' };
  // Phone and e-mail at the top of the card: typed by you, or taken from their messages (small ✕ if that one is wrong)
  function contactLine(p) {
    const auto = suggs().filter(x => x.pid === p.id && ["phone", "email"].includes(x.kind));
    const fromMsg = v => { const a = auto.find(x => x.value === v); return a ? ` <span class="muted small" title="From their message of ${esc(fmtT(a.at))}">from their message</span> <button class="btn mini ghost" data-sugg-no="${esc(a.id)}" title="Wrong number: remove">✕</button>` : ""; };
    const bits = [];
    if (p.phone) bits.push(`<i class="ic ic-phone"></i> <a href="tel:${esc(String(p.phone).replace(/[^\d+]/g, ""))}"><b>${esc(p.phone)}</b></a>${fromMsg(p.phone)}`);
    if (p.email) bits.push(`<i class="ic ic-mail"></i> <a href="mailto:${esc(p.email)}"><b>${esc(p.email)}</b></a>${fromMsg(p.email)}`);
    return bits.length ? `<div class="pmeta pcontact">${bits.join(" &nbsp;·&nbsp; ")}</div>` : "";
  }
  function suggRow(x, withName) {
    return `<div class="row"><div class="row-main"><div class="row-title">${SG_ICON[x.kind] || ""} ${esc(x.label)}</div>
      <div class="row-sub">${withName ? pname(st.m.P.find(p => p.id === x.pid) || { id: x.pid, name: x.name }) + " · " : ""}${chan(x.channel)} ${fmtT(x.at)} · <span class="muted">“${esc(x.quote.replace(/\s+/g, " ").slice(0, 140))}”</span></div></div>
      <div class="row-side"><button class="btn mini ghost" data-sugg-no="${esc(x.id)}" title="Wrong: cancel this update">Undo</button></div></div>`;
  }
  function suggDone(id) {
    const x = suggs().find(s => s.id === id);
    if (x && ["phone", "email"].includes(x.kind)) patchPerson(x.pid, { [x.kind]: "" }, "removed " + x.kind);
    setOv("sugg_done", id, nowIso(), "update undone"); toast("Removed", true);
  }
  function suggApply(id) {
    const x = suggs().find(s => s.id === id); if (!x) return;
    const p = st.m.P.find(q => q.id === x.pid), T = nowIso();
    if (x.kind === "phone") patchPerson(x.pid, { phone: x.value }, "phone " + x.name);
    else if (x.kind === "email") patchPerson(x.pid, { email: x.value }, "e-mail " + x.name);
    else if (x.kind === "note") addEvents([ev(x.pid, "note", { text: `E-mail shared in their message: ${x.value}` })], "note");
    else if (x.kind === "call") addEvents([ev(x.pid, "call_booked", { call_at: x.value, from_message: true })], "call booked from message");
    else if (x.kind === "referral") {
      const note = `${fmt(x.at)} : recommandé par ${x.name}${p && p.firm ? ` (${p.firm})` : ""}. « ${x.quote.replace(/\s+/g, " ").slice(0, 160)} »`;
      if (x.known) { const k = st.m.P.find(q => q.id === x.known); patchPerson(x.known, { introduced_by: x.name, introduced_at: T, notes: [...((k && k.notes) || []), note] }, "referral"); }
      else newPerson({ id: "p-" + NetEngine.nameKey(x.value).replace(/\s+/g, "-"), name: x.value, title: "", firm: (p && p.firm) || "", lang: (p && p.lang) || "FR", seniority: "", origin: "app",
                       introduced_by: x.name, introduced_at: T, linkedin: "", notes: [note + " Firme à confirmer."] }, [], "referral " + x.value);
    }
    suggDone(id); toast("Updated ✓", true);
  }
  document.addEventListener("click", e => {
    const ok = e.target.closest("[data-sugg-ok]"), no = e.target.closest("[data-sugg-no]");
    if (ok) { e.preventDefault(); e.stopPropagation(); suggApply(ok.dataset.suggOk); }
    else if (no) { e.preventDefault(); e.stopPropagation(); suggDone(no.dataset.suggNo); }
  }, true);
  function threadSection(p) {
    const t = (st.threads || {})[p.id]; if (!t || !t.text) return "";
    return `<div class="psec">LinkedIn conversation <span class="psrc">seen ${esc(fmtT(t.at))}</span></div>
      <details class="tl-doc"><summary>Show the conversation${t.thread ? ` · <a href="${esc(t.thread)}" target="_blank" rel="noopener">open on LinkedIn ↗</a>` : ""}</summary><div class="tl-t" style="white-space:pre-wrap">${esc(t.text.slice(-6000))}</div></details>`;
  }
  // "call du 30/11/2026, 16 h 30 (Paris, heure à confirmer) · tutoiement · français · environ 27 min" → "Call 30/11/2026, 16:30" + "27 min"
  const recapWhen = (sub, r) => { const d = sub.match(/(\d{2}\/\d{2}\/\d{4})/), t = d && sub.slice(d.index + 10).match(/(?<!\d)(\d{1,2})\s*(?:h\s*(\d{2})?|:(\d{2}))(?!\d)/);
    return d ? `Call ${d[1]}${t ? `, ${t[1].padStart(2, "0")}:${t[2] || t[3] || "00"}` : ""}` : "Call " + fmt(r.at); };
  const recapMin = sub => { const m = sub.match(/(\d+(?:\s*[-–]\s*\d+)?)\s*min/); return m ? m[1].replace(/\s/g, "") + " min" : ""; };
  function recapSection(p) {
    const rs = recapsOf(p);
    if (!rs.length) return p.st.s.callDone ? `<div class="psec" id="p-recaps">Call recaps</div><div class="pb-empty">No recap yet for the call of ${fmt(p.st.s.callDone.at)}. Record your next call with <b>● Record call</b>, or add one with Note → "This is a call recap".</div>` : "";
    return `<div class="psec" id="p-recaps">Call recaps <span class="psrc">${rs.length}</span></div>` + rs.map((r, i) => {
      const keys = recapKeys(r.text).slice(0, 5), sub = (r.text.split("\n").find(x => x.trim() && !x.startsWith("#") && x.trim() !== "!legend") || "").replace(/\{\/?[rgb]\}/g, "");
      return `<div class="rc-card">
        <div class="rc-top"><b>${esc(recapWhen(sub, r))}</b><span class="muted small">${esc(recapMin(sub))}</span></div>
        <div class="rc-row">${keys.length ? `<div class="rc-keybox"><div class="rc-keyt">Key points</div><ul class="rc-keys">${keys.map(k => `<li>${esc(short(k))}</li>`).join("")}</ul></div>` : `<div class="grow"></div>`}
        ${r.file ? `<button class="rc-doc" data-pdfprev="${esc(r.file)}" title="Open the recap"><span class="rc-doc-ico"><i class="ic ic-file"></i></span><span>Call recap</span><span class="muted small">${esc(fmt(r.at))}</span></button>`
          : `<details><summary>Read the recap</summary><div class="rc-full">${recapHtml(r.text)}</div></details>`}</div></div>`;
    }).join("");
  }
  /* the recap PDF itself, shown in the card (cached per session) */
  const pdfCache = {};
  async function pdfUrl(name) {
    if (!pdfCache[name]) pdfCache[name] = GH.readBlob("state/recaps/" + name).then(b => URL.createObjectURL(new Blob([b], { type: "application/pdf" })));
    return pdfCache[name];
  }
  function loadPdfs() {
    document.querySelectorAll("#person [data-pdfview]").forEach(async el => {
      if (el.dataset.done) return; el.dataset.done = 1;
      try {
        const u = await pdfUrl(el.dataset.pdfview);
        el.innerHTML = `<iframe class="rc-pdf" src="${u}#view=FitH&toolbar=0" title="${esc(el.dataset.pdfview)}"></iframe>
          <div class="rc-pdfbar"><span class="muted small">${esc(el.dataset.pdfview)}</span><a class="btn mini ghost" href="${u}" target="_blank" rel="noopener">Open full screen ↗</a></div>`;
      } catch { el.innerHTML = `<div class="muted small">PDF not available yet: it appears after the next run.</div>`; }
    });
  }
  async function openPdf(name) {
    try { const b = await GH.readBlob("state/recaps/" + name); window.open(URL.createObjectURL(new Blob([b], { type: "application/pdf" })), "_blank"); }
    catch (e) { toast("PDF not available yet: it appears after the next run", false); }
  }
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-recapof]"); if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const pr = person(b.dataset.recapof), rc = pr && recapsOf(pr)[0];
    if (rc && rc.file) return previewPdf(rc.file);              // "Open recap" opens the recap, not the card
    st.openRecap = rc ? rc.id : null; openPerson(b.dataset.recapof);
    setTimeout(() => document.querySelector("#person .act-call.open")?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
  }, true);
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("[data-arch]"); if (!b) return;
    e.preventDefault();
    const a = b.dataset.arch;
    if (a === "open") { openOut(ARCH_URL); st.open = "arch"; if (st.page !== "network" || st.netTab !== "firms") { st.netTab = "firms"; location.hash = "#networking/network"; setTimeout(() => { st.open = "arch"; render(); }, 50); return; } }
    if (a === "close") st.open = null;
    if (a === "later") { try { localStorage.setItem("myapp-arch-later", String(Date.now())); } catch (e2) {} toast("Reminder hidden for 3 days", true); }
    render();
  });
  document.addEventListener("click", e => { const b = e.target.closest("[data-pdf]"); if (b) { e.preventDefault(); openPdf(b.dataset.pdf); } });

  /* ------------------------------------------------------------ call recording
     iPhone on speaker, the Mac's microphone records. On Stop the file goes to Downloads as
     MyApp-call__<person id>__<Name>__<YYYY-MM-DD_HHhMM>.m4a; the Mac program transcribes it locally (Whisper),
     then the next run writes the recap and the thank-you draft. Nothing is uploaded before transcription. */
  const recBtn = (p, big) => big
    ? `<button class="rec-big ${st.rec && st.rec.pid === p.id ? "on" : ""}" data-rec="${esc(p.id)}" ${st.rec && st.rec.pid !== p.id ? "disabled" : ""} title="Record the call (iPhone on speaker)"><span></span>${st.rec && st.rec.pid === p.id ? "Stop" : "Record"}</button>${st.rec && st.rec.pid === p.id ? `<button class="btn mini ghost" data-recx="${esc(p.id)}" title="Nobody answered: discard the recording, the call stays booked">Didn't happen</button>` : ""}`
    : st.rec && st.rec.pid === p.id
    ? `<button class="btn mini ghost" data-recx="${esc(p.id)}" title="Nobody answered: discard the recording, the call stays booked">Didn't happen</button><button class="btn mini rec on" data-rec="${esc(p.id)}">■ Stop</button>`
    : `<button class="btn mini rec" data-rec="${esc(p.id)}" ${st.rec ? "disabled" : ""} title="Record the call (iPhone on speaker)">● Record call</button>`;
  function recBar() {
    let b = $("recbar");
    if (!st.rec) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement("div"); b.id = "recbar"; document.body.appendChild(b);
      b.innerHTML = `<span class="rec-dot"></span><span>Recording · <b>${esc(st.rec.name)}</b></span><canvas id="rec-wave" width="200" height="28"></canvas>
        <span id="rec-time">00:00</span><span id="rec-warn"></span><button class="btn mini ghost" data-recx="${esc(st.rec.pid)}" title="Nobody answered: discard the recording, the call stays booked">Didn't happen</button><button class="btn mini" data-rec="${esc(st.rec.pid)}">■ Stop</button>`;
    }
    const sec = Math.floor((Date.now() - st.rec.start) / 1000);
    $("rec-time").textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  }
  /* live sound meter: one bar every ~100 ms, the last 20 s on screen; warns after 10 s of silence */
  function startMeter(stream) {
    const ctx = new (window.AudioContext || window.webkitAudioContext)(), an = ctx.createAnalyser();
    an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize), hist = [];
    let last = 0, quietSince = Date.now();
    const draw = t => {
      if (!st.rec) return;
      st.rec.raf = requestAnimationFrame(draw);
      if (t - last < 100) return; last = t;
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += v * v;
      const level = Math.min(1, Math.sqrt(sum / buf.length) * 6);           // speech ≈ 0.2-0.8
      hist.push(level); if (hist.length > 200) hist.shift();
      if (level > 0.04) quietSince = Date.now();
      const silent = Date.now() - quietSince > 10000, bar = $("recbar"), cv = $("rec-wave");
      if (!cv) return;
      bar.classList.toggle("quiet", silent);
      $("rec-warn").textContent = silent ? "No sound: check the mic / speakerphone" : "";
      const g = cv.getContext("2d"), w = cv.width, h = cv.height, n = 100, bw = w / n;
      g.clearRect(0, 0, w, h);
      g.fillStyle = silent ? "#D9822B" : "#C0392B";
      hist.slice(-n).forEach((v, i, arr) => {
        const bh = Math.max(2, v * h);
        g.fillRect(w - (arr.length - i) * bw, (h - bh) / 2, Math.max(1, bw - 0.5), bh);
      });
    };
    st.rec.audio = ctx; st.rec.raf = requestAnimationFrame(draw);
  }
  async function toggleRec(pid) {
    if (st.rec) return stopRec();
    const p = person(pid); if (!p) return;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); }
    catch (e) { return toast("No access to the microphone. Safari → Settings for thomasglx.github.io → Microphone: Allow", false); }
    const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
    const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64000 } : {});
    st.rec = { pid, name: p.name, mr, stream, chunks: [], start: Date.now(), type: mr.mimeType || type };
    mr.ondataavailable = e => { if (e.data && e.data.size) st.rec && st.rec.chunks.push(e.data); };
    mr.start(10000);
    try { st.rec.lock = await navigator.wakeLock?.request("screen"); } catch {}
    st.rec.tick = setInterval(recBar, 1000);
    recBar(); try { startMeter(stream); } catch (e) { console.warn("meter", e); }
    window.onbeforeunload = () => "A call is being recorded. Stop it first, or it will be lost.";
    recBar(); render(); if (!$("person-wrap").hidden) openPerson($("person").dataset.pid);
    toast("Recording. Keep this window open until you press Stop.", true);
  }
  function stopRec(discard) {
    const r = st.rec; if (!r) return;
    r.mr.onstop = discard ? () => toast(`Recording discarded: the call with ${r.name} stays booked.`, true) : () => {
      const blob = new Blob(r.chunks, { type: r.type || "audio/mp4" });
      const ext = /webm/.test(r.type) ? "webm" : "m4a", d = new Date(r.start);
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_${String(d.getHours()).padStart(2, "0")}h${String(d.getMinutes()).padStart(2, "0")}`;
      const nm = r.name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `MyApp-call__${r.pid}__${nm}__${stamp}.${ext}`;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
      const min = Math.round((Date.now() - r.start) / 60000);
      if (min >= 2) addEvents([ev(r.pid, "call_done", { channel: "recording", duration: min * 60 })], "call done " + r.name);
      toast(`Saved to Downloads (${min} min). Your Mac transcribes it, then the recap comes at the next run.`, true);
    };
    try { r.mr.stop(); } catch {}
    r.stream.getTracks().forEach(t => t.stop());
    try { r.lock?.release(); } catch {}
    clearInterval(r.tick); cancelAnimationFrame(r.raf); try { r.audio?.close(); } catch {}
    window.onbeforeunload = null; st.rec = null;
    recBar(); render(); if (!$("person-wrap").hidden) openPerson($("person").dataset.pid);
  }
  document.addEventListener("click", e => {
    const x = e.target.closest("[data-recx]"); if (x) { e.preventDefault(); e.stopPropagation(); return stopRec(true); }
    const b = e.target.closest("[data-rec]"); if (b) { e.preventDefault(); e.stopPropagation(); toggleRec(b.dataset.rec); } }, true);

  // ------------------------------------------------------------ person sheet
  /* LinkedIn profile as bubbles (read-only). The raw text stays stored for Claude's drafts. */
  function profileView(p) {
    const pr = (st.profiles || {})[p.id], raw = pr?.text || "";
    const paste = `<details class="praw"><summary>${raw ? "Show raw text" : "or paste it by hand"}</summary>
      <textarea class="ptext" id="profile-text" rows="6" placeholder="Paste the whole LinkedIn profile page here">${esc(raw)}</textarea>
      <div class="comp-btns"><span class="grow"></span><button class="btn mini" data-pact="profile">Save profile</button></div></details>`;
    if (!raw) return `<div class="psec">LinkedIn profile</div><div class="pb-empty">No profile yet. Open their LinkedIn profile and click <b>→ MyApp</b> in your favorites bar.</div>${paste}`;
    const pp = NetEngine.parseProfile(NetEngine.cleanProfile(raw, p.name).text), S = pp.sections;
    const hooks = NetEngine.hooksFor(pp, (st.ov.settings || {}).hooks), yrs = NetEngine.careerYears(pp);
    const sen = p.seniority || NetEngine.guessSeniority(pp);
    const chips = [pp.location && `<i class="ic ic-pin"></i> ${esc(pp.location)}`, yrs != null && `${yrs} yr${yrs > 1 ? "s" : ""} of experience`, sen && `${esc(sen)}${p.seniority ? "" : " (auto)"}`,
      pp.mutual && `<i class="ic ic-users"></i> ${esc(pp.mutual.replace(/ other mutual connections?/, " mutual").replace(/ autres relations en commun/, " en commun"))}`].filter(Boolean);
    const isD = NetEngine.isDates;
    const entry = (e, kind) => {
      const used = new Set([0]); const di = e.findIndex((l, i) => i > 0 && isD(l)); if (di > 0) used.add(di);
      const sub = e[1] && !isD(e[1]) ? (used.add(1), e[1]) : "";
      const loc = di > 0 && e[di + 1] && e[di + 1].length < 50 && !isD(e[di + 1]) ? (used.add(di + 1), e[di + 1]) : "";
      const rest = e.filter((_, i) => !used.has(i));
      const now = di > 0 && /present|aujourd/i.test(e[di]);
      const [firm, given] = sub.split(" · ");
      const own = now ? NetEngine.contractOf(p.title || "", "") : "";   // your own data on their current job wins (e.g. "Stagiaire")
      const guess = kind === "job" && !given ? (["Internship", "VIE", "Apprenticeship"].includes(own) ? own : NetEngine.contractOf(e[0], di > 0 ? e[di] : "")) : "";
      const type = given || guess;
      return `<div class="pb ${kind}${now ? " now" : ""}"><div class="pb-h"><div class="pb-t">${esc(e[0])}${now ? `<span class="pb-now">now</span>` : ""}</div>${di > 0 ? `<div class="pb-date">${esc(e[di])}</div>` : ""}</div>
        ${sub ? `<div class="pb-s">${esc(firm)}${type ? ` <span class="pb-tag${guess ? " guess" : ""}"${guess ? ` title="Deduced from the title and dates (the source doesn't give it)"` : ""}>${esc(type)}${guess ? " ?" : ""}</span>` : ""}</div>` : ""}
        ${loc ? `<div class="pb-m">${esc(loc)}</div>` : ""}
        ${rest.length ? `<div class="pb-d">${rest.map(esc).join("<br>")}</div>` : ""}</div>`;
    };
    // junk lines from the page ("+5", "…see more") are dropped; the current entries show, the rest opens with the arrow
    const junk = e => !e || !e[0] || /^\+?\d+$/.test(String(e[0]).trim()) || String(e[0]).trim().length < 3 || /^(…|\.\.\.)?\s*(see more|voir plus|show all|afficher tout)/i.test(e[0]);
    const sec = (key, label, kind) => {
      const all = (S[key] || []).filter(e => !junk(e)); if (!all.length) return "";
      const isNow = e => { const di = e.findIndex((l, i) => i > 0 && isD(l)); return di > 0 && /present|aujourd/i.test(e[di]); };
      const head = kind === "job" ? (all.filter(isNow).length ? all.filter(isNow) : all.slice(0, 1)) : all.slice(0, 1), rest = all.filter(e => !head.includes(e));
      return `<div class="psec">${label}</div><div class="pb-list">${head.map(e => entry(e, kind)).join("")}</div>` +
        (rest.length ? `<details class="pmore"><summary>▸ ${rest.length} more</summary><div class="pb-list">${rest.map(e => entry(e, kind)).join("")}</div></details>` : "");
    };
    const chipSec = (key, label, pair) => {
      const items = (S[key] || []).flat();
      const out = pair ? items.reduce((a, l, i) => (/proficiency|bilingu|natif|native|professionnel|élémentaire|elementary|limited|courant/i.test(l) && a.length ? (a[a.length - 1] += ` · ${l}`) : a.push(l), a), []) : items;
      return out.length ? `<div class="psec">${label}</div><div class="pchips">${out.map(x => `<span class="pchip">${esc(x)}</span>`).join("")}</div>` : "";
    };
    const extra = ["VOLUNTEERING", "ORGANIZATIONS", "PROJECTS", "AWARDS", "CAUSES", "PUBLICATIONS", "COURSES"].filter(k => (S[k] || []).length);
    const SRC = { bookmark: "captured from LinkedIn", pdl: "People Data Labs (can be a few months old)", web: "web lookup by Claude (check before relying on it)" };
    const src = `<span class="psrc ${esc(pr.source || "")}">${esc(SRC[pr.source] || "pasted")} · ${fmt(pr.at)}</span>${(pr.links || []).length ? ` ${pr.links.map((u, i) => `<a class="psrc-l" href="${esc(u)}" target="_blank" rel="noopener">source ${i + 1}</a>`).join(" ")}` : ""}`;
    return `${pr.source && pr.source !== "bookmark" ? `<div class="hint">${esc(SRC[pr.source] || "")}. Open their LinkedIn in Safari to replace it with the exact profile.</div>` : ""}
      ${pp.headline ? `<div class="pheadline">${esc(pp.headline)}</div>` : ""}
      ${chips.length ? `<div class="pchips">${chips.map(c => `<span class="pchip">${c}</span>`).join("")}</div>` : ""}
      ${hooks.length ? `<div class="phooks"><div class="phooks-t">In common with you</div>${hooks.map(h => `<span class="phook">${esc(h.label)}<small>${esc(h.where.join(", "))}</small></span>`).join("")}</div>`
        : `<div class="phooks none">Nothing in common found${((st.ov.settings || {}).hooks || []).length ? "" : " (add your schools, cities and past firms in Stats → Your hooks)"}.</div>`}
      ${(S.ABOUT || []).length ? `<div class="psec">About</div><div class="pabout">${S.ABOUT.flat().map(esc).join("<br>")}</div>` : ""}
      ${sec("EXPERIENCE", "Career", "job")}${sec("EDUCATION", "Education", "school")}
      ${extra.map(k => sec(k, { VOLUNTEERING: "Volunteering", ORGANIZATIONS: "Associations", PROJECTS: "Projects", AWARDS: "Awards", CAUSES: "Causes", PUBLICATIONS: "Publications", COURSES: "Courses" }[k], "extra")).join("")}
      ${sec("CERTIFICATIONS", "Certifications", "cert")}${sec("TEST SCORES", "Test scores", "cert")}
      ${chipSec("LANGUAGES", "Languages", true)}${chipSec("SKILLS", "Skills")}
      ${paste}`;
  }
  /* ---- contact card helpers */
  function contactStrip(p) {
    const ph = intl(p.phone), best = p.st.bestChannel, star = c => best === c ? " " : "";
    // WhatsApp only for mobile numbers (a French 01–05/09 number is a landline)
    const mobile = ph && !/^\+33[1-59]/.test(ph);
    const fromMsg = v => { const a = suggs().find(x => x.pid === p.id && x.value === v); return a ? ` <button class="pmini" data-sugg-no="${esc(a.id)}" title="Taken from their message of ${esc(fmtT(a.at))}. Wrong? Remove it">✕</button>` : ""; };
    const items = [
      p.phone ? `<a class="pc ${star("sms") || star("imessage") || star("phone") ? "best" : ""}" href="tel:${esc(ph)}" title="Call from your iPhone"><i class="ic ic-phone"></i> Call</a>` : `<span class="pc off" title="No number yet"><i class="ic ic-phone"></i> Call</span>`,
      mobile ? `<a class="pc ${star("whatsapp") ? "best" : ""}" href="whatsapp://send?phone=${esc(ph.replace("+", ""))}" title="WhatsApp"><i class="ic ic-chat"></i> WhatsApp</a>` : "",
      p.email ? `<a class="pc ${star("email") ? "best" : ""}" href="mailto:${esc(p.email)}" title="${esc(p.email)}"><i class="ic ic-mail"></i> Email</a>` : `<span class="pc off" title="No e-mail yet: add it with Edit details"><i class="ic ic-mail"></i> Email</span>`,
      `<a class="pc ${star("linkedin") ? "best" : ""}" href="${esc(profileUrl(p))}" target="_blank" rel="noopener" title="LinkedIn profile"><b class="li">in</b> LinkedIn</a>`];
    void fromMsg;
    const t = tasks().filter(x => x.pid === p.id).sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"))[0];
    return `<div class="pcontact">${items.filter(Boolean).join("").replace(/\$\{star\([^)]*\)\}/g, "")}<span class="pnext-t">${t ? `<span title="${esc(t.text)}">${esc(shortTask(t.text).slice(0, 40))}</span>` : ""}</span><span class="pnext-b">${mainAction(p)}</span></div>`;
  }
  // one main button, depending on where you are with this person
  function mainAction(p) {
    if (p.passive) return `<button class="btn mini primary" data-act="track" data-pid="${esc(p.id)}">Track this person</button>`;
    const go = (kind, label) => `<button class="btn mini primary" data-gowrite="${esc(p.id)}:${kind}">${label}</button>`;
    const stg = p.st.stage;
    if (stg === "reply") return go("reply", "Reply");
    if (stg === "thanks") return go("thanks", "Thank");
    if (stg === "followup") return go("followup", "Follow up");
    if (["first", "dormant"].includes(stg)) return go("first", "Write");
    if (stg === "keep_warm") return go("keep_warm", "Write");
    if (stg === "call_log") return `<button class="btn mini primary" data-act="call-done" data-pid="${esc(p.id)}">Call done</button>`;
    if (stg === "call") { const at = p.st.s.callBooked.call_at || ""; return NetEngine.day(at) === todayIso() ? recBtn(p) : `<span class="muted small">Call ${esc(fmtT(at))}</span>`; }
    if (stg === "withdrawn" && p.st.due > todayIso()) return `<span class="muted small">Invite again from ${esc(fmt(p.st.due))}</span>`;
    if (["to_contact", "withdrawn"].includes(stg)) return `<a class="btn mini primary" href="${esc(profileUrl(p))}" target="_blank" rel="noopener">Connect ↗</a>`;
    return `<button class="btn mini" data-pact="book">Book call</button>`;
  }
  // every message with this person, all apps together, like a chat (newest at the bottom)
  function convSection(p) {
    const msgs = p.evs.filter(e => ["message_sent", "message_received"].includes(e.type)).slice().sort((a, b) => a.at.localeCompare(b.at));
    if (!msgs.length) return "";
    const th = (st.threads || {})[p.id];
    const bub = e => `<div class="bub ${e.type === "message_sent" ? "me" : "them"}"><div class="bub-meta">${chan(e.channel)} ${esc(fmtT(e.at))}</div>${e.text ? `<div class="bub-t">${esc(e.text)}</div>` : `<div class="bub-t muted">${e.digest ? "LinkedIn notice: open the conversation once to load the text" : "(no text)"}</div>`}</div>`;
    const older = msgs.slice(0, -3), last = msgs.slice(-3);
    return `<div class="psec">Conversation <span class="psrc">${msgs.length} messages</span>${th && th.thread ? ` <a class="psrc" href="${esc(th.thread)}" target="_blank" rel="noopener">open on LinkedIn ↗</a>` : ""}</div>
      <div class="chat">${older.length ? `<details class="chat-older"><summary>${older.length} earlier message${older.length > 1 ? "s" : ""}</summary>${older.map(bub).join("")}</details>` : ""}${last.map(bub).join("")}</div>`;
  }
  // call recap PDF in a preview over MyApp (✕ or Esc to close)
  async function previewPdf(name) {
    let o = document.getElementById("pdf-over");
    if (!o) { o = document.createElement("div"); o.id = "pdf-over"; document.body.appendChild(o);
      o.addEventListener("click", e => { if (e.target === o || e.target.closest("[data-pdfclose]")) o.hidden = true; });
      document.addEventListener("keydown", e => { if (e.key === "Escape") o.hidden = true; }); }
    o.innerHTML = `<div class="pdf-box"><div class="pdf-bar"><b>${esc(name)}</b><button class="btn mini" data-pdfclose>✕ Close</button></div><div class="muted small" style="padding:20px">Loading…</div></div>`;
    o.hidden = false;
    try { const u = await pdfUrl(name); o.querySelector(".pdf-box").innerHTML = `<div class="pdf-bar"><b>${esc(name)}</b><button class="btn mini" data-pdfclose>✕ Close</button></div><iframe src="${u}#view=FitH&toolbar=0" title="${esc(name)}"></iframe>`; }
    catch { o.querySelector(".pdf-box").innerHTML = `<div class="pdf-bar"><b>${esc(name)}</b><button class="btn mini" data-pdfclose>✕ Close</button></div><div style="padding:20px">PDF not available yet.</div>`; }
  }
  document.addEventListener("click", e => {
    const pv = e.target.closest("[data-pdfprev]"); if (pv) { e.preventDefault(); e.stopPropagation(); return previewPdf(pv.dataset.pdfprev); }
    const g = e.target.closest("[data-gowrite]"); if (!g) return;
    e.preventDefault(); e.stopPropagation();
    const [pid, kind] = g.dataset.gowrite.split(":");
    st.cardWrite = st.cardWrite === pid + ":" + kind ? null : pid + ":" + kind;   // the composer opens inside the card
    openPerson(pid);
    setTimeout(() => document.querySelector("#person .composer textarea")?.focus(), 80);
  }, true);
  /* ------------------------------------------------------------ notes for Claude
     You write anything on a card ("speaks English", "new number …", "don't contact before 13/07", "met at his talk in Mr. Wuh's course")
     or comment a message. Your Mac reads it with Claude (API) within a minute and updates the card and the waiting message.
     Each note shows what Claude changed, with Undo. */
  const notesOf = p => (st.notes || []).filter(n => n.person === p.id && n.status !== "undone").slice().sort((a, b) => b.at.localeCompare(a.at));
  const noteWaiting = (p, kind) => notesOf(p).some(n => n.status === "pending" && (!kind || (n.context && n.context.draft && n.context.draft.kind === kind)));
  const FLBL = { civility: "Madame / Monsieur", firm: "Firm", title: "Title", email: "E-mail", phone: "Phone", lang: "Language", form_pref: "Tu / vous", seniority: "Seniority", relationship: "Relationship",
                 alumni: "Shared school", wait_until: "Wait until", how_known: "How you know them" };
  function notesBlock(p) {
    const known = [p.how_known ? `<div class="nk"><b>How you know them</b> ${esc(p.how_known)}</div>` : "",
      p.wait_until && p.wait_until > todayIso() ? `<div class="nk"><b><i class="ic ic-pause"></i> Wait until</b> ${esc(fmt(p.wait_until))}</div>` : "",
      ...(p.context || []).map(c => `<div class="nk">• ${esc(c)}</div>`)].filter(Boolean).join("");
    // on the card: only what Claude knows now; the history of your notes lives in Claude's changes
    const pend = notesOf(p).filter(n => n.status === "pending").length;
    const list = pend ? `<div class="note-wait">Claude is reading your note…</div>` : "";
    return `<div class="pnotes">${known}<form class="note-form" data-notefor="${esc(p.id)}"><textarea name="text" rows="1" placeholder="Note for Claude: new number, language, wait until…" required></textarea><button class="btn mini">Send</button></form>
      ${list}</div>`;
  }
  function noteContext(p, kind, text) {
    const dk = kind || NetEngine.DRAFT_KIND[p.st.stage] || "";
    const cur = dk && (text != null ? { text, form: (st.drafts[p.id + ":" + dk] || {}).form } : (["reply", "thanks", "followup", "first", "keep_warm"].includes(dk) && !p.passive ? draftFor(p, dk) : null));
    const prof = (st.profiles || {})[p.id], clean = prof && prof.text ? NetEngine.cleanProfile(prof.text, p.name).text : "";
    // every event with its id and where it comes from, so Claude can remove the ones your note says are wrong ("I never wrote to her")
    const conv = p.evs.filter(e => e.kind !== "call_sheet" && ["request_sent", "accepted", "message_sent", "message_received", "call_done", "call_booked", "contact_logged", "note"].includes(e.type))
      .slice(-14).map(e => ({ id: e.id, source: e.source || "", at: e.at, type: e.type, channel: e.channel, kind: e.kind, text: (e.text || "").slice(0, e.kind === "recap" ? 3000 : 1000) }));
    return { is_new: !!(st.ov.people_new || {})[p.id],
      person: { id: p.id, name: p.name, title: p.title || "", firm: p.firm || "", email: p.email || "", phone: p.phone || "", lang: p.lang || "", form_pref: p.form_pref || "",
                civility: p.civility || "", seniority: p.seniority || "", relationship: p.relationship || "", alumni: p.alumni || "", wait_until: p.wait_until || "", how_known: p.how_known || "",
                context: p.context || [], stage: p.st.label, form_now: NetEngine.form(p) },
      draft: cur && cur.text ? { key: draftSlot(p, dk), kind: dk, text: cur.text, form: cur.form || NetEngine.form(p) } : null,
      prompt: dk ? promptOf(KIND[dk]) : "", prompt_first: dk && dk !== "first" && ["followup", "first"].includes(dk) ? promptOf("first_message") : "",
      conversation: conv, profile: clean.slice(0, 4000) };
  }
  async function addNote(pid, text, kind, draftText) {
    const p = person(pid); if (!p || !text.trim()) return;
    const n = { id: uid(), person: pid, name: p.name, text: text.trim(), at: nowIso(), status: "pending", on_draft: draftText != null,
                context: noteContext(p, kind, draftText) };
    st.notes = [...(st.notes || []), n];
    if (draftText != null) { st.open = null; st.cardWrite = null; }          // a comment on a message: the message closes
    render(); if ($("person") && !$("person-wrap").hidden && $("person").dataset.pid === pid) openPerson(pid);
    toast("Request for a change sent ✓ · the result shows in Claude's changes", true);
    try { await GH.updateJson(NOTES, d => ({ notes: [...((d || {}).notes || []), n] }), "Note for Claude: " + p.name); }
    catch (e) { st.notes = st.notes.filter(x => x.id !== n.id); openPerson(pid); toast("Not saved: " + e.message, false); }
  }
  /* "Claude's changes" on Today: every note you sent, what Claude did with it, before → after, Undo and ✓ Seen.
     Seen lines leave the box; pending, failed and "needs your answer" lines stay until you tick them. */
  // one note: what you wrote, its status, Claude's one-line summary; the details (before → after) and Undo open with the arrow
  function noteRow(n, withName) {
    const r = n.result || {}, q = n.status === "done" && r.question;
    const badge = n.status === "pending" ? `<span class="nst wait">Claude is reading it…</span>` : n.status === "failed" ? `<span class="nst bad">Failed</span>`
      : q ? `<span class="nst ask">Needs your answer</span>` : `<span class="nst ok">Done</span>`;
    const show = (k, v) => Array.isArray(v) ? (v.length ? v.join(" · ") : "–") : k === "form_pref" ? ({ en: "English", tu: "tu", vous: "vous" }[v] || "–") : (v || "–");
    const fields = Object.keys(r.patch || {}).map(k => `<tr><td class="ch-k">${esc(k === "context" ? "Facts to remember" : FLBL[k] || k)}</td><td class="ch-b">${esc(show(k, (r.before || {})[k]))}</td><td class="ch-a">${esc(show(k, r.patch[k]))}</td></tr>`).join("");
    const msg = r.draft_text ? `<div class="ch-msg"><div><span class="muted small">Message before</span><div class="ch-t">${esc(((n.context || {}).draft || {}).text || "(template)")}</div></div>
      <div><span class="muted small">Message after</span><div class="ch-t">${esc(r.draft_text)}</div></div></div>` : "";
    const hid = (r.hidden_labels || []).length ? `<div class="muted small">Removed from the history: ${r.hidden_labels.map(esc).join(" · ")}</div>` : "";
    const canUndo = n.status === "done" && (Object.keys(r.patch || {}).length || r.draft_key || (r.events || []).length || (r.hidden || []).length || (r.tasks || []).length || (r.tasks_done || []).length);
    const proof = fields || msg || hid ? `<details class="ch-proof"><summary>Show before → after</summary>${fields ? `<table class="ch-tab"><tr><th></th><th>Before</th><th>After</th></tr>${fields}</table>` : ""}${hid}${msg}
      ${canUndo ? `<div class="ch-undo"><button class="btn mini ghost" data-noteundo="${esc(n.id)}">Undo these changes</button></div>` : ""}</details>` : "";
    return `<div class="ch-row"><div class="ch-main"><div>${withName ? `<b class="click" data-person="${esc(n.person)}">${esc(n.name || (person(n.person) || {}).name || n.person)}</b> ` : ""}${badge} <span class="muted small">· ${esc(fmtT(n.at))}</span></div>
        <div class="ch-note">${n.on_draft ? '<i class="ic ic-chat"></i> ' : '<i class="ic ic-note"></i> '}${esc(n.text)}</div>
        ${n.status === "done" ? `<div class="nres">${esc(r.summary || "")}</div>` : n.status === "failed" ? `<div class="nres bad">${esc(r.summary || "Claude could not read this note.")}</div>` : ""}
        ${q ? `<div class="nq"><i class="ic ic-help"></i> ${esc(q)} <span class="muted small">(answer with a new note)</span></div>` : ""}${proof}</div>
      ${withName && n.status !== "pending" && !n.seen ? `<div class="ch-side"><button class="btn mini" data-noteseen="${esc(n.id)}">✓ Seen</button></div>` : ""}</div>`;
  }
  function changesCard() {
    const list = (st.notes || []).filter(n => !n.seen && n.status !== "undone").slice().sort((a, b) => b.at.localeCompare(a.at));
    if (!list.length) return "";
    const seen = (st.notes || []).filter(n => n.seen && n.status !== "undone").length;
    return `<div class="page-intro"><span class="ai-badge">Claude · AI</span>${tip(`What Claude did with your notes and comments. Open "Show before → after" to check, Undo if it misread you, then tick ✓ Seen.${seen ? ` ${seen} already checked.` : ""}`)}</div>` +
      card("To check", list.length, list.map(n => noteRow(n, true)).join(""));
  }
  function seenNote(nid) {
    st.notes = (st.notes || []).map(x => x.id === nid ? { ...x, seen: true } : x); render();
    GH.updateJson(NOTES, d => ({ notes: ((d || {}).notes || []).map(x => x.id === nid ? { ...x, seen: true } : x) }), "Note seen").catch(() => {});
  }
  async function undoNote(nid) {
    const n = (st.notes || []).find(x => x.id === nid); if (!n) return;
    const r = n.result || {}, p = person(n.person);
    if (p && Object.keys(r.before || {}).length) patchPerson(p.id, r.before, "undo note");
    if ((r.hidden || []).length) { const back = new Set(r.hidden); st.ov.deleted_events = (st.ov.deleted_events || []).filter(x => !back.has(x)); model();
      save(OVR, d => ({ ...d, deleted_events: (d.deleted_events || []).filter(x => !back.has(x)) }), "undo note (events back)"); }
    if ((r.events || []).length) { const gone = new Set(r.events); st.ov.events = (st.ov.events || []).filter(e => !gone.has(e.id)); model();
      save(OVR, d => ({ ...d, events: (d.events || []).filter(e => !gone.has(e.id)) }), "undo note (call)"); }
    if ((r.tasks_done || []).length) { const back = new Set(r.tasks_done), pd = { ...(st.ov.promises_done || {}) }; back.forEach(k => delete pd[k]); st.ov.promises_done = pd;
      save(OVR, d => { const x = { ...(d.promises_done || {}) }; back.forEach(k => delete x[k]); return { ...d, promises_done: x }; }, "undo tasks done"); }
    if ((r.tasks || []).length) { const gone = new Set(r.tasks); st.ov.reader_tasks = (st.ov.reader_tasks || []).filter(x => !gone.has(x.id));
      save(OVR, d => ({ ...d, reader_tasks: (d.reader_tasks || []).filter(x => !gone.has(x.id)) }), "undo reader tasks"); }
    if (r.draft_key) { const k = r.draft_key; if (st.ai[k] && st.ai[k].note === nid) delete st.ai[k]; if (p) delete st.drafts[p.id + ":" + k.split(":")[1]];
      GH.updateJson(DRAFTS, d => { const x = { ...((d || {}).drafts || {}) }; if (x[k] && x[k].note === nid) delete x[k]; return { ...(d || {}), drafts: x }; }, "undo note (draft)").catch(() => {}); }
    st.notes = st.notes.map(x => x.id === nid ? { ...x, status: "undone" } : x);   // leaves "Claude's changes" too
    GH.updateJson(NOTES, d => ({ notes: ((d || {}).notes || []).map(x => x.id === nid ? { ...x, status: "undone" } : x) }), "Note undone").catch(() => {});
    render(); if (p) openPerson(p.id); toast("Undone", true);
  }
  document.addEventListener("click", e => {
    const c = e.target.closest("[data-notecomment]");
    if (c) { e.preventDefault(); const f = c.closest(".composer").querySelector(".note-form.comment"); f.hidden = !f.hidden; if (!f.hidden) f.querySelector("textarea").focus(); return; }
    const u = e.target.closest("[data-noteundo]"); if (u) { e.preventDefault(); undoNote(u.dataset.noteundo); return; }
    const sn = e.target.closest("[data-noteseen]"); if (sn) { e.preventDefault(); seenNote(sn.dataset.noteseen); }
  });
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-cpanel]"); if (!b || !$("person")) return;
    e.preventDefault(); const pid = $("person").dataset.pid, k = b.dataset.cpanel;
    const same = st.cardPanel && st.cardPanel.pid === pid && st.cardPanel.k === k;
    st.cardPanel = same ? (k === "profall" ? { pid, k: "prof" } : null) : (k === "prof" && st.cardPanel && st.cardPanel.pid === pid && st.cardPanel.k === "profall" ? null : { pid, k }); openPerson(pid);
  });
  document.addEventListener("submit", e => {
    const f = e.target.closest(".note-form"); if (!f) return;
    e.preventDefault(); e.stopPropagation();
    const comp = f.closest(".composer"), dt = comp ? comp.querySelector(".comp-text").value : null;
    addNote(f.dataset.notefor, f.querySelector("textarea").value, f.dataset.notekind || "", dt);
  }, true);
  // while a note is with Claude: look every 10 s, then refresh the card, the drafts and the lists
  async function pollNotes() {
    if (preview() || !(st.notes || []).some(n => n.status === "pending")) return;
    const d = await GH.readJson(NOTES).catch(() => null); if (!d) return;
    const was = new Set(st.notes.filter(n => n.status === "pending").map(n => n.id));
    const doneNow = (d.notes || []).filter(n => was.has(n.id) && n.status !== "pending");
    if (!doneNow.length) return;
    const pid = $("person") && !$("person-wrap").hidden && $("person").dataset.pid;
    await load(); render(); if (pid) openPerson(pid);
    toast(doneNow.length === 1 ? "" + ((doneNow[0].result || {}).summary || "Note applied") : `${doneNow.length} notes applied`, true);
  }
  setInterval(pollNotes, 10000);

  /* ---- Contact card (v2): who they are in a few lines (no repeats), the whole profile in one click, then one feed:
     messages as chat bubbles, calls as red bubbles holding their prep sheet and recap, other events as small lines.
     The last few things show; "See earlier" opens the rest. */
  function profileFacts(p) {
    const pr = (st.profiles || {})[p.id], raw = pr?.text || "";
    const pp = raw ? NetEngine.parseProfile(NetEngine.cleanProfile(raw, p.name).text) : null, S = pp ? pp.sections : {}, isD = NetEngine.isDates;
    const junk = e => !e || !e[0] || /^\+?\d+$/.test(String(e[0]).trim()) || String(e[0]).trim().length < 3;
    const jobs = (S.EXPERIENCE || []).filter(e => !junk(e));
    const dates = e => (e.find((l, i) => i > 0 && isD(l)) || "");
    const cur = jobs.find(e => /present|aujourd/i.test(dates(e))) || jobs[0];
    const firmOf = e => (e && e[1] && !isD(e[1]) ? e[1].split(" · ")[0] : "");
    const now = cur && /present|aujourd/i.test(dates(cur));
    return { pr, pp, cur, now, firm: firmOf(cur) || p.firm || "", role: cur ? (now || !jobs.length ? cur[0] : "Former " + cur[0]) : (p.title || ""), since: cur ? dates(cur).split("·")[0].trim().replace(/\s*[-–]\s*(Present|aujourd.*)$/i, "").trim() : "",
             hooks: pp ? NetEngine.hooksFor(pp, (st.ov.settings || {}).hooks) : [] };
  }
  // what links you to them: your own hooks + who referred them + colleagues you already spoke to
  function linksOf(p, hooks) {
    const out = hooks.map(h => `<span class="phook sm" title="${esc(h.where.join(", "))}">${esc(h.label)}</span>`);
    if (p.introduced_by) { const by = person(p.introduced_by_id) || st.m.P.find(x => x.name === p.introduced_by);
      out.push(`<span class="phook sm ref">Referred by ${by ? `<a class="pname" data-open-person="${esc(by.id)}">${esc(p.introduced_by)}</a>` : esc(p.introduced_by)}</span>`); }
    const fk = p.firm && NetEngine.norm(p.firm);
    st.m.P.filter(x => x.id !== p.id && !x.passive && x.firm && x.id !== p.introduced_by_id && NetEngine.firmMatch(x.firm, p.firm) && (x.st.s.callDone || x.st.s.lastRecv)).slice(0, 3)
      .forEach(x => out.push(`<span class="phook sm">Colleague of <a class="pname" data-open-person="${esc(x.id)}">${esc(x.name)}</a></span>`));
    return out;
  }
  const LASTLBL = { message_sent: "You wrote", message_received: "They wrote", call_done: "Call", call_booked: "Call booked", request_sent: "Request sent", accepted: "Accepted your request", contact_logged: "Contact" };
  function keyFacts(p, full) {
    const f = profileFacts(p), pp = f.pp, T = todayIso();
    const yrs = pp ? NetEngine.careerYears(pp) : null, auto = pp ? NetEngine.guessSeniority(pp) : "";
    const sen = p.seniority === "student" && auto && auto !== "student" ? auto : (p.seniority || auto);
    const chips = [pp && pp.location && `<i class="ic ic-pin"></i> ${esc(pp.location.split(",")[0])}`, yrs != null && `${yrs} yr${yrs > 1 ? "s" : ""} experience`, sen && esc(sen)].filter(Boolean);
    const last = p.evs.filter(e => LASTLBL[e.type] && !e.approx).slice(-1)[0];
    const call = p.st.s.callDone, rc = recapsOf(p)[0];
    const sub = rc ? (rc.text.split("\n").find(x => x.trim() && !x.startsWith("#") && x.trim() !== "!legend") || "").replace(/\{\/?[rgb]\}/g, "") : "";
    const wait = p.wait_until && p.wait_until > T ? ` · <i class="ic ic-pause"></i> until ${fmt(p.wait_until)}` : "";
    const row = (k, v) => v ? `<div class="kf-r"><span class="kf-k">${k}</span><span class="kf-v">${v}</span></div>` : "";
    const links = linksOf(p, f.hooks);
    return `<div class="kf">
      ${row("Now", `<b>${esc(f.role || "–")}</b>${f.firm ? " · " + esc(f.firm) : ""}${f.since ? ` <span class="muted small">since ${esc(f.since)}</span>` : ""}`)}
      ${chips.length ? `<div class="pchips kf-chips">${chips.map(c => `<span class="pchip">${c}</span>`).join("")}</div>` : ""}
      ${row("Link", links.length ? links.join(" ") : `<span class="muted small">nothing in common found</span>`)}
      ${row("Last action", last ? `${LASTLBL[last.type]} · ${esc(fmt(last.at))}` : `<span class="muted small">none</span>`)}
      ${row("Last call", call ? `${esc(rc ? recapWhen(sub, rc).replace(/^Call /, "") : fmtT(call.at))}${rc && recapMin(sub) ? " · " + esc(recapMin(sub)) : ""}${rc && rc.file ? ` <button class="cbtn mini" data-pdfprev="${esc(rc.file)}"><i class="ic ic-file"></i> Recap</button>` : ""}` : `<span class="muted small">N/A</span>`)}
      ${row("Next", `<b>${esc(p.st.label)}</b>${p.st.due && !wait ? " · " + (p.st.due <= T ? "due" : fmt(p.st.due)) : ""}${wait}`)}
      ${p.how_known ? row("How you know", esc(p.how_known)) : ""}${(p.context || []).slice(-2).map(c => row("Note", esc(c))).join("")}
      <button class="cbtn mini" data-cpanel="prof">${full ? "Hide full profile" : f.pr ? "Full profile ▸" : "No profile yet · paste it ▸"}</button>
      ${full ? `<div class="cpanel">${fullProfile(p, f)}</div>` : ""}</div>`;
  }
  // Profile: one line of what you have in common; the whole profile (every job, school…) opens on demand
  // what you promised or planned with this person (from your call recaps and MyApp): one line each, Done / Not needed on hover
  // each task comes with the button that does it: Write / E-mail opens the message in the card; a spontaneous application lists its firms,
  // each one a link to its careers page, ticked when sent (from your applications, or the circle)
  const nf = x => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(finance|asset management|gestion|am|sa|group|groupe|partners)\b/g, "").replace(/[^a-z0-9]/g, "");
  const firmsOf = t => { const m = String(t.text).match(/apply spontaneously to (.+)$/i); return m ? m[1].split(/,\s*|\s+and\s+|\s+et\s+/).map(y => y.trim()).filter(Boolean) : []; };
  const firmSent = (t, f) => !!((st.ov.apply_firms || {})[t.id] || {})[f] || (st.appliedList || []).some(a => { const a1 = nf(a.company), b = nf(f); return b && a1 && (a1.includes(b) || b.includes(a1)); });
  const careersOf = f => { const k = Object.keys(st.careers || {}).find(x => nf(x) && (nf(x) === nf(f) || nf(x).includes(nf(f)) || nf(f).includes(nf(x)))); const c = k && st.careers[k];
    return (c && (c.url || (c.spec && c.spec.page))) || "https://www.google.com/search?q=" + encodeURIComponent(f + " careers spontaneous application internship"); };
  function personTasks(p) {
    const T = todayIso(), ts = tasks().filter(x => x.pid === p.id && !x.done).sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"));
    if (!ts.length) return "";
    const due = t => `<span class="ptk-d ${t.due && t.due < T ? "late" : ""}">${t.due ? (t.due < T ? NetEngine.diff(t.due, T) + " d late" : t.due === T ? "today" : esc(fmt(t.due))) : ""}</span>`;
    const row = t => {
      if (t.kind === "apply") {
        const fs = firmsOf(t), n = fs.filter(f => firmSent(t, f)).length;
        return `<div class="ptk"><button class="ptk-ck" data-promise="${esc(t.id)}" title="Done"></button><span class="ptk-t">Spontaneous applications <span class="muted">${n}/${fs.length}</span></span>${due(t)}
          <button class="ptk-x" data-promisex="${esc(t.id)}" title="Not needed">×</button></div>
          <div class="ptk-firms">${fs.map(f => firmSent(t, f) ? `<span class="fchip sent"><i class="ic ic-check"></i>${esc(f)}</span>`
            : `<span class="fchip"><a href="${esc(careersOf(f))}" target="_blank" rel="noopener" title="Careers page">${esc(f)} ↗</a><button class="fchip-tick" data-firmsent="${esc(t.id)}|${esc(f)}" title="Sent"></button></span>`).join("")}</div>`;
      }
      const w = st.cardWrite === p.id + ":" + tkind(t);
      // on their own card their name is useless: "Send Edouard Picot your Lectra note" → "Send your Lectra note"
      const nm = p.name.split(" ")[0], txt = shortTask(t.text).replace(new RegExp("\\s*\\b(" + [p.name, nm].map(x => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b", "g"), "").replace(/^\s+/, "");
      return `<div class="ptk ${w ? "open" : ""}"><button class="ptk-ck" data-promise="${esc(t.id)}" title="Done"></button><span class="ptk-t" title="${esc(t.text)}">${esc(txt.charAt(0).toUpperCase() + txt.slice(1))}</span>${due(t)}
        ${["message", "email"].includes(t.kind) ? `<button class="ptk-go" data-gowrite="${esc(p.id)}:${esc(tkind(t))}">${w ? "Close" : "Write"}</button>` : ""}<button class="ptk-x" data-promisex="${esc(t.id)}" title="Not needed">×</button></div>${w ? composer(p, tkind(t), t) : ""}`;
    };
    return `<div class="pc5-sec"><div class="pc5-h">Tasks</div>${ts.map(row).join("")}</div>`;
  }
  function profileFold(p, open) {
    const f = profileFacts(p);
    if (!f.pr) return `<div class="pfold"><button class="pf-h" data-cpanel="prof">${open ? "▾" : "▸"} Profile <span class="muted small">not saved yet: open their LinkedIn in Safari</span></button>${open ? `<div class="cpanel">${fullProfile(p, f)}</div>` : ""}</div>`;
    const S = f.pp.sections, isD = NetEngine.isDates, junk = e => !e || !e[0] || /^\+?\d+$/.test(String(e[0]).trim()) || String(e[0]).trim().length < 3;
    const dates = e => (e.find((l, i) => i > 0 && isD(l)) || "");
    const yrs = e => { const d = dates(e), y = (d.match(/\b(19|20)\d{2}\b/g) || []), now = /present|aujourd/i.test(d); if (!y.length) return "";
      const a = y[0], b = now ? "now" : y[y.length - 1]; return a === b ? a : `${a} – ${b}`; };
    const org = e => (e[1] && !isD(e[1]) ? e[1].split(" · ")[0] : "");
    const place = e => { const l = e.find((x, i) => i > 1 && !isD(x) && /,|France|London|Paris|Genève|Geneva|Luxembourg|Remote|On-site|Hybrid/i.test(x) && x.length < 60); if (!l) return ""; const c = l.split(" · ")[0].split(",")[0].replace(/^Greater\s+|\s+(Area|Metropolitan Area|Region)$/gi, "").trim();
      return /^(France|United Kingdom|Switzerland|Belgium|Luxembourg|Germany|Spain|Italy|United States|Remote|On-site|Hybrid)$/i.test(c) ? "" : c; };
    void place;
    const bub = (e, school) => { const firm = school ? e[0] : org(e) || e[0], role = school ? (org(e) || "") : org(e) ? e[0] : "";
      return `<div class="xp ${/present|aujourd/i.test(dates(e)) ? "now" : ""}" title="${esc([e[0], org(e), place(e)].filter(Boolean).join(" · "))}"><b>${esc(firm.replace(/\s+(Bank|Group|SA|S\.A\.|plc|Inc\.?|Ltd)$/i, ""))}</b><span class="xp-r">${esc(role)}</span><span class="xp-y">${(y => `<span>${esc(y[0] || "")}</span><span>${y[1] ? "– " + esc(y[1]) : ""}</span>`)(yrs(e).split(/\s+–\s+/))}</span></div>`; };
    // a real job / school has dates; description lines ("- Contribution to…", "• Writing…") are never a line of their own
    const real = e => !junk(e) && !/^\s*[-–•·*]/.test(e[0]) && String(e[0]).length <= 90 && !!yrs(e);
    // a job with its description lines: entries that aren't a job ("- Contribution to…") belong to the job above them
    const groups = arr => { const g = []; (arr || []).forEach(e => { if (real(e)) g.push({ e, more: [] }); else if (g.length && !junk(e)) g[g.length - 1].more.push(...e); }); return g; };
    const det = !!(st.cardPanel && st.cardPanel.k === "profall" && st.cardPanel.pid === p.id);
    const clean = l => String(l).replace(/^\s*[-–•·*]\s*/, "").replace(/\s*…\s*(more|voir plus)$/i, "…").trim();
    const detail = (g, school) => { if (!det) return "";
      const e = g.e, pl = place(e), lines = [...e.slice(1).filter((l, i) => i > (school ? 0 : 0) && !isD(l) && l !== e[1] && l !== (e.find((x, k) => k > 1 && !isD(x) && /,|France|London|Paris|Genève|Geneva|Luxembourg|Remote|On-site|Hybrid/i.test(x) && x.length < 60) || "") && !/^(full-time|part-time|internship|apprenticeship|cdi|cdd|stage|alternance)$/i.test(l)), ...g.more]
        .map(clean).filter(l => l && l.length > 2 && !/^skills?:|^compétences/i.test(l));
      return pl || lines.length ? `<div class="xp-det">${pl ? `<div class="xp-pl">${esc(pl)}</div>` : ""}${lines.map(l => `<div class="xp-l">${esc(l)}</div>`).join("")}</div>` : ""; };
    const jobs = groups(S.EXPERIENCE), schools = groups(S.EDUCATION);
    // extracurricular only (associations, volunteering), one line each: what they do outside work, nothing else
    const extra = ["VOLUNTEERING", "ORGANIZATIONS"].flatMap(k => (S[k] || []).filter(e => !junk(e) && e[0] && e[0].length < 80)).slice(0, 3);
    const other = det && extra.length ? `<div class="pc5-h sub">Extracurricular</div><div class="xbs">${extra.map(e => bub(e)).join("")}</div>` : "";
    const links = linksOf(p, f.hooks);
    void open;
    return `<div class="pfold">${links.length ? `<div class="pc5-h">In common</div><div class="plinks">${links.join(" ")}</div>` : ""}${jobs.length ? `<div class="pc5-h">Experience</div><div class="xbs ${det ? "det" : ""}">${jobs.map(g => bub(g.e) + detail(g)).join("")}</div>` : ""}${schools.length ? `<div class="pc5-h sub">Education</div><div class="xbs ${det ? "det" : ""}">${schools.slice(0, 2).map(g => bub(g.e, true)).join("")}</div>` : ""}${other}
        <button class="linkbtn" data-cpanel="profall">${det ? "Hide details" : "Full details"}</button></div>`;
  }
  // the whole LinkedIn profile at once: every job, school, certification (nothing folded, no raw text)
  function fullProfile(p, f) {
    if (!f.pr) return `<div class="pb-empty">Open their LinkedIn profile and click <b>→ MyApp</b>, or paste it here.</div>
      <textarea class="ptext" id="profile-text" rows="6" placeholder="Paste the whole LinkedIn profile page here"></textarea><div class="comp-btns"><span class="grow"></span><button class="btn mini" data-pact="profile">Save profile</button></div>`;
    const html = profileView(p)
      .replace(/<details class="pmore"><summary>[^<]*<\/summary>/g, "").replace(/<\/details>/g, "")      // nothing folded
      .replace(/<details class="praw">[\s\S]*$/, "")                                                      // no raw text
      .replace(/<div class="pheadline">[\s\S]*?<\/div>/, "").replace(/<div class="phooks[\s\S]*?<\/div>\s*(?=<div class="psec"|$)/, "");
    return html.replace(/<div class="pchips">(?:(?!<\/div>)[\s\S])*<\/div>/, "");                          // chips are above already
  }
  // History as one vertical line, newest first: who wrote is shown by the initials on the line (theirs white, yours black),
  // a call has its own mark with Recap and Call sheet, small events are a grey line. Messages are cut to 2 lines (click = all).
  const ME = "TG";
  const ini = p => String(p.name || "?").split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase();
  function activity(p, all) {
    const evs = p.evs.slice().sort((a, b) => a.at.localeCompare(b.at)), items = [], used = new Set();
    const sheets = evs.filter(e => e.kind === "call_sheet"), recs = evs.filter(e => e.kind === "recap");
    const SYS = { request_sent: "Request sent", accepted: "Connected", withdrawn: "Request withdrawn", handled: "No reply needed", closed: "Closed", reopened: "Reopened", call_missed: "Call didn't happen", contact_logged: "Contact logged" };
    const undo = e => e.source === "app" ? `<button class="tl-x" title="Undo" data-undo="${esc(e.id)}">×</button>` : "";
    const doc = (label, inner, pdf) => pdf ? `<button class="doc-b" data-pdfprev="${esc(pdf)}"><i class="ic ic-file"></i> ${label}</button>` : `<details class="doc-d"><summary class="doc-b"><i class="ic ic-file"></i> ${label}</summary><div class="tl-t">${inner}</div></details>`;
    evs.forEach(e => {
      if (used.has(e.id)) return;
      if (e.type === "message_sent" || e.type === "message_received") { const me = e.type === "message_sent";
        return items.push({ at: e.at, html: `<div class="hv"><span class="hv-av ${me ? "me" : ""}">${me ? ME : esc(ini(p))}</span><div class="hv-m">${esc(fmt(e.at))} · ${esc(CH[e.channel] || "LinkedIn")}</div>
          ${e.text && !/^\s*$/.test(e.text) ? `<div class="hv-q bub-t">${esc(e.text.trim().replace(/\n\s*\n+/g, "\n"))}</div>` : `<div class="hv-s">${e.digest ? "open the conversation once to load the text" : me ? "message sent" : "message received"}</div>`}</div>` }); }
      if (e.type === "call_done" || e.kind === "recap") {
        let c = e.type === "call_done" ? e : null, rc = e.kind === "recap" ? e : null;
        if (c) { evs.filter(x => x.type === "call_done" && x !== c && x.at > c.at && (new Date(x.at) - new Date(c.at)) < 3 * 36e5).forEach(x => used.add(x.id)); rc = recs.find(r => !used.has(r.id) && r.at >= c.at.slice(0, 10)); }
        const sh = sheets.filter(x => !used.has(x.id) && x.at <= (c || rc).at).pop(); [rc, sh].forEach(x => x && used.add(x.id));
        const sub = rc ? (rc.text.split("\n").find(x => x.trim() && !x.startsWith("#") && x.trim() !== "!legend") || "").replace(/\{\/?[rgb]\}/g, "") : "";
        const min = rc && recapMin(sub) ? recapMin(sub) : c && c.duration ? Math.round(c.duration / 60) + " min" : "";
        return items.push({ at: (c || rc).at, html: `<div class="hv"><span class="hv-av call"><i class="ic ic-phone"></i></span><div class="hv-m">${esc(fmt((c || rc).at))} · Call${min ? " · " + esc(min) : ""}</div>
          <div class="hv-docs">${rc ? doc("Recap", recapHtml(rc.text), rc.file) : `<button class="doc-b muted" data-pact="paste-transcript">Add the recap</button>`}${sh ? doc("Call sheet", recapHtml(sh.text)) : ""}</div></div>` });
      }
      if (e.kind === "call_sheet") { if (!evs.some(c => c.type === "call_done" && c.at >= e.at)) items.push({ at: e.at, html: `<div class="hv"><span class="hv-av call"><i class="ic ic-phone"></i></span><div class="hv-m">${esc(fmt(e.at))} · Call prepared</div><div class="hv-docs">${doc("Call sheet", recapHtml(e.text))}</div></div>` }); return; }
      if (e.type === "call_booked") { const later = evs.some(c => (c.type === "call_booked" || c.type === "call_done") && c.at > e.at); if (!later && e.call_at) items.push({ at: e.at, html: `<div class="hv sys"><span class="hv-av dot"></span><div class="hv-s">${esc(fmt(e.at))} · call booked for ${esc(fmtT(e.call_at))}</div></div>` }); return; }
      if (e.type === "note") return items.push({ at: e.at, html: `<div class="hv sys"><span class="hv-av dot"></span><div class="hv-s">${esc(fmt(e.at))} · note: ${esc(String(e.text || "").slice(0, 200))}${undo(e)}</div></div>` });
      if (SYS[e.type] || e.type === "skipped") items.push({ at: e.at, html: `<div class="hv sys"><span class="hv-av dot"></span><div class="hv-s">${esc(fmt(e.at))} · ${SYS[e.type] || "No need"}${e.reason ? " · " + esc(e.reason) : ""}${undo(e)}</div></div>` });
    });
    if (!items.length) return empty("Nothing yet.");
    const N = 6, rev = items.slice().reverse(), shown = all ? rev : rev.slice(0, N), hidden = rev.length - shown.length;
    return `<div class="hvl">${shown.map(x => x.html).join("")}</div>${hidden ? `<button class="linkbtn hv-more" data-feedall="${esc(p.id)}">See earlier (${hidden})</button>` : ""}
      ${(p.notes || []).length && all ? `<div class="psec">Notes from the Excel</div>` + p.notes.map(s => `<div class="pnote">${esc(s)}</div>`).join("") : ""}`;
  }
  function callBub(c, rc, sh) {
    const sub = rc ? (rc.text.split("\n").find(x => x.trim() && !x.startsWith("#") && x.trim() !== "!legend") || "").replace(/\{\/?[rgb]\}/g, "") : "";
    const when = c ? fmtT(c.at) : rc ? recapWhen(sub, rc).replace(/^Call /, "") : "";
    const keys = rc ? recapKeys(rc.text).slice(0, 4) : [];
    const open = rc && st.openRecap === rc.id;
    void keys;
    return `<div class="bub call act-call${open ? " open" : ""}"><div class="bub-meta"><i class="ic ic-phone"></i> Call · ${esc(when)}${rc && recapMin(sub) ? " · " + esc(recapMin(sub)) : c && c.duration ? " · " + Math.round(c.duration / 60) + " min" : ""}</div>
      <div class="call-docs">${rc ? (rc.file ? `<button class="doc-b" data-pdfprev="${esc(rc.file)}"><i class="ic ic-file"></i> Recap</button>` : `<details ${open ? "open" : ""}><summary class="doc-b"><i class="ic ic-file"></i> Recap</summary><div class="tl-t">${recapHtml(rc.text)}</div></details>`) : `<button class="doc-b muted" data-pact="paste-transcript">Add the recap</button>`}
      ${sh ? `<details><summary class="doc-b"><i class="ic ic-file"></i> Call sheet</summary><div class="tl-t">${recapHtml(sh.text)}</div></details>` : ""}</div></div>`;
  }
  document.addEventListener("click", e => {
    const bt = e.target.closest("#person .bub-t, #person .hv-q"); if (bt && !e.target.closest("a, button")) bt.classList.toggle("open");
    const a = e.target.closest("[data-feedall]"); if (a) { e.preventDefault(); st.feedAll = a.dataset.feedall; return openPerson(a.dataset.feedall); }
    const o = e.target.closest("[data-open-person]"); if (o && $("person") && !$("person-wrap").hidden) { e.preventDefault(); e.stopPropagation(); st.feedAll = null; return openPerson(o.dataset.openPerson); }
  }, true);
  // Profile in 4 lines: now, before, school, in common. The full profile opens below it.
  function profileSummary(p, full) {
    const pr = (st.profiles || {})[p.id], raw = pr?.text || "";
    if (!raw) return `<div class="psum"><div class="psum-h">PROFILE</div><div class="muted small">No profile yet: open their LinkedIn and click <b>→ MyApp</b>.</div>
      <button class="cbtn mini" data-cpanel="prof">${full ? "Hide" : "Paste it by hand"}</button>${full ? `<div class="cpanel">${profileView(p)}</div>` : ""}</div>`;
    const pp = NetEngine.parseProfile(NetEngine.cleanProfile(raw, p.name).text), S = pp.sections, isD = NetEngine.isDates;
    const junk = e => !e || !e[0] || /^\+?\d+$/.test(String(e[0]).trim()) || String(e[0]).trim().length < 3;
    const jobs = (S.EXPERIENCE || []).filter(e => !junk(e)), schools = (S.EDUCATION || []).filter(e => !junk(e));
    const dates = e => (e.find((l, i) => i > 0 && isD(l)) || "");
    const firmOf = e => (e[1] && !isD(e[1]) ? e[1].split(" · ")[0] : "");
    const now = jobs.filter(e => /present|aujourd/i.test(dates(e))), cur = now[0] || jobs[0], prev = jobs.find(e => e !== cur && !now.includes(e));
    const hooks = NetEngine.hooksFor(pp, (st.ov.settings || {}).hooks);
    const line = (k, v, sub) => v ? `<div class="psum-r"><span class="psum-k">${k}</span><span class="psum-v">${v}${sub ? ` <span class="muted small">${sub}</span>` : ""}</span></div>` : "";
    const job = e => e ? `<b>${esc(e[0])}</b>${firmOf(e) ? " · " + esc(firmOf(e)) : ""}` : "";
    return `<div class="psum"><div class="psum-h">PROFILE <span class="psrc">${pr.source === "bookmark" ? "from LinkedIn" : esc(pr.source || "")} · ${fmt(pr.at)}</span></div>
      ${line("Now", job(cur) || esc(p.title || ""), esc([dates(cur || []).split("·")[0].trim(), pp.location].filter(Boolean).join(" · ")))}
      ${line("Before", job(prev), esc(dates(prev || []).split("·")[0].trim()))}
      ${line("School", schools[0] ? `${esc(schools[0][0])}${schools[0][1] && !isD(schools[0][1]) ? " · " + esc(schools[0][1]) : ""}` : "")}
      ${line("Common", hooks.length ? hooks.map(h => `<span class="phook sm">${esc(h.label)}</span>`).join(" ") : `<span class="muted small">nothing found</span>`)}
      <button class="cbtn mini" data-cpanel="prof">${full ? "Hide full profile" : "▸ Full profile"}</button>${full ? `<div class="cpanel">${profileView(p)}</div>` : ""}</div>`;
  }
  // What's next with this person, and the last call, in two lines
  function nextBlock(p) {
    const T = todayIso(), rc = recapsOf(p)[0];
    const sub = rc ? (rc.text.split("\n").find(x => x.trim() && !x.startsWith("#") && x.trim() !== "!legend") || "").replace(/\{\/?[rgb]\}/g, "") : "";
    const wait = p.wait_until && p.wait_until > T ? `<i class="ic ic-pause"></i> until ${fmt(p.wait_until)}` : "";
    const facts = (p.context || []).slice(-2);
    return `<div class="pnext"><div class="psum-r"><span class="psum-k">Next</span><span class="psum-v"><b>${esc(p.st.label)}</b>${p.st.due && !wait ? " · " + (p.st.due <= T ? "due" : fmt(p.st.due)) : ""}${wait ? " · " + wait : ""}${p.st.lastContactAt ? ` <span class="muted small">· last contact ${fmt(p.st.lastContactAt)}</span>` : ""}
        ${p.how_known ? `<div class="muted small">How you know them: ${esc(p.how_known)}</div>` : ""}${facts.map(f => `<div class="muted small">• ${esc(f)}</div>`).join("")}</span></div>
      ${rc ? `<div class="psum-r"><span class="psum-k">Last call</span><span class="psum-v">${esc(recapWhen(sub, rc).replace(/^Call /, ""))}${recapMin(sub) ? " · " + esc(recapMin(sub)) : ""}
        ${rc.file ? ` <button class="cbtn mini" data-pdfprev="${esc(rc.file)}"><i class="ic ic-file"></i> Recap</button>` : ""}</span></div>` : ""}</div>`;
  }
  // the LinkedIn photo saved by your Safari script (state/networking_photos/<slug>.jpg); initials until there is one
  const avSlug = p => ((String(p.linkedin || "").match(/\/in\/([^/?#]+)/) || [])[1] || "").replace(/[^a-z0-9-]/gi, "").slice(0, 80);
  const avatar = p => `<div class="pav" data-av="${esc(avSlug(p))}">${esc(String(p.name || "?").split(/\s+/).map(w => w[0]).slice(0, 2).join("").toUpperCase())}</div>`;
  const avCache = {};
  function loadAvatars() {
    if (preview()) return;
    document.querySelectorAll(".pav[data-av]").forEach(el => { const sl = el.dataset.av; if (!sl) return;
      const put = u => { if (u) el.innerHTML = `<img src="${u}" alt="">`; };
      if (sl in avCache) return Promise.resolve(avCache[sl]).then(put);
      avCache[sl] = GH.readBlob(`state/networking_photos/${sl}.jpg`).then(b => URL.createObjectURL(b)).catch(() => null);
      avCache[sl].then(put); });
  }
  function openPerson(id) {
    const p = person(id); if (!p) return;
    if (st.cardPanel && st.cardPanel.pid !== id) st.cardPanel = null;     // another person: the concise profile again
    const T = todayIso();
    const field = (k, label, ph = "") => `<label class="pf-edit"><span>${label}</span><input data-field="${k}" value="${esc(p[k] || "")}" placeholder="${esc(ph)}"></label>`;
    const LBL = { request_sent: "Request sent", accepted: "Accepted", message_sent: "Message sent", message_received: "Message received", call_booked: "Call booked", call_done: "Call done",
                  contact_logged: "Contact", closed: "Closed", reopened: "Reopened", withdrawn: "Request withdrawn / not pending", copied: "Copied", not_sent: "Not sent", note: "Note", handled: "No reply needed", skipped: "No need" };
    const tl = p.evs.slice().reverse().map(e => `<div class="tl ${e.type}"><div class="tl-d">${e.approx ? "~" : ""}${fmt(e.at)}</div><div class="tl-b"><b>${LBL[e.type] || e.type}</b>${e.kind ? ` · ${esc(e.kind.replace("_", " "))}` : ""}${e.channel ? ` · ${esc(CH[e.channel] || e.channel)}` : ""}${e.call_at ? ` · ${fmtT(e.call_at)}` : ""}${e.reason ? ` · ${esc(e.reason)}` : ""}
      ${e.text ? (["recap", "call_sheet"].includes(e.kind) || e.text.length > 600
        ? `<details class="tl-doc"><summary>${e.kind === "recap" ? "Call recap" : e.kind === "call_sheet" ? "Call sheet" : "Full text"}${e.file ? ` · ${esc(e.file)}` : ""}</summary><div class="tl-t">${recapHtml(e.text)}</div></details>`
        : `<div class="tl-t">${esc(e.text)}</div>`) : ""}</div>${e.source === "app" ? `<button class="tl-x" title="Undo" data-undo="${esc(e.id)}">×</button>` : ""}</div>`).join("");
    if (p.passive) {
      $("person").innerHTML = `<button class="pclose" data-close>×</button>
        <div class="phead"><div><div class="ptitle">${esc(p.name)}</div><div class="psub">${esc(p.title || "")}</div></div><div class="pmain">${mainAction(p)}</div></div>
        <div class="pstage">LinkedIn connection you don't track · only the LinkedIn conversation is kept</div>
        <div class="pcontact"><a class="pc" href="${esc(p.linkedin || liUrl(p, "reply"))}" target="_blank" rel="noopener">in LinkedIn ↗</a></div>
        ${notesBlock(p)}
        ${convSection(p) || empty("No LinkedIn messages with this person yet.")}`;
      $("person-wrap").hidden = false; $("person").dataset.pid = id; return;
    }
    // Card, in the order you need it: who they are → what's next → Claude. Conversation, history and details open on demand.
    const hist = `<div class="timeline">${tl || empty("Nothing yet.")}</div>${(p.notes || []).length ? `<div class="psec">Notes from the Excel</div>` + p.notes.map(s => `<div class="pnote">${esc(s)}</div>`).join("") : ""}`;
    const edit = `<div class="pform">${field("firm", "Firm")}${field("title", "Title")}${field("linkedin", "LinkedIn URL", "https://www.linkedin.com/in/…")}${field("email", "E-mail")}${field("phone", "Phone")}${field("alumni", "Shared school")}
        <label class="pf-edit"><span>Seniority</span><select data-field="seniority">${["", "senior", "junior", "student"].map(s => `<option ${p.seniority === s ? "selected" : ""} value="${s}">${s || "–"}</option>`).join("")}</select></label>
        <label class="pf-edit"><span>Relationship</span><select data-field="relationship">${["", "friend", "classmate", "family", "not relevant"].map(s => `<option ${(p.relationship || "") === s ? "selected" : ""} value="${s}">${s || "networking contact"}</option>`).join("")}</select></label>
        <label class="pf-edit"><span>Madame / Monsieur</span><select data-field="civility">${["", "Monsieur", "Madame"].map(s => `<option ${(p.civility || "") === s ? "selected" : ""} value="${s}">${s || "–"}</option>`).join("")}</select></label>
        <label class="pf-edit"><span>Language</span><select data-field="lang">${["FR", "EN"].map(s => `<option ${String(p.lang).toUpperCase() === s ? "selected" : ""}>${s}</option>`).join("")}</select></label></div>`;
    const nMsg = p.evs.filter(e => ["message_sent", "message_received"].includes(e.type)).length;
    const panel = st.cardPanel && st.cardPanel.pid === id ? st.cardPanel.k : "";
    const pbtn = (k, label) => `<button class="cbtn ${panel === k ? "on" : ""}" data-cpanel="${k}">${label}</button>`;
    const th = (st.threads || {})[p.id], f0 = profileFacts(p);
    const role = String(f0.role || "").split(/\s+[-–|]\s+|,\s|\s\(|\s;/)[0].slice(0, 45);
    // "Equity Analyst, Tailor AM (sept. 2025…), toujours étudiant…" → Equity Analyst · Tailor AM (a firm is a short name, never a sentence)
    const tFirm = !f0.pr ? (String(p.title || "").split(/,\s|\s+[@|]\s+|\s+chez\s+|\s+at\s+/)[1] || "").split(/\s\(|\s;|\s[-–]\s/)[0].trim() : "";
    const firm = [tFirm, f0.firm].find(x => x && x.length <= 32 && !/\b(toujours|étudiant|student|ex-|former)\b/i.test(x) && !role.includes(x)) || "";
    $("person").innerHTML = `<div class="pc5">
      <div class="pc5-top"><details class="pmenu"><summary class="pc5-dots" title="More">···</summary><div class="pmenu-list">
          <button data-pact="book">Book a call</button><button data-pact="logged">Log a call / meeting</button><button data-pact="paste-transcript">Paste a call transcript</button>
          <button data-pact="claudenote">Note for Claude</button><button data-pact="note">Add a note or recap</button><button data-pact="replied">They replied elsewhere</button>
          <button data-cpanel="edit">Edit details</button>${th && th.thread ? `<a href="${esc(th.thread)}" target="_blank" rel="noopener">LinkedIn conversation ↗</a>` : ""}
          ${p.st.stage === "closed" ? `<button data-pact="reopen">Reopen</button>` : `<button data-pact="close">Stop following</button>`}</div></details><button class="pclose" data-close title="Close">×</button></div>
      <div class="pc5-head">${avatar(p)}<div><div class="pc5-name">${esc(p.name)}</div>${role || firm ? `<div class="pc5-role">${esc(role)}${role && firm ? " · " : ""}${esc(firm)}</div>` : ""}</div></div>
      ${contactStrip(p)}
      <div id="pact-box">${st.cardWrite && st.cardWrite.startsWith(p.id + ":") && !/^task_/.test(st.cardWrite.split(":")[1]) ? composer(p, st.cardWrite.split(":")[1]) : ""}</div>
      ${panel === "edit" ? `<div class="cpanel">${edit}</div>` : ""}
      ${personTasks(p)}
      <div class="pc5-sec">${profileFold(p, panel === "prof" || panel === "profall")}</div>
      <div class="pc5-sec"><div class="pc5-h">History</div>${activity(p, st.feedAll === p.id)}</div></div>`;
    $("person-wrap").hidden = false; $("person").dataset.pid = id;
    loadPdfs(); loadAvatars();
    if (st.profiles === null && !preview()) GH.readJson(PROFILES).then(x => { st.profiles = x || {}; if ($("person").dataset.pid === id) openPerson(id); }).catch(() => {});
  }
  function personAction(act) {
    const id = $("person").dataset.pid, p = person(id), box = $("pact-box");
    const chSel = (def = "linkedin") => `<select name="ch">${Object.entries(CH).map(([k, v]) => `<option value="${k}" ${k === def ? "selected" : ""}>${v}</option>`).join("")}</select>`;
    const forms = {
      replied: `<form class="pact" data-do="replied"><div class="addp-row">${chSel(p.st.bestChannel)}<input type="datetime-local" name="at" value="${nowIso().slice(0, 16)}"></div><textarea name="text" rows="4" placeholder="Paste their message"></textarea><div class="comp-btns"><span class="grow"></span><button class="btn mini primary">Save</button></div></form>`,
      logged: `<form class="pact" data-do="logged"><div class="addp-row">${chSel("phone")}<input name="text" placeholder="What was it about? (optional)"></div><div class="comp-btns"><span class="grow"></span><button class="btn mini primary">Save</button></div></form>`,
      book: `<form class="pact" data-do="book"><div class="addp-row"><input type="datetime-local" name="at" required></div><div class="hint">Several calls the same day? Put them back to back, 15 min apart.</div><div class="comp-btns"><span class="grow"></span><button class="btn mini primary">Book</button></div></form>`,
      "paste-transcript": `<form class="pact" data-do="transcript"><div class="hint">Call not recorded in MyApp? Paste the transcript of your recording, or of your own spoken recap made just after the call (MacWhisper, Voice Memos…). Claude writes the recap at the next run (8:00, 12:00, 16:00, 20:00), like for a recorded call.</div>
        <div class="addp-row"><input type="datetime-local" name="at" value="${esc(((p.st.s.callDone || p.st.s.callBooked || {}).call_at || (p.st.s.callDone || {}).at || nowIso()).slice(0, 16))}" required><input name="min" type="number" min="1" max="180" placeholder="Minutes (optional)">
        <select name="lang"><option value="fr">Français</option><option value="en">English</option></select></div>
        <label class="small"><input type="checkbox" name="self" checked> This is my own recap after the call (not the call itself)</label>
        <textarea name="text" rows="8" placeholder="Paste the transcript here" required></textarea><div class="comp-btns"><span class="grow"></span><button class="btn mini primary">Send to Claude</button></div></form>`,
      claudenote: notesBlock(p),
      note: `<form class="pact" data-do="note"><textarea name="text" rows="3" placeholder="Note" required></textarea><label class="small"><input type="checkbox" name="recap"> This is a call recap</label><div class="comp-btns"><span class="grow"></span><button class="btn mini primary">Save</button></div></form>`,
    };
    if (forms[act]) { box.innerHTML = forms[act]; return; }
    if (act === "close" && !confirm(`Stop following ${p.name}? They leave every list (undo from History).`)) return;
    if (act === "close") return addEvents([ev(id, "closed", { reason: "closed by you" })], "close " + p.name), openPerson(id);
    if (act === "reopen") return addEvents([ev(id, "reopened")], "reopen " + p.name), openPerson(id);
    if (act === "profile") {
      const text = $("profile-text").value.trim(); st.profiles = { ...(st.profiles || {}), [id]: { text, at: nowIso() } };
      save(PROFILES, d => ({ ...d, [id]: { text, at: nowIso() } }), "profile " + p.name); toast("Profile saved", true);
    }
  }
  function personForm(f) {
    const id = $("person").dataset.pid, p = person(id), x = Object.fromEntries(new FormData(f).entries());
    const at = x.at ? new Date(x.at).toISOString() : nowIso();
    if (f.dataset.do === "replied") addEvents([ev(id, "message_received", { channel: x.ch, text: x.text || "", at })], "reply from " + p.name);
    if (f.dataset.do === "logged") addEvents([ev(id, "contact_logged", { channel: x.ch, text: x.text || "" })], "contact " + p.name);
    if (f.dataset.do === "book") addEvents([ev(id, "call_booked", { call_at: x.at })], "call booked " + p.name);
    if (f.dataset.do === "note") addEvents([ev(id, "note", { text: x.text, ...(x.recap ? { kind: "recap" } : {}) })], "note " + p.name);
    if (f.dataset.do === "transcript") {
      const callAt = new Date(x.at).toISOString(), key = callAt.slice(0, 10) + "_" + id + "_" + Math.random().toString(16).slice(2, 8);
      const body = { person: id, name: p.name, firm: p.firm || "", call_at: callAt, duration_min: x.min ? +x.min : null, language: x.lang, text: x.text.trim(),
                     kind: x.self ? "self_recap" : "transcript", notes: x.self ? "Thomas's own spoken recap made just after the call, not the call itself." : "", source: "pasted", at: nowIso() };
      save("state/transcripts/" + key + ".json", () => body, "transcript " + p.name);
      if (!p.evs.some(e => e.type === "call_done" && NetEngine.day(e.at) === NetEngine.day(callAt))) addEvents([ev(id, "call_done", { at: callAt, channel: "phone", source: "app" })], "call done " + p.name);
      toast("Sent: the recap comes at the next run", true);
    }
    openPerson(id);
  }

  // ------------------------------------------------------------ actions
  // what you changed in Claude's draft before sending it: kept (before → after) so the next drafts follow your corrections
  const EDITS = "state/networking_edits.json";
  function learnEdit(p, kind, text) {
    const ai = bestAi(p, kind), sq = x => String(x || "").replace(/\s+/g, " ").trim();
    if (!ai || !ai.text || sq(ai.text) === sq(text)) return;
    const e = { at: nowIso(), kind: /^task_/.test(kind) ? "task" : kind, person: p.name, form: ai.form || "", before: ai.text, after: text };
    save(EDITS, d => ({ ...(d || {}), edits: [...((d && d.edits) || []).slice(-79), e] }), "your correction kept");
  }
  function onComposer(btn) {
    const box = btn.closest(".composer"), pid = box.dataset.pid, kind = box.dataset.kind, key = pid + ":" + kind;
    const text = box.querySelector(".comp-text").value, d = st.drafts[key] || {};
    if (btn.dataset.form) { st.drafts[key] = null; st.drafts[key] = { ...draftFor({ ...(person(pid) || netFake(box)), id: pid }, kind, btn.dataset.form) }; return render(); }
    if (btn.dataset.act === "close-comp") { st.open = null; return render(); }
    if (btn.dataset.act === "handled") { st.open = pid + ":reply:skip"; return render(); }
    if (["send-li", "send-wa", "send-im", "send-em"].includes(btn.dataset.act)) {
      const p = person(pid); st.drafts[key] = { ...d, text };
      if (p) learnEdit(p, kind, text);
      if (!p) { navigator.clipboard?.writeText(text).catch(() => {}); return toast("Copied", true); }
      if (btn.dataset.act === "send-im") { queueIMessage(p, text, kind); st.open = null; return render(); }
      if (btn.dataset.act === "send-li") {
        navigator.clipboard?.writeText(text).catch(() => {});
        openOut(liUrl(p, kind));
        addEvents([ev(pid, "copied", { kind, text, channel: "linkedin" })], "copied message");
        return toast("Text copied. In LinkedIn: click the message box, ⌘V, then Enter. MyApp will see it was sent.", true);
      }
      if (btn.dataset.act === "send-wa" || btn.dataset.act === "send-em") {
        const ch2 = btn.dataset.act === "send-wa" ? "whatsapp" : "email", subj = ch2 === "email" ? (box.querySelector(".comp-subj")?.value || defSubject(p, kind)) : "";
        queueOut(p, text, kind, ch2, subj); st.open = null; st.cardWrite = null; render(); if (!$("person-wrap").hidden) openPerson(p.id); return;
      }
    }
    if (btn.dataset.act === "copy") {
      navigator.clipboard?.writeText(text).catch(() => {});
      st.drafts[key] = { ...d, text };
      if (person(pid)) addEvents([ev(pid, "copied", { kind, text })], "copied message");
      else { btn.textContent = "Copied ✓"; }
      return toast("Copied. Paste it in LinkedIn, then press Sent ✓", true);
    }
    if (btn.dataset.act === "sent") {
      const e = ev(pid, "message_sent", { kind: /^task_/.test(kind) ? "task" : kind, ...(box.dataset.taskId ? { task: box.dataset.taskId } : {}), channel: btn.dataset.ch || "linkedin", text, ...(d.original && d.original !== text ? { draft: d.original } : {}), ...(d.ai ? { ai_draft: true } : {}) });
      if (box.dataset.net) {
        const n = st.m.network.find(x => x.key === box.dataset.net);
        newPerson({ id: pid, name: n.name, title: n.headline, firm: "", lang: "FR", alumni: n.school || "", origin: "network", seniority: "", notes: [] }, [e], "first message " + n.name);
      } else addEvents([e], `${kind} sent to ${person(pid).name}`);
      if (box.dataset.taskId) { const tid = box.dataset.taskId; st.ov.promises_done = { ...(st.ov.promises_done || {}), [tid]: nowIso() }; save(OVR, d => ({ ...d, promises_done: { ...(d.promises_done || {}), [tid]: nowIso() } }), "task done (message sent)"); }
      st.open = null; delete st.drafts[key]; render();
    }
  }
  const netFake = box => { const n = st.m.network.find(x => x.key === box.dataset.net) || {}; return { name: n.name, title: n.headline, alumni: n.school, lang: "FR", firm: "" }; };

  function onAddRequests(f) {
    const x = Object.fromEntries(new FormData(f).entries()), firm = st.m.firms.find(z => z.firm_id === f.dataset.firm);
    const added = [];
    [0, 1].forEach(i => {
      const url = (x["url" + i] || "").trim(), name = (x["name" + i] || "").trim() || nameFromUrl(url);
      if (!url && !name) return;
      const id = idFromUrl(url) || "p-" + NetEngine.nameKey(name).replace(/\s+/g, "-");
      const exists = person(id) || st.m.P.find(p => NetEngine.nameKey(p.name) === NetEngine.nameKey(name));
      if (exists) { addEvents([ev(exists.id, "request_sent", { channel: "linkedin" })], "request " + exists.name); added.push(exists.name); return; }
      newPerson({ id, name, title: "", firm: firm ? firm.firm : (x.firm || ""), firm_id: firm ? firm.firm_id : "", market: firm ? firm.market : "",
                  linkedin: url ? url.split("?")[0] : "", seniority: x["sen" + i], lang: "FR", introduced_by: x.by || "", origin: "app", notes: [] },
                [ev(id, "request_sent", { channel: "linkedin" })], "request " + name);
      added.push(name);
    });
    if (added.length) { st.open = null; render(); toast(`Recorded: ${added.join(", ")}`, true); }
  }

  function download(name, text, type) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function onClick(e) {
    const t = e.target;
    const bl = t.closest("[data-block]");
    if (bl) { st.deckBlock = bl.dataset.block || null; st.deckTotal = null; st.deckAnim = true; st.open = null; render(); window.scrollTo(0, 0); return; }
    const sx = t.closest("[data-schedx]"); if (sx) return setOv("sched_x", sx.dataset.schedx, todayIso(), "no call to schedule");
    const dl = t.closest("[data-deck]"); if (dl) st.deckAnim = true;
    if (dl && dl.dataset.deck === "later") { return setOv("deck_later", dl.dataset.k, NetEngine.addDays(todayIso(), 1), "later"); }
    if (dl && dl.dataset.deck === "prep-later") { st.prepLater = true; return render(); }
    const oa = t.closest("[data-openall]");
    if (oa && oa.dataset.reqopen) st.reqOpened = todayIso();
    if (oa && oa.dataset.prepids) { let op = {}; try { op = JSON.parse(localStorage.getItem("myapp.prepOpened") || "{}"); } catch {}
      oa.dataset.prepids.split(",").forEach(id => op[id] = Date.now()); try { localStorage.setItem("myapp.prepOpened", JSON.stringify(op)); } catch {} }
    if (oa) { JSON.parse(oa.dataset.openall).forEach((u, i) => setTimeout(() => openOut(u), i * 2000)); st.prepLater = true; render(); return toast(oa.dataset.reqopen ? "1 senior + 1 analyst per firm: open their profile, then Connect. MyApp ticks each firm by itself." : "Scroll each page once: Claude writes the messages in a few minutes", true); }
    const ic = t.closest("[data-introfor]");
    if (ic && t.closest("[data-deckgo], [data-introskip]")) setOv("intro_asked", ic.dataset.introfor, nowIso(), "introduction asked");
    if (t.closest("[data-deckgo], [data-deckskip]:not([data-open])")) { deckBump(); st.deckAnim = true; const kc = t.closest(".dk-card")?.dataset.k; if (kc) { deckGoneAdd(kc); setTimeout(render, 50); } }
    if (dl || t.closest("[data-openall]")) st.deckAnim = true;
    // "No need": one click on a reason saves it
    const nc = t.closest("form.noneed .chip");
    if (nc) { const inp = nc.querySelector("input"); if (inp) { inp.checked = true; e.preventDefault(); return nc.closest("form").requestSubmit(); } }
    const op = t.closest("[data-open]"); if (op) { st.open = st.open === op.dataset.open ? null : op.dataset.open; render();
      if (/^tdate:/.test(st.open || "")) { const i = document.querySelector(".tdate-in"); if (i) { i.focus(); try { i.showPicker(); } catch (x) {} } }
      return; }
    const cb = t.closest(".composer button"); if (cb) return onComposer(cb);
    const tk = t.closest("[data-task]"); if (tk) return setOv("tasks", tk.dataset.task, { status: "Fait", set_at: nowIso() }, "task done");
    // a click anywhere on a row (except the name) opens its composer, like the Write button
    const rm = t.closest(".row-main");
    if (rm && !t.closest(".pname, a, button, input, textarea")) {
      const w = rm.closest(".row") && rm.closest(".row").querySelector('.row-side [data-open]:not([data-open$=":skip"])');
      if (w) { st.kfocus = w.dataset.open; return w.click(); }
    }
    const pp = t.closest("[data-person]"); if (pp) return openPerson(pp.dataset.person);
    const nt = t.closest("[data-nettab]"); if (nt) { st.netTab = nt.dataset.nettab; return render(); }
    const sg = t.closest("[data-stage]"); if (sg) { st.stageF = sg.dataset.stage; return render(); }
    const so = t.closest("[data-sort]"); if (so) { st.sortDir = st.sortBy === so.dataset.sort && st.sortDir !== "desc" ? "desc" : "asc"; st.sortBy = so.dataset.sort; return render(); }
    const pr = t.closest("[data-prompt]"); if (pr) { st.promptSel = pr.dataset.prompt; return render(); }
    const rs = t.closest("[data-restore]"); if (rs) { const cur = st.prompts.prompts.find(p => p.id === st.promptSel); $("prompt-text").value = cur.versions[+rs.dataset.restore].text; return toast("Loaded. Press Save to make it the current version.", true); }
    const tb = t.closest("[data-tour]"); if (tb) return tb.dataset.tour === "start" ? tourStart() : tb.dataset.tour === "next" ? tourNext() : tourStop("Tour stopped.");
    const qh = t.closest("[data-q]"); if (qh) { st.q = qh.dataset.q; $("net-search").value = st.q; return render(); }
    const ac = t.closest("[data-advcat]"); if (ac) { st.advCat = ac.dataset.advcat; return render(); }
    const ir = t.closest("[data-ivrole]"); if (ir) { st.ivRole = ir.dataset.ivrole; return render(); }
    for (const [attr, key] of [["advhide", "advice_hidden"], ["ivhide", "iv_hidden"]]) {
      const h = t.closest(`[data-${attr}]`);
      if (h) { const cur = { ...(st.ov[key] || {}), [h.dataset[attr]]: nowIso() }; st.ov[key] = cur; render(); return save(OVR, d => ({ ...d, [key]: { ...(d[key] || {}), ...cur } }), "removed"); }
    }
    const mo = t.closest("[data-more]"); if (mo) { st.more = { ...(st.more || {}), [mo.dataset.more]: !(st.more || {})[mo.dataset.more] }; return render(); }
    if (t.closest("[data-syncclear]")) { st.syncMissing = null; return render(); }
    if (t.closest("[data-syncwithdraw]")) {
      const ids = [...document.querySelectorAll("[data-syncw]:checked")].map(x => x.dataset.syncw), at = nowIso();
      const evs = ids.map(id => ({ id: uid(), person: id, type: "withdrawn", at, source: "sync", reason: "not in LinkedIn's sent list (confirmed)" }));
      st.ov.events = [...(st.ov.events || []), ...evs]; st.syncMissing = null; model(); render(); toast(`${evs.length} marked withdrawn`, true);
      return save(OVR, d => ({ ...d, events: [...(d.events || []), ...evs] }), "withdrawn after sync");
    }
    const tc = t.closest("[data-tbc]");
    if (tc) return addEvents([ev(tc.dataset.pid, "call_booked", { call_at: tc.dataset.at })], "call confirmed");
    const tx = t.closest("[data-tbcx]");
    if (tx) { const cur = { ...(st.ov.proposals_done || {}), [tx.dataset.tbcx]: nowIso() }; st.ov.proposals_done = cur; render(); return save(OVR, d => ({ ...d, proposals_done: { ...(d.proposals_done || {}), ...cur } }), "proposal dismissed"); }
    const fu = t.closest("[data-firmundo]");
    if (fu) { const ks = fu.dataset.firmundo.split("|"), cur = { ...(st.ov.firm_done || {}) }; ks.forEach(k => delete cur[k]); st.ov.firm_done = cur; model(); render();
      return save(OVR, d => { const x = { ...(d.firm_done || {}) }; ks.forEach(k => delete x[k]); return { ...d, firm_done: x }; }, "firm back for today"); }
    const fd = t.closest("[data-firmdone]");
    if (fd) { const k = fd.dataset.firmdone, cur = { ...(st.ov.firm_done || {}), [k]: todayIso() }; st.ov.firm_done = cur; render();
      model(); render(); toast("Requests sent ✓ · the firm waits 14 days for acceptances", true);
      return save(OVR, d => ({ ...d, firm_done: { ...(d.firm_done || {}), [k]: todayIso() } }), "firm done for today"); }
    const ts = t.closest("[data-tset]"); if (ts) return setTaskDue(ts.dataset.tset, ts.dataset.d);
    const tf = t.closest("[data-tfilt]"); if (tf) { st.tfilt = tf.dataset.tfilt; return render(); }
    const px = t.closest("[data-promisex]");
    if (px) { const cur = { ...(st.ov.promises_done || {}), [px.dataset.promisex]: "x" + nowIso() }; st.ov.promises_done = cur; render(); if ($("person-wrap") && !$("person-wrap").hidden) openPerson($("person").dataset.pid); toast("Removed", true);
      return save(OVR, d => ({ ...d, promises_done: { ...(d.promises_done || {}), ...cur } }), "to-do removed (not needed)"); }
    const pm = t.closest("[data-promise]");
    if (pm) { const cur = { ...(st.ov.promises_done || {}), [pm.dataset.promise]: nowIso() }; st.ov.promises_done = cur; render(); if ($("person-wrap") && !$("person-wrap").hidden) openPerson($("person").dataset.pid); return save(OVR, d => ({ ...d, promises_done: { ...(d.promises_done || {}), ...cur } }), "promise done"); }
    const ad = t.closest("[data-advice]");
    if (ad && ad.dataset.auto) { const id = ad.dataset.advice, cur = { ...(st.ov.advice_todo || {}) }; cur[id] ? delete cur[id] : (cur[id] = nowIso()); st.ov.advice_todo = cur; render(); return save(OVR, d => ({ ...d, advice_todo: cur }), "advice to do"); }
    if (ad) { const list = (st.ov.advice || []).map(a => a.id === ad.dataset.advice ? { ...a, to_todo: !a.to_todo } : a); st.ov.advice = list; render(); return save(OVR, d => ({ ...d, advice: list }), "advice"); }
    const a = t.closest("[data-act]"); if (!a) return;
    const pid = a.dataset.pid, p = pid && person(pid);
    switch (a.dataset.act) {
      case "track": return trackPerson(pid);
      case "other-x": return addEvents([ev(pid, "handled", { channel: "linkedin" })], "seen: " + p.name);
      case "confirm": { const c = p.st.s.copied; return addEvents([ev(pid, "message_sent", { kind: c.kind, channel: "linkedin", text: c.text })], "sent"); }
      case "notsent": return addEvents([ev(pid, "not_sent")], "not sent");
      case "req-sent": return addEvents([ev(pid, "request_sent", { channel: "linkedin" })], "request " + p.name);
      case "accepted": return addEvents([ev(pid, "accepted")], "accepted " + p.name);
      case "withdrawn": return addEvents([ev(pid, "withdrawn")], "withdrawn " + p.name);
      case "call-done": return addEvents([ev(pid, "call_done")], "call done " + p.name);
      case "rec-undo": {   // the recorded "call" never happened: remove it, no recap for that recording
        const e0 = p.evs.find(e => e.id === a.dataset.eid) || {}, day = NetEngine.day(e0.at || nowIso());
        const key = p.id + "@" + (e0.at || nowIso());   // only this recording (±45 min), never the whole day
        // the app's and the Mac's "call done" of that recording (same day) both go
        const ids = p.evs.filter(e => e.type === "call_done" && e.channel === "recording" && Math.abs(new Date(e.at) - new Date(e0.at || Date.now())) <= 45 * 60e3).map(e => e.id);
        st.ov.deleted_events = [...(st.ov.deleted_events || []), ...ids]; st.ov.recap_skip = [...(st.ov.recap_skip || []), key]; model(); render();
        toast(`${p.name}: the call stays booked, no recap`, true);
        return save(OVR, d => ({ ...d, deleted_events: [...(d.deleted_events || []), ...ids], recap_skip: [...(d.recap_skip || []), key] }), "call didn't happen (recording)");
      }
      case "call-missed": { const cb = p.st.s.callBooked || {}; toast(`${p.name}: back on Today tomorrow with a message to reschedule`, true);
        return addEvents([ev(pid, "call_missed", { call_at: cb.call_at || "", resched_days: 1 })], "call didn't happen " + p.name); }
      case "call-moved": return openPerson(pid), personAction("book");
      case "ics": return download(`Call ${p.name}.ics`, NetEngine.ics(p, p.st.s.callBooked.call_at), "text/calendar");
      case "vcard": return download(`${p.name}.vcf`, NetEngine.vcard(p), "text/vcard");
      case "iv-remove": {
        const oid = a.dataset.iv, acts = ((st.offers || {}).actions || []).filter(x => x.offer_id === oid && /interview|assessment/i.test(x.type));
        st.ov.iv_removed = { ...(st.ov.iv_removed || {}), [oid]: nowIso() }; render();
        if (acts.length && !preview()) GH.updateJson("state/overrides.json", d => ({ ...d, _actions: { ...(d._actions || {}), ...Object.fromEntries(acts.map(x => [x.action_id, { done: true, wrong: true, set_at: nowIso() }])) } }), "MyApp: not an interview").catch(() => {});
        return save(OVR, d => ({ ...d, iv_removed: { ...(d.iv_removed || {}), [oid]: nowIso() } }), "interview removed");
      }
      case "iv-save": { const inp = document.querySelector(`input[data-iv="${a.dataset.iv}"]`); if (!inp.value) return; return setOv("interviews", a.dataset.iv, { at: inp.value, set_at: nowIso() }, "interview date"); }
      case "prompt-save": {
        const text = $("prompt-text").value, id = st.promptSel, v = { at: nowIso(), by: "you", text };
        const cur = st.prompts.prompts.find(x => x.id === id); cur.versions.push(v); st.drafts = {}; render(); toast("Saved as a new version", true);
        return save(PROMPTS, d => ({ ...d, prompts: (d.prompts || []).map(x => x.id === id ? { ...x, versions: [...x.versions, v] } : x) }), "prompt " + id);
      }
    }
  }
  function setTaskDue(id, d) {
    const cur = { ...(st.ov.task_due || {}) }; if (d) cur[id] = d; else delete cur[id];
    st.ov.task_due = cur; st.open = null; render(); toast(d ? "Moved to " + fmt(d) : "Back to its event", true);
    save(OVR, x => { const td = { ...(x.task_due || {}) }; if (d) td[id] = d; else delete td[id]; return { ...x, task_due: td }; }, "task date");
  }
  function onChange(e) {
    const td = e.target.closest("[data-tdue]"); if (td && td.value) return setTaskDue(td.dataset.tdue, td.value);
    const dt = e.target.closest("[data-calldt]");
    if (dt && dt.value) { const p = person(dt.dataset.calldt); addEvents([ev(p.id, "call_booked", { call_at: dt.value })], "call date " + p.name); }
  }
  function syncMissingHtml() {
    const miss = (st.syncMissing || []).map(e => person(e.person)).filter(p => p && ["pending", "withdraw"].includes(p.st.stage));
    if (!miss.length) return "";
    return `<div class="addp-hint" style="margin-top:10px"><b>Not found in your paste (${miss.length})</b>: LinkedIn's Sent page doesn't always list every pending request, so they stay pending in MyApp. Only tick someone after opening their profile and seeing <b>Connect</b> instead of <b>Pending</b>.</div>
      <div class="small">${miss.map(p => `<label style="display:block"><input type="checkbox" data-syncw="${p.id}"> ${esc(p.name)} <span class="muted">· ${esc(p.firm || "")} · sent ${fmt((p.st.s.req || {}).at)}</span></label>`).join("")}</div>
      <div class="comp-btns"><span class="grow"></span><button class="btn mini" data-syncclear="1">Dismiss</button><button class="btn mini primary" data-syncwithdraw="1">Mark ticked as withdrawn</button></div>`;
  }
  /* Sent invitations / Connections page text (pasted, or read by the Safari script when you open those pages) → sync */
  function applyList(txt, auto) {
      if (/Connected on \w+ \d/i.test(txt)) {
        const c = NetEngine.syncConnections(st.m, txt, uid); if (!c) return auto ? null : toast("Couldn't read the page.");
        st.syncResult = `✓ ${c.list.length} connections read · ${c.events.length} marked accepted`; if (!auto || c.events.length) toast(st.syncResult.slice(2), true);
        if (c.events.length) addEvents(c.events, "accepted from Connections page"); else render();
        return;
      }
      const r = NetEngine.syncSent(st.m, txt, todayIso(), nowIso(), uid);
      if (!r) return auto ? null : toast("Couldn't read the page. Copy the whole Sent page and paste it again.");
      // Never withdraw automatically: a partial paste would wrongly close live requests. List them for confirmation.
      st.syncMissing = r.events.filter(e => e.type === "withdrawn");
      const evs = r.events.filter(e => e.type !== "withdrawn"), a = evs.length;
      const pn = Object.fromEntries(r.people.map(p => [p.id, p])), at = nowIso();
      st.ov.people_new = { ...(st.ov.people_new || {}), ...pn }; st.ov.events = [...(st.ov.events || []), ...evs]; st.ov.sent_sync_at = at; model();
      st.syncResult = `✓ Synced ${fmtT(at)}: ${r.list.length} pending on LinkedIn · ${a} added · ${st.syncMissing.length} not found (check below)`;
      if (!auto || a) toast(st.syncResult.slice(2), true); render();
      return save(OVR, d => ({ ...d, people_new: { ...(d.people_new || {}), ...pn }, events: [...(d.events || []), ...evs], sent_sync_at: at }), "sync sent invitations");
  }
  function onSubmit(e) {
    const f = e.target; e.preventDefault();
    if (f.classList.contains("refx")) {
      const x = Object.fromEntries(new FormData(f).entries()), pid = f.dataset.pid, p = person(pid);
      if (!x.reason && !x.text) return toast("Pick a reason or write one");
      st.open = null;
      const label = (REF_REASONS.find(r => r[0] === x.reason) || [, x.reason || "Other"])[1];
      if (x.reason === "withdrew") return addEvents([ev(pid, "withdrawn", { reason: "withdrawn by you", text: x.text || "" })], "withdrawn " + p.name);
      return addEvents([ev(pid, "closed", { reason: label, text: x.text || "" })], "no request: " + p.name);
    }
    if (f.classList.contains("noneed")) {
      const x = Object.fromEntries(new FormData(f).entries()), pid = f.dataset.pid;
      if (!x.reason && !x.text) return toast("Pick a reason or write one");
      if (!person(pid) && f.dataset.net) {
        const n = st.m.network.find(z => z.key === f.dataset.net);
        newPerson({ ...netPerson(n), ...(NetEngine.PERSONAL.includes(x.reason) ? { relationship: x.reason, relationship_note: x.text || "" } : {}) },
          [ev(pid, "skipped", { task: "dormant", reason: (REASONS.find(r => r[0] === x.reason) || [, x.reason || ""])[1], text: x.text || "" })], "no need: " + n.name);
        st.open = null; return render();
      }
      const p = person(pid);
      const label = (REASONS.find(r => r[0] === x.reason) || [, x.reason || ""])[1];
      st.open = null;
      if (NetEngine.PERSONAL.includes(x.reason)) patchPerson(pid, { relationship: x.reason, relationship_note: x.text || "" }, "relationship " + p.name);
      addEvents([ev(pid, "skipped", { task: f.dataset.skiptask, reason: label, text: x.text || "" })], "no need: " + p.name);
      if ((x.text || "").trim()) addNote(pid, `No message now${label ? ` (${label})` : ""}. ${x.text.trim()}`, "", null);   // Claude reads it: dates, facts, next step
      return;
    }
    if (f.classList.contains("addp") && !["advice-form", "sent-sync", "hooks-form"].includes(f.id)) return onAddRequests(f);
    if (f.id === "advice-form") {
      const x = Object.fromEntries(new FormData(f).entries()), a = { id: uid(), text: x.text, from: x.from, theme: x.theme, at: nowIso(), to_todo: false };
      st.ov.advice = [...(st.ov.advice || []), a]; render(); return save(OVR, d => ({ ...d, advice: [...(d.advice || []), a] }), "advice");
    }
    if (f.id === "sent-sync") { const txt = new FormData(f).get("text"); f.reset(); return applyList(txt); }
    if (f.id === "hooks-form") {
      const hooks = f.hooks.value.split("\n").map(x => x.trim()).filter(Boolean);
      st.ov.settings = { ...(st.ov.settings || {}), hooks }; render(); toast("Hooks saved", true);
      return save(OVR, d => ({ ...d, settings: { ...(d.settings || {}), hooks } }), "hooks");
    }
    if (f.id === "settings-form") {
      const x = Object.fromEntries([...new FormData(f).entries()].map(([k, v]) => [k, +v]));
      st.ov.settings = { ...(st.ov.settings || {}), ...x }; model(); render(); toast("Saved", true);
      return save(OVR, d => ({ ...d, settings: { ...(d.settings || {}), ...x } }), "settings");
    }
  }

  // ------------------------------------------------------------ render
  function badges() {
    const t = st.m.today;
    const n = { today: t.replies.length + t.copies.filter(p => Date.now() - new Date(p.st.s.copied.at) > 2 * 3600e3).length + (t.reschedule || []).length
                  + otherMsgs().length + dueTasks().length + t.thanks.length + Math.min(t.followups.length + t.first.length + t.dormant.length, st.m.counters.msgLeft),
                requests: st.m.counters.reqLeft ? t.firms.length + t.referred.length : 0, replies: t.replies.length, others: otherMsgs().length,
                cold: t.first.length + t.followups.length + t.keepWarm.length,
                calls: st.m.P.filter(p => ["call", "call_log"].includes(p.st.stage)).length + t.interviews.filter(x => !x.at).length + NetEngine.proposals(st.m, todayIso(), st.ov.proposals_done).length,
                tasks: dueTasks().length,
                claude: (st.notes || []).filter(n => !n.seen && n.status !== "undone" && n.status !== "pending").length,
                retrieve: st.profiles ? st.m.P.filter(p => CAPTURE_STAGES.includes(p.st.stage) && !st.profiles[p.id]?.text).length : 0 };
    Object.entries(n).forEach(([k, v]) => { const el = $("nb-" + k); if (el) el.textContent = v || ""; });
    const nr = $("nav-retrieve"); if (nr && st.profiles) nr.hidden = !n.retrieve;   // temporary tab: gone once every profile is filled
  }
  /* Profile capture queue: who still needs a LinkedIn profile, most urgent first (Claude drafts nothing without one).
     You open each profile yourself (a normal human visit) and click → MyApp; no automation on LinkedIn. */
  const CAPTURE_STAGES = ["reply", "talking", "thanks", "call", "call_log", "first", "dormant", "followup", "keep_warm", "third"];
  function captureQueue() {
    const t = st.m.today, prof = st.profiles || {}, skip = st.capSkip || (st.capSkip = new Set());
    const first = [...t.replies, ...t.nudges, ...t.first, ...t.dormant, ...t.followups, ...t.keepWarm, ...st.m.P.filter(p => p.st.stage === "thanks")];
    const rest = st.m.P.filter(p => CAPTURE_STAGES.includes(p.st.stage)).sort((a, b) => CAPTURE_STAGES.indexOf(a.st.stage) - CAPTURE_STAGES.indexOf(b.st.stage));
    const seen = new Set(), q = [];
    for (const p of [...first, ...rest]) if (!seen.has(p.id) && (seen.add(p.id), !prof[p.id]?.text && !skip.has(p.id))) q.push(p);
    return { q, urgent: q.filter(p => first.includes(p)).length };
  }
  function captureBar() {
    if (st.profiles === null) return "";
    const { q, urgent } = captureQueue();
    if (!q.length) return st.capOn ? `<div class="capbar done">✓ Every active contact has a profile. <button class="btn mini ghost" data-cap="stop">Close</button></div>` : "";
    const n = q[0], done = st.capDone || 0;
    if (!st.capOn) return `<div class="capbar"><div><b>${urgent || q.length} profile${(urgent || q.length) > 1 ? "s" : ""} missing</b>${urgent ? " for today's messages" : ""} (${q.length} active contacts in total). Claude can't draft first messages without them.</div>
      <button class="btn mini primary" data-cap="start">Start capturing</button></div>`;
    return `<div class="capbar on"><div>${done ? `✓ ${done} saved · ` : ""}<b>Next: ${esc(n.name)}</b>${n.firm ? ` · ${esc(n.firm)}` : ""} <span class="muted small">(${q.length} left${n.linkedin ? "" : " · no URL: pick the right person in the search"})</span><div class="muted small">Opens in your LinkedIn tab → click <b>→ MyApp</b> → you come back here.</div></div>
      <div class="capbtns"><button class="btn mini ghost" data-cap="skip" data-pid="${esc(n.id)}">Skip</button><button class="btn mini ghost" data-cap="stop">Stop</button><button class="btn mini primary" data-cap="open" data-url="${esc(profileUrl(n))}">Open on LinkedIn ↗</button></div></div>`;
  }
  function onCapture(b) {
    const a = b.dataset.cap;
    if (a === "start") st.capOn = true;
    if (a === "stop") st.capOn = false;
    if (a === "skip") st.capSkip.add(b.dataset.pid);
    if (a === "open") openOut(b.dataset.url);
    render();
  }

  function render() {
    if (!st.m) return;
    const page = st.page, label = (PAGES.find(p => p[0] === page) || PAGES[0])[1];
    $("net-title").textContent = label;
    const li = st.base.linkedin_import;
    $("net-fresh").innerHTML = freshness();
    $("net-searchbar").hidden = page !== "network";
    const y = window.scrollY;
    try { $("net-body").innerHTML = (page === "retrieve" || st.capOn ? captureBar() : "") + (P[page] || P.today)(); }
    catch (e) { console.error(e); $("net-body").innerHTML = `<div class="empty error">This page hit a bug: ${esc(e.message)}. The other pages still work. Send me a screenshot.</div>`; }
    window.scrollTo(0, y);
    tipify();
    if (st.kfocus) document.querySelectorAll("#net-body .row").forEach(r => { const b = r.querySelector('.row-side [data-open]:not([data-open$=":skip"])'); if (b && b.dataset.open === st.kfocus) r.classList.add("kfocus"); });
    badges();
    document.querySelectorAll(".nav-sub a").forEach(a => a.classList.toggle("active", a.dataset.page === page));
    if (!$("person-wrap").hidden && $("person").dataset.pid && document.activeElement?.closest?.("#person") == null) openPerson($("person").dataset.pid);
  }
  // tooltips: one floating box, placed under the (never cut by a card)
  (() => { const box = document.createElement("div"); box.id = "qtipbox"; box.hidden = true; document.body.appendChild(box);
    const showTip = q => { box.textContent = q.dataset.tipText; box.hidden = false; const r = q.getBoundingClientRect(), w = Math.min(320, window.innerWidth - 20);
      box.style.maxWidth = w + "px"; box.style.left = Math.max(10, Math.min(window.innerWidth - w - 10, r.left - 20)) + "px"; box.style.top = (r.bottom + 8) + "px"; };
    document.addEventListener("mouseover", e => { const q = e.target.closest && e.target.closest(".qtip"); if (q) showTip(q); else box.hidden = true; });
    document.addEventListener("focusin", e => { const q = e.target.closest && e.target.closest(".qtip"); if (q) showTip(q); });
    document.addEventListener("scroll", () => { box.hidden = true; }, true); })();
  // keep pages simple: an explanation right under a card title, or a page intro, becomes a next to the title
  function tipify() {
    const body = $("net-body"), title = $("net-title");
    title.querySelectorAll(".qtip").forEach(x => x.remove());
    const intro = body.querySelector(":scope > .page-intro");
    if (intro && !intro.querySelector(".ai-badge")) { title.insertAdjacentHTML("beforeend", tip(intro.textContent.trim())); intro.remove(); }
    body.querySelectorAll(".net-card > h3").forEach(h => {
      const nx = h.nextElementSibling;
      if (nx && nx.classList.contains("hint") && !nx.querySelector("a, button, input")) { h.insertAdjacentHTML("beforeend", tip(nx.textContent.trim())); nx.remove(); }
    });
  }
  function toast(m, ok) { const t = $("toast"); t.textContent = m; t.className = "toast " + (ok ? "ok" : "bad"); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500); }

  let bound = false;
  function bind() {
    $("net-search").addEventListener("input", e => { st.q = e.target.value; render(); });
    // recent searches open inside the search box when you click in it (this browser only)
    const qhist = () => { try { return JSON.parse(localStorage.getItem("myapp.netq") || "[]"); } catch { return []; } };
    const drop = () => { const d = $("net-qdrop"), h = qhist(), show = document.activeElement === $("net-search") && !$("net-search").value && h.length;
      d.hidden = !show; if (show) d.innerHTML = `<div class="sb-t">Recent searches</div>` + h.map(q => `<button class="chip" data-qh="${esc(q)}">${esc(q)}</button>`).join(""); };
    $("net-search").addEventListener("focus", drop);
    $("net-search").addEventListener("input", drop);
    $("net-search").addEventListener("blur", () => setTimeout(() => { $("net-qdrop").hidden = true; }, 150));
    $("net-qdrop").addEventListener("mousedown", e => { const b = e.target.closest("[data-qh]"); if (!b) return; e.preventDefault();
      st.q = b.dataset.qh; $("net-search").value = st.q; $("net-qdrop").hidden = true; render(); });
    $("net-search").addEventListener("change", e => {                // remember searches (this browser only)
      const q = e.target.value.trim(); if (q.length < 2) return;
      try { const h = qhist().filter(x => x !== q); h.unshift(q); localStorage.setItem("myapp.netq", JSON.stringify(h.slice(0, 8))); } catch {}
    });
    $("net-body").addEventListener("click", onClick);
    // the contact card is outside the page: its task buttons use the same handler
    $("person").addEventListener("click", e => { if (e.target.closest("[data-promise], [data-promisex]")) onClick(e);
      const fsb = e.target.closest("[data-firmsent]"); if (!fsb) return;
      const [tid, f] = fsb.dataset.firmsent.split("|"); setOv("apply_firms", tid, { ...((st.ov.apply_firms || {})[tid] || {}), [f]: nowIso() }, "applied to " + f); openPerson($("person").dataset.pid); });
    $("net-body").addEventListener("change", onChange);
    $("net-body").addEventListener("input", e => { const q = e.target.closest("[data-tq]"); if (!q) return;
      st.tq = q.value; const pos = q.selectionStart; render(); const n = document.querySelector("[data-tq]"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
    $("net-body").addEventListener("input", e => { const q = e.target.closest("[data-cdq]"); if (!q) return;
      st.cdq = q.value; const pos = q.selectionStart; render(); const n = document.querySelector("[data-cdq]"); if (n) { n.focus(); n.setSelectionRange(pos, pos); } });
    $("net-body").addEventListener("submit", onSubmit);
    // capture from Safari while MyApp runs in its own window (Dock web app): re-read the profiles when you come back
    window.addEventListener("focus", async () => {
      if (!st.capOn || preview()) return;
      try { const x = await GH.readJson(PROFILES); const before = Object.keys(st.profiles || {}).length; st.profiles = x || {};
        const n = Object.keys(st.profiles).length - before; if (n > 0) { st.capDone = (st.capDone || 0) + n; render(); toast(`Profile saved (${n})`, true); } } catch {}
    });
    $("net-body").addEventListener("click", e => { const b = e.target.closest("[data-cap]"); if (b) { e.stopPropagation(); onCapture(b); } }, true);
    $("net-body").addEventListener("input", e => { const ta = e.target.closest(".comp-text"); if (ta) { const box = ta.closest(".composer"), k = box.dataset.pid + ":" + box.dataset.kind; st.drafts[k] = { ...(st.drafts[k] || {}), text: ta.value }; } });
    $("person-wrap").addEventListener("click", e => {
      if (e.target.id === "person-wrap" || e.target.closest("[data-close]")) { $("person-wrap").hidden = true; st.cardWrite = null; st.cardPanel = null; return; }
      const cb = e.target.closest(".composer button");
      if (cb) {
        const pid = $("person").dataset.pid;
        if (cb.dataset.act === "close-comp") { st.cardWrite = null; return openPerson(pid); }
        onComposer(cb);
        if (cb.dataset.form) return openPerson(pid);
        if (/^send-/.test(cb.dataset.act || "")) { st.cardWrite = null; setTimeout(() => openPerson(pid), 50); }
        return;
      }
      const pa = e.target.closest("[data-pact]"); if (pa) return personAction(pa.dataset.pact);
      const tr = e.target.closest('[data-act="track"]'); if (tr) return trackPerson(tr.dataset.pid);
      const un = e.target.closest("[data-undo]"); if (un) { const id = un.dataset.undo; st.ov.deleted_events = [...(st.ov.deleted_events || []), id]; model(); render(); openPerson($("person").dataset.pid); return save(OVR, d => ({ ...d, deleted_events: [...(d.deleted_events || []), id] }), "undo"); }
    });
    $("person-wrap").addEventListener("click", e => { const x = e.target.closest(".pabout, .pb-d"); if (x) x.classList.toggle("open"); });
    $("person-wrap").addEventListener("input", e => { const ta = e.target.closest(".comp-text"); if (ta) { const box = ta.closest(".composer"), k = box.dataset.pid + ":" + box.dataset.kind; st.drafts[k] = { ...(st.drafts[k] || {}), text: ta.value }; } });
    $("person-wrap").addEventListener("submit", e => { e.preventDefault(); personForm(e.target); });
    $("person-wrap").addEventListener("change", e => { const f = e.target.closest("[data-field]"); if (f) patchPerson($("person").dataset.pid, { [f.dataset.field]: f.value.trim() }, "edit person"); });
    document.addEventListener("keydown", e => { if (e.key === "Escape") { $("person-wrap").hidden = true; st.cardWrite = null; st.cardPanel = null; } });
    window.addEventListener("hashchange", () => { $("person-wrap").hidden = true; st.cardWrite = null; st.cardPanel = null; });   // a new page closes the card
    // Keyboard: ↑/↓ (or k/j) move between people, Enter = Write, N = No need, Esc = close; ⌘Enter in a message = send button
    document.addEventListener("keydown", e => {
      if (!location.hash.startsWith("#networking")) return;
      const typing = document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName);
      if (typing) {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          const box = document.activeElement.closest(".composer"); const b = box && (box.querySelector(".sm-o.rec") || box.querySelector(".dk-r.go[data-act]"));
          if (b) { e.preventDefault(); b.click(); }
        }
        return;
      }
      if (!$("person-wrap").hidden || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape" && st.deckBlock) { st.deckBlock = null; return render(); }
      const dk = document.querySelector("#net-body .dk-card:not(.ghost)");
      if (dk && ["ArrowRight", "ArrowLeft", "ArrowDown", "Enter"].includes(e.key)) {
        e.preventDefault();
        if (e.key === "Enter") { const ta = dk.querySelector("textarea"); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } return; }
        if (e.key === "ArrowLeft") return dk.querySelector('[data-deck="later"]')?.click();
        if (e.key === "ArrowDown") return dk.querySelector("[data-deckskip]")?.click();
        const menu = dk.querySelector("details.dk-send");
        if (menu && menu.open) return menu.querySelector("button.rec")?.click();
        if (menu) { menu.open = true; return; }
        return (dk.querySelector(".dk-r.go"))?.click();
      }
      const rows = [...document.querySelectorAll("#net-body .row")].filter(r => r.querySelector('.row-side [data-open]:not([data-open$=":skip"])'));
      if (!rows.length) return;
      const keyOf = r => r.querySelector('.row-side [data-open]:not([data-open$=":skip"])').dataset.open;
      let i = rows.findIndex(r => keyOf(r) === st.kfocus);
      const go = j => { i = Math.max(0, Math.min(rows.length - 1, j)); st.kfocus = keyOf(rows[i]); rows.forEach(r => r.classList.remove("kfocus")); rows[i].classList.add("kfocus"); rows[i].scrollIntoView({ block: "nearest", behavior: "smooth" }); };
      if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); go(i + 1); }
      else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); go(i < 0 ? 0 : i - 1); }
      else if (e.key === "Enter" && i >= 0) { e.preventDefault(); rows[i].querySelector('.row-side [data-open]:not([data-open$=":skip"])').click(); setTimeout(() => document.querySelector(".composer textarea")?.focus(), 60); }
      else if ((e.key === "n" || e.key === "N") && i >= 0) { const b = rows[i].querySelector('.row-side [data-open$=":skip"]'); if (b) { e.preventDefault(); b.click(); } }
      else if (e.key === "Escape" && st.open) { st.open = null; render(); }
    });
  }
  async function show(page) {
    if (!bound) { bind(); bound = true; }
    const next = PAGES.some(p => p[0] === page) ? page : "today";
    if (next !== st.page) { st.open = null; st.q = ""; $("net-search").value = ""; }
    st.page = next;
    if (!st.m) await load();
    render(); window.scrollTo(0, 0);
  }
  async function refresh() { await load(); render(); }
  // back to the window after 2+ min: reload the data by itself (not while writing a message or recording a call)
  window.addEventListener("focus", async () => {
    if (!st.m || st.rec || st.open || Date.now() - (st.loadedAt || 0) < 120000) return;
    if (document.activeElement && /TEXTAREA|INPUT/.test(document.activeElement.tagName)) return;
    try { await refresh(); } catch {}
  });

  // Every minute while MyApp is on screen: fetch the data again and redraw only if something changed
  // (a conversation captured in Safari, a reply, a new connection…). Never while typing, recording or with a form open.
  setInterval(async () => {
    if (document.hidden || !st.m || st.rec || st.open || preview()) return;
    if (document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName)) return;
    const before = signature(), y = window.scrollY, pid = $("person") && $("person").dataset.pid;
    try {
      await load();
      if (signature() !== before) { render(); window.scrollTo(0, y); if (pid && $("person-wrap") && !$("person-wrap").hidden) openPerson(pid); }
    } catch {}
  }, 60000);

  /* Reply drafts written by Claude (API) on your Mac: as soon as someone is waiting for your answer, MyApp asks for a draft
     (state/networking_draft_requests.json, with the conversation, profile and your Reply prompt); your Mac writes it with your
     API key (Keychain) into state/networking_drafts.json within a minute. Nothing is ever sent without you. */
  const asked = new Set();
  async function requestDrafts() {
    if (!st.m || preview()) return;
    const items = {};
    for (const p of st.m.today.replies || []) {
      const key = NetEngine.draftKey(p);
      if (!key || asked.has(key) || (st.ai || {})[key]) continue;
      // only with their full message: a preview (first lines) or a LinkedIn e-mail notice (no text) waits for the conversation to be read
      const lr = p.st.s.lastRecv; if (!lr || !lr.text || lr.partial || lr.digest) continue;
      const prof = (st.profiles || {})[p.id], clean = prof && prof.text ? NetEngine.cleanProfile(prof.text, p.name).text : "";
      const conv = p.evs.filter(e => e.kind !== "call_sheet" && ["message_sent", "message_received", "call_done", "call_booked", "note", "contact_logged"].includes(e.type))
        .slice(-14).map(e => ({ at: e.at, type: e.type, channel: e.channel, kind: e.kind, text: (e.text || "").slice(0, e.kind === "recap" ? 9000 : 1500), ...(e.digest && !e.text ? { note: "LinkedIn notice: text not available" } : {}), ...(e.partial ? { note: "first lines only" } : {}) }));
      const th = (st.threads || {})[p.id];
      items[key] = { key, kind: "reply", prompt_id: "reply", form: NetEngine.form(p), channel: p.st.bestChannel, reason: p.st.info, at: nowIso(),
        person: { id: p.id, name: p.name, title: p.title, firm: p.firm, lang: p.lang, seniority: p.seniority, alumni: p.alumni, relationship: p.relationship || "",
                  how_known: p.how_known || "", context: p.context || [], civility: p.civility || "", introduced_by: p.introduced_by || "", introduced_firm: p.introduced_firm || "", introduced_why: p.introduced_why || "", introduced_call: p.introduced_call || "" },
        profile: clean.slice(0, 6000), conversation: conv, linkedin_thread: th && th.text ? th.text.slice(-6000) : "",
        agenda: st.m.P.filter(x => x.st.stage === "call" && x.st.s.callBooked).map(x => `${x.name}: call ${x.st.s.callBooked.call_at}`).slice(0, 10) };
    }
    // cold messages shown today (first message, follow-up): written at once by your Mac from the profile, so they are ready
    // to send (the template alone leaves gaps such as [élément nouveau]). Only with a captured profile, within today's limit.
    const cold = [...(st.m.today.first || []), ...(st.m.today.followups || [])].slice(0, Math.max(0, st.m.counters.msgLeft));
    for (const p of cold) {
      const key = NetEngine.draftKey(p);
      if (!key || asked.has(key) || (st.ai || {})[key]) continue;
      const prof = (st.profiles || {})[p.id], clean = prof && prof.text ? NetEngine.cleanProfile(prof.text, p.name).text : "";
      if (!clean) continue;
      const kind = key.split(":")[1];
      const conv = p.evs.filter(e => ["message_sent", "message_received", "note"].includes(e.type) && e.kind !== "call_sheet").slice(-8)
        .map(e => ({ at: e.at, type: e.type, kind: e.kind, text: (e.text || "").slice(0, 1500) }));
      items[key] = { key, kind, prompt_id: KIND[kind], form: NetEngine.form(p), channel: "linkedin", reason: p.st.info, at: nowIso(),
        person: { id: p.id, name: p.name, title: p.title, firm: p.firm, lang: p.lang, seniority: p.seniority, alumni: p.alumni, relationship: p.relationship || "",
                  how_known: p.how_known || "", context: p.context || [], civility: p.civility || "", introduced_by: p.introduced_by || "", introduced_firm: p.introduced_firm || "", introduced_why: p.introduced_why || "", introduced_call: p.introduced_call || "" },
        profile: clean.slice(0, 6000), in_common: NetEngine.hooksFor(NetEngine.parseProfile(clean), (st.ov.settings || {}).hooks).map(h => h.label + " (" + h.where.join(", ") + ")"), conversation: conv, agenda: [] };
    }
    // referred, LinkedIn request failed: the message asking the referrer for an introduction, written by Claude from your whole
    // exchange with the referrer (calls, recaps, messages), like any other message
    for (const p of (st.m.today.introAsk || [])) {
      const r = person(p.introduced_by_id) || st.m.P.find(q => NetEngine.nameKey(q.name) === NetEngine.nameKey(p.introduced_by)); if (!r) continue;
      const key = r.id + ":task_intro_" + p.id;
      if (asked.has(key) || (st.ai || {})[key]) continue;
      const conv = r.evs.filter(e => e.kind !== "call_sheet" && ["message_sent", "message_received", "call_done", "call_booked", "note", "contact_logged"].includes(e.type))
        .slice(-14).map(e => ({ at: e.at, type: e.type, channel: e.channel, kind: e.kind, text: (e.text || e.note || "").slice(0, e.kind === "recap" ? 9000 : 1500) }));
      const th = (st.threads || {})[r.id];
      items[key] = { key, kind: "task", prompt_id: "task", form: NetEngine.form(r), channel: r.st.bestChannel, reason: "introduction", at: nowIso(),
        task: { text: `Demander à ${r.name} de me mettre en relation avec ${p.name.replace(/\s*\(.*\)/, "")}${p.firm ? " (" + p.firm + ")" : ""}`,
                why: `${r.name} me l'a recommandé(e)${p.introduced_call ? " lors de notre call du " + p.introduced_call : ""}${p.introduced_why ? " : " + p.introduced_why : ""}. Ma demande LinkedIn est restée sans réponse (retirée ou non acceptée après 3 semaines). Message court, dans le ton de nos échanges (tu ou vous comme dans la conversation), qui rappelle un point concret de notre call, et lui demande s'il accepterait de faire l'introduction.`,
                from: "call", type: "message", referrer: null },
        person: { id: r.id, name: r.name, title: r.title, firm: r.firm, lang: r.lang, seniority: r.seniority, alumni: r.alumni, relationship: r.relationship || "",
                  how_known: r.how_known || "", context: r.context || [], civility: r.civility || "" },
        conversation: conv, linkedin_thread: th && th.text ? th.text.slice(-6000) : "", agenda: [] };
    }
    // planned tasks due today: their message, written from the task, the conversation, the recaps and the profile
    for (const tk of dueTasks().filter(x => x.kind === "message" || x.kind === "email")) {
      const p = tk.p, key = p.id + ":task_" + tk.id;
      if (asked.has(key) || (st.ai || {})[key]) continue;
      const prof = (st.profiles || {})[p.id], clean = prof && prof.text ? NetEngine.cleanProfile(prof.text, p.name).text : "";
      const conv = p.evs.filter(e => e.kind !== "call_sheet" && ["message_sent", "message_received", "call_done", "call_booked", "note", "contact_logged", "skipped", "handled"].includes(e.type))
        .slice(-14).map(e => ({ at: e.at, type: e.type, channel: e.channel, kind: e.kind, text: (e.text || e.reason || e.note || "").slice(0, e.kind === "recap" ? 9000 : 1500) }));
      const refP = tk.referrer ? st.m.P.find(x => x.name === tk.referrer) : null;
      const th = (st.threads || {})[p.id];
      items[key] = { key, kind: "task", prompt_id: "task", form: NetEngine.form(p), channel: tk.kind === "email" && p.email ? "email" : p.st.bestChannel, reason: tk.text, at: nowIso(),
        task: { text: tk.text, why: tk.why, from: tk.src, due: tk.due, type: tk.kind, event: tk.trigger ? tk.trigger.on : "", referrer: refP ? { name: refP.name, firm: refP.firm, title: refP.title,
          how: recapsOf(refP).slice(0, 1).map(r => String(r.text || "").slice(0, 3000))[0] || "" } : null },
        person: { id: p.id, name: p.name, title: p.title, firm: p.firm, lang: p.lang, seniority: p.seniority, alumni: p.alumni, relationship: p.relationship || "",
                  how_known: p.how_known || "", context: p.context || [], civility: p.civility || "", email: p.email || "", introduced_by: p.introduced_by || "", introduced_firm: p.introduced_firm || "", introduced_why: p.introduced_why || "", introduced_call: p.introduced_call || "" },
        profile: clean.slice(0, 6000), conversation: conv, linkedin_thread: th && th.text ? th.text.slice(-6000) : "", agenda: [] };
    }
    // calls to fix (Calls › To schedule): one message to settle the day and time
    for (const { p } of toSchedule()) {
      const key = p.id + ":task_sched"; if (asked.has(key) || (st.ai || {})[key]) continue;
      const prof = (st.profiles || {})[p.id], clean = prof && prof.text ? NetEngine.cleanProfile(prof.text, p.name).text : "", th = (st.threads || {})[p.id];
      const conv = p.evs.filter(e => ["message_sent", "message_received", "call_booked", "note"].includes(e.type)).slice(-14).map(e => ({ at: e.at, type: e.type, channel: e.channel, text: (e.text || e.note || "").slice(0, 1500) }));
      items[key] = { key, kind: "task", prompt_id: "task", form: NetEngine.form(p), channel: p.st.bestChannel, reason: "fix the call", at: nowIso(),
        task: { text: "Settle the call: they agreed to talk. From the conversation, write the next message that fixes the day and time (answer what they proposed; if nothing precise, ask when they are available, never propose precise slots yourself). If they gave a phone number and Thomas said he'd write on WhatsApp, write the WhatsApp message.", why: "", from: "conversation", due: todayIso(), type: "message", event: "", referrer: null },
        person: { id: p.id, name: p.name, title: p.title, firm: p.firm, lang: p.lang, seniority: p.seniority, alumni: p.alumni, relationship: p.relationship || "", civility: p.civility || "", email: p.email || "" },
        profile: clean.slice(0, 6000), conversation: conv, linkedin_thread: th && th.text ? th.text.slice(-6000) : "", agenda: [] };
    }
    const keys = Object.keys(items); if (!keys.length) return;
    keys.forEach(k => asked.add(k));
    try { await GH.updateJson(DREQ, d => ({ requests: { ...((d || {}).requests || {}), ...items } }), "Draft requests: " + keys.length); }
    catch { keys.forEach(k => asked.delete(k)); }
  }
  // drafts written by the Mac: picked up every 15 s while some are on their way
  async function pollDrafts() {
    if (!st.m || preview() || ![...asked].some(k => !(st.ai || {})[k])) return;
    const d = await GH.readJson(DRAFTS).catch(() => null); if (!d) return;
    const fresh = Object.keys(d.drafts || {}).filter(k => !(st.ai || {})[k]);
    if (!fresh.length) return;
    st.ai = cleanAi(d.drafts || {});
    if (!st.open && !(document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName))) render();
    toast("Draft ready" + (fresh.length > 1 ? `s (${fresh.length})` : ""), true);
  }
  setInterval(pollDrafts, 15000);
  setInterval(requestDrafts, 20000);

  /* Live LinkedIn messages: the Safari tab drops a small file in state/captures (…-live.json) as soon as a message arrives.
     MyApp looks every 10 s and shows it at once; the Mac files it for good within the minute (same ids, no double). */
  const liveSeen = new Set();
  const liveIdOf = it => "live-" + String(it.id || "").replace(/[^A-Za-z0-9]/g, "").slice(-40);
  async function pollLive() {
    if (!st.m || preview() || pollLive.busy) return;
    pollLive.busy = true;
    try {
      const all = ((await GH.list("state/captures")) || []).filter(f => !liveSeen.has(f.name));
      // your Sent / Connections pages, read by Safari when you opened them: synced here, once each
      for (const f of all.filter(f => /^\d{13}-(sent|connections)\.json$/.test(f.name))) {
        liveSeen.add(f.name);
        const ts = new Date(+f.name.slice(0, 13)).toISOString();
        if (ts <= ((st.ov.list_sync || {})[f.name.includes("sent") ? "sent" : "conn"] || "")) continue;
        const c = await GH.readJson(f.path).catch(() => null); if (!c || !c.t) continue;
        applyList(c.t, true);
        st.ov.list_sync = { ...(st.ov.list_sync || {}), [f.name.includes("sent") ? "sent" : "conn"]: ts };
        save(OVR, d => ({ ...d, list_sync: { ...(d.list_sync || {}), ...st.ov.list_sync } }), "list synced from Safari");
      }
      // invitations you sent with Connect in Safari (script v21): recorded at once
      for (const f of all.filter(f => /^\d{13}-connect\.json$/.test(f.name))) {
        liveSeen.add(f.name);
        const eid = "conn-" + f.name.slice(0, 13);
        if ((st.ov.events || []).some(e => e.id === eid)) continue;
        const c = await GH.readJson(f.path).catch(() => null); if (!c || !c.n) continue;
        const at = c.at || new Date(+f.name.slice(0, 13)).toISOString();
        const sl = ((String(c.u || "").match(/\/in\/([^/?#]+)/) || [])[1] || "").toLowerCase(), k = NetEngine.pkey(c.n);
        const p = st.m.P.find(x => !x.passive && sl && String(x.linkedin || "").toLowerCase().includes("/in/" + sl)) || st.m.P.find(x => !x.passive && NetEngine.pkey(x.name) === k);
        const e0 = id => ({ id: eid, person: id, type: "request_sent", at, channel: "linkedin", source: "safari" });
        if (p) { if (!(p.st.s.req && !p.st.s.withdrawn && NetEngine.day(p.st.s.req.at) === NetEngine.day(at))) addEvents([e0(p.id)], "request " + p.name); }
        else {
          const fm = (st.m.firms || []).find(z => z.firm && new RegExp("(^|[^a-z0-9])" + NetEngine.norm(z.firm).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)").test(NetEngine.norm(c.head || "")));
          const id = sl ? "li-" + sl : "p-" + k.replace(/\s+/g, "-");
          newPerson({ id, name: c.n, title: c.head || "", firm: fm ? fm.firm : "", firm_id: fm ? fm.firm_id : "", linkedin: c.u || "", lang: "FR", seniority: "", origin: "app", notes: [] }, [e0(id)], "request " + c.n);
        }
        toast(`✓ Request to ${c.n} recorded`, true);
      }
      const files = all.filter(f => /-live\.json$/.test(f.name));
      const fresh = [];
      // conversations saved in Safari a few seconds ago: shown at once (the Mac files them for good within the minute)
      let threadsChanged = false;
      for (const f of all.filter(f => /-thread-/.test(f.name))) {
        liveSeen.add(f.name);
        const c = await GH.readJson(f.path).catch(() => null); if (!c || !c.t) continue;
        const sl = ((String(c.u || "").match(/\/in\/([^/?#]+)/) || [])[1] || "").toLowerCase(), k = NetEngine.pkey(String(c.n || "").split(/,| [–—-] /)[0]);
        const p = st.m.P.find(x => sl && String(x.linkedin || "").toLowerCase().includes("/in/" + sl)) || st.m.P.find(x => NetEngine.pkey(x.name) === k);
        if (!p) continue;
        const prev = (st.threads || {})[p.id] || {};
        if ((c.at || "") < (prev.at || "")) continue;
        let text = c.t;
        if (prev.text && !text.includes(prev.text.slice(-300).trim()) && text.length < prev.text.length) text = prev.text + "\n\n" + text;
        const nt = { text: text.slice(-40000), at: c.at, thread: c.thread || prev.thread || "", name: c.n };
        st.threads = { ...(st.threads || {}), [p.id]: nt }; st.threadMem = { ...(st.threadMem || {}), [p.id]: nt };
        threadsChanged = true;
      }
      for (const f of files) {
        liveSeen.add(f.name);
        const d = await GH.readJson(f.path).catch(() => null);
        (d && d.items || []).forEach(it => {
          const s = NetEngine.pkey(it.n), sl = ((String(it.u || "").match(/\/in\/([^/?#]+)/) || [])[1] || "").toLowerCase();
          const p = st.m.P.find(x => sl && String(x.linkedin || "").toLowerCase().includes("/in/" + sl)) || st.m.P.find(x => NetEngine.pkey(x.name) === s);
          if (!p || !it.t) return;
          fresh.push({ id: liveIdOf(it), person: p.id, type: it.type === "message_sent" ? "message_sent" : "message_received", at: it.at, channel: "linkedin", text: it.t,
                       ...(it.thread ? { thread_url: it.thread } : {}), ...(it.partial ? { partial: true } : {}), live: true, source: "mac" });
        });
      }
      const have = new Set(((st.inbox || {}).events || []).map(e => e.id));
      const add = fresh.filter(e => !have.has(e.id));
      if (!add.length && !threadsChanged) return;
      st.inbox = { ...(st.inbox || {}), events: [...((st.inbox || {}).events || []), ...add] };
      st.liveMem = [...(st.liveMem || []), ...add].slice(-200);
      const y = window.scrollY, pid = $("person") && $("person").dataset.pid;
      model(); if (!st.open && !(document.activeElement && /TEXTAREA|INPUT|SELECT/.test(document.activeElement.tagName))) { render(); window.scrollTo(0, y); if (pid && !$("person-wrap").hidden) openPerson(pid); }
      const got = add.filter(e => e.type === "message_received");
      if (got.length) toast(`${person(got[got.length - 1].person)?.name || "Someone"} wrote on LinkedIn`, true);
    } catch {} finally { pollLive.busy = false; }
  }
  setInterval(pollLive, 5000);

  /* "→ MyApp" bookmark: the LinkedIn page you are viewing arrives as #capture=<json {u, n, t}> */
  async function capture(raw) {
    let c; try { c = JSON.parse(decodeURIComponent(raw)); } catch { return toast("Couldn't read the page sent by the bookmark"); }
    if (!st.m) await load();
    const url = String(c.u || "").split("?")[0].replace(/\/$/, ""), name = String(c.n || "").replace(/^\(\d+\)\s*/, "").split(" | ")[0].trim();
    const slugOf = u => (String(u).match(/\/in\/([^/?#]+)/) || [])[1]?.toLowerCase();
    let p = st.m.P.find(x => slugOf(x.linkedin) && slugOf(x.linkedin) === slugOf(url)) || st.m.P.find(x => NetEngine.nameKey(x.name) === NetEngine.nameKey(name));
    const cp = NetEngine.cleanProfile(c.t, name), text = cp.text.slice(0, 12000);
    if (!p) {
      if (!name || !slugOf(url)) return toast("Open a LinkedIn profile page (linkedin.com/in/…) before clicking the bookmark");
      const id = "li-" + slugOf(url);
      newPerson({ id, name, title: cp.title || text.split("\n").filter(Boolean)[1] || "", firm: cp.firm, lang: /france|paris|lyon|suisse|switzerland|gen[eè]v|lausanne|belgi|bruxelles|brussels|luxembourg|monaco/i.test(NetEngine.parseProfile(cp.text).location) ? "FR" : "EN", seniority: NetEngine.guessSeniority(NetEngine.parseProfile(cp.text)), origin: "app", linkedin: url, notes: [] }, [], "new contact " + name);
      p = person(id);
    } else {
      const fix = {};
      if (!p.linkedin && slugOf(url)) fix.linkedin = url;
      if (!p.title && cp.title) fix.title = cp.title;
      if (!p.firm && cp.firm) fix.firm = cp.firm;
      const pp = NetEngine.parseProfile(cp.text);
      if (!p.seniority) { const g = NetEngine.guessSeniority(pp); if (g) fix.seniority = g; }
      if (!p.alumni) { const sch = NetEngine.hooksFor(pp, (st.ov.settings || {}).hooks).filter(h => h.where.includes("education")).map(h => h.label).join(", "); if (sch) fix.alumni = sch; }
      if (Object.keys(fix).length) patchPerson(p.id, fix, "profile fields " + p.name);
    }
    const entry = { text, at: nowIso(), source: "bookmark" };
    st.profiles = { ...(st.profiles || {}), [p.id]: entry };
    save(PROFILES, d => ({ ...d, [p.id]: entry }), "profile " + p.name);
    history.replaceState(null, "", "#networking/" + (st.page || "today"));
    if (st.capOn) st.capDone = (st.capDone || 0) + 1;
    render(); openPerson(p.id);
    toast(`Profile saved for ${p.name}. Claude will use it at the next run.`, true);
  }
  const signature = () => st.base ? `${(st.inbox && st.inbox.device || {}).last_run}|${st.base.generated_at}|${(st.base.linkedin_import || {}).at}|${st.base.events.length}|${(st.ov.events || []).length}|${JSON.stringify(st.ov).length}|${JSON.stringify(st.threads || {}).length}|${Object.keys(st.others || {}).length}` : "";
  (() => {
    const t = $("nav-more-t"), box = $("nav-more"), c = $("nav-more-c"); if (!t) return;
    const set = open => { box.hidden = !open; c.textContent = open ? "▾" : "▸"; try { localStorage.setItem("navMore", open ? "1" : ""); } catch {} };
    let saved = ""; try { saved = localStorage.getItem("navMore") || ""; } catch {}
    set(!!saved);
    t.addEventListener("click", () => set(box.hidden));
    const sync = () => { const pg = (location.hash.split("/")[1] || ""); if (box.querySelector(`[data-page="${pg}"]`)) set(true); };
    window.addEventListener("hashchange", sync); sync();
  })();
  /* Calls booked in MyNetworking, for To Do and the Calendar */
  function calls() {
    if (!st.m) return [];
    return st.m.P.filter(p => p.st.stage === "call" && p.st.s.callBooked && /T\d\d:\d\d/.test(p.st.s.callBooked.call_at || ""))
      .map(p => ({ pid: p.id, name: p.name, firm: p.firm || "", at: p.st.s.callBooked.call_at }))
      // calls you proposed at a time, not confirmed yet: in the calendar too, marked "to confirm"
      .concat(NetEngine.proposals(st.m, todayIso(), st.ov.proposals_done).map(x => ({ pid: x.p.id, name: x.p.name, firm: x.p.firm || "", at: x.at, tentative: true })))
      .concat(NetEngine.pastCalls(st.m, todayIso(), 120))   // all-day ones (no time known) carry allday: true
      .filter((c, i, a) => a.findIndex(y => y.pid === c.pid && y.at === c.at) === i);
  }
  return { show, render, load, refresh, PAGES, signature, capture, calls };
})();
