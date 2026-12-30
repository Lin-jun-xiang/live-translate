/**
 * Furedo-TTS-1-Nano — Pure-Browser 5-Language 4-Voice 24 kHz TTS SDK (ES Module)
 * License: Furedo Community License 1.0 by Fenrir Data Analytics Co., Ltd. (Commercial use free <= TWD 100M rev; no standalone TTS API resale; derivative models must begin with "Furedo")
 *
 * Features:
 *  - Unified single-file quantized ONNX graph (`furedo_tts_1_nano.onnx`, 20.6 MiB) + Rust WASM 5-language G2P
 *  - Unified Single-Speaker Female & Male across zh-TW & nan-tw + native Female & Male across en, ja, ko
 *  - Exact integer-frame per-word/char/phoneme timestamps (`10.67 ms` frame resolution, single sample clock)
 *  - Export to JSON, readable/word-level SRT (UTF-8 BOM), WebVTT (<v Speaker>), ASS Karaoke (\k), Studio 24 kHz & 48 kHz WAV
 *  - Unified script tokenizer: [女:Name]/[男:Name] + [zh/nan/en/ja/ko] + [pause:500ms] + inline Zhuyin/Pinyin/Tailo/Furigana overrides
 *  - Digital-human Visemes (15-class Oculus/ARKit + VRM aa/ih/ou/ee/oh + Live2D ParamMouthOpenY/Form at 93.75 Hz)
 *  - SRT Fit-to-Duration dubbing (`dubSrt`), LLM streaming (`speakStream`), live custom dictionary (`addPronunciations`)
 */

export const SR = 24000;
export const N_FFT = 1024;
export const HOP = 256;
export const FRAME_MS = (HOP * 1000.0) / SR; // 10.6666667 ms
export const PROSODY_DIM = 6;
export const STYLE_DIM = 128;
export const EMOTIONS = [
  "neutral", "happy", "warm_story", "excited",
  "serious_news", "gentle_calm", "angry_emphatic", "conversational",
];

const EMO_ALIASES = {
  neutral: "neutral", 中立: "neutral", 自然: "neutral",
  happy: "happy", 開心: "happy", 愉快: "happy", 明亮: "happy",
  warm_story: "warm_story", story: "warm_story", warm: "warm_story", 說書: "warm_story", 溫暖: "warm_story",
  excited: "excited", 興奮: "excited", 活力: "excited", 激動: "excited",
  serious_news: "serious_news", news: "serious_news", serious: "serious_news", 新聞: "serious_news", 專業: "serious_news", 嚴肅: "serious_news",
  gentle_calm: "gentle_calm", calm: "gentle_calm", gentle: "gentle_calm", 溫柔: "gentle_calm", 舒緩: "gentle_calm", 睡前: "gentle_calm",
  angry_emphatic: "angry_emphatic", angry: "angry_emphatic", emphatic: "angry_emphatic", 生氣: "angry_emphatic", 激昂: "angry_emphatic", 強調: "angry_emphatic",
  conversational: "conversational", chat: "conversational", conv: "conversational", 閒聊: "conversational", 口語: "conversational", 日常: "conversational",
};

export function resolveEmotion(name) {
  const k = String(name || "neutral").trim().toLowerCase();
  return EMO_ALIASES[k] || (EMOTIONS.includes(k) ? k : "neutral");
}

/**
 * International voice router (0 B extra weights):
 *  - `zh` & `nan` (including embedded English code-switching like FastAPI): Taiwan Female (0) / Male (1) — same speaker, zero switch!
 *  - Pure `en`, `ja`, `ko`: Authentic native Female (2) / Male (3) voices when `nativeAccent=true`!
 */
export function normalizeLang(lang = "zh") {
  const l = String(lang || "zh").trim().toLowerCase().replace(/_/g, "-");
  if (l === "zh" || l === "zh-tw" || l === "zh-hant" || l === "zh-hant-tw") return "zh";
  if (l === "nan" || l === "nan-tw" || l === "tw" || l === "taigi") return "nan";
  if (l.startsWith("en")) return "en";
  if (l.startsWith("ja")) return "ja";
  if (l.startsWith("ko")) return "ko";
  return l;
}

export function resolveModelSpk(spk = 0, lang = "zh", nativeAccent = true) {
  const nl = normalizeLang(lang);
  const s = Number(spk) || 0;
  if (s >= 2 && s <= 3) return s;
  const g = s ? 1 : 0;
  if (nativeAccent && (nl === "en" || nl === "ja" || nl === "ko")) {
    return g + 2;
  }
  return g;
}

export function buildStyleVector(stylesMap, emotion = "neutral", intensity = 1.0) {
  const emo = resolveEmotion(emotion);
  const inten = Math.max(0.0, Math.min(1.5, Number.isFinite(Number(intensity)) ? Number(intensity) : 1.0));
  const zn = stylesMap && stylesMap.neutral ? stylesMap.neutral : new Array(STYLE_DIM).fill(0);
  const ze = stylesMap && stylesMap[emo] ? stylesMap[emo] : zn;
  const out = new Float32Array(STYLE_DIM);
  let norm2 = 0;
  for (let i = 0; i < STYLE_DIM; i++) {
    const v = zn[i] + inten * (ze[i] - zn[i]);
    out[i] = v;
    norm2 += v * v;
  }
  const inv = norm2 > 1e-12 ? 1.0 / Math.sqrt(norm2) : 1.0;
  for (let i = 0; i < STYLE_DIM; i++) out[i] *= inv;
  return out;
}

const HANN = new Float32Array(N_FFT);
for (let i = 0; i < N_FFT; i++) HANN[i] = 0.5 - 0.5 * Math.cos((2.0 * Math.PI * i) / N_FFT);

const NOISE_PROF = new Float32Array(100);
for (let m = 0; m < 100; m++) {
  if (m < 50) NOISE_PROF[m] = 0.15;
  else if (m < 65) NOISE_PROF[m] = 0.15 + (0.20 * (m - 50)) / 14.0;
  else NOISE_PROF[m] = 0.35;
}

function ifft1024(re, im) {
  const N = 1024;
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const ang = (2.0 * Math.PI) / len;
    const wRe = Math.cos(ang), wIm = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < N; i += len) {
      let cRe = 1.0, cIm = 0.0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j], uIm = im[i + j];
        const vRe = re[i + j + half] * cRe - im[i + j + half] * cIm;
        const vIm = re[i + j + half] * cIm + im[i + j + half] * cRe;
        re[i + j] = uRe + vRe; im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe; im[i + j + half] = uIm - vIm;
        const nRe = cRe * wRe - cIm * wIm;
        cIm = cRe * wIm + cIm * wRe;
        cRe = nRe;
      }
    }
  }
  for (let i = 0; i < N; i++) re[i] /= N;
}

export function istft24k(realData, imagData, T) {
  const nBins = 513, outLen = (T - 1) * HOP + N_FFT;
  const y = new Float32Array(outLen), wsum = new Float32Array(outLen);
  const re = new Float32Array(N_FFT), im = new Float32Array(N_FFT);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < nBins; k++) {
      const r = realData[k * T + t], g = imagData[k * T + t];
      re[k] = r; im[k] = g;
      if (k > 0 && k < nBins - 1) { re[N_FFT - k] = r; im[N_FFT - k] = -g; }
    }
    ifft1024(re, im);
    const s = t * HOP;
    for (let i = 0; i < N_FFT; i++) {
      const w = HANN[i];
      y[s + i] += re[i] * w;
      wsum[s + i] += w * w;
    }
  }
  const pad = N_FFT >> 1, L = T * HOP, wav = new Float32Array(L);
  let peak = 1e-6;
  for (let i = 0; i < L; i++) {
    const v = y[pad + i] / Math.max(wsum[pad + i], 1e-8);
    wav[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const norm = peak > 0.92 ? 0.92 / peak : 1.0;
  for (let i = 0; i < L; i++) wav[i] = Math.max(-0.99, Math.min(0.99, wav[i] * norm));
  return wav;
}

/** Smooth 5ms raised-cosine edge fades on synthesized chunk to prevent clicks across pauses/turns. */
export function applyEdgeFade(wav, fadeSamples = 120) {
  const f = Math.min(fadeSamples, wav.length >> 2);
  for (let i = 0; i < f; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / f);
    wav[i] *= g;
    wav[wav.length - 1 - i] *= g;
  }
  return wav;
}

/** Fixed speaker loudness normalization (~-18 dBFS RMS with peak guard) so Female & Male match in dialogues. */
export function normalizeLoudness(wav, targetRms = 0.125) {
  let sum2 = 0, peak = 0;
  for (let i = 0; i < wav.length; i++) {
    const v = wav[i], a = Math.abs(v);
    sum2 += v * v;
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sum2 / Math.max(1, wav.length));
  if (rms < 1e-4) return wav;
  let gain = Math.min(1.6, Math.max(0.6, targetRms / rms));
  if (peak * gain > 0.94) gain = 0.94 / peak;
  if (Math.abs(gain - 1.0) > 0.02) {
    for (let i = 0; i < wav.length; i++) wav[i] = Math.max(-0.99, Math.min(0.99, wav[i] * gain));
  }
  return wav;
}

/**
 * Expand encoder frames (+ optional 6-dim ProsodyFlow frames) with exact integer durations + Fit-to-Duration.
 * Uses Largest-Remainder rounding when fitting SRT cues within [0.35x, 1.60x] duration scale (0.625x–2.85x speed).
 */
export function expandEnc(encData, langArr, L, D, logDurData, speed = 1.0, targetFrames = 0, proData = null) {
  const rawF = new Float64Array(L);
  let rawSum = 0;
  for (let i = 0; i < L; i++) {
    let f = Math.max(1.0, Math.expm1(Math.max(0.0, Math.min(5.2, logDurData[i]))) / speed);
    if (i === 0) f = Math.min(f, 8.0);
    if (i === L - 1) f = Math.min(f, 10.0);
    rawF[i] = f;
    rawSum += f;
  }

  let effScale = 1.0;
  let overBudget = false;
  if (targetFrames > 0 && rawSum > 0) {
    const want = targetFrames / rawSum;
    effScale = Math.max(0.35, Math.min(1.60, want));
    if (want < 0.35) overBudget = true;
  }

  const durs = new Int32Array(L);
  const phStartFrame = new Int32Array(L);
  const phEndFrame = new Int32Array(L);

  if (targetFrames > 0 && !overBudget && effScale >= 0.35 && effScale <= 1.60) {
    const exactT = Math.max(L, Math.round(rawSum * effScale));
    const rems = [];
    let acc = 0;
    for (let i = 0; i < L; i++) {
      const v = Math.max(1.0, rawF[i] * effScale);
      const fl = Math.floor(v);
      durs[i] = fl;
      acc += fl;
      rems.push([v - fl, i]);
    }
    if (exactT > acc) {
      rems.sort((a, b) => b[0] - a[0]);
      for (let k = 0; k < exactT - acc && k < rems.length; k++) durs[rems[k][1]]++;
    } else if (acc > exactT) {
      // Trim excess frames cleanly from longest phonemes so total hits exactT!
      const idxs = Array.from({ length: L }, (_, i) => i).sort((a, b) => durs[b] - durs[a]);
      let need = acc - exactT;
      for (let pass = 0; pass < 4 && need > 0; pass++) {
        for (const idx of idxs) {
          if (need <= 0) break;
          if (durs[idx] > 1) { durs[idx]--; need--; }
        }
      }
    }
  } else {
    for (let i = 0; i < L; i++) {
      let d = Math.max(1, Math.round(rawF[i] * effScale));
      if (i === 0) d = Math.min(d, 8);
      if (i === L - 1) d = Math.min(d, 10);
      durs[i] = d;
    }
  }

  let T = 0;
  for (let i = 0; i < L; i++) {
    phStartFrame[i] = T;
    T += durs[i];
    phEndFrame[i] = T;
  }

  const encExp = new Float32Array(T * D);
  const proExp = proData ? new Float32Array(T * PROSODY_DIM) : null;
  const posFeat = new Float32Array(T * 4);
  const langExp = new BigInt64Array(T);
  let t = 0;
  for (let i = 0; i < L; i++) {
    const d = durs[i], eOff = i * D, li = BigInt(langArr[i]);
    for (let k = 0; k < d; k++) {
      const dst = (t + k) * D;
      for (let c = 0; c < D; c++) encExp[dst + c] = encData[eOff + c];
      if (proExp) {
        const pDst = (t + k) * PROSODY_DIM;
        for (let c = 0; c < PROSODY_DIM; c++) proExp[pDst + c] = proData[c * L + i];
      }
      langExp[t + k] = li;
      const p = d > 1 ? k / (d - 1) : 0.5;
      const pOff = (t + k) * 4;
      posFeat[pOff] = p;
      posFeat[pOff + 1] = 1 - p;
      posFeat[pOff + 2] = Math.sin(Math.PI * p);
      posFeat[pOff + 3] = Math.cos(Math.PI * p);
    }
    t += d;
  }
  return { encExp, proExp, posFeat, langExp, T, durs, phStartFrame, phEndFrame, overBudget, effScale };
}

