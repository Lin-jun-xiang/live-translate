// One worker per translation direction. Loading several models into one engine can silently corrupt output
// depending on load order (en-zh then zh-en does), and the engine keeps globals, so isolate each completely.
import wasmUrl from "./vendor/bergamot/bergamot-translator.wasm?url";
import { Bergamot } from "./bergamot.js";
import { fetchCached } from "./fetch-cached.js";

let engine;
async function load({ key, files, base }) {
  const get = async (parts) => {
    const gz = await Promise.all(parts.map((f) => fetchCached(base + f, (url, loaded, total) => postMessage({ type: "progress", url, loaded, total }))));
    return new Uint8Array(await new Response(new Blob(gz).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  };
  const [wasm, model, lex, ...vocabs] = await Promise.all([fetch(wasmUrl).then((r) => r.arrayBuffer()), get(files.model), get(files.lex), ...files.vocabs.map(get)]);
  const e = await Bergamot.create(wasm);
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
