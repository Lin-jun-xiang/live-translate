import { Converter } from "opencc-js/cn2t";
import { isEcho } from "./echo.js";
import { createFace } from "./face.js";
import { createOrb } from "./orb.js";

const $ = (id) => document.getElementById(id);
const LANGS = { zh: "中文", en: "English", ja: "日本語", ko: "한국어" };
const BCP = { zh: "zh-Hant", en: "en", ja: "ja", ko: "ko" };
const toTW = Converter({ from: "cn", to: "twp" });
const zhTW = (text, lang) => (lang === "zh" ? toTW(text) : text);

for (const [k, v] of Object.entries(LANGS)) for (const id of ["a", "b"]) $(id).add(new Option(v, k));
$("a").value = localStorage.a ?? "zh"; $("b").value = localStorage.b ?? "en";

const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const phone = ios || /Android/i.test(navigator.userAgent);
const threads = phone || !crossOriginIsolated ? 1 : Math.min(4, navigator.hardwareConcurrency || 1); // every thread loads the engine again

// ---------- workers ----------
let asr = newAsr();
function newAsr() { return new Worker(new URL("./asr-worker.js", import.meta.url), { type: "module" }); }
const mt = new Worker(new URL("./mt-worker.js", import.meta.url), { type: "module" });
let tts = new Worker("./tts-worker.js");
const files = new Map();
let loading = false;
function progress({ url, loaded, total }) {
  if (!loading) return; // late messages must not cover an error
  files.set(url, [loaded, total]);
  let a = 0, b = 0;
  for (const [l, t] of files.values()) { a += l; b += t; }
  $("bar").hidden = false; $("bar").value = b ? a / b : 0;
  status(`下載模型中 ${(a / 1e6).toFixed(0)} / ${(b / 1e6).toFixed(0)} MB`);
}
const stage = ({ text }) => { if (loading) { $("bar").hidden = true; status(text); } };
const status = (text, error = false) => { $("status").textContent = text; $("status").classList.toggle("error", error); };
/** Send a request and resolve when the worker answers `ready`. */
const ask = (w, msg) => new Promise((ok, no) => {
  const h = ({ data }) => {
    if (data.type === "ready") { w.removeEventListener("message", h); ok(data); }
    else if (data.type === "error" && data.id === undefined) { w.removeEventListener("message", h); no(new Error(data.message)); }
  };
  w.addEventListener("message", h); w.addEventListener("error", (e) => no(new Error(e.message || "背景程式載入失敗")), { once: true }); w.postMessage(msg);
});

// ---------- translation engines ----------
const hasF16 = await navigator.gpu?.requestAdapter().then((x) => x?.features.has("shader-f16")).catch(() => false);
const chrome = new Map(); // "zh>en" -> Translator
async function refreshEngines() {
  const a = $("a").value, b = $("b").value, keep = $("engine").value || localStorage.engine;
  const list = [["bergamot", "Firefox 離線翻譯（約 70–140 MB）"]];
  if ("Translator" in self) {
    const ok = await Promise.all([[a, b], [b, a]].map(([s, t]) => Translator.availability({ sourceLanguage: BCP[s], targetLanguage: BCP[t] }).catch(() => "unavailable")));
    if (!ok.includes("unavailable")) list.unshift(["chrome", "Chrome 內建翻譯（建議）"]);
  }
  if (hasF16 && !phone) list.push(["hymt", "高品質（Hy-MT3，約 1.1 GB，需獨立顯卡）"]);
  $("engine").replaceChildren(...list.map(([v, l]) => new Option(l, v)));
  if (list.some(([v]) => v === keep)) $("engine").value = keep;
}
/**
 * Chrome only lets a click start a language-pack download, so call this before any await in the click handler.
 * One click covers one download; a first-time pair needs two, hence `again`.
 */
async function openChromeTranslators(a, b) {
  const before = chrome.size;
  const results = await Promise.allSettled([[a, b], [b, a]].map(async ([s, t]) => {
    if (!chrome.has(s + ">" + t)) chrome.set(s + ">" + t, await Translator.create({ sourceLanguage: BCP[s], targetLanguage: BCP[t] }));
  }));
  const failed = results.find((x) => x.status === "rejected")?.reason;
  if (failed?.name === "NotAllowedError" && chrome.size > before) return "again";
  if (failed) throw failed;
  return "ready";
}
/** Resolves to the engine actually in use. */
async function loadEngine(engine, a, b, opening) {
  if (engine === "chrome") {
    try { return (await opening) === "again" ? "again" : engine; } catch (e) { console.warn("Chrome translator unavailable, using Bergamot", e); engine = "bergamot"; }
  }
  await ask(mt, { type: "load", engine, a, b, base: new URL("./mt/", location.href).href, single: phone });
  return engine;
}

