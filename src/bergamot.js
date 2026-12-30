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

/** Every model needs 300-350 MB. Taking it at once avoids growing, which in some browsers copies everything each time. */
function reserve() {
  for (const initial of [5600, 640]) { // pages of 64 KiB
    try { return new WebAssembly.Memory({ initial, maximum: 32768 }); } catch (e) { if (initial === 640) throw e; }
  }
}

export class Bergamot {
  /**
   * code: a compiled WebAssembly.Module. memory: pass a previous engine's `memory` to take it over, once that engine
   * is no longer used. The engine misbehaves after its model is replaced (state is left behind), so changing models
   * means a new engine, but iOS is slow to free old memory, so it has to live in the same place: wiped, then reused.
   */
  static create(code, memory) {
    // Without this, garbage collection would later run destructors of the previous engine on memory it no longer owns.
    // Nothing leaks: what matters is deleted explicitly, and the whole memory is wiped here.
    globalThis.FinalizationRegistry = undefined;
    if (memory) new Uint8Array(memory.buffer).fill(0);
    memory ??= reserve();
    return new Promise((resolve, reject) => {
      const module = loadBergamot({
        wasmMemory: memory,
        instantiateWasm(imports, done) { WebAssembly.instantiate(code, imports).then(done, reject); return {}; },
        print() {}, printErr: console.warn, onAbort: reject,
        onRuntimeInitialized: () => resolve(Object.assign(new Bergamot(module), { memory })),
      });
    });
  }
  constructor(module) {
    this.m = module;
    this.service = new module.BlockingService({ cacheSize: 0 });
  }
  /** key: "zh-en"; files: { model, lex, vocabs: [shared] | [source, target] }, each { size, stream }. Once per engine. */
  async load(key, { model, lex, vocabs }) {
    const mem = async ({ size, stream }, align) => { // unpacked straight into the engine's memory
      const a = new this.m.AlignedMemory(size, align);
      let at = 0;
      for (const reader = stream.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        a.getByteArrayView().set(value, at); at += value.length;
      }
      if (at !== size) throw new Error("翻譯模型不完整");
      return a;
    };
    const list = new this.m.AlignedMemoryList();
    for (const v of vocabs) list.push_back(await mem(v, 64));
    this.model = new this.m.TranslationModel(...key.split("-"), CONFIG, await mem(model, 256), await mem(lex, 64), list, null);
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