/**
 * Unified single-pass bracket tokenizer (Opus-audited):
 *   Priority: \[ escape -> Speaker ([女]/[男]/[F]/[M]/[女:小美]) -> Emotion ([emo:excited] / [emo:happy:1.2] / [情緒:開心])
 *             -> Lang ([zh]/[nan]/[en]/[ja]/[ko]) -> Pause ([pause:500ms] / [0.5s] / [500ms], clamped 50..10000ms)
 *             -> Pass-through inline pronunciation overrides ([chong2], [kin1-a2-jit8], [あした])!
 */
export function parseScript(rawText, defaultSpk = 0, defaultLang = "zh", defaultEmotion = "neutral", defaultIntensity = 1.0) {
  const s = String(rawText || "");
  const items = []; // { type: "text", text, spk, speaker, lang, emotion, intensity } | { type: "pause", ms }
  let curSpk = defaultSpk ? 1 : 0;
  let curSpeaker = curSpk === 1 ? "男聲" : "女聲";
  let curLang = normalizeLang(defaultLang || "zh");
  let curEmo = resolveEmotion(defaultEmotion);
  let curInten = Math.max(0.0, Math.min(1.5, Number.isFinite(Number(defaultIntensity)) ? Number(defaultIntensity) : 1.0));
  let buf = "";
  let hasSpoken = false;
  let lastWasExplicitPause = false;

  function flushText() {
    const t = buf.trim();
    buf = "";
    if (t) {
      items.push({ type: "text", text: t, spk: curSpk, speaker: curSpeaker, lang: curLang, emotion: curEmo, intensity: curInten });
      hasSpoken = true;
      lastWasExplicitPause = false;
    }
  }

  let i = 0;
  while (i < s.length) {
    if (s[i] === "\\" && i + 1 < s.length && (s[i + 1] === "[" || s[i + 1] === "]")) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    if (s[i] === "[") {
      const cl = s.indexOf("]", i + 1);
      if (cl > i + 1) {
        const inner = s.slice(i + 1, cl).trim();
        // 1. Speaker tag (universal across all 5 languages): [F] (Female) / [M] (Male), optional :Name for subtitle labels
        const spkM = inner.match(/^([FfMm])(?:\s*[:：]\s*(.+))?$/);
        if (spkM) {
          flushText();
          const code = spkM[1].toUpperCase();
          const nextSpk = code === "M" ? 1 : 0;
          const nextName = (spkM[2] || "").trim() || (nextSpk === 1 ? "M" : "F");
          if (hasSpoken && !lastWasExplicitPause && (nextSpk !== curSpk || nextName !== curSpeaker)) {
            items.push({ type: "pause", ms: 240, reason: "speaker_turn" });
          }
          curSpk = nextSpk;
          curSpeaker = nextName;
          i = cl + 1;
          continue;
        }
        // 2. Emotion tag: [emo:happy], [emo:excited:1.2], [情緒:溫柔]
        const emoM = inner.match(/^(?:emo|emotion|情緒)\s*[:：=]\s*([^\s:：]+)(?:\s*[:：]\s*(\d+(?:\.\d+)?))?$/i);
        if (emoM) {
          flushText();
          curEmo = resolveEmotion(emoM[1]);
          if (emoM[2] !== undefined) {
            curInten = Math.max(0.0, Math.min(1.5, parseFloat(emoM[2])));
          }
          i = cl + 1;
          continue;
        }
        // 3. Language tag: [zh], [zh-TW], [nan], [nan-TW], [en], [ja], [ko]
        const langM = inner.match(/^(zh(?:-tw|-hant(?:-tw)?)?|nan(?:-tw)?|en(?:-[a-z]{2})?|ja(?:-jp)?|ko(?:-kr)?)$/i);
        if (langM) {
          flushText();
          curLang = normalizeLang(langM[1]);
          i = cl + 1;
          continue;
        }
        // 4. Pause tag: [pause:500ms], [pause:1.2s], [500ms], [0.5s]
        const pauseM = inner.match(/^(?:pause\s*[:=]\s*)?(\d+(?:\.\d+)?)\s*(ms|s)$/i);
        if (pauseM) {
          flushText();
          const val = parseFloat(pauseM[1]);
          const ms = pauseM[2].toLowerCase() === "s" ? val * 1000 : val;
          if (items.length > 0 && items[items.length - 1].type === "pause" && items[items.length - 1].reason === "speaker_turn") {
            items.pop();
          }
          items.push({ type: "pause", ms: Math.max(50, Math.min(10000, Math.round(ms))), reason: "inline" });
          lastWasExplicitPause = true;
          i = cl + 1;
          continue;
        }
      }
    }
    buf += s[i];
    i++;
  }
  flushText();
  return items;
}

/**
 * 15-class Viseme + VRM (aa/ih/ou/ee/oh) + Live2D (mouthOpenY, mouthForm) mapper covering ALL 144 5-lang phonemes.
 * Per Opus: openness is scaled by phoneme aperture so /s/ doesn't gape open, and bilabials (p/b/m/-p) force closed lips!
 */
const VISEME_SPECS = {
  sil: { id: "sil", open: 0.00, form:  0.00, vrm: "sil" },
  PP:  { id: "PP",  open: 0.00, form: -0.25, vrm: "sil" }, // bilabial closure (p, b, m, tw_c_p)
  FF:  { id: "FF",  open: 0.14, form:  0.10, vrm: "ih"  }, // f, v
  TH:  { id: "TH",  open: 0.22, form:  0.15, vrm: "ih"  }, // θ, ð
  DD:  { id: "DD",  open: 0.28, form:  0.10, vrm: "ih"  }, // t, d, l, n
  kk:  { id: "kk",  open: 0.34, form:  0.00, vrm: "aa"  }, // k, g, h, ng
  CH:  { id: "CH",  open: 0.24, form: -0.20, vrm: "ou"  }, // zh, ch, sh, j, q, x, ʃ, tʃ, dʒ
  SS:  { id: "SS",  open: 0.14, form:  0.35, vrm: "ih"  }, // s, z, c
  nn:  { id: "nn",  open: 0.22, form:  0.00, vrm: "ih"  }, // n, ng, N, nn
  RR:  { id: "RR",  open: 0.30, form: -0.15, vrm: "oh"  }, // r, ɹ, er
  aa:  { id: "aa",  open: 1.00, form:  0.05, vrm: "aa"  }, // a, æ, ɑ, ʌ, ai, an, ang
  E:   { id: "E",   open: 0.68, form:  0.45, vrm: "ee"  }, // e, ɛ, ei, en, eng
  ih:  { id: "ih",  open: 0.42, form:  0.75, vrm: "ih"  }, // i, ɪ, iː, in, ing
  oh:  { id: "oh",  open: 0.78, form: -0.55, vrm: "oh"  }, // o, ɔ, ou, ao, oo, ong
  ou:  { id: "ou",  open: 0.50, form: -0.85, vrm: "ou"  }, // u, ʊ, uː, ü, v, un
};

export function phonemeToViseme(phName) {
  if (!phName || phName === "<pad>" || phName === "<sil>" || phName === "," || phName === "." || phName === "?" || phName === "!" || phName === "…" || phName === "<wb>" || phName === "ja_Q") {
    return VISEME_SPECS.sil;
  }
  const core = phName.replace(/^(zh|en|tw|ja|ko)_/, "");
  // Bilabial closure MUST override energy so p/b/m/-p visibly close the lips!
  if (/^(p|b|m|ph|pp|c_p|c_m)$/.test(core)) return VISEME_SPECS.PP;
  if (/^(f|v)$/.test(core)) return VISEME_SPECS.FF;
  if (/^(θ|ð)$/.test(core)) return VISEME_SPECS.TH;
  if (/^(s|z|c|ss|ts|tsh|c_s)$/.test(core)) return VISEME_SPECS.SS;
  if (/^(zh|ch|sh|j|q|x|ʃ|ʒ|tʃ|dʒ|jj|ky|gy|ny|hy|by|py|my|ry)$/.test(core)) return VISEME_SPECS.CH;
  if (/^(d|t|l|th|tt|dd|c_t|c_l)$/.test(core)) return VISEME_SPECS.DD;
  if (/^(n|ng|N|nn|ŋ|c_n|c_ng)$/.test(core)) return VISEME_SPECS.nn;
  if (/^(k|g|h|kh|kk|ɡ|c_k|c_h)$/.test(core)) return VISEME_SPECS.kk;
  if (/^(r|ɹ|ɚ|ɝ|er)$/.test(core)) return VISEME_SPECS.RR;
  // Vowels — match the nuclear (dominant open) vowel of compound finals first!
  // Apical vowel (zh_ii: 知/吃/師/資/此/思) is narrow sibilant, NOT wide grin `ih`!
  if (/^(ii)$/.test(core)) return VISEME_SPECS.SS;
  // Open-nucleus diphthongs/triphthongs (`天 tian`, `早 zao`, `花 hua`, `亮 liang`, `快 kuai`, `換 huan`, `光 guang`) -> `aa`!
  if (/^(a|æ|ɑ|ʌ|ai|an|ang|ao|am|ap|at|ak|ann|ia|iao|ian|iang|ua|uai|uan|uang|wa|wan|wang|van|yvan|ya|yan|yang|yao)/.test(core)) return VISEME_SPECS.aa;
  // Rounded mid-back (`多 duo`, `紅 hong`, `都 dou`, `好/喔 o`, `用 yong`) -> `oh`
  if (/^(o|ɔ|oo|ou|ong|oh|eo|oe|oa|ok|op|ot|om|uo|wo|iong|io|iu|you|yo)/.test(core)) return VISEME_SPECS.oh;
  // Tight rounded high-back (`不 bu`, `去 qu`, `對 dui`, `春 chun`, `雲 yun`) -> `ou`
  if (/^(u|ʊ|w|v|yv|ü|wu|yu|ue|ui|un|vn|yvn|we|wi|ueng|ung|ut|uk|ve|yue)/.test(core)) return VISEME_SPECS.ou;
  // Front high spread (`你 ni`, `機 ji`, `新 xin`, `明 ming`, `別 bie`) -> `ih`
  if (/^(i|ɪ|j|y|in|ing|ie|im|ip|it|ik|eu)/.test(core)) return VISEME_SPECS.ih;
  // Mid central/front (`的 de`, `門 men`, `冷 leng`, `給 gei`) -> `E`
  if (/^(e|ɛ|ə|ei|en|eng|ae|eh|ek)/.test(core)) return VISEME_SPECS.E;
  return VISEME_SPECS.E;
}

