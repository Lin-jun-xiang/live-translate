// One model per worker. Two models side by side in one engine can silently corrupt output (en-zh then zh-en does).
// Loading another model into the same worker replaces the first and reuses its memory: phones rely on that, because
// iOS is slow to give back the memory of a terminated worker and kills the page when it piles up.
import wasmUrl from "./vendor/bergamot/bergamot-translator.wasm?url";
import { Bergamot } from "./bergamot.js";
import { fetchCached } from "./fetch-cached.js";

let engine;
async function load({ key, files, base }) {
  const get = async (parts) => {
    const gz = await Promise.all(parts.map((f) => fetchCached(base + f, (url, loaded, total) => postMessage({ type: "progress", url, loaded, total }))));
    return new Uint8Array(await new Response(new Blob(gz).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  };
  const [wasm, model, lex, ...vocabs] = await Promise.all([engine ? null : fetch(wasmUrl).then((r) => r.arrayBuffer()), get(files.model), get(files.lex), ...files.vocabs.map(get)]);
  const e = engine ?? await Bergamot.create(wasm);
  e.load(key, { model, lex, vocabs });
  e.translate("OK"); // warm-up
  engine = e;
}
onmessage = async ({ data: m }) => {
  try {
    if (m.type === "load") { await load(m); postMessage({ type: "done" }); }
    else postMessage({ type: "done", text: engine.translate(m.text) });
  } catch (e) { postMessage({ type: "failed", message: String(e?.message ?? e) }); }
};