// ---------- pipeline: clause -> translate -> speak ----------
const turns = new Map(), played = [];
let nextId = 0, cfg = null, micStart = 0;
let heard = ""; // language of the previous partial
const history = []; // every turn on screen, for the face-to-face view
const partial = Object.assign(document.createElement("p"), { id: "partial" });
const wall = (sample) => micStart + sample / 16; // audio clock -> performance.now()
const heardOurselves = ({ text, lang, start, end }) => isEcho(zhTW(text, lang), wall(start), wall(end), played);

/** SenseVoice writes "eleven thirty" as "1130", which gets translated as a year. */
const fixTimes = (text, lang) => (lang === "en" ? text.replace(/\b(at|by|until|till|before|after) (1[0-2]|[1-9])([0-5]\d)\b/gi, "$1 $2:$3") : text);

function onFinal(m) {
  if (cfg.live && heardOurselves(m)) return;
  const from = m.lang, to = from === cfg.a ? cfg.b : cfg.a, id = nextId++, el = document.createElement("article");
  const text = fixTimes(zhTW(m.text, from), from);
  el.className = "turn";
  el.innerHTML = '<p class="src"></p><p class="dst">…</p><p class="meta"><span></span> <span class="lag"></span></p>';
  const [src, dst, meta] = el.children;
  src.textContent = text; src.lang = BCP[from]; dst.lang = BCP[to];
  meta.firstChild.textContent = `${LANGS[from]} → ${LANGS[to]}`;
  $("log").insertBefore(el, partial);
  const item = { from, to, src: text };
  history.push(item);
  document.body.classList.add("turns");
  turns.set(id, { el, item, to, since: cfg.live ? wall(m.end) : stoppedAt });
  scroll();
  if (cfg.engine === "chrome") {
    const t = performance.now();
    chrome.get(from + ">" + to).translate(text).then((r) => onTranslated({ id, text: r, ms: performance.now() - t }), (e) => onError({ id, message: e.message }));
  } else mt.postMessage({ type: "translate", engine: cfg.engine, id, text, from, to });
}
function onTranslated({ id, text, ms }) {
  const turn = turns.get(id);
  if (!/[\p{L}\p{N}]/u.test(text)) return onError({ id, message: "翻譯不出來，請換個說法" });
  turn.text = zhTW(text, turn.to); turn.mt = ms;
  turn.el.children[1].textContent = turn.item.dst = turn.text;
  scroll();
  // Catch up when speech output lags behind the speaker.
  const backlog = playHead - outCtx.currentTime;
  tts.postMessage({ type: "speak", id, text: turn.text, lang: turn.to, spk: +$("voice").value, speed: backlog > 3 ? 1.35 : backlog > 1.5 ? 1.2 : 1.05 });
}
function onError({ id, message }) {
  const turn = turns.get(id);
  if (turn) { turn.el.children[1].textContent = `（${message}）`; turn.item.failed = !turn.item.dst; turns.delete(id); drawFace(); } else status(message, true);
}
const scroll = () => { const m = $("log").parentElement; m.scrollTop = m.scrollHeight; drawFace(); };

const onAsr = ({ data }) => {
  if (data.type === "progress") progress(data);
  else if (data.type === "stage") stage(data);
  else if (data.type === "partial") {
    const show = cfg && data.text && !(cfg.live && heardOurselves(data));
    partial.textContent = show ? zhTW(data.text, data.lang) : "";
    partial.lang = show ? data.lang : "";
    if (show && phone && cfg.engine === "bergamot") {
      if (data.lang === heard) mt.postMessage({ type: "prepare", from: heard, to: heard === cfg.a ? cfg.b : cfg.a }); // same language twice: get ready
      heard = data.lang;
    }
    scroll();
  }
  else if (data.type === "speech") onSpeech(data.on);
  else if (data.type === "final") onFinal(data);
  else if (data.type === "flushed") { partial.textContent = ""; finishing = false; drawFace(); if (!cfg.live) status(data.empty ? "沒有聽到說話，請再試一次" : ""); }
  else if (data.type === "error") onError(data);
};
asr.onmessage = onAsr;
mt.onmessage = ({ data }) => { if (data.type === "stage") stage(data); else if (data.type === "progress") progress(data); else if (data.type === "result") onTranslated(data); else if (data.type === "error") onError(data); };
const onTts = ({ data }) => { if (data.type === "audio") play(data); else if (data.type === "error") onError(data); };
tts.onmessage = onTts;

