import "./memory-cap.js"; // must come before ONNX Runtime
import * as ort from "onnxruntime-web/webgpu";
import { SenseVoice } from "./sensevoice.js";
import { stableClause } from "./segmenter.js";
import { fetchCached } from "./fetch-cached.js";
import { openStored } from "./file-store.js";

const HF = "https://huggingface.co/onnx-community/";
const SV = HF + "SenseVoiceSmall-ONNX/resolve/4467dde565bc7156c181252ad1d22e09a2b9991a/", VAD = HF + "silero-vad/resolve/main/onnx/model.onnx";
const WEIGHTS = SV + "onnx/model_q4.onnx", WEIGHTS_SIZE = 150763429;
const SR = 16000, HOP = 512, CTX = 64;
const PREROLL = 10 * HOP, END_SILENCE = 0.35 * SR, DECODE_EVERY = 0.3 * SR, MAX_SEGMENT = 12 * SR;

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;

let phone = false; // longer audio means more GPU memory (12 s: 320 MB, 8 s: 265 MB), so phones cut earlier
let live = true, held = []; // recording mode holds segments until stop
let model, vad, vadState, vadCtx, langs = ["zh", "en"], queue = [], pumping = false, flush = false;
let voiced = 0; // frames with speech in `buf`: breaths, clicks and leftovers of a finished clause have few
const MIN_VOICED = 6; // 0.2 s
const setSpeaking = (on) => { if (speaking !== on) postMessage({ type: "speech", on }); speaking = on; };
let rest, buf, speaking, hot, silence, decodedAt, previous, clock; // clock = samples consumed so far

function reset() {
  vadState = new ort.Tensor("float32", new Float32Array(256), [2, 1, 128]);
  vadCtx = new Float32Array(CTX);
  rest = new Float32Array(0); buf = new Float32Array(0);
  setSpeaking(false); voiced = 0; hot = silence = decodedAt = clock = 0; previous = ""; queue = []; flush = false;
}
const concat = (a, b) => { const o = new Float32Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };

async function init({ threads, base, phone: small }) {
  phone = small;
  ort.env.wasm.numThreads = threads;
  const progress = (url, loaded, total) => postMessage({ type: "progress", url, loaded, total });
  const json = async (f) => JSON.parse(new TextDecoder().decode(await fetchCached(SV + f)));
  // The graph is ours (scripts/split-asr-graph.mjs) and points into the original file, pinned above, for its weights.
  // That lets WebGPU take them directly: 50 MB of WASM memory instead of 400.
  const openWeights = () => openStored(WEIGHTS, "sensevoice-4467dde-q4.onnx", WEIGHTS_SIZE, progress).catch(async (e) => {
    if (!e.unsupported) throw e; // private mode, a second tab or an old browser: keep it in memory instead
    console.warn("No private file system, loading the speech model into memory", e);
    return { data: await fetchCached(WEIGHTS, progress), close() {} };
  });
  let [prep, config, tok, weights, vadBytes, graph] = await Promise.all([
    json("preprocessor_config.json"), json("config.json"), json("tokenizer.json"),
    openWeights(), fetchCached(VAD, progress), fetchCached(base + "asr/sensevoice-q4.graph.onnx"),
  ]);
  vad = await ort.InferenceSession.create(vadBytes, { executionProviders: ["wasm"] });
  const create = (ep) => ort.InferenceSession.create(graph, { executionProviders: [ep], externalData: [{ path: "weights", data: weights.data }] });
  postMessage({ type: "stage", text: "正在啟動語音辨識…" });
  let session, device = "wasm";
  if (await navigator.gpu?.requestAdapter().catch(() => null)) {
    try {
      session = await create("webgpu");
      await new SenseVoice(ort, session, prep, config, tok).transcribe(new Float32Array(SR), langs); // compile shaders
      device = "webgpu";
    } catch (e) { console.warn("SenseVoice WebGPU failed, using WASM", e); session = null; }
  }
  session ??= await create("wasm");
  weights.close();
  weights = graph = null;
  model = new SenseVoice(ort, session, prep, config, tok);
  reset();
  postMessage({ type: "ready", device });
}

