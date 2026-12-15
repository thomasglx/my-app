/* GitHub API access to the private MyOffers repo. The token lives only in this browser. */
const GH = (() => {
  const OWNER = "thomasglx", REPO = "MyOffers";
  const API = `https://api.github.com/repos/${OWNER}/${REPO}/contents/`;
  const KEY = "myapp.token";
  let memToken = null; // fallback when browser storage is unavailable

  function getToken() {
    try { return localStorage.getItem(KEY) || memToken; } catch { return memToken; }
  }
  function setToken(t) {
    memToken = t;
    try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch { /* memory only */ }
  }

  // Retries network errors ("Load failed" in Safari, e.g. right after the Mac wakes up)
  async function call(path, opts = {}) {
    for (let i = 0; ; i++) {
      try { return await callOnce(path, opts); }
      catch (e) {
        if (e instanceof GhError || i >= 3) throw e;
        await new Promise(r => setTimeout(r, 700 * (i + 1)));
      }
    }
  }
  async function callOnce(path, opts = {}) {
    const res = await fetch(API + path, {
      ...opts,
      cache: "no-store",
      headers: { Authorization: `Bearer ${getToken()}`, "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) },
    });
    if (res.status === 401) throw new GhError("Your access key was refused or has expired.", 401);
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") throw new GhError("GitHub's hourly limit is reached: MyApp pauses until " + new Date(1000 * +res.headers.get("x-ratelimit-reset")).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) + ".", 429);
    if (res.status === 403) throw new GhError("Your access key doesn't have permission for MyOffers.", 403);
    return res;
  }

  /* Conditional reads: GitHub answers "304 Not Modified" when nothing changed, and those answers don't count against the
     5,000 calls/hour limit. MyApp checks often, so this keeps it far below the limit. */
  const etags = new Map();
  async function cached(path, accept, parse) {
    const k = accept + " " + path, prev = etags.get(k);
    const res = await call(path, { headers: { Accept: accept, ...(prev ? { "If-None-Match": prev.etag } : {}) } });
    if (res.status === 304 && prev) return structuredClone(prev.data);
    if (res.status === 404) return null;
    if (!res.ok) throw new GhError(`GitHub error ${res.status} reading ${path}`, res.status);
    const data = await parse(res), etag = res.headers.get("ETag");
    if (etag) etags.set(k, { etag, data: structuredClone(data) });
    return data;
  }
  // Raw JSON file (works for files up to 100 MB)
  async function readJson(path) { return cached(path, "application/vnd.github.raw+json", r => r.json()); }

  // JSON file + its sha (needed to update it)
  async function readWithSha(path) {
    const res = await call(path);
    if (res.status === 404) return { data: null, sha: null };
    if (!res.ok) throw new GhError(`GitHub error ${res.status} reading ${path}`, res.status);
    const j = await res.json();
    const text = new TextDecoder().decode(Uint8Array.from(atob(j.content.replace(/\n/g, "")), c => c.charCodeAt(0)));
    return { data: JSON.parse(text || "{}"), sha: j.sha };
  }

  async function writeJson(path, data, sha, message) {
    const bytes = new TextEncoder().encode(JSON.stringify(data, null, 1) + "\n");
    let bin = ""; bytes.forEach(b => (bin += String.fromCharCode(b)));
    const body = { message, content: btoa(bin), committer: { name: "MyApp", email: "myapp@users.noreply.github.com" } };
    if (sha) body.sha = sha;
    const res = await call(path, { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    if (res.status === 409 || res.status === 422) throw new GhError("conflict", 409);
    if (!res.ok) throw new GhError(`GitHub error ${res.status} saving ${path}`, res.status);
    return (await res.json()).content.sha;
  }

  /* Read-modify-write with retries: the bot or the Mac may commit between our read and our write.
     Writes to the same file go one after the other (a queue per file): several quick clicks (e.g. ✕ on many offers)
     no longer collide with each other and get undone. */
  const queues = {};
  function updateJson(path, mutate, message) {
    const run = async () => {
      for (let i = 0; i < 6; i++) {
        const { data, sha } = await readWithSha(path);
        const next = mutate(data || {});
        try { return await writeJson(path, next, sha, message); }
        catch (e) { if (e.status !== 409 || i === 5) throw e; await new Promise(r => setTimeout(r, 600 * (i + 1) + Math.random() * 400)); }
      }
    };
    const p = (queues[path] || Promise.resolve()).catch(() => {}).then(run);
    queues[path] = p;
    return p;
  }

  class GhError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

  async function readBlob(path) {
    const res = await call(path, { headers: { Accept: "application/vnd.github.raw" } });
    if (!res.ok) throw new GhError(`GitHub error ${res.status} reading ${path}`, res.status);
    return res.blob();
  }
  // Any file (PDF, Word…) from an ArrayBuffer; replaces it if it exists
  async function putFile(path, buf, message) {
    const bytes = new Uint8Array(buf); let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    let sha; try { const r = await call(path); if (r.ok) sha = (await r.json()).sha; } catch {}
    const body = { message, content: btoa(bin), committer: { name: "MyApp", email: "myapp@users.noreply.github.com" }, ...(sha ? { sha } : {}) };
    const res = await call(path, { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    if (!res.ok) throw new GhError(`GitHub error ${res.status} saving ${path}`, res.status);
  }
  async function removeFile(path, message) {
    const r = await call(path); if (!r.ok) return; const sha = (await r.json()).sha;
    await call(path, { method: "DELETE", body: JSON.stringify({ message, sha, committer: { name: "MyApp", email: "myapp@users.noreply.github.com" } }), headers: { "Content-Type": "application/json" } });
  }
  // Folder listing ([{name, path, sha}]); null if the folder doesn't exist
  async function list(path) { return cached(path, "application/vnd.github+json", r => r.json()); }
  return { getToken, setToken, readJson, readBlob, updateJson, list, putFile, removeFile, GhError };
})();
