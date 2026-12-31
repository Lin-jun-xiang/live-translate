// Classic worker: runs the unmodified Furedo-TTS browser SDK off the main thread.
// Same as src/memory-cap.js: iPhones refuse ONNX Runtime's 4 GB reservation. Speech needs far less.
WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
  construct(target, [d]) {
    if (!d?.shared || !(d.maximum > 8192)) return new target(d);
    for (const maximum of [8192, 4096]) {
      try { return new target({ ...d, maximum }); } catch (e) { if (maximum === 4096) throw e; }
    }
  },
});
// Also as there: keep Chromium from storing the machine code.
if (navigator.userAgentData) WebAssembly.instantiateStreaming = async (source, imports) => WebAssembly.instantiate(await (await source).arrayBuffer(), imports);
importScripts("./furedo/ort/ort.wasm.min.js", "./furedo/frontend_5l.js");
let tts, chain = Promise.resolve();
async function init(threads) {
  const { FuredoTTS } = await import("./furedo/furedo-tts.js");
  ort.env.wasm.wasmPaths = new URL("./furedo/ort/", self.location.href).href;
  ort.env.wasm.numThreads = threads;
  // The voice model's weights go straight to their final place: 20-30 MB less, same sound.
  const { detach } = await import("./onnx-external.js");
  const create = (model, options) => {
    let graph;
    try { ({ graph } = detach(model, "weights")); } catch (e) { console.warn("Loading the voice model whole", e); return ort.InferenceSession.create(model, options); }
    return ort.InferenceSession.create(graph, { ...options, externalData: [{ path: "weights", data: model }] });
  };
  const lean = { env: ort.env, Tensor: ort.Tensor, InferenceSession: { create } };
  tts = await FuredoTTS.load({ baseUrl: new URL("./furedo/models", self.location.href).href, ort: lean });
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
      if (m.type === "init") { await init(m.threads); postMessage({ type: "ready" }); return; }
      const t = performance.now();
      const r = await tts.synthesize(m.text, { lang: m.lang, spk: m.spk, speed: m.speed });
      const pcm = trim(r.wav);
      postMessage({ type: "audio", id: m.id, pcm, ms: performance.now() - t }, [pcm.buffer]);
    } catch (e) { postMessage({ type: "error", id: m.id, message: String(e?.message ?? e) }); }
  });
};
