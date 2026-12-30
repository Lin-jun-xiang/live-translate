import { fetchCached } from "./fetch-cached.js";
import registry from "./bergamot-models.json";

const NAMES = { zh: "Traditional Chinese", en: "English", ja: "Japanese", ko: "Korean" };
const progress = (url, loaded, total) => postMessage({ type: "progress", url, loaded, total });
const path = (s, t) => (s === "en" || t === "en" ? [`${s}-${t}`] : [`${s}-en`, `en-${t}`]);
let llm, chain = Promise.resolve();

const directions = new Map(); // "zh-en" -> { worker, ready: Promise<(text) => Promise<translated>> }, least recently used first
let limit = Infinity, base = ""; // each loaded direction takes about 350 MB; phones keep only `limit` of them
function direction(key) {
  let d = directions.get(key);
  if (d) { directions.delete(key); directions.set(key, d); return d.ready; }
  for (const [old, { worker }] of directions) {
    if (directions.size < limit) break;
    worker.terminate(); directions.delete(old);
  }
  const worker = new Worker(new URL("./bergamot-worker.js", import.meta.url), { type: "module" });
  const call = (msg) => new Promise((ok, no) => { // calls are already serialized by `chain`
    worker.onmessage = ({ data }) => { if (data.type === "progress") postMessage(data); else if (data.type === "done") ok(data.text); else no(new Error(data.message)); };
    worker.onerror = (e) => no(new Error(e.message || "翻譯引擎載入失敗"));
    worker.postMessage(msg);
  });
  const ready = call({ type: "load", key, files: registry[key], base }).then(() => (text) => call({ type: "translate", text }));
  ready.catch(() => { directions.delete(key); worker.terminate(); }); // allow a retry
  directions.set(key, { worker, ready });
  return ready;
}

async function load({ engine, a, b, base: from, limit: max }) {
  base = from; limit = max ?? Infinity;
  if (engine === "hymt") {
    if (!llm) {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.allowLocalModels = false;
      llm = await pipeline("text-generation", "konstbet/Hy-MT3-1.8B-ONNX", {
        dtype: "q4f16", device: "webgpu",
        progress_callback: (p) => { if (p.status === "progress") progress(p.file, p.loaded, p.total); },
      });
    }
  } else {
    const keys = [...new Set([...path(a, b), ...path(b, a)])];
    if (keys.length > limit) { // store the files of every direction now, start engines only as needed
      for (const { model, lex, vocabs } of keys.map((k) => registry[k])) for (const f of [...model, ...lex, ...vocabs.flat()]) await fetchCached(base + f, progress);
      postMessage({ type: "stage", text: "正在啟動翻譯…" });
      await direction(keys[0]);
      return;
    }
    await Promise.all(keys.map(direction));
  }
  await translate({ engine, text: "OK", from: a, to: b }); // warm-up
}

async function translate({ engine, text, from, to }) {
  if (engine !== "hymt") {
    for (const key of path(from, to)) {
      const run = await direction(key);
      text = (await run(text)) || (await run(text.replace(/[\p{P}\s]+$/u, ""))); // very short sentences sometimes come back empty
    }
    return text;
  }
  const content = `Translate the following text into ${NAMES[to]}. Note that you should only output the translated result without any additional explanation:\n\n${text}`;
  const out = await llm([{ role: "user", content }], { max_new_tokens: 160, do_sample: false });
  return out[0].generated_text.at(-1).content.trim();
}

onmessage = ({ data: m }) => {
  chain = chain.then(async () => {
    try {
      if (m.type === "load") { await load(m); postMessage({ type: "ready" }); }
      else if (m.type === "prepare") await direction(path(m.from, m.to)[0]); // someone started speaking the other language
      else { const t = performance.now(), text = await translate(m); postMessage({ type: "result", id: m.id, text, ms: performance.now() - t }); }
    } catch (e) { postMessage({ type: "error", id: m.id, message: String(e?.message ?? e) }); }
  });
};