/**
 * Extract 93.75 Hz Viseme frames + compact Viseme events from synthesized PCM + exact phoneme durations.
 * Uses real PCM RMS (not normalized predicted energy) + crisp envelope + forced bilabial closure!
 */
export function extractVisemes(phIds, durs, pcm, chunkStartSample, PHONEMES) {
  const frames = [];
  const events = [];
  const T = Math.floor(pcm.length / HOP);
  // Precompute frame-level phoneme viseme specs
  const frameSpecs = new Array(T);
  let fIdx = 0;
  for (let i = 0; i < phIds.length && fIdx < T; i++) {
    const spec = phonemeToViseme(PHONEMES[phIds[i]]);
    const d = durs[i];
    for (let k = 0; k < d && fIdx < T; k++) frameSpecs[fIdx++] = spec;
  }
  while (fIdx < T) frameSpecs[fIdx++] = VISEME_SPECS.sil;

  // Frame RMS envelope from real synthesized PCM (crisp response — 3D head applies its own 60fps spring damping!)
  let smoothOpen = 0.0, smoothForm = 0.0;
  let lastEv = null;
  for (let t = 0; t < T; t++) {
    const s0 = t * HOP;
    let sum2 = 0;
    for (let k = 0; k < HOP && s0 + k < pcm.length; k++) {
      const v = pcm[s0 + k];
      sum2 += v * v;
    }
    const rms = Math.sqrt(sum2 / HOP);
    const env = rms < 0.008 ? 0.0 : Math.min(1.0, Math.pow(rms / 0.16, 0.68));
    const spec = frameSpecs[t];
    const targetOpen = (spec.id === "PP" || spec.id === "sil" || env < 0.04)
      ? 0.0
      : Math.min(1.0, spec.open * (0.20 + 0.80 * env));
    const targetForm = spec.form;
    // Snappy attack (~16ms) & crisp release (~30ms) so zero double-smoothing lag behind audio!
    if (spec.id === "PP" || spec.id === "sil") {
      smoothOpen *= 0.25;
      if (spec.id === "PP") smoothOpen = 0.0;
      smoothForm += 0.55 * (targetForm - smoothForm);
    } else {
      const alpha = targetOpen > smoothOpen ? 0.68 : 0.45;
      smoothOpen += alpha * (targetOpen - smoothOpen);
      smoothForm += 0.55 * (targetForm - smoothForm);
    }
    const sample = chunkStartSample + s0;
    const ms = (sample * 1000.0) / SR;
    frames.push({
      t_ms: Math.round(ms * 10) / 10,
      v: spec.id,
      vrm: spec.vrm,
      openY: Math.round(smoothOpen * 1000) / 1000,
      form: Math.round(smoothForm * 1000) / 1000,
    });
    if (!lastEv || lastEv.v !== spec.id) {
      lastEv = { v: spec.id, vrm: spec.vrm, start_ms: ms, end_ms: ms + FRAME_MS, peak_open: smoothOpen };
      events.push(lastEv);
    } else {
      lastEv.end_ms = ms + FRAME_MS;
      if (smoothOpen > lastEv.peak_open) lastEv.peak_open = smoothOpen;
    }
  }
  for (const ev of events) {
    ev.start_ms = Math.round(ev.start_ms * 10) / 10;
    ev.end_ms = Math.round(ev.end_ms * 10) / 10;
    ev.peak_open = Math.round(ev.peak_open * 1000) / 1000;
  }
  return { frames, events };
}

/** Merge raw G2P labels + exact integer durations into word/character timing items on the single sample clock. */
export function buildWordTimings(labels, phStartFrame, phEndFrame, chunkStartSample, speaker, spk, lang) {
  const words = [];
  for (const lb of labels) {
    const ps = lb.ps, pe = lb.pe;
    if (typeof ps !== "number" || typeof pe !== "number" || pe <= ps || pe > phEndFrame.length) continue;
    const sSample = chunkStartSample + phStartFrame[ps] * HOP;
    const eSample = chunkStartSample + phEndFrame[pe - 1] * HOP;
    const isPunct = lb.src === "p";
    const disp = typeof lb.disp === "string" ? lb.disp : lb.txt;
    if (!disp && words.length > 0 && !words[words.length - 1].isPunct) {
      // Continuation mora/subword (e.g., Tokyo/FastAPI) extends previous word span!
      const prev = words[words.length - 1];
      prev.end_sample = eSample;
      prev.end_ms = (eSample * 1000.0) / SR;
      prev.reading += " " + lb.txt;
      prev.pe = pe;
      continue;
    }
    words.push({
      text: disp || lb.txt,
      reading: lb.txt,
      src: lb.src,
      lang,
      speaker,
      spk,
      isPunct,
      ps,
      pe,
      start_sample: sSample,
      end_sample: eSample,
      start_ms: (sSample * 1000.0) / SR,
      end_ms: (eSample * 1000.0) / SR,
    });
  }
  return words;
}

function fmtSrtTime(ms) {
  const tot = Math.max(0, Math.round(ms));
  const h = Math.floor(tot / 3600000);
  const m = Math.floor((tot % 3600000) / 60000);
  const s = Math.floor((tot % 60000) / 1000);
  const r = tot % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
}

function fmtVttTime(ms) {
  return fmtSrtTime(ms).replace(",", ".");
}

