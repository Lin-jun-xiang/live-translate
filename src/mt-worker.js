import registry from "./bergamot-models.json";

const NAMES = { zh: "Traditional Chinese", en: "English", ja: "Japanese", ko: "Korean" };
const progress = (url, loaded, total) => postMessage({ type: "progress", url, loaded, total });
const path = (s, t) => (s === "en" || t === "en" ? [`${s}-${t}`] : [`${s}-en`, `en-${t}`]);
let llm, chain = Promise.resolve();

const directions = new Map(); // "zh-en" -> Promise<(text) => Promise<translated>>
function direction(key, base) {
  if (!directions.has(key)) {
    const w = new Worker(new URL("./bergamot-worker.js", import.meta.url), { type: "module" });
    const call = (msg) => new Promise((ok, no) => { // calls are already serialized by `chain`
      w.onmessage = ({ data }) => { if (data.type === "progress") postMessage(data); else if (data.type === "done") ok(data.text); else no(new Error(data.message)); };
      w.onerror = (e) => no(new Error(e.message || "翻譯引擎載入失敗"));
      w.postMessage(msg);
    });
    const ready = call({ type: "load", key, files: registry[key], base }).then(() => (text) => call({ type: "translate", text }));
    ready.catch(() => { directions.delete(key); w.terminate(); }); // allow a retry
    directions.set(key, ready);
  }
  return directions.get(key);
}

async function load({ engine, a, b, base }) {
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
    await Promise.all([...new Set([...path(a, b), ...path(b, a)])].map((key) => direction(key, base)));
  }
  await translate({ engine, text: "OK", from: a, to: b }); // warm-up
}

async function translate({ engine, text, from, to }) {
  if (engine !== "hymt") {
    for (const key of path(from, to)) text = await (await directions.get(key))(text);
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
      else { const t = performance.now(), text = await translate(m); postMessage({ type: "result", id: m.id, text, ms: performance.now() - t }); }
    } catch (e) { postMessage({ type: "error", id: m.id, message: String(e?.message ?? e) }); }
  });
};
