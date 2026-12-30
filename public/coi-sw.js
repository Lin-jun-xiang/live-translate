// 1. GitHub Pages cannot send COOP/COEP headers, which multi-threaded WebAssembly requires. This adds them.
// 2. Keeps the app and its engines on the device: later visits load them locally, also without a network.
//    Models are stored by the app itself (src/fetch-cached.js, src/file-store.js, Furedo's own cache).
const CACHE = "live-translate-app-v1", ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@";
const root = new URL("./", self.location.href).href;
const own = /^(mt|asr|furedo\/models)\//;
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

function isolate(res) {
  if (!res.status || res.type === "opaqueredirect") return res;
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
const save = (cache, key, res) => cache.put(key, res).catch(() => {}); // full disk: use the network next time

/** File names carry a hash or a version, so a stored copy is never out of date. */
async function stored(e, key) {
  const cache = await caches.open(CACHE), hit = await cache.match(key, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(e.request);
  if (res.status === 200) e.waitUntil(save(cache, key, res.clone()));
  return res;
}
/** Everything else: newest version if there is a network, otherwise the stored one. */
async function fresh(e, key, page) {
  const cache = await caches.open(CACHE);
  let res;
  try { res = await fetch(e.request); } catch (error) {
    const hit = await cache.match(key, { ignoreVary: true });
    if (hit) return hit;
    throw error;
  }
  if (res.status === 200) {
    const copy = res.clone();
    e.waitUntil((async () => {
      if (page) { // a new release: drop the files of the old one
        const html = await copy.clone().text(), before = await (await cache.match(key))?.text();
        if (before !== undefined && before !== html) for (const k of await cache.keys()) if (k.url.startsWith(root + "assets/") && !html.includes(k.url.slice(root.length))) await cache.delete(k);
      }
      await save(cache, key, copy);
    })());
  }
  return res;
}
self.addEventListener("fetch", (e) => {
  const r = e.request, url = r.url.split(/[?#]/)[0], path = url.startsWith(root) ? url.slice(root.length) : null;
  if (r.method !== "GET" || (r.cache === "only-if-cached" && r.mode !== "same-origin")) return;
  if (url.startsWith(ORT)) return e.respondWith(stored(e, url));
  if (path === null) return;
  if (own.test(path) || r.headers.has("range")) return e.respondWith(fetch(r).then(isolate));
  const page = r.mode === "navigate";
  e.respondWith((/^(assets|furedo\/ort)\//.test(path) ? stored(e, url) : fresh(e, page ? root : url, page)).then(isolate));
});
