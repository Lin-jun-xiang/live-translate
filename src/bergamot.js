import { loadBergamot } from "./vendor/bergamot/bergamot-translator.js";

// Thin wrapper around the Bergamot (Marian) WASM engine used by Firefox Translations.
const CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
cpu-threads: 0
gemm-precision: int8shiftAlphaAll
skip-cost: true
alignment: soft
quiet: true
quiet-translation: true
max-length-break: 128
mini-batch-words: 1024
workspace: 128
max-length-factor: 2.0
`;

export class Bergamot {
  static create(wasmBinary) {
    return new Promise((resolve, reject) => {
      const module = loadBergamot({ wasmBinary, print() {}, printErr: console.warn, onAbort: reject, onRuntimeInitialized: () => resolve(new Bergamot(module)) });
    });
  }
  constructor(module) {
    this.m = module;
    this.service = new module.BlockingService({ cacheSize: 0 });
  }
  /** key: "zh-en"; files: { model, lex, vocabs: [shared] | [source, target] }. One model at a time: a second one replaces the first. */
  load(key, { model, lex, vocabs }) {
    this.model?.delete();
    this.model = null;
    const mem = (bytes, align) => { const a = new this.m.AlignedMemory(bytes.length, align); a.getByteArrayView().set(bytes); return a; };
    const list = new this.m.AlignedMemoryList();
    for (const v of vocabs) list.push_back(mem(v, 64));
    this.model = new this.m.TranslationModel(...key.split("-"), CONFIG, mem(model, 256), mem(lex, 64), list, null);
  }
  translate(text) {
    const input = new this.m.VectorString(), options = new this.m.VectorResponseOptions();
    input.push_back(text);
    options.push_back({ alignment: false, html: false, qualityScores: false });
    const res = this.service.translate(this.model, input, options), out = res.get(0).getTranslatedText();
    for (const o of [res, input, options]) o.delete();
    return out.trim();
  }
}
