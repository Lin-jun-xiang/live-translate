// SenseVoiceSmall (CTC) on ONNX Runtime: kaldi fbank -> LFR -> CMVN -> greedy CTC.
const N_FFT = 512, FRAME = 400, SHIFT = 160, BINS = N_FFT / 2;

const hamming = Float64Array.from({ length: FRAME }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
const cosT = Float64Array.from({ length: BINS }, (_, i) => Math.cos((-2 * Math.PI * i) / N_FFT));
const sinT = Float64Array.from({ length: BINS }, (_, i) => Math.sin((-2 * Math.PI * i) / N_FFT));

function fft(re, im) {
  for (let i = 1, j = 0; i < N_FFT; i++) {
    let bit = N_FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= N_FFT; len <<= 1) {
    const half = len >> 1, step = N_FFT / len;
    for (let i = 0; i < N_FFT; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = cosT[k * step], wi = sinT[k * step], a = i + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
}

function melFilters(nMel) {
  const mel = (f) => 1127 * Math.log(1 + f / 700);
  const lo = mel(20), step = (mel(8000) - lo) / (nMel + 1);
  return Array.from({ length: nMel }, (_, m) => {
    const l = lo + m * step, c = l + step, r = c + step, w = [];
    let first = -1;
    for (let i = 0; i < BINS; i++) {
      const x = mel((i * 16000) / N_FFT);
      if (x > l && x < r) { if (first < 0) first = i; w.push(x <= c ? (x - l) / step : (r - x) / step); }
    }
    return { first, w };
  });
}

export function features(pcm, cfg) {
  const nMel = cfg.num_mel_bins, m = cfg.lfr_m, n = cfg.lfr_n, dim = nMel * m;
  const T = Math.max(0, 1 + Math.floor((pcm.length - FRAME) / SHIFT));
  if (!T) return null;
  const filters = (cfg._mel ??= melFilters(nMel));
  const fb = new Float32Array(T * nMel), re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (let t = 0; t < T; t++) {
    re.fill(0); im.fill(0);
    let mean = 0;
    for (let i = 0; i < FRAME; i++) mean += (re[i] = pcm[t * SHIFT + i] * 32768);
    mean /= FRAME;
    for (let i = 0; i < FRAME; i++) re[i] -= mean;
    for (let i = FRAME - 1; i > 0; i--) re[i] -= 0.97 * re[i - 1];
    re[0] -= 0.97 * re[0];
    for (let i = 0; i < FRAME; i++) re[i] *= hamming[i];
    fft(re, im);
    for (let b = 0; b < nMel; b++) {
      const { first, w } = filters[b];
      let e = 0;
      for (let i = 0; i < w.length; i++) { const k = first + i; e += w[i] * (re[k] * re[k] + im[k] * im[k]); }
      fb[t * nMel + b] = Math.log(Math.max(e, 1.1920929e-7));
    }
  }
  const L = Math.ceil(T / n), out = new Float32Array(L * dim), pad = (m - 1) >> 1;
  for (let i = 0; i < L; i++) for (let j = 0; j < m; j++) {
    const src = Math.min(T - 1, Math.max(0, i * n + j - pad)) * nMel;
    for (let b = 0; b < nMel; b++) {
      const d = j * nMel + b;
      out[i * dim + d] = (fb[src + b] + cfg.cmvn_shift[d]) * cfg.cmvn_scale[d];
    }
  }
  return { data: out, length: L, dim };
}

export const joinTokens = (tokens) => tokens.map((t) => t.p).join("").replaceAll("▁", " ")
  .replace(/(?<=[\u3040-\u30ff\u3400-\u9fff、。，？！]) +| +(?=[\u3040-\u30ff\u3400-\u9fff、。，？！])/g, "").trim();

/** Text written in the wrong script is a sign that the language was wrong. */
function scriptBonus(text, lang) {
  const n = (re) => text.match(re)?.length ?? 0, kana = n(/[\u3040-\u30ff]/g), han = n(/[\u3400-\u9fff]/g), hangul = n(/[\uac00-\ud7af]/g), latin = n(/[a-z]/gi);
  const right = { zh: han, ja: kana + han, ko: hangul, en: latin }[lang], all = kana + han + hangul + latin;
  return all ? (right / all - 1) * 1.5 : 0;
}

export class SenseVoice {
  constructor(ort, session, prep, config, tokenizer) {
    Object.assign(this, { ort, session, prep, config });
    const v = tokenizer.model.vocab;
    this.vocab = [];
    if (Array.isArray(v)) v.forEach((x, i) => (this.vocab[i] = x[0]));
    else for (const k in v) this.vocab[v[k]] = k;
    for (const a of tokenizer.added_tokens ?? []) this.vocab[a.id] = a.content;
  }

  /** Transcribe speech known to be in one of `langs`. */
  async transcribe(pcm, langs) {
    const f = features(pcm, this.prep);
    if (!f) return { text: "", lang: langs[0], tokens: [] };
    const r = await this.run(f, "auto", langs);
    if (langs.includes("ja") && r.detected === "zh" && /[\u3040-\u30ff]{2}/.test(r.text)) return this.run(f, "ja", langs); // kana is never Chinese
    if (r.detected === r.lang) return r;
    // The model heard a third language (short or accented speech): try both of ours and keep the more confident one.
    const [x, y] = [await this.run(f, langs[0], langs), await this.run(f, langs[1], langs)];
    return y.confidence > x.confidence ? y : x;
  }

  async run(f, prompt, langs) {
    const { ort } = this, i64 = (a) => new ort.Tensor("int64", BigInt64Array.from(a, BigInt), [a.length]);
    const { logits } = await this.session.run({
      input_features: new ort.Tensor("float32", f.data, [1, f.length, f.dim]),
      attention_mask: new ort.Tensor("int64", new BigInt64Array(f.length).fill(1n), [1, f.length]),
      language: i64([this.config.lid_dict[prompt]]),
      textnorm: i64([this.config.textnorm_dict.withitn]),
    });
    const [, T, V] = logits.dims, d = logits.data;
    const tokens = []; // { p: piece, at: sample offset }, first 4 frames are prompt tokens
    let prev = -1, detected = null, sum = 0;
    // Frame 0 carries the language-ID distribution; compare only the two languages in use.
    this.lid ??= Object.fromEntries(Object.keys(this.config.lid_dict).map((l) => [l, this.vocab.indexOf(`<|${l}|>`)]));
    const score = (l) => (l === "zh" ? Math.max(d[this.lid.zh], d[this.lid.yue]) : d[this.lid[l]]);
    const lang = prompt !== "auto" ? prompt : langs.reduce((x, y) => (score(y) > score(x) ? y : x));
    for (let t = 0; t < T; t++) {
      let best = 0, bv = -Infinity;
      for (let k = 0, o = t * V; k < V; k++) if (d[o + k] > bv) { bv = d[o + k]; best = k; }
      if (best !== prev && best !== this.config.blank_id) {
        const p = this.vocab[best] ?? "";
        const tag = /^<\|(.*)\|>$/.exec(p);
        if (tag) { if (tag[1] in this.config.lid_dict) detected = tag[1]; }
        else if (!/^<.*>$/.test(p)) {
          let z = 0; // log-softmax of the winner
          for (let k = 0, o = t * V; k < V; k++) z += Math.exp(d[o + k] - bv);
          sum -= Math.log(z);
          tokens.push({ p, at: Math.max(0, t - 4) * this.prep.lfr_n * SHIFT });
        }
      }
      prev = best;
    }
    logits.dispose?.();
    return { text: joinTokens(tokens), lang, detected, tokens, confidence: tokens.length ? sum / tokens.length + scriptBonus(joinTokens(tokens), lang) : -Infinity };
  }
}