async function speechProb(frame) {
  const x = concat(vadCtx, frame);
  vadCtx = frame.slice(-CTX);
  const r = await vad.run({ input: new ort.Tensor("float32", x, [1, x.length]), state: vadState, sr: new ort.Tensor("int64", [BigInt(SR)], []) });
  vadState = r.stateN;
  return r.output.data[0];
}

function commit(text, lang, start, end) {
  if (/[\p{L}\p{N}]/u.test(text)) {
    const last = held.at(-1);
    if (live) postMessage({ type: "final", text, lang, start, end });
    else if (last?.lang === lang) { last.text += (lang === "zh" || lang === "ja" ? "" : " ") + text; last.end = end; }
    else held.push({ text, lang, start, end });
  }
  previous = "";
}

const partial = (text, lang, start, ms) =>
  postMessage({ type: "partial", text: held.map((h) => h.text).join(" ") + text, lang: held.at(-1)?.lang ?? lang, start, end: clock, ms });

async function decode(final) {
  const start = clock - buf.length, t = performance.now();
  if (final && voiced < MIN_VOICED) { buf = new Float32Array(0); decodedAt = voiced = 0; previous = ""; partial("", langs[0], start, 0); return; }
  const r = await model.transcribe(buf, langs);
  const ms = performance.now() - t;
  if (final) { commit(r.text, r.lang, start, clock - silence); buf = new Float32Array(0); decodedAt = voiced = 0; partial("", r.lang, start, ms); return; }
  const c = (live || (phone && buf.length > 5 * SR)) && stableClause(r.tokens, previous);
  if (c) {
    commit(c.text, r.lang, start, start + c.cut);
    voiced = Math.max(0, Math.round(voiced * (1 - c.cut / buf.length)) - 2); // roughly what is left after the cut
    buf = buf.slice(c.cut);
    r.text = r.text.slice(c.text.length).trim();
  }
  previous = r.text;
  decodedAt = buf.length;
  partial(r.text, r.lang, clock - buf.length, ms);
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length || flush) {
      while (queue.length) {
        rest = concat(rest, queue.shift());
        while (rest.length >= HOP) {
          const frame = rest.slice(0, HOP);
          rest = rest.slice(HOP);
          const p = await speechProb(frame);
          clock += HOP;
          buf = concat(buf, frame);
          if (!speaking) {
            hot = p > 0.5 ? hot + 1 : 0;
            if (hot >= 3) { setSpeaking(true); voiced = hot; silence = 0; decodedAt = 0; previous = ""; }
            else if (buf.length > PREROLL) buf = buf.slice(-PREROLL);
          } else {
            silence = p < 0.35 ? silence + HOP : 0;
            if (p > 0.5) voiced++;
            if (silence >= (live ? END_SILENCE : 0.8 * SR)) { await decode(true); setSpeaking(false); hot = 0; }
            else if (buf.length >= (phone ? 8 * SR : live ? MAX_SEGMENT : 25 * SR)) { await decode(true); }
          }
        }
      }
      if (flush) { flush = false; if (speaking) await decode(true); for (const h of held) postMessage({ type: "final", ...h }); postMessage({ type: "flushed", empty: !held.length }); held = []; reset(); }
      else if (speaking && buf.length - decodedAt >= (!live ? SR : phone ? 0.5 * SR : DECODE_EVERY)) await decode(false);
    }
  } finally { pumping = false; }
}

const fail = (e) => postMessage({ type: "error", message: String(e?.message ?? e) });
onmessage = ({ data: m }) => {
  if (m.type === "init") init(m).catch(fail);
  else if (m.type === "config") ({ langs, live } = m);
  else if (m.type === "audio") { queue.push(m.pcm); pump().catch(fail); }
  else if (m.type === "stop") { flush = true; pump().catch(fail); }
};
