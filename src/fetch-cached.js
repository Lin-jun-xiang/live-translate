// Download once and keep in CacheStorage in 8 MB parts, so an interrupted download (or a phone that
// kills the page) resumes where it stopped, and no more than one extra part is ever held in memory.
export const NAME = "live-translate-v3", PART = 8 << 20;
// (The speech model normally goes through file-store.js; this is its fallback.)
// Only the big model file from Hugging Face is resumable. GitHub Pages compresses its files (all below this size),
// so there content-length is not the real length and byte offsets would not line up.
const RESUMABLE = 3 * PART;
const cleaned = globalThis.caches?.keys().then((all) => Promise.all(all.filter((k) => /^live-translate-v\d+$/.test(k) && k !== NAME).map((k) => caches.delete(k)))).catch(() => {});

/** Make sure a small file is stored, without reading it back. (Its `meta` entry is written last, once it is complete.) */
export async function prefetch(url, onProgress) {
  const cache = await globalThis.caches?.open(NAME).catch(() => null);
  if (!(await cache?.match(`${url}?meta`))) await fetchCached(url, onProgress);
}

/** The same file as a Blob that refers to the stored copy, so that it can be streamed without being in memory. */
export async function fetchBlob(url, onProgress) {
  await prefetch(url, onProgress);
  const cache = await globalThis.caches?.open(NAME).catch(() => null), meta = await cache?.match(`${url}?meta`), parts = [];
  if (meta) {
    const size = +(await meta.text());
    for (let i = 0; i * PART < size; i++) parts.push((await (await cache.match(`${url}?part=${i}`))?.blob()) ?? new Blob());
    if (parts.reduce((n, p) => n + p.size, 0) === size) return new Blob(parts);
  }
  return new Blob([await fetchCached(url, onProgress)]);
}

export async function fetchCached(url, onProgress) {
  await cleaned;
  const cache = await globalThis.caches?.open(NAME).catch(() => null);
  const save = (key, body) => cache?.put(`${url}?${key}`, new Response(body)).catch(() => {}); // full disk: just download again next time
  const meta = await cache?.match(`${url}?meta`);
  let bytes = null, loaded = 0, parts = 0;
  if (meta) {
    bytes = new Uint8Array(+(await meta.text()));
    while (loaded < bytes.length) {
      const hit = await cache.match(`${url}?part=${parts}`), data = hit && new Uint8Array(await hit.arrayBuffer());
      if (data?.length !== Math.min(PART, bytes.length - loaded)) break;
      bytes.set(data, loaded); loaded += data.length; parts++;
    }
    if (loaded === bytes.length) return bytes;
    if (bytes.length <= RESUMABLE) loaded = parts = 0; // leftovers with an unreliable length: fetch again from the start
  }

  const res = await fetch(url, loaded ? { headers: { Range: `bytes=${loaded}-` } } : {});
  const html = res.headers.get("content-type")?.includes("text/html"); // single-page hosts answer 200 + index.html for missing files
  if (!res.ok || html) throw new Error(`下載失敗 HTTP ${res.status}: ${url}`);
  if (loaded && res.status !== 206) loaded = parts = 0; // server ignored the range: start over
  const total = loaded ? bytes.length : +res.headers.get("content-length") || 0;
  if (!loaded) bytes = new Uint8Array(total || 1 << 20);
  if (!loaded && total > RESUMABLE) await save("meta", String(total));
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > bytes.length) {
      const bigger = new Uint8Array(Math.max(bytes.length * 2, loaded + value.length));
      bigger.set(bytes.subarray(0, loaded)); bytes = bigger;
    }
    bytes.set(value, loaded); loaded += value.length;
    onProgress?.(url, loaded, Math.max(total, loaded));
    while (loaded >= (parts + 1) * PART) { await save(`part=${parts}`, bytes.slice(parts * PART, (parts + 1) * PART)); parts++; }
  }
  if (total > RESUMABLE && loaded < total) throw new Error("下載中斷，請再試一次（會從中斷處繼續）");
  if (loaded < bytes.length) bytes = bytes.slice(0, loaded);
  if (loaded > parts * PART) await save(`part=${parts}`, bytes.slice(parts * PART));
  await save("meta", String(loaded));
  return bytes;
}
