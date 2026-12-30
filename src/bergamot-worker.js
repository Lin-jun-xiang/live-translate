// One model per worker. Two models side by side in one engine can silently corrupt output (en-zh then zh-en does).
// Loading another model here starts a fresh engine in the same memory: phones rely on that, because
// iOS is slow to give back the memory of a terminated worker and kills the page when it piles up.
import wasmUrl from "./vendor/bergamot/bergamot-translator.wasm?url";
import { Bergamot } from "./bergamot.js";
import { fetchCached } from "./fetch-cached.js";

let engine, code, memory;
async function load({ key, files, base }) {
  const get = async (parts) => {
    const gz = new Blob(await Promise.all(parts.map((f) => fetchCached(base + f, (url, loaded, total) => postMessage({ type: "progress", url, loaded, total })))));
    const size = new DataView(await gz.slice(-4).arrayBuffer()).getUint32(0, true); // gzip ends with the original size
    return { size, stream: gz.stream().pipeThrough(new DecompressionStream("gzip")) };
  };
  code ??= fetch(wasmUrl).then((r) => r.arrayBuffer()).then((b) => WebAssembly.compile(b));
  const [wasm, model, lex, ...vocabs] = await Promise.all([code, get(files.model), get(files.lex), ...files.vocabs.map(get)]);
  engine = null;
  const e = await Bergamot.create(wasm, memory);
  memory = e.memory;
  await e.load(key, { model, lex, vocabs });
  e.translate("OK"); // warm-up
  engine = e;
}
onmessage = async ({ data: m }) => {
  try {
    if (m.type === "load") { await load(m); postMessage({ type: "done" }); }
    else postMessage({ type: "done", text: engine.translate(m.text) });
  } catch (e) { postMessage({ type: "failed", message: String(e?.message ?? e) }); }
};
