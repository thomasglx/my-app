/* Networking engine: turns people + events into stages, due dates, Today and the weekly funnel.
   Nothing here talks to GitHub; networking.js feeds it the data. */
const NetEngine = (() => {
  const DAY = 864e5;
  const D = s => new Date(String(s).slice(0, 10) + "T12:00");
  const isoDay = x => { const y = new Date(x); return `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, "0")}-${String(y.getDate()).padStart(2, "0")}`; };
  const addDays = (s, n) => { const x = D(s); x.setDate(x.getDate() + n); return isoDay(x); };
  const diff = (a, b) => Math.round((D(b) - D(a)) / DAY);
  const day = s => String(s || "").slice(0, 10);
  const sd = s => D(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

  const DEFAULTS = { requestsDayMax: 20, requests7dMax: 100, messagesDayMax: 15, networkPerDay: 5,
                     followupDays: 10, keepWarmDays: 56, withdrawDays: 21, perFirm: 2 };

  /* Firm names written in different ways must match ("ODDO BHF AM" / "ODDO BHF Asset Management") */
  const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)/g, " ").replace(/&/g, " and ")
    .replace(/\b(sa|sas|sarl|ag|ltd|llp|plc|inc|gmbh|group|groupe|the|and co|co)\b\.?/g, " ")
    .replace(/\b(asset management|investment managers?|investment management|gestion)\b/g, " am ")
    .replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  const GENERIC = /\b(paris|geneve|geneva|luxembourg|lux|france|europe|suisse|switzerland|schweiz|belgique|belgium|bruxelles|brussels|london|londres|uk|international|s a|sa)\b/g;
  const _fk = new Map();
  const firmKey = s => { const k = String(s || ""); let v = _fk.get(k); if (v === undefined) { v = norm(k).replace(GENERIC, " ").replace(/\s+/g, " ").trim(); if (_fk.size > 20000) _fk.clear(); _fk.set(k, v); } return v; };
  const firmMatch = (a, b) => { const x = firmKey(a), y = firmKey(b); return !!x && x === y; };
  const nameKey = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]+/g, " ").trim();


  /* A firm as a person would name it: brand · section · city ("Edmond de Rothschild · Asset Management · Luxembourg"),
     whatever the registered name ("…(FRANCE) S.A. SUCCURSALE DE LUXEMBOURG"). Registrations of the same brand, section and
     city are one firm in Today and Requests. */
  const CITY = [[/paris|puteaux|courbevoie|issy|neuilly|montrouge|nanterre|boulogne|suresnes|maisons-alfort|la d[ée]fense|levallois|charenton/i, "Paris"],
    [/gen[eè]v|geneva|carouge|lancy|ch[âa]telaine|bellevue|collonge|v[ée]senaz|cologny|plan-les-ouates|thônex|ch[êe]ne/i, "Geneva"],
    [/luxembourg|senningerberg|strassen|munsbach|bertrange|hesperange|leudelange|howald|windhof|contern|grevenmacher|wecker|wasserbillig|capellen|mamer/i, "Luxembourg"],
    [/lausanne|pully|prilly|lutry|renens/i, "Lausanne"], [/london|londres/i, "London"], [/bruxelles|brussels/i, "Brussels"], [/z[üu]rich/i, "Zurich"]];
  const cityOf = f => { const c = String(f.city || ""); for (const [rx, v] of CITY) if (rx.test(c)) return v;
    if (!c && f.market) { for (const [rx, v] of CITY) if (rx.test(f.market)) return v; }
    return c.replace(/\s*(cedex)?\s*\d+$/i, "").replace(/\s+GE$/, "").trim(); };
  const SECTION = { "Asset manager": "Asset Management", "Fund management company": "Asset Management", "Private markets": "Private Markets",
    "Independent wealth manager": "Wealth Management", "Private bank": "Private Banking", "Securities firm / broker": "Equity Research",
    "Broker / sell-side": "Equity Research", "Investment research": "Equity Research", "Independent research": "Equity Research", "M&A boutique": "M&A",
    "Investment bank": "Investment Banking", "Big 4 – deals": "Transaction Services", "Rating agency": "Ratings", "Hedge fund": "Hedge Fund" };
  const SMALL = new Set(["de", "du", "des", "la", "le", "les", "et", "and", "of", "the", "co", "for", "en", "von", "van", "di", "da"]);
  const titleCase = s => s.split(/(\s+|-|')/).map(w => {
    if (!/[A-Za-zÀ-ÿ]/.test(w)) return w;
    if (w !== w.toUpperCase()) return w;                                   // already written by a person: keep it
    const l = w.toLowerCase();
    if (SMALL.has(l)) return l === "co" ? "Co" : l;
    if (w.replace(/[^A-Z&]/g, "").length <= 4 && !/[AEIOUY]{2}/.test(w) || /^(BNP|UBS|HSBC|AXA|DNCA|ING|UBP|CIC|BHF|ODDO|CPR|AXA|BPCE|LFDE|AM|CA|SG|JP)$/.test(w)) return w;
    return l[0].toUpperCase() + l.slice(1);
  }).join("").replace(/^./, c => c.toUpperCase());
  const LEGAL = /\b(s\.?\s?a\.?\s?s\.?|s\.?\s?[àa]\.?\s?r\.?\s?l\.?|s\.?\s?a\.?|sa|sas|sarl|sca|scs|se|ag|gmbh|ltd|limited|llp|plc|inc|llc|bv|nv|spa|sicav)\b\.?/gi;
  const BRAND = { "jpmorgan": "J.P. Morgan", "alliancebernstein": "AllianceBernstein", "blackrock": "BlackRock", "financiere de l'echiquier": "La Financière de l'Echiquier",
    "societe generale": "Société Générale", "lazard freres": "Lazard Frères", "credit mutuel": "Crédit Mutuel", "h2o am": "H2O", "fil": "Fidelity International" };
  function firmLabel(f) {
    let raw = String(f.firm || ""), section = SECTION[f.type] || "";
    const par = (raw.match(/\(([^)]*)\)/) || [])[1] || "";
    if (/equit|research/i.test(par)) section = "Equity Research";
    let b = raw.replace(/\(.*?\)/g, " ").split(/\s[–—]\s|\s-\s/)[0].replace(/,.*?\b(branch|zweigniederlassung|succursale|limited|ltd|st-h|saint-h|en abr|inc)\b.*$/i, " ").replace(/-\s*(luxembourg|lux|france|europe|suisse)\b/gi, " ")
      .replace(/\b(succursale|zweigniederlassung|branch|filiale)\b.*$/i, " ")
      .replace(LEGAL, " ")
      .replace(/\b(luxembourg|lux|france|europe|suisse|switzerland|schweiz|international|paris|gen[eè]ve|geneva|london)\b/gi, " ")
      .replace(/\b(funds? management( company)?|investment funds|fund solutions|funds)\b/gi, " ")
      .replace(/\s+/g, " ").trim();
    if (section === "Asset Management") b = b.replace(/(?<!\bde)\s+(global asset management|asset management|investment managers?|investment management|global investors|investment solutions|gestion)$/i, "").trim();
    if (section === "Equity Research") b = b.replace(/\s+(equities|research|securities)$/i, "").trim();
    b = b.replace(/[\s,.&-]+$/, "").replace(/^[\s,.-]+/, "");
    let brand = titleCase(b || raw).replace(/\bL'(?=[A-Z])/g, "l'");
    brand = BRAND[brand.toLowerCase()] || brand;
    const city = cityOf(f);
    return { brand, section, city, key: norm(brand) + "|" + section + "|" + city, label: [brand, section, city].filter(Boolean).join(" · ") };
  }

  /* Rough role priority from a headline (same ladder as MyOffers: P1 best … P8 risk) */
  function levelOf(h) {
    h = String(h || "").toLowerCase();
    if (/\b(risk|risque|compliance|audit)\b/.test(h)) return 8;
    if (/(private bank|banque priv|wealth|gestion de fortune|gestion privée)/.test(h)) return 7;
    if (/(equity research|research analyst|buy[- ]side|portfolio manager|gérant|fund manager|equity analyst|analyste actions|stock picking|long[/ ]short)/.test(h)) return 1;
    if (/(asset management|investment analyst|gestion d'actifs|\bam\b|pm assistant|assistant pm)/.test(h)) return 2;
    if (/(private debt|direct lending|credit|crédit|fixed income|leveraged finance|\bdcm\b|debt)/.test(h)) return 3;
    if (/(m&a|investment banking|\bib\b|private equity|transaction services|\becm\b|venture|corporate finance)/.test(h)) return 5;
    return 6;
  }
  const PERSONAL = ["friend", "classmate", "family", "not relevant"];
  const isStudent = t => /\b(intern|stagiaire|stage|student|étudiant|etudiant|alternant|apprenti|trainee)\b/i.test(t || "");

  /* -------------------------------------------------------------- merge */
  /* Page text of a LinkedIn conversation → [{type, at, text}]. LinkedIn writes "X sent the following message(s) at 8:51 AM"
     before each block, and day headers (TODAY, YESTERDAY, THURSDAY, NOV 25, NOV 25, 2025) between days. */
  function parseThread(text, capturedAt, me = "Thomas Galoux") {
    const L = String(text || "").split(/\r?\n/), out = [];
    const cap = new Date(capturedAt || Date.now());
    const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    const WD = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    let dayD = null, cur = null;
    const dayOf = h => {
      const t = h.trim().toLowerCase(), d = new Date(cap);
      if (t === "today") return d;
      if (t === "yesterday") { d.setDate(d.getDate() - 1); return d; }
      if (WD.includes(t)) { const k = (d.getDay() - WD.indexOf(t) + 7) % 7 || 7; d.setDate(d.getDate() - k); return d; }
      const m = t.match(/^([a-z]{3})[a-z]* (\d{1,2})(?:, (\d{4}))?$/); if (!m || !(m[1] in MON)) return null;
      const y = m[3] ? +m[3] : (MON[m[1]] > cap.getMonth() ? cap.getFullYear() - 1 : cap.getFullYear());
      return new Date(y, MON[m[1]], +m[2], 12);
    };
    const flush = () => { if (cur) { const t = cur.lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(); if (t) out.push({ type: cur.type, at: cur.at, text: t }); } cur = null; };
    const STOP = /^(React with|Reply to conversation with|Click or press enter|Maximize compose field|Attach an? |Open GIF|Open Emoji|Send$|Open send options|Seen by|View .+ profile|Status is|Mobile$|•$|\d+[mhd] ago$)/;
    for (const raw of L) {
      const l = raw.replace(/\u00a0/g, " ").trim();
      const dh = /^[A-Za-z]+( \d{1,2}(, \d{4})?)?$/.test(l) && l.length < 20 ? dayOf(l) : null;
      if (dh) { flush(); dayD = dh; continue; }
      const m = l.match(/^(.+?) sent the following messages? at (\d{1,2}):(\d{2}) ?([AP]M)?$/i);
      if (m && dayD) {
        flush();
        let h = +m[2] % 12; if ((m[4] || "").toUpperCase() === "PM") h += 12; if (!m[4]) h = +m[2];
        const d = new Date(dayD); d.setHours(h, +m[3], 0, 0);
        cur = { type: nameKey(m[1]) === nameKey(me) ? "message_sent" : "message_received", at: d.toISOString(), lines: [], skipHead: true };
        continue;
      }
      // a message with no "X sent the following message" line above it (LinkedIn groups some): "Name   (He/Him)  10:10 PM"
      const h2 = dayD && !(cur && cur.skipHead) && l.match(/^(.+?)\s{2,}(?:\([^)]*\)\s+)?(\d{1,2}):(\d{2})\s?([AP]M)?$/i);
      if (h2 && h2[1].length < 60) {
        flush();
        let h = +h2[2] % 12; if ((h2[4] || "").toUpperCase() === "PM") h += 12; if (!h2[4]) h = +h2[2];
        const d = new Date(dayD); d.setHours(h, +h2[3], 0, 0);
        cur = { type: nameKey(h2[1]) === nameKey(me) ? "message_sent" : "message_received", at: d.toISOString(), lines: [] };
        continue;
      }
      if (!cur) continue;
      if (STOP.test(l) || /^[\p{Emoji}\d\s]{1,4}$/u.test(l) && l) { if (/^(React with|Maximize compose|Reply to conversation with)/.test(l)) flush(); continue; }
      if (cur.skipHead && /\d{1,2}:\d{2}\s*([AP]M)?$/i.test(l)) { cur.skipHead = false; continue; }   // "Name     8:51 AM"
      cur.lines.push(raw.replace(/\s+$/, ""));
    }
    flush();
    // The stored text can hold several captures glued together; "TODAY" / "TUESDAY" in an older one are read against the
    // latest capture time and land on the wrong day. A message can't be later than the capture: drop those, then keep
    // one copy of each message (the latest valid time).
    const limit = cap.getTime() + 5 * 6e4, best = new Map(), key = m => m.type + "|" + m.text.toLowerCase().replace(/\s+/g, " ").slice(0, 120);
    out.filter(m => new Date(m.at).getTime() <= limit).forEach(m => { const k = key(m), b = best.get(k); if (!b || m.at > b.at) best.set(k, m); });
    return [...best.values()].sort((a, b) => a.at.localeCompare(b.at));
  }
  const pkey = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\(.*?\)|,\s*(cfa|caia|frm|phd|msc).*$/g, " ").replace(/[^a-z]+/g, " ").trim();
  const slugOf = u => ((String(u || "").match(/\/in\/([^/?#]+)/) || [])[1] || "").toLowerCase();
  function merge(base, ov, inbox, threads, others) {
    const people = new Map();
    (base.people || []).forEach(p => people.set(p.id, { ...p, origin: p.origin || "excel" }));
    Object.entries(ov.people_new || {}).forEach(([id, p]) => people.set(id, { ...p, id }));
    // Every other LinkedIn connection (and anyone who wrote to you on LinkedIn): a contact you can read, not a target.
    // Only their LinkedIn conversation is kept. "Track" turns them into a normal contact.
    const tk = new Set([...people.values()].map(p => pkey(p.name))), ts = new Set([...people.values()].map(p => slugOf(p.linkedin)).filter(Boolean));
    // ids "net-<name>" are built like the Mac and the archive import do (same key), so all three land on the same contact
    const netId = n => "net-" + String(n || "").split(/\s[–—-]\s|,/)[0].normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").trim().replace(/ /g, "-");
    const addPassive = (id, name, url, headline) => {
      if (people.has(id)) { const q = people.get(id); if (q.passive && headline && !q.title) q.title = headline; if (q.passive && url && !q.linkedin) q.linkedin = url; return; }
      const k = pkey(name); if (!k || k === "linkedin member" || tk.has(k) || (url && ts.has(slugOf(url)))) return;
      tk.add(k); people.set(id, { id, name, title: headline || "", firm: "", linkedin: url || "", lang: "FR", seniority: "", origin: "connection", passive: true, notes: [] });
    };
    Object.entries(others || {}).forEach(([id, o]) => addPassive(id, o.name, o.url, ""));
    (base.network || []).forEach(n => { const id = netId(n.name); addPassive(id, n.name, n.url, n.headline); });
    Object.entries(ov.people || {}).forEach(([id, patch]) => { if (people.has(id)) people.set(id, { ...people.get(id), ...patch }); });
    const hidden = new Set(ov.deleted_events || []);
    const seen = new Set(), events = [];
    // Mac sync events: LinkedIn e-mail notices older than the last archive import are already covered by the archive
    const archUntil = (base.linkedin_import || {}).messages_until || "";
    const mac = ((inbox || {}).events || []).filter(e => !(e.digest && archUntil && e.at <= archUntil)).map(e => ({ ...e, source: e.source || "mac" }));
    const arch = Object.entries(others || {}).flatMap(([pid, o]) => people.has(pid) ? (o.msgs || []).map(m => ({ id: m.id, person: pid, type: m.type, at: m.at, channel: "linkedin", text: m.text, source: "linkedin" })) : []);
    [...(base.events || []), ...arch, ...mac, ...(ov.events || [])].forEach(e => { if (!seen.has(e.id) && !hidden.has(e.id)) { seen.add(e.id); events.push(e); } });
    // A message the old Excel says was sent (no text), in a period the LinkedIn archive covers, with no real message
    // within 3 days: it was never sent (the archive has every message). Without this, MyApp prepares a follow-up to
    // someone who never got a first message.
    if (archUntil) {
      const real = events.filter(e => e.type === "message_sent" && e.text && e.source !== "excel");
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i];
        if (e.type !== "message_sent" || e.source !== "excel" || e.text || day(e.at) > day(archUntil)) continue;
        if (e.channel && e.channel !== "linkedin") continue;          // an e-mail / WhatsApp is not in the LinkedIn archive: keep it
        if (!real.some(r => r.person === e.person && Math.abs(diff(day(r.at), day(e.at))) <= 3)) events.splice(i, 1);
      }
    }
    // "X accepted your invitation" e-mails that the Mac could not match (first name only): match them to the one
    // person with that first name whose request was pending at that time. Ambiguous names stay unmatched.
    ((inbox || {}).unmatched || []).filter(u => u.channel === "linkedin-accept" && u.who).forEach(u => {
      const first = nameKey(String(u.who).split(/\s+/)[0]), full = nameKey(u.who);
      const cands = [...people.values()].filter(p => {
        const k = nameKey(p.name || ""); if (!(k === full || k.split(" ")[0] === first)) return false;
        const mine = events.filter(e => e.person === p.id && e.at <= u.at);
        const req = mine.filter(e => e.type === "request_sent").pop();
        return req && !events.some(e => e.person === p.id && e.type === "accepted") && !mine.some(e => e.type === "withdrawn" && e.at > req.at);
      });
      const id = "acc-u-" + full.replace(/\s+/g, "-") + "-" + String(u.at).slice(0, 16);
      if (cands.length === 1 && !seen.has(id) && !hidden.has(id)) { seen.add(id); events.push({ id, person: cands[0].id, type: "accepted", at: u.at, channel: "linkedin", source: "mac" }); }
    });
    // LinkedIn conversations captured in Safari: every message with its real text
    const norm = t => String(t || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60);
    Object.entries(threads || {}).forEach(([pid, th]) => {
      if (!people.has(pid)) return;
      const mine = events.filter(e => e.person === pid && ["message_sent", "message_received"].includes(e.type));
      const known = new Set(mine.filter(e => !e.partial).map(e => norm(e.text)).filter(Boolean));   // a first-line preview never hides the full message
      parseThread(th.text, th.at).forEach(m => {
        if (known.has(norm(m.text))) return;
        const id = "th-" + pid + "-" + m.at.slice(0, 16) + "-" + norm(m.text).replace(/[^a-z0-9]/g, "").slice(0, 12);
        if (seen.has(id) || hidden.has(id)) return; seen.add(id);
        // a LinkedIn e-mail notice of that same message (no text) is now redundant
        if (m.type === "message_received") mine.filter(e => e.digest && !e.text && day(e.at) === day(m.at)).forEach(e => hidden.add(e.id));
        events.push({ id, person: pid, type: m.type, at: m.at, channel: "linkedin", text: m.text, source: "thread" });
      });
    });
    // Live copies from the LinkedIn tab: drop a copy when the same message is already known, drop a first-line preview
    // once the full text is in, and drop the e-mail notice (no text) of that message
    const msgs = events.filter(e => ["message_sent", "message_received"].includes(e.type) && !hidden.has(e.id));
    const texts = new Map(), add = (k, t) => { if (!texts.has(k)) texts.set(k, []); texts.get(k).push(t); };
    msgs.filter(e => e.text && !e.partial).forEach(e => add(e.person + "|" + e.type + (e.live ? "|live" : ""), norm(e.text)));
    msgs.filter(e => e.live && e.partial).forEach(e => { e.text = String(e.text || "").replace(/\s*\.?\s*(Active conversation|Press return to go to conversation details|Conversation active)\.?/gi, "").trim(); });
    msgs.filter(e => e.live).forEach(e => {
      const k = e.person + "|" + e.type, t = norm(String(e.text).replace(/…$/, ""));
      if (!e.partial && (texts.get(k) || []).includes(t)) hidden.add(e.id);
      const p25 = t.slice(0, 25);
      if (e.partial && [...(texts.get(k) || []), ...(texts.get(k + "|live") || [])].some(x => x.startsWith(p25) || (x.length >= 4 && p25.startsWith(x.slice(0, 25))))) hidden.add(e.id);
      if (e.type === "message_received") msgs.filter(d => d.person === e.person && d.digest && !d.text && day(d.at) === day(e.at)).forEach(d => hidden.add(d.id));
    });
    for (let i = events.length - 1; i >= 0; i--) if (hidden.has(events[i].id)) events.splice(i, 1);
    events.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
    const byPerson = new Map();
    events.forEach(e => { if (!byPerson.has(e.person)) byPerson.set(e.person, []); byPerson.get(e.person).push(e); });
    return { people, events, byPerson };
  }

  /* -------------------------------------------------------------- one person */
  function derive(p, evs, today, S) {
    const s = { req: null, acc: null, withdrawn: null, out: [], lastSent: null, lastRecv: null, lastContact: null,
                callBooked: null, callDone: null, thanked: null, keepWarm: null, closed: null, copied: null, channels: {} };
    for (const e of evs) {
      switch (e.type) {
        case "request_sent": s.req = e; s.withdrawn = null; break;
        case "withdrawn": s.withdrawn = e; break;
        case "accepted": s.acc = e; break;
        case "message_sent":
          s.lastSent = e; s.lastContact = e; s.copied = null;
          if (e.kind === "first" || e.kind === "followup") s.out.push(e);
          if (e.kind === "thanks") s.thanked = e;
          // the first message sent 1 to 14 days after the call is the thank-you (the LinkedIn archive doesn't say "thanks")
          else if (e.kind !== "first" && e.kind !== "keep_warm" && s.callDone && !s.thanked && day(e.at) > day(s.callDone.at) && diff(day(s.callDone.at), day(e.at)) <= 14) s.thanked = e;
          if (e.kind === "keep_warm") s.keepWarm = e;
          break;
        case "message_received":
          s.lastRecv = e; s.lastContact = e; s.closed = null;
          s.channels[e.channel || "linkedin"] = (s.channels[e.channel || "linkedin"] || 0) + 1; break;
        case "contact_logged":
          s.lastContact = e;
          // a real phone call (3+ min) on the day of a booked call = the call happened
          if (e.channel === "phone" && (e.duration || 0) >= 180 && s.callBooked && day(s.callBooked.call_at || s.callBooked.at) === day(e.at)) {
            s.callDone = { ...e, type: "call_done", auto: true }; s.callBooked = null; s.thanked = null;
          }
          break;
        case "call_booked": s.callBooked = e; break;
        case "call_done": s.callDone = e; s.lastContact = e; s.callBooked = null; s.thanked = null; s.missed = null; break;
        case "call_missed": s.missed = e; s.callBooked = null; break;     // "It didn't happen": reschedule after resched_days
        case "note": if (e.kind === "recap") s.recap = e; break;
        case "closed": s.closed = e; break;
        case "reopened": s.closed = null; break;
        case "copied": s.copied = e; break;
        case "handled": s.handled = e; break;
        case "skipped":   // "No need" on a task: resolves that task, with a reason
          if (["reply", "talking"].includes(e.task)) s.handled = e;
          else if (e.task === "thanks") s.thanked = e;
          else if (e.task === "keep_warm") s.lastContact = e;
          else if (e.task === "withdraw") s.withdrawn = e;
          else s.closed = { ...e, reason: e.reason || "no need" };
          break;
        case "not_sent": s.copied = null; break;
      }
    }
    const best = Object.entries(s.channels).sort((a, b) => b[1] - a[1])[0];
    const r = { stage: "to_contact", label: "To contact", due: null, prio: 9, info: "", s,
                bestChannel: best ? best[0] : (p.channel || "linkedin").toLowerCase(),
                lastContactAt: s.lastContact ? day(s.lastContact.at) : null };
    let set = (stage, label, due, prio, info = "") => Object.assign(r, { stage, label, due, prio, info });

    // someone you don't target (connection, friend, family) wrote on LinkedIn in the last 14 days and you haven't answered
    const liOpen = s.lastRecv && s.lastRecv.channel === "linkedin" && !(s.lastSent && s.lastSent.at > s.lastRecv.at) && !(s.handled && s.handled.at >= s.lastRecv.at) && diff(s.lastRecv.at, today) <= 14;
    if (p.passive) return liOpen ? set("other_msg", "Wrote to you on LinkedIn", day(s.lastRecv.at), 90, `They wrote ${sd(s.lastRecv.at)}`) : set("connection", "LinkedIn connection", null, 97);
    if (PERSONAL.includes(p.relationship) && liOpen) return set("other_msg", "Wrote to you on LinkedIn", day(s.lastRecv.at), 90, `They wrote ${sd(s.lastRecv.at)}`);
    if (PERSONAL.includes(p.relationship)) return set("personal", `${p.relationship[0].toUpperCase() + p.relationship.slice(1)}: not tracked`, null, 98, p.relationship_note || "");
    if (s.closed) return set("closed", "Closed", null, 99, s.closed.reason || "");
    // basis = the event a draft answers to: a new reply / acceptance / call gives a new draft
    const B = { reply: () => s.lastRecv && s.lastRecv.id, talking: () => s.lastSent && s.lastSent.id, first: () => (s.acc && s.acc.id) || "conn",
                dormant: () => "dormant", followup: () => s.out[0] && s.out[0].id, thanks: () => s.callDone && s.recap && s.recap.at >= s.callDone.at.slice(0, 10) ? s.recap.id : null,  // no recap, no thank-you draft
                keep_warm: () => s.lastContact && s.lastContact.id, reschedule: () => s.missed && s.missed.id };
    const set0 = set;
    set = (stage, ...rest) => { set0(stage, ...rest); r.basis = B[stage] ? B[stage]() : null; return r; };
    // LinkedIn e-mail notices arrive ~15 min after the message: a reply sent just before the e-mail still counts
    const sentAfter = s.lastSent && (s.lastSent.at > s.lastRecv?.at || (s.lastRecv?.digest && new Date(s.lastSent.at) >= new Date(s.lastRecv.at) - 90 * 6e4));
    const recvOpen = s.lastRecv && !sentAfter && !(s.handled && s.handled.at >= s.lastRecv.at)
      && !(s.callDone && day(s.callDone.at) >= day(s.lastRecv.at)) && !(s.callBooked && day(s.callBooked.at) >= day(s.lastRecv.at))
      && diff(s.lastRecv.at, today) <= 30;
    if (recvOpen) return set("reply", "Reply to send", day(s.lastRecv.at), 1, `They wrote ${sd(s.lastRecv.at)}`);
    // a call that didn't happen: write to them again (default the next day) to find another moment
    if (s.missed && !(s.lastSent && s.lastSent.at > s.missed.at)) {
      const again = addDays(day(s.missed.at), +s.missed.resched_days || 1);
      return set("reschedule", "Call didn't happen: reschedule", again, 2, `Call of ${sd(s.missed.call_at || s.missed.at)} didn't happen`);
    }
    if (s.callBooked) {
      const at = s.callBooked.call_at || "";
      if (at && day(at) < today) return set("call_log", "Did the call happen?", day(at), 1);
      return set("call", at ? "Call booked" : "Call: date to set", at ? day(at) : null, 2);
    }
    if (s.callDone && !s.thanked) return set("thanks", "Thank-you to send", addDays(s.callDone.at, 1), 2, `Call ${sd(s.callDone.at)}`);
    if (s.callDone) return set("keep_warm", "Keep warm", addDays(r.lastContactAt, S.keepWarmDays), 5, `Last contact ${sd(r.lastContactAt)}`);
    if (s.lastRecv) {
      const since = s.lastSent && s.lastSent.at > s.lastRecv.at ? s.lastSent.at : s.lastRecv.at;
      return set("talking", "In conversation", diff(since, today) > 40 ? null : addDays(since, S.followupDays), 6, s.lastSent && s.lastSent.at > s.lastRecv.at ? `You wrote last · ${sd(s.lastSent.at)}` : `Done for now · ${sd(since)}`);
    }
    const li = s.out.filter(e => (e.channel || "linkedin") === "linkedin").length, mail = s.out.length - li;
    if (li >= 2 || mail > 0) return set("third", "3rd outreach (e-mail, on hold)", null, 50, mail ? "E-mail already sent" : "No reply after the follow-up");
    if (li === 1 && diff(s.out[0].at, today) > S.followupDays + 21) return set("third", "3rd outreach (e-mail, on hold)", null, 50, `No reply since ${sd(s.out[0].at)}`);
    if (li === 1) return set("followup", "Follow-up", addDays(s.out[0].at, S.followupDays), 4, `First message ${sd(s.out[0].at)}`);
    if (s.acc && diff(s.acc.at, today) > 30) return set("dormant", "Connected, never messaged", null, 45, `Connected ${sd(s.acc.at)}`);
    if (s.acc || (!s.req && p.origin !== "excel" && !p.introduced_by) || (!s.req && s.lastContact))
      return set("first", "First message", s.acc ? addDays(s.acc.at, 1) : today, 3, s.acc ? `Accepted ${sd(s.acc.at)}` : "Already connected");
    if (s.req && !s.withdrawn) {
      const age = diff(s.req.at, today);
      if (age >= S.withdrawDays) return set("withdraw", "Not accepted: withdraw?", today, 20, `Sent ${sd(s.req.at)} · ${age} days`);
      return set("pending", "Waiting for acceptance", null, 30, `Sent ${sd(s.req.at)} · day ${age}`);
    }
    // invite again 6 months after a withdrawn request: time to grow your network first (LinkedIn itself blocks 3 weeks)
    if (s.withdrawn) {
      const again = addDays(day(s.withdrawn.at), 182);
      if (today < again) return set("withdrawn", "Withdrawn · invite again " + sd(again), again, 60, `LinkedIn lets you invite again from ${sd(again)}`);
      if (p.introduced_by) return set("to_contact", "Referred: send a new request", null, 3, "Your earlier request was withdrawn; you can invite again");
      return set("withdrawn", "Withdrawn", again, 60, "Can be invited again");
    }
    return set("to_contact", p.introduced_by ? "Referred: send a request" : "To contact", null, p.introduced_by ? 3 : 40);
  }

  /* -------------------------------------------------------------- everything */
  /* Build, then apply on their own what the messages say (phone, e-mail, call time, people suggested): computed again on every
     build, never stored. Thomas undoes one with "Undo", which puts its id in ov.sugg_done. */
  /* Who referred whom: the people named in your call recaps (advice.referrals, written by the scheduled run) and your own
     messages ("Mathis Le Piver m'a conseillé de te contacter"). Never stored: computed on every build. */
  function referrals(m1, advice) {
    const out = [], byName = new Map(m1.P.filter(p => !p.passive).map(p => [nameKey(p.name), p]));
    ((advice || {}).referrals || []).forEach(r => {
      const ref = m1.P.find(p => p.id === r.referrer);
      if (!r.name || !ref) return;
      out.push({ name: r.name, firm: r.firm || "", title: r.title || "", by: ref, at: r.at || "", why: r.why || "", recap: r.recap_id || "", known: byName.get(nameKey(r.name)) });
    });
    const RX = /([A-ZÀ-Ý][\p{L}'’-]+(?:\s+(?:de |du |le |la )?[A-ZÀ-Ý][\p{L}'’-]+){1,3})\s+(?:m'a|m’a|m'avait|m’avait)\s+(?:conseillé|recommandé|suggéré|parlé)|(?:de la part de|sur les conseils de|sur le conseil de|recommandé par)\s+([A-ZÀ-Ý][\p{L}'’-]+(?:\s+(?:de |du |le |la )?[A-ZÀ-Ý][\p{L}'’-]+){1,3})|([A-Z][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+){1,3})\s+(?:suggested|recommended|advised)/u;
    m1.P.forEach(p => p.evs.filter(e => e.type === "message_sent" && e.text).forEach(e => {
      const m = String(e.text).match(RX); if (!m) return;
      const who = byName.get(nameKey(m[1] || m[2] || m[3]));
      if (who && who.id !== p.id && !out.some(x => x.known && x.known.id === p.id)) out.push({ name: p.name, firm: p.firm, by: who, at: e.at, why: "You cited them in your message", known: p });
    }));
    return out;
  }
  function build(base, ov, offersExp, today, inbox, threads, others, advice) {
    const m1 = buildOnce(base, ov, offersExp, today, inbox, threads, others, advice);
    const auto = suggestions(m1, today, ov.sugg_done || {});
    const refs = referrals(m1, advice);
    if (!auto.length && !refs.length) { m1.auto = []; return m1; }
    const people = { ...(ov.people || {}) }, added = { ...(ov.people_new || {}) }, evs = [...(ov.events || [])];
    const patch = (id, f) => { if (added[id]) added[id] = { ...added[id], ...f(added[id]) }; else { const cur = m1.P.find(p => p.id === id) || {}; people[id] = { ...(people[id] || {}), ...f({ ...cur, ...(people[id] || {}) }) }; } };
    auto.forEach(x => {
      const src = m1.P.find(p => p.id === x.pid) || {}, eid = "auto-" + x.id;
      if (x.kind === "phone") patch(x.pid, () => ({ phone: x.value }));
      else if (x.kind === "email") patch(x.pid, () => ({ email: x.value }));
      else if (x.kind === "note") evs.push({ id: eid, person: x.pid, type: "note", at: x.at, source: "message", text: `E-mail shared in their message: ${x.value}` });
      else if (x.kind === "call") evs.push({ id: eid, person: x.pid, type: "call_booked", at: x.at, call_at: x.value, source: "message" });
      else if (x.kind === "referral") {
        const note = `${String(x.at).slice(0, 10)} : recommandé par ${x.name}${src.firm ? ` (${src.firm})` : ""}. « ${x.quote.replace(/\s+/g, " ").slice(0, 160)} »`;
        if (x.known) patch(x.known, c => ({ introduced_by: x.name, introduced_at: x.at, notes: [...(c.notes || []), note] }));
        else { const id = "p-" + nameKey(x.value).replace(/\s+/g, "-"); x.newId = id;
          added[id] = { id, name: x.value, title: "", firm: src.firm || "", lang: src.lang || "FR", seniority: "", origin: "app", introduced_by: x.name, introduced_at: x.at, linkedin: "", notes: [note + " Firme à confirmer."], auto: true }; }
      }
    });
    refs.forEach(r => {
      const call = r.by.evs.filter(e => e.type === "call_done" || e.kind === "recap").map(e => day(e.at)).sort().pop();
      const info = { introduced_by: r.by.name, introduced_by_id: r.by.id, introduced_firm: r.by.firm || "", introduced_at: r.at || call || "", introduced_why: r.why || "", introduced_call: call || "" };
      if (r.known) { if (!r.known.introduced_by || r.known.introduced_by === r.by.name) patch(r.known.id, () => info); return; }
      const id = "p-" + nameKey(r.name).replace(/\s+/g, "-");
      if (!added[id] && !m1.P.some(p => p.id === id)) added[id] = { id, name: r.name, title: r.title, firm: r.firm || r.by.firm || "", lang: r.by.lang || "FR", seniority: "", origin: "app", linkedin: "", notes: [], auto: true, ...info };
      else patch(id, c => c.introduced_by ? {} : info);
    });
    const m2 = buildOnce(base, { ...ov, people, people_new: added, events: evs }, offersExp, today, inbox, threads, others, advice);
    m2.auto = auto;
    return m2;
  }
  function buildOnce(base, ov, offersExp, today, inbox, threads, others, advice) {
    const S = { ...DEFAULTS, ...(ov.settings || {}) };
    const { people, events, byPerson } = merge(base, ov, inbox, threads, others);
    const P = [];
    people.forEach(p => { const st = derive(p, byPerson.get(p.id) || [], today, S); P.push({ ...p, st, evs: byPerson.get(p.id) || [] }); });

    // One active conversation per firm: once someone answered, cold messages to colleagues wait
    const engaged = new Map();
    P.forEach(p => { if (["reply", "call", "call_log", "thanks"].includes(p.st.stage) && p.firm) engaged.set(firmKey(p.firm), p); });
    P.forEach(p => {
      if (!["first", "followup"].includes(p.st.stage) || !p.firm) return;
      const o = engaged.get(firmKey(p.firm));
      if (o && o.id !== p.id) p.st.paused = `${o.name} at ${p.firm} already answered`;
    });

    // "Wait until" from your notes: nothing to do for that person before the date (their replies still show)
    P.forEach(p => { if (p.wait_until && p.wait_until > today) p.st.paused = `Wait until ${p.wait_until.slice(8, 10)}/${p.wait_until.slice(5, 7)}`; });

    // Counters
    // only cold approaches count against the daily limit (1st message, follow-up, 3rd outreach); replies and thank-yous don't
    const sentToday = events.filter(e => e.type === "message_sent" && !e.approx && day(e.at) === today && (e.channel || "linkedin") === "linkedin" && ["first", "followup", "third"].includes(e.kind)).length;
    const reqToday = events.filter(e => e.type === "request_sent" && day(e.at) === today).length;
    const req7d = events.filter(e => e.type === "request_sent" && diff(e.at, today) < 7 && diff(e.at, today) >= 0).length;
    const reqLeft = Math.max(0, Math.min(S.requestsDayMax - reqToday, S.requests7dMax - req7d));
    const msgLeft = Math.max(0, S.messagesDayMax - sentToday);

    // MyOffers links: firms with an open offer to apply to, or a recent application
    const offers = (offersExp && offersExp.offers) || [];
    const offerFor = firm => offers.filter(o => o.active !== false && firmMatch(o.company, firm));

    // Firms to contact today
    const tracked = P.filter(p => !p.passive);
    const peopleAt = firm => tracked.filter(p => p.firm && firmMatch(p.firm, firm));
    // one firm per brand · section · city (registrations of the same firm are merged; the best-ranked one leads)
    const groups = new Map();
    (base.firms || []).filter(f => f.status !== "Skipped").forEach(f => {
      const L = firmLabel(f), g = groups.get(L.key);
      if (!g) groups.set(L.key, { ...f, ...L, ids: [f.firm_id || f.firm], aliases: [f.firm] });
      else { g.ids.push(f.firm_id || f.firm); g.aliases.push(f.firm); if ((f.rank || 9999) < (g.rank || 9999)) Object.assign(g, { rank: f.rank, firm_id: f.firm_id, tier: f.tier }); if (f.notes) g.notes = [g.notes, f.notes].filter(Boolean).join(" | "); if (f.status !== "To research") g.status = f.status; }
    });
    const leads = ((advice || {}).firm_leads || []);
    const firms = [...groups.values()].map(f => {
      const match = x => f.aliases.some(a => firmMatch(x, a)) || norm(x) === norm(f.brand);
      const at = tracked.filter(p => p.firm && match(p.firm)).filter(p => p.st.stage !== "closed");
      const active = at.filter(p => !["withdraw", "withdrawn", "third"].includes(p.st.stage));
      const KNOWN = ["Paris", "Geneva", "Luxembourg", "Lausanne", "London", "Brussels", "Zurich"], oc = o => cityOf({ city: o.location || "" });
      const of = offers.filter(o => o.active !== false && match(o.company) && !(KNOWN.includes(oc(o)) && KNOWN.includes(f.city) && oc(o) !== f.city));
      const toApply = of.filter(o => o.status === "apply" && (o.level || 6) <= 4);
      const applied = of.filter(o => o.status === "applied" && o.status_at && diff(o.status_at, today) <= 14);
      const lead = leads.find(l => match(l.firm) || norm(l.firm) === norm(f.brand));
      let boost = 0, why = "";
      if (lead) { boost = 3; const by = P.find(p => p.id === lead.referrer); why = `Recommended by ${by ? by.name : "a contact"}${lead.why ? ": " + lead.why.replace(/^[^:]*:\s*/, "") : ""}`; }
      else if (/recommand|recommended|referr/i.test(f.notes || "")) { boost = 3; why = (f.notes.match(/Recommand[ée]+ par [^|(]+/i) || ["Recommended in a call"])[0].trim(); }
      else if (toApply.length) { boost = 2; why = `Open offer: ${toApply[0].title.split(/ (?:Kepler|·)/)[0].slice(0, 60)} (network before applying)`; }
      else if (applied.length) { boost = 1; why = `Applied ${applied[0].status_at}`; }
      return { ...f, firm: f.label, at, active, boost, why, covered: active.length >= S.perFirm, newWave: at.length > 0 && active.length === 0 };
    });
    // "Request sent ✓" (stored on any registration id): the firm waits 14 days for acceptances, then comes back as a new wave
    const fdone = ov.firm_done || {}, sentOn = f => f.ids.map(id => fdone[id]).filter(Boolean).sort().pop(), waitingFirm = f => { const d0 = sentOn(f); return d0 && diff(d0, today) < 14; };
    const firmsToday = firms.filter(f => !f.covered && !waitingFirm(f) && (f.status === "To research" || f.newWave || f.boost))
      .sort((a, b) => b.boost - a.boost || (a.newWave - b.newWave) || (a.rank || 9999) - (b.rank || 9999));
    // A fixed list per day: as many firms as your daily requests allow (2 people per firm). A firm you mark "Request sent ✓"
    // uses a slot; no other firm takes its place. Quota reached = empty list until tomorrow.
    const firmsPerDay = Math.ceil(S.requestsDayMax / S.perFirm), doneToday = firms.filter(f => sentOn(f) === today).length;
    const firmSlots = Math.max(0, Math.min(firmsPerDay - doneToday, reqLeft > 0 ? firmsPerDay : 0));

    // Old connections to message today (by role priority)
    const known = new Set(P.filter(p => !p.passive).map(p => nameKey(p.name)));
    const catRank = c => /^A/.test(c) ? 0 : /^B/.test(c) ? 1 : /^C/.test(c) ? 2 : 9;
    const network = (base.network || []).map(n => ({ ...n, key: nameKey(n.name), lvl: levelOf(n.headline), cr: catRank(n.category) }));
    const netCandidates = network.filter(n => n.status === "To message" && n.messaged !== "Yes" && !known.has(n.key) && n.cr < 9)
      .sort((a, b) => a.cr - b.cr || a.lvl - b.lvl);
    const netDoneToday = P.filter(p => p.evs.some(e => e.type === "message_sent" && e.kind === "first" && day(e.at) === today)
      && (p.origin === "network" || (p.st.s.acc && diff(p.st.s.acc.at, today) > 30))).length;

    // Interviews that need a date
    const ivDone = ov.interviews || {};
    const interviews = [];
    offers.forEach(o => { if (o.status === "interview") interviews.push({ offer: o, type: "Interview" }); });
    ((offersExp && offersExp.actions) || []).forEach(a => {
      if (!a.done && /interview|assessment/i.test(a.type) && !interviews.some(x => x.offer.offer_id === a.offer_id))
        interviews.push({ offer: offers.find(o => o.offer_id === a.offer_id) || { offer_id: a.offer_id, company: a.company, title: a.title }, type: a.label || "Interview" });
    });
    interviews.forEach(x => { x.at = (ivDone[x.offer.offer_id] || {}).at || ""; x.contacts = peopleAt(x.offer.company).filter(p => p.st.stage !== "closed"); });

    const due = st => st.due && st.due <= today;
    const by = (f, sort = (a, b) => (a.st.due || "").localeCompare(b.st.due || "")) => P.filter(f).sort(sort);
    const today_ = {
      replies: by(p => p.st.stage === "reply" && !String(p.st.paused || "").startsWith("Wait until")),   // "recontact me the week of…" = pause
      callLog: by(p => p.st.stage === "call_log"),
      reschedule: by(p => p.st.stage === "reschedule" && due(p.st)),
      copies: by(p => p.st.s.copied),
      interviews: interviews.filter(x => (!x.at || day(x.at) >= today) && !(ov.iv_removed || {})[x.offer.offer_id]),
      calls: by(p => p.st.stage === "call" && p.st.due && diff(today, p.st.due) <= 1 && p.st.due >= today),
      thanks: by(p => p.st.stage === "thanks" && due(p.st) && !p.st.paused),
      first: by(p => p.st.stage === "first" && due(p.st) && !p.st.paused),
      followups: by(p => p.st.stage === "followup" && due(p.st) && !p.st.paused),
      keepWarm: by(p => p.st.stage === "keep_warm" && due(p.st) && !p.st.paused),
      dormant: by(p => p.st.stage === "dormant" && !p.st.paused, (a, b) => levelOf(a.title) - levelOf(b.title)).slice(0, Math.max(0, S.networkPerDay - netDoneToday)),
      network: [],
      referred: by(p => p.st.stage === "to_contact" && p.introduced_by && !p.st.paused),
      cooling: by(p => p.st.stage === "withdrawn" && p.introduced_by && p.st.due > today, (a, b) => a.st.due.localeCompare(b.st.due)),
      // referred, but LinkedIn didn't work (withdrawn, or not accepted after 3 weeks): ask the person who referred them for an introduction
      introAsk: by(p => p.introduced_by && !(ov.intro_asked || {})[p.id] && (["withdrawn", "withdraw"].includes(p.st.stage) || (p.st.stage === "pending" && p.st.s.req && diff(day(p.st.s.req.at), today) >= 21))),
      firms: firmsToday.slice(0, firmSlots), firmsPerDay, firmsDoneToday: doneToday,
      firmsWaiting: firms.filter(waitingFirm).map(f => ({ ...f, sentOn: sentOn(f) })),
      withdraw: by(p => p.st.stage === "withdraw").slice(0, 10),
      nudges: by(p => p.st.stage === "talking" && due(p.st) && !p.st.paused && p.st.info.startsWith("You wrote last")),
    };
    today_.network = netCandidates.slice(0, Math.max(0, S.networkPerDay - netDoneToday - today_.dormant.length));
    const tasks = (base.tasks || []).map(t => ({ ...t, status: (ov.tasks || {})[t.id]?.status || t.status }));
    today_.tasks = tasks.filter(t => t.status === "À faire" && t.due && t.due <= today);

    const device = inbox && inbox.device ? { ...inbox.device, unmatched: inbox.unmatched || [] } : null;
    return { S, P, events, people, firms, firmsToday, device, network, netCandidates, interviews, tasks, today: today_,
             counters: { sentToday, reqToday, req7d, reqLeft, msgLeft, netDoneToday } };
  }

  /* -------------------------------------------------------------- LinkedIn "Sent invitations" page, pasted
     The archive lists every request ever sent (withdrawn ones too), so the only truth for "still pending"
     is LinkedIn's My Network → Manage → Sent page. */
  const cleanName = n => String(n || "").replace(/\(.*?\)/g, " ").split(",")[0].trim();
  function parseSent(text) {
    const L = String(text || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean), out = [];
    L.forEach((l, i) => {
      const m = l.match(/^Sent (\d+|an?|one) (second|minute|hour|day|week|month)s? ago$/i) || (/^Sent (today|yesterday)$/i.test(l) ? [l, l.split(" ")[1], "day"] : null);
      if (!m || i < 2) return;
      const n = /^(an?|one|today)$/i.test(m[1]) ? (/today/i.test(m[1]) ? 0 : 1) : /yesterday/i.test(m[1]) ? 1 : +m[1];
      const days = { second: 0, minute: 0, hour: 0, day: 1, week: 7, month: 30 }[m[2].toLowerCase()] * n;
      const name = L[i - 2] === "Withdraw" ? L[i - 1] : L[i - 2], headline = L[i - 2] === "Withdraw" ? "" : L[i - 1];
      out.push({ name: cleanName(name), headline, days });
    });
    return out;
  }
  /* ------------------------------------------------------------ what a message tells us
     Reads every message of the last 3 weeks (LinkedIn conversations, SMS, WhatsApp, e-mail) and proposes the updates
     it implies: a phone number or e-mail to save, a call date/time to book, people they suggest you contact.
     Nothing is changed until Thomas clicks ✓. */
  const WD_FR = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"], WD_EN = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const MO = { janv: 0, jan: 0, janvier: 0, january: 0, fevr: 1, fev: 1, fevrier: 1, feb: 1, february: 1, mars: 2, mar: 2, march: 2, avr: 3, avril: 3, apr: 3, april: 3, mai: 4, may: 4, juin: 5, jun: 5, june: 5,
    juil: 6, juillet: 6, jul: 6, july: 6, aout: 7, aug: 7, august: 7, sept: 8, sep: 8, septembre: 8, september: 8, oct: 9, octobre: 9, october: 9, nov: 10, novembre: 10, november: 10, dec: 11, decembre: 11, december: 11 };
  const deacc = t => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  function findWhen(text, sentAt) {
    const base = new Date(sentAt), t = deacc(text), out = [];
    const time = "(?:a |at |vers |for |@ )?(\\d{1,2})(?:\\s?h\\s?(\\d{2})?|:(\\d{2})\\s?(am|pm)?|\\s?(am|pm))|(midi|noon)";
    const dayRe = "(aujourd'hui|aujourd’hui|today|apres-demain|demain|tomorrow|" + WD_FR.join("|") + "|" + WD_EN.join("|") + ")(?: (\\d{1,2})(?:er)?(?! ?h|\\d| ?:| ?am| ?pm)(?: [a-z]+)?)?|(?:le )?(\\d{1,2})(?:er)?[ /.](\\d{1,2}|[a-z]{3,9})\\.?";
    const re = new RegExp("(?:" + dayRe + ")[^.?!\\n]{0,25}?" + time, "g");
    let m;
    while ((m = re.exec(t))) {
      const d = new Date(base);
      if (d.getHours() < 5) d.setDate(d.getDate() - 1);   // written after midnight: "demain" still means the coming day
      d.setHours(12, 0, 0, 0);
      const w = m[1];
      if (w) {
        if (/demain|tomorrow/.test(w)) d.setDate(d.getDate() + (w.startsWith("apres") ? 2 : 1));
        else if (!/aujourd|today/.test(w)) { const k = Math.max(WD_FR.indexOf(w), WD_EN.indexOf(w)); let n = (k - d.getDay() + 7) % 7; if (n === 0) n = 7; d.setDate(d.getDate() + n); }
        if (m[2]) { const dd = +m[2]; while (d.getDate() !== dd && Math.abs(d - base) < 40 * 864e5) d.setDate(d.getDate() + 1); }
      } else {
        if (!m[3] || !m[4]) continue;
        const dd = +m[3], mm = /^\d+$/.test(m[4]) ? +m[4] - 1 : MO[m[4]] ?? MO[m[4].slice(0, 4)] ?? MO[m[4].slice(0, 3)];
        if (mm == null || dd < 1 || dd > 31) continue;
        d.setMonth(mm, dd); if (d < base - 864e5) d.setFullYear(d.getFullYear() + 1);
      }
      let h, mi = 0;
      if (m[10]) h = 12;
      else { h = +m[5]; mi = +(m[6] || m[7] || 0); const ap = m[8] || m[9]; if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0; }
      if (h > 23 || mi > 59 || (!m[6] && !m[7] && !m[8] && !m[9] && !m[10] && !/h/.test(m[0].slice(-4)))) continue;
      if (h < 7 || h > 21) continue;   // "à 2h" is a duration, "23:59" a deadline: not call times
      out.push(`${isoDay(d)}T${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`);
    }
    // A time apart from the day ("16h30 me convient", "vers 19h30 … mercredi ou jeudi soir ?") in a message about a call:
    // each weekday named gets that time; with no day named, that same day if still ahead. "Pris de 18h à 18h30" is not a call time.
    if (!out.length && CALLY.test(t)) {
      const bare = /(?:^|[^\d:])(\d{1,2})(?:\s?h\s?(\d{2})?(?![a-z])|:(\d{2}))/g, times = [];
      while ((m = bare.exec(t))) {
        const h = +m[1], mi = +(m[2] || m[3] || 0);
        if (h < 7 || h > 21 || mi > 59) continue;
        if (/(pris|occupe|busy|sauf|except|pas dispo|indispo|ai (?:un|une) (?:call|reunion|rdv|meeting|cours))[^.?!]{0,12}$/.test(t.slice(Math.max(0, m.index - 25), m.index + 1))) { bare.lastIndex += 8; continue; }
        times.push([h, mi]);
      }
      const named = [...t.matchAll(new RegExp("\\b(" + WD_FR.join("|") + "|" + WD_EN.join("|") + "|demain|tomorrow)\\b", "g"))].map(x => x[1]);
      const days = named.length ? [...new Set(named)].map(w => { const d = new Date(base); if (d.getHours() < 5) d.setDate(d.getDate() - 1); d.setHours(12, 0, 0, 0);
        if (/demain|tomorrow/.test(w)) d.setDate(d.getDate() + 1);
        else { const k = Math.max(WD_FR.indexOf(w), WD_EN.indexOf(w)); let n = (k - d.getDay() + 7) % 7; if (n === 0) n = 7; d.setDate(d.getDate() + n); }
        return d; }) : [new Date(base)];
      if (times.length <= 2) days.forEach(dd => times.forEach(([h, mi]) => {
        const d = new Date(dd); d.setHours(h, mi, 0, 0);
        if (d <= base) return;
        out.push(`${isoDay(d)}T${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`);
      }));
    }
    return [...new Set(out)];
  }
  const CALLY = /appel|appeler|joindre|call|dispo|convient|creneau|parler|echanger|t'?ecrire|talk|chat|available|works for me|suits me|tout a l'heure|a tout|speak/;
  const PHONE = /(?:\+33|0033|\b0)\s?[1-9](?:[\s.-]?\d{2}){4}\b|(?:\+41|0041|\b0)\s?(?:7[5-9]|[2-9]\d)[\s.-]?\d{3}(?:[\s.-]?\d{2}){2}\b|\+\d{1,3}[\s.-]?\d[\d\s.-]{6,13}\d/g;
  const MAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
  const REFER = /contact|ecri|de ma part|il s'agit de|s'agit de|en relation|present|recommand|reach out|introduc|get in touch|colleague|collegue|connect with|son nom|leurs? noms?|their names?|you could ask|tu peux demander|vous pouvez demander/;
  const NOT_NAME = /^(Bonjour|Bonne|Merci|Cordialement|Bien|Hello|Dear|Thanks|Best|Paris|Gen[eè]ve|London|Asset|Management|Equity|Research|Capital|Partners|Linked[Ii]n|Monsieur|Madame|Thomas|Galoux|BNP|Paribas|Société|Generale|Générale|Crédit|Banque|Bank|Fund|Funds|Group|Investment|Investments)$/;
  /* Time zones: a time written by someone in London ("18:30") is London time unless the message says Paris/CET.
     Hours to add to get Paris time, from where they work (city, firm, title in MyApp). */
  const tzShift = p => { const t = norm([p.market, p.firm, p.title, p.location].join(" "));
    return /london|londres|\buk\b|united kingdom|royaume-uni|dublin|edinburgh|lisbon|lisbonne/.test(t) ? [1, "London"] : /new york|boston|chicago|toronto|montreal/.test(t) ? [6, "New York"] : [0, ""]; };
  function toParis(w, text, p) {
    const [sh, city] = tzShift(p);
    if (!sh || /paris|\bcet\b|french time|heure (de paris|francaise|française)|your time|ton heure|votre heure/i.test(text)) return [w, ""];
    const d = new Date(+w.slice(0, 4), +w.slice(5, 7) - 1, +w.slice(8, 10), +w.slice(11, 13) + sh, +w.slice(14, 16));
    const z = n => String(n).padStart(2, "0");
    return [`${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`, ` (${w.slice(11, 16)} ${city} time)`];
  }
  function suggestions(model, today, done) {
    const out = [], seen = new Set(Object.keys(done || {}));
    const lo = addDays(today, -21);
    model.P.forEach(p => {
      // numbers and e-mails: the whole history; call times and referrals: the last 3 weeks only
      const msgs = p.evs.filter(e => ["message_received", "message_sent"].includes(e.type) && e.text);
      const booked = new Set(p.evs.filter(e => e.type === "call_booked" && e.call_at).map(e => e.call_at.slice(0, 16)));
      const lastBook = p.evs.filter(e => e.type === "call_booked").pop(), callDone = p.st.s.callDone;
      let lastCallMsg = "";   // only the times from the latest message that names one count (the time finally agreed)
      const add = (kind, value, label, e, extra = {}) => {
        const id = `${kind}:${p.id}:${deacc(value).replace(/[^a-z0-9@.+]/g, "")}`;
        if (seen.has(id)) return; seen.add(id);
        out.push({ id, pid: p.id, name: p.name, kind, value, label, at: e.at, channel: e.channel || "linkedin", quote: e.text.slice(0, 220), ...extra });
      };
      msgs.forEach(e => {
        const mine = e.type === "message_sent";
        if (!mine) {
          (e.text.match(PHONE) || []).forEach(ph => { const k = ph.replace(/[^\d+]/g, ""); if (!p.phone || p.phone.replace(/[^\d+]/g, "").slice(-9) !== k.slice(-9)) add("phone", ph.trim(), `Saved their number ${ph.trim()}`, e); });
          (e.text.match(MAIL) || []).forEach(ml => {
            if (deacc(ml) === deacc(p.email)) return;
            const local = deacc(ml.split("@")[0]), nk = nameKey(p.name).split(" ");
            if (nk.some(w => w.length > 2 && local.includes(w))) add("email", ml, `Saved their e-mail ${ml}`, e);
            else add("note", ml, `Noted the e-mail they shared: ${ml}`, e);
          });
          const plain = deacc(e.text);
          if (day(e.at) >= lo && REFER.test(plain)) {
            const names = e.text.match(/\b[A-ZÀ-Ý][a-zà-ÿ'’]+(?:[ -](?:de |du |des |van |von |le |la )?[A-ZÀ-Ý][a-zà-ÿ'’]+){1,2}\b/g) || [];
            names.forEach(n => {
              const parts = n.split(/[ -]/);
              if (parts.some(w => NOT_NAME.test(w)) || nameKey(n) === nameKey(p.name) || nameKey(n).split(" ")[0] === nameKey(p.name).split(" ")[0] && parts.length < 2) return;
              const k = model.P.find(x => nameKey(x.name) === nameKey(n));
              if (k && k.introduced_by) return;   // already recorded
              add("referral", n, k ? `Marked ${n} as referred by ${p.name}` : `Added ${n} (suggested by ${p.name})`, e, { known: k ? k.id : "" });
            });
          }
        }
        if (day(e.at) < lo) return;
        const when = findWhen(e.text, e.at);
        if (when.length && e.at > lastCallMsg) { lastCallMsg = e.at; out.splice(0, out.length, ...out.filter(o => !(o.kind === "call" && o.pid === p.id))); }
        if (mine && !msgs.some(r => r.type === "message_received" && r.at > e.at)) return;   // his own proposal, not answered yet ("To be confirmed")
        when.forEach(w0 => {
          const [w, tzNote] = mine ? [w0, ""] : toParis(w0, e.text, p);   // their "18:30" from London = 19:30 Paris
          if (w.slice(0, 10) < today || booked.has(w) || (callDone && callDone.at >= e.at)) return;
          if (lastBook && lastBook.at > e.at && !booked.has(w)) return;   // a call was booked after this message
          add("call", w, `Booked the call ${new Date(w).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} at ${w.slice(11)} Paris${tzNote}`, e);
        });
      });
    });
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }

  /* Calls you proposed at a precise time ("mardi 18h ?") that the person hasn't answered yet: to be confirmed.
     (When they answer, the time is booked automatically by suggestions().) Last 14 days, future times only. */
  // calls that took place (for the calendar history): for each person, each booking followed by a "call done", or the last booking
  // whose time is past and that wasn't marked "didn't happen" / moved. Kept in MyCalendar and Apple Calendar.
  function pastCalls(model, today, daysBack) {
    const from = addDays(today, -(daysBack || 60)), out = [];
    model.P.forEach(p => {
      const ev = p.evs.filter(e => ["call_booked", "call_done", "call_missed"].includes(e.type)).sort((a, b) => String(a.at).localeCompare(String(b.at)));
      ev.forEach((e, i) => {
        if (e.type !== "call_booked" || !/T\d\d:\d\d/.test(e.call_at || "")) return;
        const at = e.call_at.slice(0, 16), d = at.slice(0, 10); if (d >= today || d < from) return;
        const nx = ev.slice(i + 1).find(x => x.type !== "call_booked" || (x.call_at || "").slice(0, 16) !== at);
        if (nx && (nx.type === "call_missed" || nx.type === "call_booked")) return;     // didn't happen, or moved to another time
        if (!out.some(c => c.pid === p.id && c.at === at)) out.push({ pid: p.id, name: p.name, firm: p.firm || "", at, past: true });
      });
      // calls logged without a booking (older calls, from your recaps): on their day, all-day if no time is known
      ev.forEach((e, i) => {
        if (e.type !== "call_done" || ev.slice(0, i).some(x => x.type === "call_booked")) return;
        const at = String(e.at || ""), d = at.slice(0, 10); if (d >= today || d < from || out.some(c => c.pid === p.id && c.at.slice(0, 10) === d)) return;
        out.push({ pid: p.id, name: p.name, firm: p.firm || "", at: /T\d\d:\d\d/.test(at) && !/T00:00/.test(at) ? at.slice(0, 16) : d, past: true, allday: !/T\d\d:\d\d/.test(at) || /T00:00/.test(at) });
      });
    });
    return out;
  }
  function proposals(model, today, done) {
    const out = [], lo = addDays(today, -14);
    model.P.forEach(p => {
      if (p.passive || ["call", "closed", "personal"].includes(p.st.stage)) return;
      const msgs = p.evs.filter(e => ["message_received", "message_sent"].includes(e.type) && e.text);
      const last = msgs.filter(e => e.type === "message_sent" && day(e.at) >= lo).pop(); if (!last) return;
      if (msgs.some(r => r.type === "message_received" && r.at > last.at)) return;               // they answered: handled elsewhere
      if (p.evs.some(e => ["call_booked", "call_done"].includes(e.type) && e.at >= last.at)) return;
      const times = findWhen(last.text, last.at).filter(w => w.slice(0, 10) >= today);
      times.forEach(w => { const key = p.id + ":" + last.id + ":" + w; if (!(done || {})[key]) out.push({ key, p, at: w, msg: last }); });
    });
    model.P.forEach(p => p.evs.filter(e => e.type === "call_tbc" && e.call_at && e.call_at.slice(0, 10) >= today).forEach(e => {
      if (p.evs.some(x => ["call_booked", "call_done"].includes(x.type) && x.at >= e.at)) return;
      const key = p.id + ":" + e.id; if (!(done || {})[key] && !out.some(o => o.p === p)) out.push({ key, p, at: e.call_at, msg: e, label: e.label });
    }));
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }

  /* LinkedIn → My Network → Connections page, pasted: "Name / headline / Connected on November 28, 2026".
     Known people whose request is still open get an "accepted" event on that date; strangers are ignored. */
  function syncConnections(model, text, uid) {
    const L = String(text || "").split(/\r?\n/).map(x => x.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim()).filter(Boolean);
    const M = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
    const list = [];
    L.forEach((l, i) => {
      const m = l.match(/^Connected on (\w+) (\d{1,2}), (\d{4})$/i); if (!m || i < 2 || !M[m[1].toLowerCase()]) return;
      list.push({ name: cleanName(L[i - 2]), at: `${m[3]}-${String(M[m[1].toLowerCase()]).padStart(2, "0")}-${m[2].padStart(2, "0")}T12:00:00.000Z` });
    });
    if (!list.length) return null;
    const byName = new Map(model.P.map(p => [nameKey(cleanName(p.name)), p]));
    const events = [];
    list.forEach(x => { const p = byName.get(nameKey(x.name)); if (p && p.st.s.req && !p.st.s.acc) events.push({ id: uid(), person: p.id, type: "accepted", at: x.at, source: "sync", channel: "linkedin" }); });
    return { list, events };
  }
  function syncSent(model, text, today, nowIso, uid) {
    const list = parseSent(text);
    if (!list.length) return null;
    const keyOf = n => nameKey(cleanName(n));
    const inList = new Map(list.map(x => [keyOf(x.name), x]));
    const events = [], people = [];
    model.P.forEach(p => {
      if (!["pending", "withdraw"].includes(p.st.stage)) return;
      if (!inList.has(keyOf(p.name))) events.push({ id: uid(), person: p.id, type: "withdrawn", at: nowIso, source: "sync", reason: "not in LinkedIn's sent list" });
    });
    const known = new Map(model.P.filter(p => !p.passive).map(p => [keyOf(p.name), p]));
    list.forEach(x => {
      const p = known.get(keyOf(x.name)), at = addDays(today, -x.days);
      if (p && ["pending", "withdraw"].includes(p.st.stage)) return;
      if (p && p.st.s.req && !p.st.s.withdrawn) return;
      const id = p ? p.id : "p-" + keyOf(x.name).replace(/\s+/g, "-");
      const fm = !p && (model.firms || []).find(f => f.firm && (firmMatch(f.firm, x.headline) || new RegExp("(^|[^a-z0-9])" + norm(f.firm).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)").test(norm(x.headline))));
      if (!p) people.push({ id, name: x.name, title: x.headline, firm: fm ? fm.firm : "", lang: "FR", seniority: isStudent(x.headline) ? "student" : "", origin: "app", notes: [] });
      events.push({ id: uid(), person: id, type: "request_sent", at, approx: true, source: "sync", channel: "linkedin" });
    });
    return { list, events, people };
  }

  /* -------------------------------------------------------------- weekly funnel */
  function funnel(model, today, weeks = 6) {
    const monday = s => { const x = D(s); const k = (x.getDay() + 6) % 7; x.setDate(x.getDate() - k); return isoDay(x); };
    const w0 = monday(today), rows = [];
    for (let i = weeks - 1; i >= 0; i--) rows.push({ week: addDays(w0, -7 * i), requests: 0, accepted: 0, first: 0, replies: 0, booked: 0, calls: 0 });
    const idx = new Map(rows.map((r, i) => [r.week, i]));
    const replied = new Set();
    // acceptance is counted in the week the request was sent (share of that week's requests accepted so far):
    // acceptances read later from a paste or an e-mail carry the date they were seen, not a real date
    const reqWeek = new Map();
    model.events.forEach(e => { if (e.type === "request_sent") reqWeek.set(e.person, monday(e.at)); });
    const accDone = new Set();
    model.events.forEach(e => {
      if (e.type === "accepted" && reqWeek.has(e.person) && !accDone.has(e.person)) { const r = rows[idx.get(reqWeek.get(e.person))]; if (r) { r.accepted++; accDone.add(e.person); } }
      if (e.approx && e.type !== "request_sent" && e.type !== "message_sent") return;
      const r = rows[idx.get(monday(e.at))]; if (!r) return;
      if (e.type === "request_sent") r.requests++;
      else if (e.type === "accepted") {}
      else if (e.type === "message_sent" && e.kind === "first") r.first++;
      else if (e.type === "message_received" && !replied.has(e.person + r.week)) { replied.add(e.person + r.week); r.replies++; }
      else if (e.type === "call_booked") r.booked++;
      else if (e.type === "call_done") r.calls++;
    });
    // Acceptance by seniority (people with a request)
    const seg = { senior: [0, 0], junior: [0, 0], student: [0, 0] };
    model.P.forEach(p => {
      if (!p.st.s.req) return;
      const k = p.seniority === "senior" ? "senior" : (p.seniority === "student" || isStudent(p.title)) ? "student" : "junior";
      seg[k][0]++; if (p.st.s.acc) seg[k][1]++;
    });
    return { rows, seg };
  }

  /* -------------------------------------------------------------- message templates */
  function templates(promptText) {
    const out = {}, re = /```(\w+)\n([\s\S]*?)```/g; let m;
    while ((m = re.exec(promptText || ""))) out[m[1]] = m[2].replace(/\s+$/, "");
    return out;
  }
  function form(p) {
    if (["tu", "vous", "en"].includes(p.form_pref)) return p.form_pref;
    if (String(p.lang || "").toUpperCase() === "EN") return "en";
    return (p.seniority === "student" || isStudent(p.title)) ? "tu" : "vous";
  }
  function fill(tpl, p) {
    const parts = String(p.name || "").trim().split(/\s+/);
    const first = parts[0] || "", last = parts.slice(1).join(" ");
    const role = String(p.title || "").split(/\s(?:at|chez|@)\s|,|\s[–|]\s/i)[0].trim();
    if (p.civility === "Madame") tpl = tpl.replace(/\bMonsieur\b/g, "Madame").replace(/\bMr\.? (?=\[Nom\]|\S)/g, "Ms ");
    return tpl.replace(/\[Prénom\]/g, first).replace(/\[Nom\]/g, last)
      .replace(/\[firme\]/g, p.firm || "[firme]").replace(/\[métier\]/g, role || "[métier]")
      .replace(/\[école\]/g, p.alumni || "[école]");
  }
  const unresolved = text => [...new Set((String(text).match(/\[[^\]\n]{2,60}\]/g) || []))];

  /* -------------------------------------------------------------- calendar + contact files */
  const icsEsc = s => String(s || "").replace(/[\\;,]/g, m => "\\" + m).replace(/\n/g, "\\n");
  function ics(p, at, minutes = 30) {
    const st = new Date(at), en = new Date(st.getTime() + minutes * 6e4);
    const f = x => x.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//MyApp//Networking//EN", "BEGIN:VEVENT",
      `UID:myapp-${p.id}-${f(st)}@myapp`, `DTSTAMP:${f(new Date())}`, `DTSTART:${f(st)}`, `DTEND:${f(en)}`,
      `SUMMARY:${icsEsc(`Call ${p.name}${p.firm ? " – " + p.firm : ""}`)}`,
      `DESCRIPTION:${icsEsc(`${p.title || ""}\nPrep: MyApp → Networking → Calls${p.phone ? "\nPhone: " + p.phone : ""}`)}`,
      "BEGIN:VALARM", "TRIGGER:-PT30M", "ACTION:DISPLAY", `DESCRIPTION:${icsEsc("Call in 30 min: " + p.name)}`, "END:VALARM",
      "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  }
  function vcard(p) {
    const parts = String(p.name || "").trim().split(/\s+/), first = parts[0] || "", last = parts.slice(1).join(" ");
    return ["BEGIN:VCARD", "VERSION:3.0", `N:${last};${first};;;`, `FN:${p.name}${p.firm ? " – " + p.firm : ""}`,
      p.firm ? `ORG:${p.firm}` : "", p.title ? `TITLE:${p.title}` : "", p.phone ? `TEL;TYPE=CELL:${p.phone}` : "",
      p.email ? `EMAIL:${p.email}` : "", p.linkedin ? `URL:${p.linkedin}` : "", "NOTE:Networking (MyApp)", "END:VCARD"]
      .filter(Boolean).join("\r\n");
  }

  /* LinkedIn page text (bookmark) → profile only: header, About, Experience, Education, certifications, skills, languages,
     extracurriculars. Drops menus, buttons, the Activity feed (reposts) and the right-hand column. English or French UI. */
  const SECTIONS = { about: "ABOUT", infos: "ABOUT", featured: "FEATURED", "a la une": "FEATURED", experience: "EXPERIENCE",
    education: "EDUCATION", formation: "EDUCATION", "licenses & certifications": "CERTIFICATIONS", "licences et certifications": "CERTIFICATIONS",
    skills: "SKILLS", competences: "SKILLS", languages: "LANGUAGES", langues: "LANGUAGES", volunteering: "VOLUNTEERING", "volunteer experience": "VOLUNTEERING",
    benevolat: "VOLUNTEERING", projects: "PROJECTS", projets: "PROJECTS", "honors & awards": "AWARDS", "distinctions et prix": "AWARDS", distinctions: "AWARDS",
    courses: "COURSES", cours: "COURSES", publications: "PUBLICATIONS", recommendations: "RECOMMENDATIONS", recommandations: "RECOMMENDATIONS",
    "test scores": "TEST SCORES", "resultats aux tests": "TEST SCORES", organizations: "ORGANIZATIONS", organisations: "ORGANIZATIONS",
    causes: "CAUSES", "causes solidaires": "CAUSES" };
  const plain = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  function cleanProfile(text, name) {
    let t = String(text || "").replace(/\r/g, "");
    if (name) { const i = t.indexOf(name); if (i > 0) t = t.slice(i); }
    const stop = /^(interests|centres d'interet|more profiles for you|autres profils pour vous|plus de profils pour vous|people you may know|vous connaissez peut-etre|people also viewed|explore premium profiles|you might like|pages for you|pages pour vous|about accessibility)$/;
    const skipSec = /^(highlights|points forts|activity|activite|analytics|analyses|resources|ressources)$/;
    const junk = /^(More|Plus|Message|Connect|Se connecter|Follow|Suivre|Following|Abonné|Endorse|Recommander|Endorsed|Show translation|See translation|Voir la traduction|Contact info|Coordonnées|·|Show all.*|Afficher tou.*|Show more.*|Voir plus.*|\d[\d,  ]*|…\s*(more|plus|voir plus)|Save to PDF|Pending|En attente|Present|Aujourd’hui|aujourd'hui)$/;
    const out = []; let skip = false;
    for (const raw of t.split("\n")) {
      const l = raw.trim(), k = plain(l).replace(/ \(\d+\)$/, "");
      if (stop.test(k)) break;
      if (skipSec.test(k)) { skip = true; continue; }
      if (SECTIONS[k]) { skip = false; out.push("", SECTIONS[k]); continue; }
      if (skip || junk.test(l)) continue;
      if (!l) { if (out.length && out[out.length - 1] !== "") out.push(""); continue; }
      if (out[out.length - 1] === l) continue;  // LinkedIn repeats lines (name, headline)
      out.push(l);
    }
    const again = name ? out.indexOf(name, 1) : -1;  // the header block appears twice: keep the fuller second copy
    if (again > 0 && again < 6) out.splice(0, again);
    const res = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const pp = parseProfile(res);
    const cur = pp.sections.EXPERIENCE?.[0] || [];
    return { text: res, title: cur[0] || "", firm: (cur[1] || "").split(" · ")[0].trim() };
  }

  /* Contract type when the source doesn't give it (People Data Labs): from the title, else from the duration. */
  const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
                janv: 0, fevr: 1, mars: 2, avr: 3, mai: 4, juin: 5, juil: 6, aout: 7, sept: 8, oct: 9, nov: 10, dec: 11 };
  function monthsOf(dates) {
    const d = plain(dates), pts = [...d.matchAll(/(?:([a-z]{3,5})\.?\s+)?((?:19|20)\d{2})/g)].map(m => (+m[2]) * 12 + (MON[m[1]] ?? 0));
    if (!pts.length) return null;
    const end = /present|aujourd/.test(d) ? new Date().getFullYear() * 12 + new Date().getMonth() : pts[1] ?? pts[0];
    return end - pts[0] + 1;
  }
  function contractOf(title, dates) {
    const t = plain(title);
    if (/\bv\.?i\.?e\b|volontariat international/.test(t)) return "VIE";
    if (/alternan|apprenti|work[- ]study/.test(t)) return "Apprenticeship";
    if (/\bintern\b|internship|stagiaire|\bstage\b|summer analyst|off[- ]cycle|spring week/.test(t)) return "Internship";
    if (/freelance|independ|self[- ]employed/.test(t)) return "Freelance";
    if (/\b(co-?founder|founder|fondat)/.test(t)) return "Founder";
    if (/graduate program|\bvia\b|trainee/.test(t)) return "Graduate program";
    const m = monthsOf(dates);
    return m != null && (m >= 6 || /present|aujourd/.test(plain(dates))) ? "Full-time" : "";
  }

  /* Cleaned profile text → { name, headline, location, mutual, sections: { EXPERIENCE: [[line, line…], …], … } } */
  const SECTION_NAMES = [...new Set(Object.values(SECTIONS))];
  function parseProfile(text) {
    const lines = String(text || "").split("\n").map(x => x.trim());
    const head = [], sections = {}; let cur = null, entry = null;
    for (const l of lines) {
      if (SECTION_NAMES.includes(l)) { cur = sections[l] ? [] : (sections[l] = []); entry = null; continue; }   // a section met twice (LinkedIn repeats some lower down): the first one is the real one
      if (!cur) { if (l) head.push(l); continue; }
      if (!l) { entry = null; continue; }
      if (!entry) { entry = []; cur.push(entry); }
      entry.push(l);
    }
    const name = head[0] || "", rest = head.slice(1).filter(l => !/^·/.test(l));
    const headline = rest[0] || "", location = rest[1] && !/connection|relation|mutual|commun/i.test(rest[1]) ? rest[1] : "";
    const mutual = head.find(l => /mutual connection|relations? en commun/i.test(l)) || "";
    const connections = head.find(l => /^\d[\d,+ ]*\s*(connections|relations)$/i.test(l)) || "";
    return { name, headline, location, mutual, connections, sections };
  }
  const isDates = l => /((19|20)\d{2}|Present|aujourd)/i.test(l) && /(-|–|·|Present|aujourd|\d{4}\s*$)/i.test(l) && l.length < 70;
  /* years of work since the first non-internship job (approximate) */
  function careerYears(pp) {
    const yrs = (pp.sections.EXPERIENCE || []).filter(e => !isStudent(e.join(" "))).flatMap(e => e.filter(isDates).flatMap(l => (l.match(/(19|20)\d{2}/g) || []).map(Number)));
    return yrs.length ? new Date().getFullYear() - Math.min(...yrs) : null;
  }
  const SENIOR = /\b(director|directeur|directrice|head|responsable|partner|associ[ée]|managing|md|vp|vice[- ]president|principal|cio|ceo|cfo|deputy|senior portfolio|senior fund|lead portfolio)\b/i;
  function guessSeniority(pp) {
    const cur = (pp.sections.EXPERIENCE || [])[0] || [], t = cur.slice(0, 2).join(" ") + " " + pp.headline;
    if (isStudent(cur.slice(0, 2).join(" "))) return "student";
    const y = careerYears(pp);
    if (SENIOR.test(cur[0] || pp.headline) || (y != null && y >= 8)) return "senior";
    return cur.length || pp.headline ? "junior" : "";
  }
  /* what you share with them: settings.hooks = ["Label: word, word", …] matched in each section */
  function hooksFor(pp, hookLines) {
    const found = [];
    for (const h of hookLines || []) {
      const [label, words] = String(h).includes(":") ? [h.split(":")[0].trim(), h.split(":").slice(1).join(":")] : [h.trim(), h];
      const ws = words.split(",").map(plain).filter(Boolean);
      const hit = sec => ws.some(w => new RegExp("(^|[^a-z0-9])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^a-z0-9])").test(plain(sec)));
      const where = [];
      if (hit(pp.headline + " " + pp.location)) where.push("headline");
      for (const [k, es] of Object.entries(pp.sections)) if (k !== "SKILLS" && es.some(e => hit(e.join(" ")))) where.push(k.toLowerCase());
      if (where.length) found.push({ label, where: [...new Set(where)] });
    }
    return found;
  }

  const DRAFT_KIND = { reply: "reply", talking: "reply", first: "first", dormant: "first", followup: "followup", thanks: "thanks", keep_warm: "keep_warm", reschedule: "keep_warm" };
  const draftKey = p => p.st.basis && DRAFT_KIND[p.st.stage] ? `${p.id}:${DRAFT_KIND[p.st.stage]}:${p.st.basis}` : null;
  return { pastCalls, tzShift, DRAFT_KIND, draftKey, build, firmLabel, cityOf, funnel, templates, fill, form, unresolved, ics, vcard, levelOf, firmMatch, norm, nameKey,
           addDays, diff, day, isoDay, DEFAULTS, PERSONAL, parseSent, syncSent, syncConnections, parseThread, suggestions, proposals, findWhen, pkey, cleanProfile, parseProfile, guessSeniority, careerYears, hooksFor, isDates, contractOf };
})();
