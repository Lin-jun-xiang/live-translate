// The big speech model lives in the browser's private file system. It is written there while it downloads and read
// back piece by piece while it moves to the GPU, so its 153 MB never sit in this page's memory.
import { NAME, PART } from "./fetch-cached.js";

/** What ONNX Runtime needs from external data: byteLength, and subarray() for one tensor at a time. */
class FileBytes extends Uint8Array {
  static get [Symbol.species]() { return Uint8Array; }
  constructor(handle, size) { super(0); this.handle = handle; this.size = size; }
  get byteLength() { return this.size; }
  subarray(from, to) {
    const out = new Uint8Array(to - from);
    if (this.handle.read(out, { at: from }) !== out.length) throw new Error("模型檔讀取失敗");
    return out;
  }
}

/** Earlier versions kept the file in CacheStorage: move it over instead of downloading it again. */
async function moveFromCache(url, handle, size) {
  const cache = await globalThis.caches?.open(NAME).catch(() => null);
  if (!(await cache?.match(`${url}?meta`))) return;
  for (let i = 0; handle.getSize() === i * PART; i++) {
    const part = await cache.match(`${url}?part=${i}`), data = part && new Uint8Array(await part.arrayBuffer());
    if (data?.length !== Math.min(PART, size - i * PART)) break;
    handle.write(data, { at: i * PART });
    await cache.delete(`${url}?part=${i}`);
  }
  handle.flush();
  for (const key of await cache.keys()) if (key.url.startsWith(`${url}?`)) await cache.delete(key);
}

/**
 * Returns { data, close } for a file of exactly `size` bytes, downloading what is missing.
 * Throws an error with `unsupported` set if this browser (or a second tab) cannot use the file.
 */
export async function openStored(url, name, size, onProgress) {
  let handle;
  try {
    const dir = await navigator.storage.getDirectory();
    const file = await dir.getFileHandle(name, { create: true });
    for (let i = 0; !handle; i++) {
      try { handle = await file.createSyncAccessHandle(); } catch (e) { // one user at a time: another tab, or a page that was just closed
        if (e.name !== "NoModificationAllowedError") throw e;
        if (i < 15) { await new Promise((ok) => setTimeout(ok, 200)); continue; }
        const whole = await file.getFile();
        if (whole.size !== size) throw e;
        return { data: new Uint8Array(await whole.arrayBuffer()), close() {} };
      }
    }
  } catch (e) { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { unsupported: true }); }
  try {
    let at = handle.getSize();
    if (at > size) handle.truncate(at = 0);
    if (at < size) { await moveFromCache(url, handle, size); at = handle.getSize(); }
    if (at < size) {
      const res = await fetch(url, at ? { headers: { Range: `bytes=${at}-` } } : {});
      if (!res.ok) throw new Error(`下載失敗 HTTP ${res.status}: ${url}`);
      if (at && res.status !== 206) handle.truncate(at = 0); // the server ignored the range
      let saved = at;
      for (const reader = res.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        try { if (handle.write(value, { at }) !== value.length) throw new Error("short write"); }
        catch (e) { handle.truncate(0); throw Object.assign(e, { unsupported: true }); } // no room: work from memory
        at += value.length;
        if (at - saved > PART) { handle.flush(); saved = at; } // survives the page being killed
        onProgress?.(url, at, size);
      }
      handle.flush();
      if (at > size) handle.truncate(0);
      if (at !== size) throw new Error("下載中斷，請再試一次（會從中斷處繼續）");
    }
    return { data: new FileBytes(handle, size), close: () => handle.close() };
  } catch (e) { handle.close(); throw e; }
}