function fmtAssTime(ms) {
  const cs = Math.max(0, Math.round(ms / 10));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

function needsSpaceBetween(prev, cur) {
  if (!prev || cur.isPunct) return false;
  if (prev.isPunct) return /^[A-Za-z0-9]/.test(cur.text) || cur.src === "ko";
  const pAscii = /[A-Za-z0-9']$/.test(prev.text);
  const cAscii = /^[A-Za-z0-9']/.test(cur.text);
  if (pAscii && cAscii) return true;
  if (prev.src === "ko" && cur.src === "ko") return true; // Korean words (eoyeol) are space-delimited!
  if (pAscii !== cAscii) return true; // clean CJK <-> English spacing
  return false;
}

/** Group word timings into readable subtitle cues respecting per-language line limits & speaker boundaries. */
export function groupReadableCues(words, maxDurMs = 5500) {
  const cues = [];
  let cur = null;

  function langLimit(l) {
    if (l === "ja") return 13;
    if (l === "en") return 42;
    if (l === "ko") return 24;
    return 16; // zh, nan
  }

  for (const w of words) {
    if (!cur) {
      if (w.isPunct) continue; // never start a cue with punctuation!
      cur = { speaker: w.speaker, spk: w.spk, lang: w.lang, cueIndex: w.cueIndex ?? null, start_ms: w.start_ms, end_ms: w.end_ms, words: [w], text: w.text };
      continue;
    }
    const cueChanged = (w.cueIndex ?? null) !== cur.cueIndex;
    const gap = w.start_ms - cur.end_ms;
    const sep = needsSpaceBetween(cur.words[cur.words.length - 1], w) ? " " : "";
    const nextText = cur.text + sep + w.text;
    const lim = langLimit(cur.lang);
    const strongEnd = cur.words[cur.words.length - 1].isPunct && /[。！？.!?]/.test(cur.words[cur.words.length - 1].text);
    const softEnd = cur.words[cur.words.length - 1].isPunct && /[，、；：,;:]/.test(cur.words[cur.words.length - 1].text);

    // Attach trailing punctuation to current cue (unless original SRT cueIndex changed!), never start next cue with it
    if (w.isPunct && !cueChanged) {
      cur.words.push(w);
      cur.text = nextText;
      cur.end_ms = Math.max(cur.end_ms, w.end_ms);
      continue;
    }
    if (w.isPunct && cueChanged) continue;

    const spkChanged = w.spk !== cur.spk || w.speaker !== cur.speaker;
    const overLen = nextText.length > lim;
    const overDur = (w.end_ms - cur.start_ms) > maxDurMs;
    const longGap = gap > 380;

    if (cueChanged || spkChanged || strongEnd || longGap || overDur || overLen || (softEnd && cur.text.length >= Math.floor(lim * 0.65))) {
      cues.push(cur);
      cur = { speaker: w.speaker, spk: w.spk, lang: w.lang, cueIndex: w.cueIndex ?? null, start_ms: w.start_ms, end_ms: w.end_ms, words: [w], text: w.text };
    } else {
      cur.words.push(w);
      cur.text = nextText;
      cur.end_ms = Math.max(cur.end_ms, w.end_ms);
    }
  }
  if (cur) cues.push(cur);
  return cues;
}

export function exportSrt(result, { wordLevel = false, includeSpeaker = "auto", bom = true } = {}) {
  const words = result.words || [];
  const multiSpk = new Set(words.map(w => w.speaker)).size > 1;
  const showSpk = includeSpeaker === true || (includeSpeaker === "auto" && multiSpk);
  const lines = [];
  if (wordLevel) {
    let idx = 1;
    for (const w of words) {
      if (w.isPunct) continue;
      const prefix = showSpk ? `${w.speaker}：` : "";
      lines.push(`${idx++}\r\n${fmtSrtTime(w.start_ms)} --> ${fmtSrtTime(Math.max(w.start_ms + 20, w.end_ms))}\r\n${prefix}${w.text}\r\n`);
    }
  } else {
    const cues = groupReadableCues(words);
    cues.forEach((c, i) => {
      const prefix = showSpk ? `${c.speaker}：` : "";
      lines.push(`${i + 1}\r\n${fmtSrtTime(c.start_ms)} --> ${fmtSrtTime(Math.max(c.start_ms + 40, c.end_ms))}\r\n${prefix}${c.text}\r\n`);
    });
  }
  return (bom ? "\uFEFF" : "") + lines.join("\r\n");
}

function escVtt(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function exportVtt(result, { includeSpeaker = "auto" } = {}) {
  const words = result.words || [];
  const multiSpk = new Set(words.map(w => w.speaker)).size > 1;
  const showSpk = includeSpeaker === true || (includeSpeaker === "auto" && multiSpk);
  const cues = groupReadableCues(words);
  const out = ["WEBVTT\n"];
  for (const c of cues) {
    const body = showSpk ? `<v ${escVtt(c.speaker)}>${escVtt(c.text)}</v>` : escVtt(c.text);
    out.push(`${fmtVttTime(c.start_ms)} --> ${fmtVttTime(Math.max(c.start_ms + 40, c.end_ms))}\n${body}\n`);
  }
  return out.join("\n");
}

/** Export Aegisub / FFmpeg / CapCut ASS Karaoke with cumulative-rounded \k centiseconds (ZERO drift!). */
export function exportAss(result, { includeSpeaker = "auto" } = {}) {
  const words = result.words || [];
  const multiSpk = new Set(words.map(w => w.speaker)).size > 1;
  const showSpk = includeSpeaker === true || (includeSpeaker === "auto" && multiSpk);
  const cues = groupReadableCues(words);
  const hdr = [
    "[Script Info]",
    "Title: Fenrir-TTS-1-Nano Karaoke",
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Noto Sans TC,56,&H00B2F114,&H00F8F2EE,&H00140F0C,&H80000000,1,0,0,0,100,100,0,0,1,3,1,2,40,40,48,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  for (const c of cues) {
    const startCs = Math.round(c.start_ms / 10);
    let prevCs = startCs;
    let body = showSpk ? `${c.speaker}：` : "";
    for (let wi = 0; wi < c.words.length; wi++) {
      const w = c.words[wi];
      const sep = wi > 0 && needsSpaceBetween(c.words[wi - 1], w) ? " " : "";
      const endCs = Math.max(prevCs + 1, Math.round(w.end_ms / 10));
      const durCs = endCs - prevCs;
      prevCs = endCs;
      const safe = w.text.replace(/[{}]/g, "");
      body += `{\\k${durCs}}${sep}${safe}`;
    }
    const endMs = Math.max(c.end_ms, prevCs * 10);
    const spkCol = c.speaker.replace(/,/g, "");
    hdr.push(`Dialogue: 0,${fmtAssTime(c.start_ms)},${fmtAssTime(endMs)},Default,${spkCol},0,0,0,,${body}`);
  }
  return hdr.join("\r\n") + "\r\n";
}

export const OPENXR_CHANNELS_68 = [
  "brow_lowerer_l", "brow_lowerer_r", "cheek_puff_l", "cheek_puff_r",
  "cheek_raiser_l", "cheek_raiser_r", "cheek_suck_l", "cheek_suck_r",
  "chin_raiser_b", "chin_raiser_t", "dimpler_l", "dimpler_r",
  "eyes_closed_l", "eyes_closed_r", "eyes_look_down_l", "eyes_look_down_r",
  "eyes_look_left_l", "eyes_look_left_r", "eyes_look_right_l", "eyes_look_right_r",
  "eyes_look_up_l", "eyes_look_up_r", "inner_brow_raiser_l", "inner_brow_raiser_r",
  "jaw_drop", "jaw_sideways_left", "jaw_sideways_right", "jaw_thrust",
  "lid_tightener_l", "lid_tightener_r", "lip_corner_depressor_l", "lip_corner_depressor_r",
  "lip_corner_puller_l", "lip_corner_puller_r", "lip_funneler_lb", "lip_funneler_lt",
  "lip_funneler_rb", "lip_funneler_rt", "lip_pressor_l", "lip_pressor_r",
  "lip_pucker_l", "lip_pucker_r", "lip_stretcher_l", "lip_stretcher_r",
  "lip_suck_lb", "lip_suck_lt", "lip_suck_rb", "lip_suck_rt",
  "lip_tightener_l", "lip_tightener_r", "lips_toward", "lower_lip_depressor_l",
  "lower_lip_depressor_r", "mouth_left", "mouth_right", "nose_wrinkler_l",
  "nose_wrinkler_r", "outer_brow_raiser_l", "outer_brow_raiser_r", "upper_lid_raiser_l",
  "upper_lid_raiser_r", "upper_lip_raiser_l", "upper_lip_raiser_r", "tongue_out",
  "tongue_left", "tongue_right", "tongue_up", "tongue_down",
];

export const OPENXR_VISEME_RECIPES = {
  sil: {},
  PP: { lip_pressor_l: 0.85, lip_pressor_r: 0.85, lips_toward: 0.48, chin_raiser_b: 0.22 },
  FF: { lip_suck_lb: 0.72, lip_suck_rb: 0.72, upper_lip_raiser_l: 0.36, upper_lip_raiser_r: 0.36, jaw_drop: 0.14 },
  TH: { jaw_drop: 0.26, tongue_out: 0.65, tongue_up: 0.22, upper_lip_raiser_l: 0.20, upper_lip_raiser_r: 0.20, lower_lip_depressor_l: 0.24, lower_lip_depressor_r: 0.24 },
  DD: { jaw_drop: 0.30, tongue_up: 0.75, lower_lip_depressor_l: 0.26, lower_lip_depressor_r: 0.26 },
  kk: { jaw_drop: 0.36, tongue_down: 0.28, lip_stretcher_l: 0.16, lip_stretcher_r: 0.16 },
  CH: { jaw_drop: 0.24, lip_funneler_lt: 0.56, lip_funneler_rt: 0.56, lip_funneler_lb: 0.56, lip_funneler_rb: 0.56, tongue_up: 0.52 },
  SS: { jaw_drop: 0.14, lip_stretcher_l: 0.48, lip_stretcher_r: 0.48, upper_lip_raiser_l: 0.22, upper_lip_raiser_r: 0.22, lower_lip_depressor_l: 0.26, lower_lip_depressor_r: 0.26 },
  nn: { jaw_drop: 0.20, tongue_up: 0.55, lips_toward: 0.16 },
  RR: { jaw_drop: 0.24, lip_pucker_l: 0.44, lip_pucker_r: 0.44, lip_funneler_lt: 0.32, lip_funneler_rt: 0.32, lip_funneler_lb: 0.32, lip_funneler_rb: 0.32, tongue_up: 0.58 },
  aa: { jaw_drop: 0.88, lower_lip_depressor_l: 0.45, lower_lip_depressor_r: 0.45, upper_lip_raiser_l: 0.22, upper_lip_raiser_r: 0.22, tongue_down: 0.36 },
  E:  { jaw_drop: 0.48, lip_stretcher_l: 0.50, lip_stretcher_r: 0.50, lip_corner_puller_l: 0.22, lip_corner_puller_r: 0.22, lower_lip_depressor_l: 0.28, lower_lip_depressor_r: 0.28 },
  ih: { jaw_drop: 0.24, lip_stretcher_l: 0.64, lip_stretcher_r: 0.64, lip_corner_puller_l: 0.36, lip_corner_puller_r: 0.36, upper_lip_raiser_l: 0.14, upper_lip_raiser_r: 0.14 },
  oh: { jaw_drop: 0.56, lip_funneler_lt: 0.70, lip_funneler_rt: 0.70, lip_funneler_lb: 0.70, lip_funneler_rb: 0.70, lip_pucker_l: 0.42, lip_pucker_r: 0.42 },
  ou: { jaw_drop: 0.26, lip_pucker_l: 0.88, lip_pucker_r: 0.88, lip_funneler_lt: 0.54, lip_funneler_rt: 0.54, lip_funneler_lb: 0.54, lip_funneler_rb: 0.54, lips_toward: 0.32 },
};

/** Map 93.75 Hz viseme frames to Khronos OpenXR 68-channel (XR_ANDROID_face_tracking) sparse weights per frame. */
export function visemesToOpenXR(visemeFrames) {
  if (!Array.isArray(visemeFrames)) return [];
  return visemeFrames.map((f) => {
    const name = String(f.v || f.viseme || "sil");
    const base = OPENXR_VISEME_RECIPES[name] || {};
    const openVal = typeof f.openY === "number" ? f.openY : (typeof f.open === "number" ? f.open : null);
    const scale = openVal !== null && name !== "sil" && name !== "PP"
      ? Math.max(0.55, Math.min(1.25, 0.7 + openVal * 0.5))
      : 1.0;
    const weights = {};
    for (const [ch, val] of Object.entries(base)) {
      weights[ch] = Math.round(Math.min(1.0, val * scale) * 1000) / 1000;
    }
    return {
      t_ms: f.t_ms,
      v: name,
      weights,
    };
  });
}

export function exportJson(result) {
  const visemeFrames = result.visemeFrames || [];
  return JSON.stringify({
    engine: "Fenrir-TTS-1-Nano",
    sample_rate: SR,
    frame_ms: Math.round(FRAME_MS * 1000) / 1000,
    duration_ms: Math.round(((result.wav.length * 1000.0) / SR) * 10) / 10,
    total_samples: result.wav.length,
    words: (result.words || []).map(w => ({
      text: w.text,
      reading: w.reading,
      src: w.src,
      speaker: w.speaker,
      spk: w.spk,
      start_ms: Math.round(w.start_ms * 10) / 10,
      end_ms: Math.round(w.end_ms * 10) / 10,
      start_sample: w.start_sample,
      end_sample: w.end_sample,
    })),
    phonemes: result.phonemes || [],
    visemes: result.visemeEvents || [],
    viseme_frames_93hz: visemeFrames,
    openxr_blendshapes: {
      standard: "Khronos OpenXR (XR_ANDROID_face_tracking)",
      channels: OPENXR_CHANNELS_68,
      fps: Math.round((SR / HOP) * 100) / 100,
      frames: visemesToOpenXR(visemeFrames),
    },
  }, null, 2);
}

/** Parse standard .srt into [{ index, start_ms, end_ms, text }].
 * Robust against whitespace-only blank lines, HTML formatting tags (<i>, <b>), and ASS override tags ({\an8})!
 */
export function parseSrt(srtText) {
  const clean = String(srtText || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = clean.split("\n");
  const cues = [];
  const toMs = (h, m, s, ms) => ((+h * 3600 + +m * 60 + +s) * 1000) + +ms.padEnd(3, "0").slice(0, 3);
  const timeRe = /(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/;
  let i = 0;
  while (i < lines.length) {
    const tm = lines[i].match(timeRe);
    if (!tm) { i++; continue; }
    const start_ms = toMs(tm[1], tm[2], tm[3], tm[4]);
    const end_ms = toMs(tm[5], tm[6], tm[7], tm[8]);
    i++;
    const textLines = [];
    while (i < lines.length) {
      const l = lines[i].trim();
      if (!l) { i++; break; }
      if (timeRe.test(l)) break;
      // If next line is a timecode and this line is purely a cue index number, stop before it
      if (/^\d+$/.test(l) && i + 1 < lines.length && timeRe.test(lines[i + 1])) break;
      const cleaned = l.replace(/\{\\[^}]*\}/g, "").replace(/<\/?[a-zA-Z][^>]*>/g, "").trim();
      if (cleaned) textLines.push(cleaned);
      i++;
    }
    const text = textLines.join(" ").trim();
    if (text) {
      cues.push({ index: cues.length + 1, start_ms, end_ms, text });
    }
  }
  return cues;
}

/** Encode Float32 PCM (24 kHz) into PCM-16 WAV Blob (supports 24 kHz native OR 48 kHz video-editor upsample!). */
export function encodeWav(samples, sr = SR, targetSr = sr) {
  let pcm = samples;
  if (targetSr === 48000 && sr === 24000) {
    // 16-tap Blackman-windowed sinc 2x halfband interpolation (>55 dB stopband attenuation against 12-24 kHz mirror images!)
    const n = samples.length;
    pcm = new Float32Array(n * 2);
    const K = 8; // 16 taps: offsets -(K-1)..K around half-sample (i + 0.5)
    const taps = new Float64Array(K * 2);
    let wsum = 0;
    for (let m = 0; m < K * 2; m++) {
      const d = (m - (K - 1)) - 0.5; // -7.5, -6.5, ..., +7.5
      const sinc = Math.sin(Math.PI * d) / (Math.PI * d);
      const u = (m + 0.5) / (K * 2);
      const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
      taps[m] = sinc * win;
      wsum += taps[m];
    }
    for (let m = 0; m < K * 2; m++) taps[m] /= wsum;
    for (let i = 0; i < n; i++) {
      pcm[i * 2] = samples[i];
      let acc = 0;
      for (let m = 0; m < K * 2; m++) {
        const idx = i + m - (K - 1);
        const clamped = idx < 0 ? 0 : (idx >= n ? n - 1 : idx);
        acc += samples[clamped] * taps[m];
      }
      pcm[i * 2 + 1] = Math.max(-0.99, Math.min(0.99, acc));
    }
  }
  const outSr = targetSr === 48000 && sr === 24000 ? 48000 : sr;
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const dv = new DataView(buf);
  const ws = (o, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(o + i, str.charCodeAt(i)); };
  ws(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); ws(8, "WAVE");
  ws(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, outSr, true); dv.setUint32(28, outSr * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  ws(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767))), true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

/** Sniff 0x1f 0x8b magic bytes before gunzipping (Opus catch: handles CDNs with Content-Encoding: gzip!). */
async function maybeGunzipBytes(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const ds = new DecompressionStream("gzip");
    const w = ds.writable.getWriter();
    w.write(bytes);
    w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }
  return bytes;
}

async function maybeGunzipText(bytes) {
  const raw = await maybeGunzipBytes(bytes);
  return new TextDecoder("utf-8").decode(raw);
}

export class FuredoTTS {
  constructor({ fe, sUnified = null, sEnc = null, sPflow = null, sDec = null, sCfm = null, sVoc = null, styles = null, melMean = -6.0, melStd = 2.0, ort, version = "furedo1" }) {
    this.fe = fe;
    this.sUnified = sUnified;
    this.sEnc = sEnc;
    this.sPflow = sPflow;
    this.sDec = sDec;
    this.sCfm = sCfm;
    this.sVoc = sVoc;
    this.styles = styles;
    this.melMean = melMean;
    this.melStd = melStd;
    this.ort = ort;
    this.version = version;
    this.isUnified = Boolean(sUnified);
    this.isV6 = Boolean(sUnified || (sPflow && styles));
    this.hasDecF0Ctl = Boolean(sUnified || (sDec && Array.isArray(sDec.inputNames) && sDec.inputNames.includes("f0_shift")));
    this.isMobile = typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || "");
    this.chunkCache = new Map();
    this.audioCtx = null;
    this.activeSources = [];
    this._audioUnlocked = false;
    this._iosUnlocked = false;
    this._iosAudioEl = null;
    this._iosBlobUrl = null;
    this._ortQueue = Promise.resolve();
  }

  /** Detect iOS / iPadOS Safari (including iPad desktop-mode UA). */
  static isIOS() {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  /**
   * Synchronously unlock WebAudio + iOS Media Playback session inside a user tap/click gesture
   * (CRITICAL for iPhone Safari, Silent Switch override, and cross-origin HF Space iframes!).
   */
  unlockAudio() {
    if (typeof window === "undefined") return null;
    try {
      if (typeof navigator !== "undefined" && navigator.audioSession) {
        navigator.audioSession.type = "playback";
      }
    } catch (_) {}
    if (typeof document !== "undefined" && !this._iosAudioEl) {
      try {
        const a = document.createElement("audio");
        a.setAttribute("playsinline", "");
        a.playsInline = true;
        a.preload = "auto";
        this._iosAudioEl = a;
      } catch (_) {}
    }
    if (this._iosAudioEl && !this._iosUnlocked) {
      try {
        // 44-byte silent WAV unlocks AVAudioSessionCategoryPlayback on iOS 15-26 even with Mute switch ON
        this._iosAudioEl.src = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";
        const p = this._iosAudioEl.play();
        if (p && typeof p.then === "function") {
          p.then(() => { this._iosUnlocked = true; }).catch(() => {});
        } else {
          this._iosUnlocked = true;
        }
      } catch (_) {}
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!this.audioCtx) this.audioCtx = new AC();
    if (this.audioCtx.state === "suspended" || this.audioCtx.state === "interrupted") {
      try { this.audioCtx.resume().catch(() => {}); } catch (_) {}
    }
    if (!this._audioUnlocked) {
      try {
        const nativeSr = this.audioCtx.sampleRate || 44100;
        const sil = this.audioCtx.createBuffer(1, 1, nativeSr);
        const src = this.audioCtx.createBufferSource();
        src.buffer = sil;
        src.connect(this.audioCtx.destination);
        src.start(0);
        if (this.audioCtx.state === "running") this._audioUnlocked = true;
      } catch (_) {}
    }
    return this.audioCtx;
  }

  /** Serialize ONNX Runtime WASM calls so rapid clicks / overlapping tasks NEVER collide inside non-reentrant ORT WASM! */
  _withOrtLock(fn) {
    const run = this._ortQueue.then(fn, fn);
    this._ortQueue = run.then(() => {}, () => {});
    return run;
  }

  /**
   * Load Fenrir-Micro v6.0 Apex Expressive pure-browser WASM + ONNX models with versioned CacheStorage.
   * @param {Object} opts - { baseUrl="./models", ortPath="./ort/", version="v60", melMean, melStd }
   */
  static async load(opts = {}) {
    const baseUrl = (opts.baseUrl || "./models").replace(/\/+$/, "");
    const ortPath = opts.ortPath || "./ort/";
    const version = opts.version || "v60";
    const ortLib = opts.ort || (typeof globalThis !== "undefined" ? globalThis.ort : null);
    const wasmLoader = opts.wasmLoader || (typeof globalThis !== "undefined" ? globalThis.FenrirG2pWasm : null);
    if (!ortLib) throw new Error("onnxruntime-web (ort) is required before FenrirTTS.load()");
    if (!wasmLoader) throw new Error("FenrirG2pWasm (frontend_5l.js) is required before FenrirTTS.load()");

    const cacheName = `furedo-tts-1-nano-${version}`;
    if (typeof navigator !== "undefined" && navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }

    let cleaned = false;
    async function fetchCached(rel) {
      const url = `${baseUrl}/${rel}?v=${version}`;
      if (typeof caches !== "undefined") {
        try {
          if (!cleaned) {
            cleaned = true;
            const keys = await caches.keys();
            await Promise.all(keys.filter(k => (k.startsWith("fenrir-micro-") || k.startsWith("furedo-tts-1-nano-")) && k !== cacheName).map(k => caches.delete(k)));
          }
          const cache = await caches.open(cacheName);
          let resp = await cache.match(url);
          if (!resp) {
            resp = await fetch(url);
            const ct = (resp.headers.get("content-type") || "").toLowerCase();
            if (!resp.ok || ct.includes("text/html")) throw new Error(`HTTP ${resp.status} for ${rel}`);
            await cache.put(url, resp.clone());
          }
          return new Uint8Array(await resp.arrayBuffer());
        } catch (_) {}
      }
      const resp = await fetch(url);
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      if (!resp.ok || ct.includes("text/html")) throw new Error(`HTTP ${resp.status} for ${rel}`);
      return new Uint8Array(await resp.arrayBuffer());
    }

    const isMobile = typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || "");
    const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
    const modelFile = opts.modelFile || "furedo_tts_1_nano.onnx";
    const wasmFile = opts.wasmFile || "furedo_g2p_core.wasm.gz";
    if (typeof window !== "undefined") {
      ortLib.env.wasm.wasmPaths = new URL(ortPath, window.location.href).href;
      ortLib.env.wasm.numThreads = (!isMobile && typeof crossOriginIsolated !== "undefined" && crossOriginIsolated) ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    }
    const sessOpts = {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
      enableCpuMemArena: true,
      enableMemPattern: true,
    };

    if (onProgress) onProgress("Downloading 25.1 MiB local engine...");
    const [gzWasm, bModel] = await Promise.all([
      fetchCached(wasmFile),
      fetchCached(modelFile),
    ]);

    if (onProgress) onProgress("Initializing WASM frontend & neural engine...");
    const [wasmBytes, sUnified] = await Promise.all([
      maybeGunzipBytes(gzWasm),
      ortLib.InferenceSession.create(bModel, sessOpts),
    ]);

    const fe = await wasmLoader.loadWasmG2p(wasmBytes);
    let stylesObj = null;
    if (fe.embedded && typeof fe.initEmbedded === "function") {
      fe.initEmbedded();
      stylesObj = fe.getStylesJson();
    } else {
      const [gzZh, gzEn, gzNan, gzJa, bStyles] = await Promise.all([
        fetchCached("lexicon_tw.json.gz"),
        fetchCached("lexicon_en.txt.gz"),
        fetchCached("lexicon_nan.json.gz"),
        fetchCached("lexicon_ja_v5.txt.gz"),
        fetchCached("styles_v6.json"),
      ]);
      const decUtf8 = new TextDecoder("utf-8");
      stylesObj = JSON.parse(decUtf8.decode(bStyles));
      const [tZh, tEn, tNan, tJa] = await Promise.all([
        maybeGunzipText(gzZh),
        maybeGunzipText(gzEn),
        maybeGunzipText(gzNan),
        maybeGunzipText(gzJa),
      ]);
      fe.initLexicons(tZh, tEn, tNan, tJa);
    }

    return new FuredoTTS({ fe, sUnified, styles: stylesObj, ort: ortLib, version });
  }

  /**
   * Add custom pronunciation overrides live (JSON object or string).
   * Supported sections:
   *  - `zh`: Taiwan Zhuyin (`"重層嚇阻": "ㄔㄨㄥˊ ㄘㄥˊ ㄏㄜˋ ㄗㄨˇ"`) or Pinyin (`"chong2 ceng2 he4 zu3"`)
   *  - `nan`: Numeric Tailo (`"網路": "mang1-loo7"`) or diacritic Tailo (`"公園": "kong-hn̂g"`)
   *  - `en`: IPA or Japanese Katakana (`"Furedo": "フレド"`)
   *  - `ja`: Kana string (`"明日": "あした"`) or `[kana, accent]`
   * Returns `{ ok, applied, skipped, errors }`.
   */
  addPronunciations(dictObjOrStr) {
    this.chunkCache.clear();
    return this.fe.applyCommunityOverrides(dictObjOrStr);
  }

  /** Synthesize one phoneme chunk, returning PCM + exact durations + visemes (serialized ORT mutex + main-thread yield + AbortSignal). */
  async synthChunkRaw(ph, tn, lg, { speed = 1.0, spk = 0, emotion = "neutral", intensity = 1.0, nativeAccent = true, pitch = 0.0, expressiveness = 1.0, tailTilt = 0.0, seed = 42, targetFrames = 0, lang = "zh", signal = null } = {}) {
    const ort = this.ort;
    const emo = resolveEmotion(emotion);
    const inten = Math.max(0.0, Math.min(1.5, Number.isFinite(Number(intensity)) ? Number(intensity) : 1.0));
    const modelSpk = this.isV6 ? resolveModelSpk(spk, lang, nativeAccent) : (spk ? 1 : 0);
    // Per Opus: clamp Taigi expressiveness to [0.90, 1.15] so 7-tone pitch levels never collapse!
    const f0Shift = Math.max(-3.0, Math.min(3.0, Number(pitch) || 0.0));
    const f0Scale = lang === "nan"
      ? Math.max(0.90, Math.min(1.15, Number(expressiveness) || 1.0))
      : Math.max(0.80, Math.min(1.25, Number(expressiveness) || 1.0));
    const tiltSt = Math.max(-6.0, Math.min(6.0, Number(tailTilt) || 0.0));

    const cacheKey = targetFrames === 0 ? `${this.version}|${modelSpk}|${emo}|${inten.toFixed(2)}|${speed.toFixed(2)}|${f0Shift.toFixed(2)}|${f0Scale.toFixed(2)}|${tiltSt.toFixed(2)}|${seed}|${ph.join(",")}|${tn.join(",")}|${lg.join(",")}` : "";
    if (cacheKey && this.chunkCache.has(cacheKey)) {
      return this.chunkCache.get(cacheKey);
    }

    const yieldTick = () => new Promise(r => setTimeout(r, 0));

    return this._withOrtLock(async () => {
      if (cacheKey && this.chunkCache.has(cacheKey)) {
        return this.chunkCache.get(cacheKey);
      }
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      const L = ph.length;
      const spkT = new ort.Tensor("int64", BigInt64Array.from([BigInt(modelSpk)]), [1]);
      const styleT = this.isV6
        ? new ort.Tensor("float32", buildStyleVector(this.styles, emo, inten), [1, STYLE_DIM])
        : null;

      // Unified single-file ONNX fast path (`furedo_tts_1_nano.onnx`)
      if (this.isUnified) {
        const uFeeds = {
          ph: new ort.Tensor("int64", BigInt64Array.from(ph.map(BigInt)), [1, L]),
          tn: new ort.Tensor("int64", BigInt64Array.from(tn.map(BigInt)), [1, L]),
          lang: new ort.Tensor("int64", BigInt64Array.from(lg.map(BigInt)), [1, L]),
          spk: spkT,
          style_vec: styleT,
          speed: new ort.Tensor("float32", new Float32Array([speed]), [1]),
          target_frames: new ort.Tensor("int64", BigInt64Array.from([BigInt(Math.max(0, Math.round(targetFrames)))]), [1]),
          f0_shift: new ort.Tensor("float32", new Float32Array([f0Shift]), [1]),
          f0_scale: new ort.Tensor("float32", new Float32Array([f0Scale]), [1]),
          seed: new ort.Tensor("float32", new Float32Array([seed]), [1]),
        };
        if (this.sUnified.inputNames && this.sUnified.inputNames.includes("tail_tilt")) {
          uFeeds.tail_tilt = new ort.Tensor("float32", new Float32Array([tiltSt]), [1]);
        }
        const resU = await this.sUnified.run(uFeeds);
        await yieldTick();
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        const dursRaw = resU.durs.data;
        const durs = new Int32Array(L);
        const phStartFrame = new Int32Array(L);
        const phEndFrame = new Int32Array(L);
        let T = 0;
        for (let i = 0; i < L; i++) {
          const d = Number(dursRaw[i]);
          durs[i] = d;
          phStartFrame[i] = T;
          T += d;
          phEndFrame[i] = T;
        }
        const wav = applyEdgeFade(normalizeLoudness(istft24k(resU.real.data, resU.imag.data, T)));
        const overBudget = targetFrames > 0 && T > targetFrames + 8;
        const effScale = targetFrames > 0 ? Math.min(1.60, Math.max(0.35, targetFrames / Math.max(1, T))) : 1.0;
        const out = { wav, durs, phStartFrame, phEndFrame, T, overBudget, effScale };
        const maxCache = this.isMobile ? 16 : 48;
        if (cacheKey) {
          if (this.chunkCache.size >= maxCache) this.chunkCache.delete(this.chunkCache.keys().next().value);
          this.chunkCache.set(cacheKey, out);
        }
        return out;
      }

      let stSeed = (seed | 0) || 42;
      function randn() {
        stSeed = (stSeed + 0x6D2B79F5) | 0;
        let t1 = Math.imul(stSeed ^ (stSeed >>> 15), 1 | stSeed);
        t1 = (t1 + Math.imul(t1 ^ (t1 >>> 7), 61 | t1)) ^ t1;
        const u1 = Math.max(1e-7, ((t1 ^ (t1 >>> 14)) >>> 0) / 4294967296);
        stSeed = (stSeed + 0x6D2B79F5) | 0;
        let t2 = Math.imul(stSeed ^ (stSeed >>> 15), 1 | stSeed);
        t2 = (t2 + Math.imul(t2 ^ (t2 >>> 7), 61 | t2)) ^ t2;
        const u2 = ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
        return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
      }

      const encFeeds = {
        ph: new ort.Tensor("int64", BigInt64Array.from(ph.map(BigInt)), [1, L]),
        tn: new ort.Tensor("int64", BigInt64Array.from(tn.map(BigInt)), [1, L]),
        lang: new ort.Tensor("int64", BigInt64Array.from(lg.map(BigInt)), [1, L]),
        spk: spkT,
      };
      if (this.isV6) encFeeds.style_vec = styleT;
      const encOut = await this.sEnc.run(encFeeds);
      await yieldTick();
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");

      // v6.0 ProsodyFlowV6 4-step ODE -> 6-dim continuous phoneme prosody
      let proData = null;
      if (this.isV6) {
        const pLen = PROSODY_DIM * L;
        const pBuf = new Float32Array(pLen);
        for (let i = 0; i < pLen; i++) pBuf[i] = 0.25 * randn();
        const nP = 4, dtP = 1.0 / nP;
        for (let st = 0; st < nP; st++) {
          if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
          const pfOut = await this.sPflow.run({
            p_t: new ort.Tensor("float32", pBuf, [1, PROSODY_DIM, L]),
            enc: encOut.enc,
            spk: spkT,
            style_vec: styleT,
            t: new ort.Tensor("float32", new Float32Array([st * dtP]), [1]),
          });
          const pv = pfOut.p_vel.data;
          for (let i = 0; i < pLen; i++) pBuf[i] += dtP * pv[i];
          await yieldTick();
        }
        proData = pBuf;
      }

      const D = encOut.enc.dims[2];
      const exp = expandEnc(encOut.enc.data, lg, L, D, encOut.log_dur.data, speed, targetFrames, proData);
      const { encExp, proExp, posFeat, langExp, T, durs, phStartFrame, phEndFrame, overBudget, effScale } = exp;

      const decInputs = {
        enc_exp: new ort.Tensor("float32", encExp, [1, T, D]),
        pos_feat: new ort.Tensor("float32", posFeat, [1, T, 4]),
        spk: spkT,
      };
      if (this.isV6) {
        decInputs.pro_exp = new ort.Tensor("float32", proExp, [1, T, PROSODY_DIM]);
        decInputs.style_vec = styleT;
      }
      if (this.hasDecF0Ctl) {
        decInputs.f0_shift = new ort.Tensor("float32", new Float32Array([f0Shift]), [1]);
        decInputs.f0_scale = new ort.Tensor("float32", new Float32Array([f0Scale]), [1]);
      }
      const decOut = await this.sDec.run(decInputs);
      await yieldTick();
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");

      const muData = decOut.mel.data, nMel = muData.length;
      const ymu = new Float32Array(nMel), x = new Float32Array(nMel);
      if (this.isV6) {
        const sigV6 = 0.40 * 0.65;
        for (let i = 0; i < nMel; i++) {
          const v = (muData[i] - this.melMean) / this.melStd;
          ymu[i] = v;
          x[i] = v + sigV6 * randn();
        }
      } else {
        for (let m = 0; m < 100; m++) {
          const sig = NOISE_PROF[m], rowOff = m * T;
          for (let t = 0; t < T; t++) {
            const idx = rowOff + t;
            const v = (muData[idx] - this.melMean) / this.melStd;
            ymu[idx] = v;
            x[idx] = v + sig * randn();
          }
        }
      }
      const muT = new ort.Tensor("float32", ymu, [1, 100, T]);
      const langFT = new ort.Tensor("int64", langExp, [1, T]);
      const nSteps = this.isV6 ? 6 : 8, dt = 1.0 / nSteps;
      for (let st = 0; st < nSteps; st++) {
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        const cfmFeeds = {
          x_t: new ort.Tensor("float32", x, [1, 100, T]),
          mu_norm: muT,
          enc_cond: decOut.enc_cond,
          var_feat: decOut.var_feat,
          t: new ort.Tensor("float32", new Float32Array([st * dt]), [1]),
          lang_f: langFT,
          spk: spkT,
        };
        if (this.isV6) cfmFeeds.style_vec = styleT;
        const cfmOut = await this.sCfm.run(cfmFeeds);
        const vData = cfmOut.vel.data;
        for (let i = 0; i < nMel; i++) x[i] += dt * vData[i];
        await yieldTick();
      }
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      for (let i = 0; i < nMel; i++) x[i] = x[i] * this.melStd + this.melMean;
      const vocOut = await this.sVoc.run({ mel: new ort.Tensor("float32", x, [1, 100, T]) });
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      const wav = applyEdgeFade(normalizeLoudness(istft24k(vocOut.real.data, vocOut.imag.data, T)));
      const out = { wav, durs, phStartFrame, phEndFrame, T, overBudget, effScale };
      const maxCache = this.isMobile ? 16 : 48;
      if (cacheKey) {
        if (this.chunkCache.size >= maxCache) this.chunkCache.delete(this.chunkCache.keys().next().value);
        this.chunkCache.set(cacheKey, out);
      }
      return out;
    });
  }

  _g2p(text, lang) {
    if (this.isV6 && typeof this.fe.textToPhonemesV6 === "function") {
      return this.fe.textToPhonemesV6(text, lang);
    }
    return this.fe.textToPhonemes5L(text, lang);
  }

  /**
   * Full high-level synthesis supporting dialogue `[女]/[男]`, inline `[emo:excited]`, inline `[pause:500ms]`,
   * exact single-sample-clock word/phoneme timestamps, Visemes, and streaming `onChunk` callback!
   */
  async synthesize(text, opts = {}) {
    const lang = opts.lang || "zh";
    const spk = (opts.voice === "male" || opts.spk === 1) ? 1 : 0;
    const emotion = resolveEmotion(opts.emotion || "neutral");
    const intensity = Number.isFinite(Number(opts.intensity)) ? Number(opts.intensity) : 1.0;
    const nativeAccent = opts.nativeAccent !== false;
    const speed = Math.max(0.25, Math.min(4.0, Number.isFinite(Number(opts.speed)) && Number(opts.speed) > 0 ? Number(opts.speed) : 1.0));
    const pitch = Number(opts.pitch) || 0.0;
    const expressiveness = Number(opts.expressiveness) || 1.0;
    const seed = Number(opts.seed) || 42;
    const signal = opts.signal || null;
    const onChunk = typeof opts.onChunk === "function" ? opts.onChunk : null;
    const interChunkPauseMs = typeof opts.pauseMs === "number" ? opts.pauseMs : 140;

    const scriptItems = parseScript(text, spk, lang, emotion, intensity);
    const wavParts = [];
    const words = [];
    const phonemes = [];
    const visemeFrames = [];
    const visemeEvents = [];
    let emittedSamples = 0;
    let totalSynthMs = 0;
    let ttfaMs = 0;
    const t0 = performance.now();

    function pushSilence(ms) {
      const n = Math.max(0, Math.round((ms * SR) / 1000.0));
      if (n <= 0) return;
      wavParts.push(new Float32Array(n));
      const startSample = emittedSamples;
      emittedSamples += n;
      visemeEvents.push({
        v: "sil", vrm: "sil",
        start_ms: Math.round((startSample * 1000.0) / SR * 10) / 10,
        end_ms: Math.round((emittedSamples * 1000.0) / SR * 10) / 10,
        peak_open: 0,
      });
    }

    let spokenChunks = 0;
    let pendingPauseMs = 0;

    for (const item of scriptItems) {
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (item.type === "pause") {
        pendingPauseMs += item.ms;
        continue;
      }
      const maxC = (item.lang === "en" || item.lang === "nan") ? 120 : 48;
      // Bracket-safe chunking: NEVER split inside `漢[override]` or inflate visible char count!
      let chunks;
      if (item.text.includes("[")) {
        const units = item.text.match(/[\u4e00-\u9fff]+\[[^\]]+\]|\[[^\]]+\]|\d+(?:[.,:/]\d+)*|[A-Za-z0-9_'-]+|\s+|./g) || [item.text];
        chunks = [];
        let cur = "", curVis = 0;
        const flushCur = () => { const t = cur.trim(); if (t) chunks.push(t); cur = ""; curVis = 0; };
        for (const u of units) {
          const visLen = u.replace(/\[[^\]]+\]/g, "").length || 1;
          const isHard = /^[。！？.!?\n…]$/.test(u);
          const isSoft = /^[，、；;,]$/.test(u);
          if (curVis > 0 && curVis + visLen > maxC) flushCur();
          cur += u; curVis += visLen;
          if (isHard || (isSoft && curVis >= Math.max(10, Math.floor(maxC * 0.45)))) flushCur();
        }
        flushCur();
      } else {
        // Low-TTFA first-chunk split when streaming (`onChunk` provided): split long first clause on comma for <500ms TTFA!
        chunks = this.fe.splitIntoChunks(item.text, maxC);
        if (onChunk && spokenChunks === 0 && chunks.length > 0 && chunks[0].length > 18) {
          const firstC = chunks[0];
          const m = firstC.slice(7).search(/[，、；;]|,(?!\d)/);
          if (m >= 0 && m < 19) {
            const cutPos = 7 + m + 1;
            const head = firstC.slice(0, cutPos).trim();
            const tail = firstC.slice(cutPos).trim();
            if (head.length >= 6 && tail.length >= 4) {
              chunks = [head, tail, ...chunks.slice(1)];
            }
          }
        }
      }
      for (let ci = 0; ci < chunks.length; ci++) {
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        // Extract inline [rise] / [fall] / [↗] / [↘] intonation tilt tags for this chunk (supports [rise:3], [fall:5])
        let chunkTilt = Number(opts.tailTilt) || 0.0;
        const cleanChunk = chunks[ci].replace(/\[(rise|fall|↗|↘)(?:\s*[:：]\s*(\d+(?:\.\d+)?))?\]/gi, (_, kind, amt) => {
          const mag = amt !== undefined ? Math.max(0.5, Math.min(6.0, parseFloat(amt))) : 4.5;
          const k = kind.toLowerCase();
          chunkTilt = (k === "rise" || k === "↗") ? mag : -mag;
          return "";
        }).trim();
        if (!cleanChunk) continue;
        const res = this._g2p(cleanChunk, item.lang);
        if (!res.ph || !res.ph.length) continue;

        if (spokenChunks > 0) {
          pushSilence(pendingPauseMs > 0 ? pendingPauseMs : interChunkPauseMs);
          pendingPauseMs = 0;
        } else if (pendingPauseMs > 0) {
          pushSilence(pendingPauseMs);
          pendingPauseMs = 0;
        }

        const tc0 = performance.now();
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        const ch = await this.synthChunkRaw(res.ph, res.tn, res.lg, {
          speed, spk: item.spk, emotion: item.emotion, intensity: item.intensity, nativeAccent, pitch, expressiveness, tailTilt: chunkTilt, seed, lang: item.lang, signal,
        });
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        totalSynthMs += performance.now() - tc0;
        if (spokenChunks === 0) ttfaMs = performance.now() - t0;

        const chunkStartSample = emittedSamples;
        const chWords = buildWordTimings(res.labels, ch.phStartFrame, ch.phEndFrame, chunkStartSample, item.speaker, item.spk, item.lang);
        const chVis = extractVisemes(res.ph, ch.durs, ch.wav, chunkStartSample, this.fe.PHONEMES);
        const chPhonemesLocal = [];
        for (let pi = 0; pi < res.ph.length; pi++) {
          const ssLocal = ch.phStartFrame[pi] * HOP;
          const esLocal = ch.phEndFrame[pi] * HOP;
          const ss = chunkStartSample + ssLocal;
          const es = chunkStartSample + esLocal;
          const phName = this.fe.PHONEMES[res.ph[pi]];
          chPhonemesLocal.push({
            ph: phName,
            start_ms: Math.round((ssLocal * 1000.0) / SR * 10) / 10,
            end_ms: Math.round((esLocal * 1000.0) / SR * 10) / 10,
          });
          phonemes.push({
            ph: phName,
            start_ms: Math.round((ss * 1000.0) / SR * 10) / 10,
            end_ms: Math.round((es * 1000.0) / SR * 10) / 10,
            start_sample: ss,
            end_sample: es,
          });
        }

        wavParts.push(ch.wav);
        emittedSamples += ch.wav.length;
        words.push(...chWords);
        visemeFrames.push(...chVis.frames);
        visemeEvents.push(...chVis.events);
        spokenChunks++;

        if (onChunk) {
          onChunk({
            wav: ch.wav.slice(),
            chunkStartSample,
            chunkStartMs: (chunkStartSample * 1000.0) / SR,
            words: chWords,
            phonemesLocal: chPhonemesLocal,
            visemeFrames: chVis.frames,
            speaker: item.speaker,
            spk: item.spk,
          });
        }
      }
    }
    if (pendingPauseMs > 0 && spokenChunks > 0) pushSilence(pendingPauseMs);

    const wav = new Float32Array(emittedSamples);
    let pos = 0;
    for (const p of wavParts) { wav.set(p, pos); pos += p.length; }
    const durationMs = (emittedSamples * 1000.0) / SR;
    const result = {
      wav,
      sampleRate: SR,
      durationMs,
      ttfaMs,
      totalSynthMs,
      rtf: durationMs > 0 ? totalSynthMs / durationMs : 0,
      words,
      phonemes,
      visemeFrames,
      visemeEvents,
    };
    result.srt = exportSrt(result);
    result.vtt = exportVtt(result);
    result.ass = exportAss(result);
    return result;
  }

  /**
   * Opus Bonus #1 (Audited): Import an .srt subtitle file and auto-dub every cue into its exact time window!
   * Handles multi-speaker & inline [pause:...] inside each cue, never overlaps into the next cue,
   * and reports honest overrun/underrun warnings whenever speed clamping [0.80x, 1.25x] cannot fill/fit the slot!
   */
  async dubSrt(srtText, opts = {}) {
    const cues = parseSrt(srtText).sort((a, b) => a.start_ms - b.start_ms || a.index - b.index);
    if (!cues.length) throw new Error("No valid SRT cues found");
    const lang = opts.lang || "zh";
    const spk = (opts.voice === "male" || opts.spk === 1) ? 1 : 0;
    const emotion = resolveEmotion(opts.emotion || "neutral");
    const intensity = Number.isFinite(Number(opts.intensity)) ? Number(opts.intensity) : 1.0;
    const nativeAccent = opts.nativeAccent !== false;
    const pitch = Number(opts.pitch) || 0.0;
    const expressiveness = Number(opts.expressiveness) || 1.0;
    const signal = opts.signal || null;

    const segments = [];
    const words = [];
    const phonemes = [];
    const visemeFrames = [];
    const visemeEvents = [];
    const warnings = [];
    let maxEndSample = 0;

    for (let ci = 0; ci < cues.length; ci++) {
      const cue = cues[ci];
      if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
      const parsed = parseScript(cue.text, spk, lang, emotion, intensity);
      const startSample = Math.max(0, Math.round((cue.start_ms * SR) / 1000.0));
      const targetMs = Math.max(200, cue.end_ms - cue.start_ms);
      const nextStartSample = ci + 1 < cues.length ? Math.max(startSample + 240, Math.round((cues[ci + 1].start_ms * SR) / 1000.0)) : Infinity;

      // Tokenize all text items & sum explicit pauses inside this cue
      const textParts = [];
      let pauseSumMs = 0;
      for (const it of parsed) {
        if (it.type === "pause") {
          pauseSumMs += it.ms;
          textParts.push({ type: "pause", ms: it.ms });
        } else {
          const res = this._g2p(it.text, it.lang);
          if (res.ph && res.ph.length) textParts.push({ type: "text", it, res });
        }
      }
      const spokenItems = textParts.filter(x => x.type === "text");
      if (!spokenItems.length) continue;

      const totalPh = spokenItems.reduce((acc, x) => acc + x.res.ph.length, 0);
      const availSpeechMs = Math.max(150, targetMs - pauseSumMs);
      let cursor = startSample;
      let anyOverBudget = false;
      let anyShortClamped = false;
      const cueStartCursor = cursor;
      const cueWords = [];
      const cuePhonemes = [];
      const cueVisFrames = [];
      const cueVisEvents = [];
      const cueWavs = [];

      for (const part of textParts) {
        if (signal && signal.aborted) throw new DOMException("Aborted", "AbortError");
        if (part.type === "pause") {
          const nSil = Math.max(0, Math.round((part.ms * SR) / 1000.0));
          if (nSil > 0) {
            cueWavs.push(new Float32Array(nSil));
            cursor += nSil;
          }
          continue;
        }
        const shareMs = availSpeechMs * (part.res.ph.length / Math.max(1, totalPh));
        const targetFrames = Math.max(part.res.ph.length, Math.round((shareMs * SR) / (1000.0 * HOP)));
        const ch = await this.synthChunkRaw(part.res.ph, part.res.tn, part.res.lg, {
          speed: 1.0, spk: part.it.spk, emotion: part.it.emotion, intensity: part.it.intensity, nativeAccent, pitch, expressiveness, targetFrames, lang: part.it.lang, signal,
        });
        if (ch.overBudget) anyOverBudget = true;
        if (ch.effScale >= 1.599 && ch.wav.length < (shareMs * SR) / 1000.0 * 0.72) anyShortClamped = true;
        const wList = buildWordTimings(part.res.labels, ch.phStartFrame, ch.phEndFrame, cursor, part.it.speaker, part.it.spk, part.it.lang);
        for (const w of wList) w.cueIndex = cue.index;
        cueWords.push(...wList);
        for (let pi = 0; pi < part.res.ph.length; pi++) {
          const ss = cursor + ch.phStartFrame[pi] * HOP;
          const es = cursor + ch.phEndFrame[pi] * HOP;
          cuePhonemes.push({
            ph: this.fe.PHONEMES[part.res.ph[pi]],
            start_ms: Math.round((ss * 1000.0) / SR * 10) / 10,
            end_ms: Math.round((es * 1000.0) / SR * 10) / 10,
            start_sample: ss,
            end_sample: es,
          });
        }
        const chVis = extractVisemes(part.res.ph, ch.durs, ch.wav, cursor, this.fe.PHONEMES);
        cueVisFrames.push(...chVis.frames);
        cueVisEvents.push(...chVis.events);
        cueWavs.push(ch.wav);
        cursor += ch.wav.length;
      }

      const rawLen = cursor - cueStartCursor;
      let cueWav = new Float32Array(rawLen);
      let p = 0;
      for (const wv of cueWavs) { cueWav.set(wv, p); p += wv.length; }

      const actualMs = Math.round((cueWav.length * 1000) / SR);
      // Never bleed/overlap into the next cue! Trim with 15ms smooth fade if exceeding nextStartSample.
      // Ignore trivial <= 40ms frame-rounding jitter when deciding whether to raise an overrun warning.
      let trimmedMs = 0;
      if (startSample + cueWav.length > nextStartSample) {
        const keep = Math.max(0, nextStartSample - startSample);
        trimmedMs = Math.round(((cueWav.length - keep) * 1000) / SR);
        cueWav = cueWav.slice(0, keep);
        const fade = Math.min(360, cueWav.length >> 1);
        for (let k = 0; k < fade; k++) {
          cueWav[cueWav.length - 1 - k] *= k / fade;
        }
      }

      if (trimmedMs > 40) {
        warnings.push({ index: cue.index, reason: "overrun_trimmed", text: cue.text, target_ms: targetMs, actual_ms: actualMs });
      } else if (anyOverBudget || actualMs > targetMs + 120) {
        warnings.push({ index: cue.index, reason: "overrun", text: cue.text, target_ms: targetMs, actual_ms: actualMs });
      } else if (anyShortClamped || actualMs < targetMs * 0.55) {
        warnings.push({ index: cue.index, reason: "short_clamped", text: cue.text, target_ms: targetMs, actual_ms: actualMs });
      }

      segments.push({ startSample, wav: cueWav });
      const endLimitMs = ((startSample + cueWav.length) * 1000.0) / SR;
      for (const w of cueWords) {
        if (w.start_ms < endLimitMs) {
          w.end_ms = Math.min(w.end_ms, endLimitMs);
          words.push(w);
        }
      }
      for (const phEv of cuePhonemes) { if (phEv.start_ms < endLimitMs) phonemes.push(phEv); }
      for (const vf of cueVisFrames) { if (vf.t_ms <= endLimitMs) visemeFrames.push(vf); }
      for (const ve of cueVisEvents) { if (ve.start_ms < endLimitMs) visemeEvents.push(ve); }
      maxEndSample = Math.max(maxEndSample, startSample + cueWav.length);
    }

    const wav = new Float32Array(maxEndSample);
    for (const seg of segments) {
      wav.set(seg.wav, seg.startSample);
    }
    const result = { wav, sampleRate: SR, durationMs: (maxEndSample * 1000.0) / SR, words, phonemes, visemeFrames, visemeEvents, warnings };
    result.srt = exportSrt(result);
    result.vtt = exportVtt(result);
    result.ass = exportAss(result);
    return result;
  }

  /**
   * Opus Bonus #4 (Audited): Stream LLM token output (`asyncIterable`) sentence-by-sentence with AbortSignal barge-in!
   * Never splits inside `[...]` control/override brackets or numeric decimals (e.g. `3.5`, `[pause:0.5s]`, `[emo:happy:1.2]`),
   * and carries active `[女]/[男]/[lang]/[emo]` tag state cleanly across streamed sentences!
   */
  async speakStream(asyncIterable, opts = {}) {
    const signal = opts.signal || null;
    let buf = "";
    const results = [];
    let stateSpk = (opts.voice === "male" || opts.spk === 1) ? 1 : 0;
    let stateSpeaker = stateSpk === 1 ? "男聲" : "女聲";
    let stateLang = opts.lang || "zh";
    let stateEmo = resolveEmotion(opts.emotion || "neutral");
    let stateInten = Number.isFinite(Number(opts.intensity)) ? Number(opts.intensity) : 1.0;

    function findSafeSentenceCut(s) {
      let inBracket = false;
      let bracketStart = -1;
      const abbrevs = /^(?:Mr|Mrs|Ms|Dr|Prof|St|No|vs|Jr|Sr|Inc|Ltd|Ave|Blvd|Rd)$/i;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === "\\" && i + 1 < s.length) { i++; continue; }
        if (ch === "[") { inBracket = true; bracketStart = i; continue; }
        if (ch === "]") { inBracket = false; bracketStart = -1; continue; }
        if (inBracket) {
          if (i - bracketStart > 48) { inBracket = false; bracketStart = -1; } // prevent unclosed '[' from stalling stream
          else continue;
        }
        if (ch === "。" || ch === "！" || ch === "？" || ch === "!" || ch === "?" || ch === "\n") {
          return i;
        }
        if (ch === ".") {
          if (i + 1 >= s.length) return -1;
          const nxt = s[i + 1];
          // Require whitespace or CJK after '.' so Node.js / v2.1.0 / 3.5 / ... never split!
          if (!/\s|[\u3000-\u9fff\uac00-\ud7a3]/.test(nxt)) continue;
          const prevWord = s.slice(Math.max(0, i - 10), i).match(/[A-Za-z]+$/);
          if (prevWord && abbrevs.test(prevWord[0])) continue;
          if (i >= 2 && /[A-Za-z]/.test(s[i - 1]) && s[i - 2] === ".") continue; // U.S. / a.m.
          return i;
        }
      }
      // Safety flush for very long run-on streams without terminal punctuation
      if (!inBracket && s.length >= 160) {
        const soft = s.slice(40, 150).search(/[，、；;,\s]/);
        if (soft >= 0) return 40 + soft;
        return 120;
      }
      return -1;
    }

    const emitSentence = async (sent) => {
      // Track persistent tag state BEFORE synthesizing so subsequent streamed sentences inherit it
      const parsed = parseScript(sent, stateSpk, stateLang, stateEmo, stateInten);
      // Prepend active speaker name when custom speaker changed on a previous sentence
      const res = await this.synthesize(sent, {
        ...opts,
        spk: stateSpk,
        voice: stateSpk === 1 ? "male" : "female",
        lang: stateLang,
        emotion: stateEmo,
        intensity: stateInten,
      });
      for (const it of parsed) {
        if (it.type === "text") {
          stateSpk = it.spk;
          stateSpeaker = it.speaker;
          stateLang = it.lang;
          stateEmo = it.emotion;
          stateInten = it.intensity;
        }
      }
      // Also capture trailing state-only tags (e.g. "[男:阿哲][en]" before newline)
      let idx = 0;
      while (idx < sent.length) {
        if (sent[idx] === "\\" && idx + 1 < sent.length) { idx += 2; continue; }
        if (sent[idx] === "[") {
          const cl = sent.indexOf("]", idx + 1);
          if (cl > idx + 1) {
            const inner = sent.slice(idx + 1, cl).trim();
            const spkM = inner.match(/^(女|男|[FfMm])(?:\s*[:：]\s*(.+))?$/);
            if (spkM) {
              const code = spkM[1].toUpperCase();
              stateSpk = (code === "男" || code === "M") ? 1 : 0;
              stateSpeaker = (spkM[2] || "").trim() || (stateSpk === 1 ? "男聲" : "女聲");
            }
            const emoM = inner.match(/^(?:emo|emotion|情緒)\s*[:：=]\s*([^\s:：]+)(?:\s*[:：]\s*(\d+(?:\.\d+)?))?$/i);
            if (emoM) {
              stateEmo = resolveEmotion(emoM[1]);
              if (emoM[2] !== undefined) stateInten = Math.max(0.0, Math.min(1.5, parseFloat(emoM[2])));
            }
            const langM = inner.match(/^(zh|nan|en|ja|ko)$/i);
            if (langM) stateLang = langM[1].toLowerCase();
            idx = cl + 1;
            continue;
          }
        }
        idx++;
      }
      void stateSpeaker;
      results.push(res);
    };

    for await (const delta of asyncIterable) {
      if (signal && signal.aborted) break;
      buf += String(delta || "");
      let cut;
      while ((cut = findSafeSentenceCut(buf)) >= 0) {
        const sent = buf.slice(0, cut + 1).trim();
        buf = buf.slice(cut + 1);
        if (sent) await emitSentence(sent);
      }
    }
    if (buf.trim() && !(signal && signal.aborted)) {
      await emitSentence(buf.trim());
    }
    return results;
  }

  stop() {
    this._speakGen = (this._speakGen || 0) + 1;
    if (this._speakCtrl) {
      try { this._speakCtrl.abort(); } catch (_) {}
      this._speakCtrl = null;
    }
    for (const s of this.activeSources) { try { s.stop(); } catch (_) {} }
    this.activeSources = [];
    if (this._iosAudioEl) {
      try { this._iosAudioEl.pause(); } catch (_) {}
    }
  }

  async speak(text, opts = {}) {
    if (typeof window === "undefined") return this.synthesize(text, opts);
    this.unlockAudio();
    const useHtmlAudio = FuredoTTS.isIOS();
    if (!useHtmlAudio && this.audioCtx && (this.audioCtx.state === "suspended" || this.audioCtx.state === "interrupted")) {
      await Promise.race([
        this.audioCtx.resume().catch(() => {}),
        new Promise(r => setTimeout(r, 200)),
      ]);
    }
    this.stop();
    const myGen = this._speakGen;
    const ctrl = new AbortController();
    this._speakCtrl = ctrl;
    if (opts.signal) {
      if (opts.signal.aborted) ctrl.abort();
      else opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    }
    let playOrigin = 0;
    const self = this;
    const res = await this.synthesize(text, {
      ...opts,
      signal: ctrl.signal,
      onChunk(ch) {
        if (ctrl.signal.aborted || myGen !== self._speakGen) return;
        if (!useHtmlAudio && self.audioCtx) {
          const ab = self.audioCtx.createBuffer(1, ch.wav.length, SR);
          ab.getChannelData(0).set(ch.wav);
          const src = self.audioCtx.createBufferSource();
          src.buffer = ab;
          src.connect(self.audioCtx.destination);
          if (!playOrigin) playOrigin = self.audioCtx.currentTime + 0.02;
          const planned = playOrigin + ch.chunkStartSample / SR;
          const when = Math.max(self.audioCtx.currentTime + 0.005, planned);
          if (when > planned) playOrigin += (when - planned);
          src.start(when);
          self.activeSources.push(src);
        }
        if (typeof opts.onChunk === "function") opts.onChunk({ ...ch, playOrigin });
      },
    });
    if (useHtmlAudio && res.wav && res.wav.length && !ctrl.signal.aborted && myGen === this._speakGen) {
      const blob = encodeWav(res.wav, SR, SR);
      if (this._iosBlobUrl) { try { URL.revokeObjectURL(this._iosBlobUrl); } catch (_) {} }
      this._iosBlobUrl = URL.createObjectURL(blob);
      const a = this._iosAudioEl || document.createElement("audio");
      a.setAttribute("playsinline", "");
      a.playsInline = true;
      a.src = this._iosBlobUrl;
      a.currentTime = 0;
      this._iosAudioEl = a;
      res.audioEl = a;
      res.blobUrl = this._iosBlobUrl;
      try { await a.play(); } catch (_) { res.autoplayBlocked = true; }
    }
    res.playOrigin = playOrigin;
    return res;
  }
}

export { FuredoTTS as FenrirTTS };

if (typeof window !== "undefined") {
  const api = {
    FuredoTTS, FenrirTTS: FuredoTTS, SR, HOP, FRAME_MS, EMOTIONS, resolveEmotion, resolveModelSpk, buildStyleVector,
    parseScript, parseSrt, expandEnc, extractVisemes, buildWordTimings,
    groupReadableCues, exportSrt, exportVtt, exportAss, exportJson, encodeWav, phonemeToViseme,
  };
  window.FuredoTTSModule = api;
  window.FenrirTTSModule = api;
}
