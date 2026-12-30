// Classic worker: runs the unmodified Furedo-TTS browser SDK off the main thread.
importScripts("./furedo/ort/ort.wasm.min.js", "./furedo/frontend_5l.js");
let tts, chain = Promise.resolve();
async function init() {
  const { FuredoTTS } = await import("./furedo/furedo-tts.js");
  ort.env.wasm.wasmPaths = new URL("./furedo/ort/", self.location.href).href;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  tts = await FuredoTTS.load({ baseUrl: new URL("./furedo/models", self.location.href).href, ort });
  await tts.synthesize("Hello.", { lang: "en" });
}
/** Cut leading/trailing silence so consecutive clauses flow and the first word comes sooner. */
function trim(x) {
  let a = 0, b = x.length;
  while (a < b && Math.abs(x[a]) < 0.006) a++;
  while (b > a && Math.abs(x[b - 1]) < 0.006) b--;
  return x.slice(Math.max(0, a - 480), Math.min(x.length, b + 1920));
}
onmessage = ({ data: m }) => {
  chain = chain.then(async () => {
    try {
      if (m.type === "init") { await init(); postMessage({ type: "ready" }); return; }
      const t = performance.now();
      const r = await tts.synthesize(m.text, { lang: m.lang, spk: m.spk, speed: m.speed });
      const pcm = trim(r.wav);
      postMessage({ type: "audio", id: m.id, pcm, ms: performance.now() - t }, [pcm.buffer]);
    } catch (e) { postMessage({ type: "error", id: m.id, message: String(e?.message ?? e) }); }
  });
};