// ---------- playback ----------
let outCtx = null, speaker = null, playHead = 0, stoppedAt = 0;
const sounding = new Set();
/** A new recording interrupts whatever is still being read out. */
function stopPlayback() { waiting.length = 0; for (const n of sounding) n.stop(); playHead = 0; played.length = 0; }
const isPlaying = (tailMs) => outCtx && playHead + tailMs / 1000 > outCtx.currentTime;
// Taking turns (default on phones, whose browsers barely cancel their own loudspeaker): the microphone is off while
// a translation is read out, so reading waits until the speaker has really finished.
const PAUSE = 600; // ms after the end of a segment (which itself needs 0.35 s of silence)
const waiting = [];
let talking = false, quietAt = 0, timer = 0;
const takingTurns = () => $("half").checked && cfg.live && mic;
/** True while the loudspeaker, or its echo in the room, can still be heard. */
const micOff = () => takingTurns() && isPlaying(450 + 1000 * (outCtx.outputLatency || outCtx.baseLatency || 0));
function onSpeech(on) { talking = on; if (!on) { quietAt = performance.now(); release(); } }
function release() {
  clearTimeout(timer);
  if (!waiting.length || (takingTurns() && talking)) return;
  const wait = takingTurns() ? quietAt + PAUSE - performance.now() : 0;
  if (wait > 0) timer = setTimeout(release, wait); else for (const x of waiting.splice(0)) playNow(x);
}
function play(x) { waiting.push(x); release(); }
function playNow({ id, pcm, ms }) {
  if (!pcm.length) { turns.delete(id); return; } // nothing pronounceable: the text is still on screen
  const turn = turns.get(id), buffer = outCtx.createBuffer(1, pcm.length, 24000), node = outCtx.createBufferSource();
  buffer.copyToChannel(pcm, 0);
  node.buffer = buffer; node.connect(speaker);
  const at = Math.max(outCtx.currentTime + 0.01, playHead), wait = (at - outCtx.currentTime) * 1000, from = performance.now() + wait;
  node.start(at);
  sounding.add(node);
  playHead = at + buffer.duration;
  played.push({ text: turn.text, from, to: from + buffer.duration * 1000 });
  if (played.length > 20) played.shift();
  const lag = turn.el.querySelector(".lag");
  lag.textContent = `· ${((from - turn.since) / 1000).toFixed(1)} 秒`;
  lag.title = `翻譯 ${turn.mt.toFixed(0)} ms，語音 ${ms.toFixed(0)} ms，排隊 ${wait.toFixed(0)} ms`;
  const mark = (on) => { turn.el.classList.toggle("playing", on); turn.item.playing = on; drawFace(); };
  const begin = setTimeout(mark, wait, true);
  node.onended = () => { clearTimeout(begin); sounding.delete(node); mark(false); turns.delete(id); };
}

// ---------- microphone ----------
const LOCKED = ["a", "b", "engine", "wipe"], modes = [...document.querySelectorAll("[name=mode]")];
const isLive = () => modes[0].checked;
/** The orb and the button below it do the same thing. */
const triggers = [$("mic"), $("action")];
const label = (text) => { $("micLabel").textContent = text; $("mic").setAttribute("aria-label", text); };
const enable = (on) => { for (const t of triggers) t.disabled = !on; };
const pressed = (on) => { for (const t of triggers) t.setAttribute("aria-pressed", on); };
const idleLabel = () => { label(isLive() ? "開始翻譯" : "開始錄音"); $("hint").textContent = isLive() ? "雙方直接說話，邊聽邊唸出翻譯。" : "說完再按一次，才唸出翻譯。"; };
const lock = (on) => { for (const el of [...LOCKED.map($), ...modes]) el.disabled = on; };
if (localStorage.mode === "record") modes[1].checked = true;
for (const m of modes) m.onchange = () => { localStorage.mode = m.value; idleLabel(); };
idleLabel();

