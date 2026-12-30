import { fetchCached } from "./fetch-cached.js";
import registry from "./bergamot-models.json";

const NAMES = { zh: "Traditional Chinese", en: "English", ja: "Japanese", ko: "Korean" };
const progress = (url, loaded, total) => postMessage({ type: "progress", url, loaded, total });
const path = (s, t) => (s === "en" || t === "en" ? [`${s}-${t}`] : [`${s}-en`, `en-${t}`]);
let llm, chain = Promise.resolve();

const directions = new Map(); // "zh-en" -> Promise<(text) => Promise<translated>>
let single = false, base = ""; // an engine takes about 350 MB: phones run one and swap its model (0.6 s)
let shared = null; // { call, key } of that one engine

function spawn() {
  const worker = new Worker(new URL("./bergamot-worker.js", import.meta.url), { type: "module" });
  const call = (msg, seconds = 20) => new Promise((ok, no) => { // calls are already serialized by `chain`
    const timer = setTimeout(() => no(new Error("翻譯逾時")), seconds * 1000);
    worker.onmessage = ({ data }) => {
      if (data.type === "progress") return postMessage(data);
      clearTimeout(timer);
      if (data.type === "done") ok(data.text); else no(new Error(data.message));
    };
    worker.onerror = (e) => { clearTimeout(timer); no(new Error(e.message || "翻譯引擎載入失敗")); };
    worker.postMessage(msg);
  });
  return { call, kill: () => worker.terminate(), key: "" };
}
const loadMessage = (key) => ({ type: "load", key, files: registry[key], base });

async function direction(key) {
  if (single) {
    const engine = (shared ??= spawn());
    if (engine.key !== key) {
      engine.key = "";
      try { await engine.call(loadMessage(key), 120); engine.key = key; } catch (e) { engine.kill(); shared = null; throw e; }
    }
    return (text) => engine.call({ type: "translate", text });
  }
  if (!directions.has(key)) {
    const engine = spawn(), ready = engine.call(loadMessage(key), 600).then(() => (text) => engine.call({ type: "translate", text }));
    ready.catch(() => { directions.delete(key); engine.kill(); }); // allow a retry
    directions.set(key, ready);
  }
  return directions.get(key);
}

async function load({ engine, a, b, base: from, single: one }) {
  base = from; single = one;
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
    if (single) { // store the files of every direction now, start with one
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
