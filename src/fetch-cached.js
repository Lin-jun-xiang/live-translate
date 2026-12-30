// Download once, keep in CacheStorage, report progress.
export async function fetchCached(url, onProgress) {
  const cache = await caches.open("live-translate-v2").catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  const html = res.headers.get("content-type")?.includes("text/html"); // single-page hosts answer 200 + index.html for missing files
  if (!res.ok || html) throw new Error(`下載失敗 HTTP ${res.status}: ${url}`);
  const total = +res.headers.get("content-length") || 0, reader = res.body.getReader();
  // Write straight into one buffer: holding parts, a Blob and the result at once triples the peak on phones.
  let bytes = new Uint8Array(total || 1 << 20);
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > bytes.length) { // no or wrong content-length
      const bigger = new Uint8Array(Math.max(bytes.length * 2, loaded + value.length));
      bigger.set(bytes.subarray(0, loaded)); bytes = bigger;
    }
    bytes.set(value, loaded); loaded += value.length;
    onProgress?.(url, loaded, total);
  }
  if (loaded < bytes.length) bytes = bytes.slice(0, loaded);
  await cache?.put(url, new Response(bytes)).catch(() => {}); // quota errors: just re-download next time
  return bytes;
}