let mic = null, asrReady = null, ttsReady = null;
// Each engine starts once. A failed one is thrown away with its memory, so trying again cannot pile up copies.
const root = new URL("./", location.href).href;
function loadAsr() {
  asrReady ??= ask(asr, { type: "init", threads, base: root, phone });
  asrReady.catch(() => { asrReady = null; asr.terminate(); asr = newAsr(); asr.onmessage = onAsr; });
  return asrReady;
}
function loadTts() {
  ttsReady ??= (stage({ text: "正在啟動語音合成…" }), ask(tts, { type: "init", threads }));
  ttsReady.catch(() => { ttsReady = null; tts.terminate(); tts = new Worker("./tts-worker.js"); tts.onmessage = onTts; });
  return ttsReady;
}
async function loadCore() {
  if (!phone) return Promise.all([loadAsr(), loadTts()]);
  const info = await loadAsr(); // phones: one at a time, for a lower peak
  return [info, await loadTts()];
}
async function start() {
  if (!outCtx) {
    outCtx = new AudioContext({ latencyHint: "interactive" });
    speaker = outCtx.createAnalyser(); // everything spoken passes through, so the orb can follow it
    speaker.fftSize = 1024;
    speaker.connect(outCtx.destination);
  }
  outCtx.resume();
  const a = $("a").value, b = $("b").value, want = $("engine").value;
  const opening = want === "chrome" ? openChromeTranslators(a, b) : null;
  opening?.catch(() => {}); // handled in loadEngine
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear the models
  enable(false); $("bar").hidden = false; status(localStorage.loaded ? "載入模型中（已下載過）…" : "準備模型中…");
  loading = true;
  sessionStorage.busy = 1;
  stopPlayback();
  const ctx = new AudioContext({ sampleRate: 16000 }); // iPhones only let a tap start audio, so before any await
  ctx.resume();
  let stream;
  try {
    // Ask for the mic first: there is no point downloading models if it is denied.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const [[info], engine] = phone
      ? [await loadCore(), await loadEngine(want, a, b, opening)]
      : await Promise.all([loadCore(), loadEngine(want, a, b, opening)]);
    if (engine === "again") {
      ctx.close();
      stream.getTracks().forEach((t) => t.stop());
      status("第一個語言包已就緒，請再按一次以下載另一個方向（只需一次）");
      loading = false; enable(true); $("bar").hidden = true;
      return;
    }
    cfg = { a, b, engine, live: isLive() };
    Object.assign(localStorage, { a, b, engine: want, loaded: 1 });
    asr.postMessage({ type: "config", langs: [a, b], live: cfg.live });
    await ctx.audioWorklet.addModule("./mic-worklet.js");
    const node = new AudioWorkletNode(ctx, "mic", { numberOfOutputs: 0 });
    let first = true;
    node.port.onmessage = ({ data }) => {
      if (first) { micStart = performance.now() - data.length / 16; first = false; }
      if (micOff()) data = new Float32Array(data.length);
      asr.postMessage({ type: "audio", pcm: data }, [data.buffer]);
    };
    const input = ctx.createMediaStreamSource(stream), meter = ctx.createAnalyser();
    meter.fftSize = 512;
    input.connect(node); input.connect(meter);
    mic = { ctx, stream, meter, lock: await navigator.wakeLock?.request("screen").catch(() => null) };
    document.body.classList.add("talk");
    $("log").append(partial);
    listeningText = cfg.live ? `聆聽中，${LANGS[a]}、${LANGS[b]} 都可以說` : "錄音中，說完再按一次";
    status(listeningText);
    $("status").title = `辨識：${info.device}，翻譯：${engine}`;
    pressed(true); label(cfg.live ? "停止" : "結束並翻譯");
    lock(true);
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop());
    ctx.close();
    status(e.name === "NotAllowedError" ? "沒有麥克風權限，請在瀏覽器網址列允許後再試。" : /memory/i.test(e.message) ? `裝置記憶體不足（${e.message}）。請關閉其他分頁和 App 後重新整理再試。` : `啟動失敗：${e.message}`, true);
  }
  loading = false;
  if (!mic) delete sessionStorage.busy;
  enable(true); $("bar").hidden = true;
}
function stop() {
  delete sessionStorage.busy;
  stoppedAt = performance.now();
  mic.stream.getTracks().forEach((t) => t.stop()); mic.ctx.close(); mic.lock?.release(); mic = null;
  asr.postMessage({ type: "stop" });
  talking = false; release();
  finishing = true;
  status(cfg.live ? "已停止" : "翻譯中…");
  pressed(false); idleLabel();
  lock(false);
}
for (const t of triggers) t.onclick = () => (mic ? stop() : start());
$("settings").onclick = () => {
  const open = $("panel").hidden;
  $("panel").hidden = !open; $("settings").setAttribute("aria-expanded", open);
  if (open) showStored();
};
async function showStored() {
  const used = (await navigator.storage?.estimate?.().catch(() => null))?.usage;
  $("stored").textContent = used === undefined ? "這個瀏覽器不提供用量" : `約 ${(used / 1e6).toFixed(0)} MB，存在瀏覽器裡，每個檔案只存一份`;
}
$("wipe").onclick = async () => {
  if (!confirm("要刪除已下載的模型嗎？下次使用時需要重新下載。")) return;
  for (const w of [asr, mt, tts]) w.terminate(); // they may still hold the files
  await Promise.all((await caches.keys().catch(() => [])).map((k) => caches.delete(k)));
  try {
    const dir = await navigator.storage.getDirectory();
    for await (const name of dir.keys()) await dir.removeEntry(name);
  } catch (e) { console.warn("private file system", e); }
  delete localStorage.loaded;
  location.reload();
};
$("clear").onclick = () => {
  stopPlayback();
  for (const el of $("log").querySelectorAll(".turn")) el.remove();
  history.length = 0;
  document.body.classList.remove("turns");
  drawFace();
  if (!mic) { document.body.classList.remove("talk"); status(""); }
};
$("first").hidden = !!localStorage.loaded;
// Phones that run out of memory silently reload the page. Say so instead of looking as if nothing happened.
if (sessionStorage.busy) {
  delete sessionStorage.busy;
  status("剛才網頁被系統重新載入，可能是記憶體不足。請關閉其他分頁和 App 再試，已下載的部分會保留。", true);
}
addEventListener("pagehide", () => { delete sessionStorage.busy; });

