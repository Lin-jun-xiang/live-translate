// Download once, keep in CacheStorage, report progress.
export async function fetchCached(url, onProgress) {
  const cache = await caches.open("live-translate-v2").catch(() => null);
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  const html = res.headers.get("content-type")?.includes("text/html"); // single-page hosts answer 200 + index.html for missing files
  if (!res.ok || html) throw new Error(`下載失敗 HTTP ${res.status}: ${url}`);
  const total = +res.headers.get("content-length") || 0, reader = res.body.getReader(), parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); loaded += value.length;
    onProgress?.(url, loaded, total);
  }
  const blob = new Blob(parts);
  await cache?.put(url, new Response(blob)).catch(() => {}); // quota errors: just re-download next time
  return new Uint8Array(await blob.arrayBuffer());
}