// ---------- face to face ----------
const face = createFace([...document.querySelectorAll("#face .half")], LANGS, BCP);
const sides = () => [$("b").value, $("a").value]; // upper half, lower half
function drawFace() {
  if (!$("face").hidden) face.draw(sides(), history, partial.textContent ? { lang: partial.lang, text: partial.textContent } : null);
}
function faceStatus() {
  if ($("face").hidden) return;
  const text = $("status").textContent, error = $("status").classList.contains("error");
  const state = loading ? "loading" : mic ? (micOff() ? "speaking" : cfg.live ? "listening" : "recording")
    : finishing || turns.size ? (isPlaying(0) ? "speaking" : "thinking") : "idle";
  face.status(sides(), state, loading || error || (state === "idle" && text !== "已停止") ? text || (localStorage.loaded ? "" : $("first").textContent) : "", error);
}
function showFace(on) {
  document.body.classList.toggle("facing", on);
  $("face").hidden = !on;
  (on ? $("middle") : $("stage")).prepend($("mic")); // the same orb moves between the two views
  if (on) { drawFace(); faceStatus(); } else scroll();
}
// The phone's back gesture leaves this view instead of the page.
$("faceOn").onclick = () => { window.history.pushState({ face: true }, ""); showFace(true); };
$("faceOff").onclick = () => window.history.back();
$("faceClear").onclick = () => $("clear").click();
addEventListener("popstate", (e) => showFace(!!e.state?.face));

// ---------- orb ----------
let listeningText = "", wasOff = false;
if (localStorage.half ?? (phone ? "1" : "")) $("half").checked = true;
$("half").onchange = () => { localStorage.half = $("half").checked ? "1" : ""; release(); };
setInterval(() => { // tell people when it is their turn
  faceStatus();
  if (!mic) { wasOff = false; return; }
  const off = micOff();
  if (off !== wasOff) status(off ? "播放翻譯中，請稍候再說" : listeningText);
  wasOff = off;
}, 100);
let finishing = false; // stopped, but the last words are still being recognised
const samples = new Float32Array(1024);
function loudness(analyser) {
  if (!analyser) return 0;
  const x = samples.subarray(0, analyser.fftSize);
  analyser.getFloatTimeDomainData(x);
  let sum = 0;
  for (const v of x) sum += v * v;
  const db = 10 * Math.log10(sum / x.length + 1e-10);
  return Math.min(1, Math.max(0, (db + 50) / 38)); // -50 dB (room noise) .. -12 dB (loud speech)
}
function orbState() {
  if (loading) return "thinking";
  if (isPlaying(0)) return "speaking";
  // While live, a voice in the mic matters more than a translation in flight.
  if ((turns.size || finishing) && !(mic && loudness(mic.meter) > 0.35)) return "thinking";
  return mic ? "listening" : "idle";
}
if (window.history.state?.face) showFace(true); // the page was reloaded in this view
const drawn = createOrb($("orb"), orbState, (s) => (s === "speaking" ? loudness(speaker) : s === "listening" ? loudness(mic?.meter) : 0));
$("mic").classList.toggle("flat", !drawn);

// ---------- language selection ----------
let last = { a: $("a").value, b: $("b").value };
for (const [id, other] of [["a", "b"], ["b", "a"]]) $(id).onchange = () => {
  if ($(id).value === $(other).value) $(other).value = last[id];
  last = { a: $("a").value, b: $("b").value };
  refreshEngines();
};
await refreshEngines();
if (localStorage.loaded && !phone) loadCore().catch(() => {}); // returning visitor: warm up before the first tap
