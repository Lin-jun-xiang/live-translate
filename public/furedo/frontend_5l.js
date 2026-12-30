// Furedo-TTS-1-Nano Thin WASM Loader (Public SDK Shell — Multilingual G2P Core compiled in furedo_g2p_core.wasm)
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else {
    const api = factory();
    root.FuredoG2pWasm = api;
    root.FenrirG2pWasm = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  const enc = new TextEncoder();
  const dec = new TextDecoder("utf-8");

  async function loadWasmG2p(wasmBytes) {
    const rawBytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
    const mod = await WebAssembly.compile(rawBytes);
    let instance = await WebAssembly.instantiate(mod, {});
    let ex = instance.exports;
    let savedLex = null;
    let useEmbedded = false;
    const savedOverrides = [];
    const memU8 = () => new Uint8Array(ex.memory.buffer);

    function writeUtf8(str) {
      const bytes = enc.encode(str || "");
      const ptr = ex.alloc(bytes.length || 1) >>> 0;
      if (bytes.length > 0) memU8().set(bytes, ptr);
      return [ptr, bytes.length];
    }

    function freeUtf8(ptr, len) {
      ex.dealloc(ptr >>> 0, len || 1);
    }

    function unpackStr(packedBigInt) {
      const u = BigInt.asUintN(64, packedBigInt);
      const ptr = Number(u >> 32n);
      const len = Number(u & 0xFFFFFFFFn);
      return dec.decode(memU8().subarray(ptr, ptr + len));
    }

    const meta = JSON.parse(unpackStr(ex.get_meta_json()));
    const PHONEMES = meta.phonemes;
    const PH2ID = Object.fromEntries(PHONEMES.map((p, i) => [p, i]));
    const LANG2ID = meta.lang2id;

    function _loadLexIntoCurrent(zhStr, enStr, nanStr, jaStr) {
      const a = writeUtf8(zhStr);
      const b = writeUtf8(enStr);
      const c = writeUtf8(nanStr);
      const d = writeUtf8(jaStr);
      try {
        const rc = ex.init_lexicons(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
        if (rc !== 0) throw new Error("furedo_g2p_core.wasm init_lexicons failed rc=" + rc);
      } finally {
        freeUtf8(a[0], a[1]); freeUtf8(b[0], b[1]); freeUtf8(c[0], c[1]); freeUtf8(d[0], d[1]);
      }
    }

    function _applyOvIntoCurrent(s) {
      const a = writeUtf8(s);
      try {
        if (typeof ex.apply_overrides_json === "function") {
          const res = JSON.parse(unpackStr(ex.apply_overrides_json(a[0], a[1])));
          if (!res.ok) throw new Error((res.errors && res.errors[0]) || "apply_overrides failed");
          return res;
        }
        const rc = ex.apply_overrides(a[0], a[1]);
        if (rc !== 0) throw new Error("apply_overrides failed rc=" + rc);
        return { ok: true, applied: 0, skipped: 0, errors: [] };
      } finally {
        freeUtf8(a[0], a[1]);
      }
    }

    function _recoverAfterTrap() {
      instance = new WebAssembly.Instance(mod, {});
      ex = instance.exports;
      if (useEmbedded && typeof ex.init_embedded === "function") {
        const rc = ex.init_embedded();
        if (rc !== 0) throw new Error("furedo_g2p_core.wasm init_embedded failed rc=" + rc);
      } else if (savedLex) {
        _loadLexIntoCurrent(savedLex[0], savedLex[1], savedLex[2], savedLex[3]);
      }
      for (const s of savedOverrides) _applyOvIntoCurrent(s);
    }

    function _guard(fn) {
      try { return fn(); }
      catch (err) {
        if (err instanceof WebAssembly.RuntimeError) {
          _recoverAfterTrap();
          try { return fn(); }
          catch (err2) {
            if (err2 instanceof WebAssembly.RuntimeError) _recoverAfterTrap();
            throw err2;
          }
        }
        throw err;
      }
    }

    function initEmbedded() {
      if (typeof ex.init_embedded !== "function") {
        throw new Error("WASM binary does not support embedded lexicons");
      }
      _guard(() => {
        const rc = ex.init_embedded();
        if (rc !== 0) throw new Error("furedo_g2p_core.wasm init_embedded failed rc=" + rc);
      });
      useEmbedded = true;
      savedLex = null;
      savedOverrides.length = 0;
      return true;
    }

    function getStylesJson() {
      if (typeof ex.get_styles_json !== "function") return null;
      return _guard(() => JSON.parse(unpackStr(ex.get_styles_json())));
    }

    function initLexicons(zhJsonStr, enTxtStr, nanJsonStr, jaTxtStr) {
      const zh = typeof zhJsonStr === "string" ? zhJsonStr : JSON.stringify(zhJsonStr);
      const en = enTxtStr || "";
      const nan = typeof nanJsonStr === "string" ? nanJsonStr : JSON.stringify(nanJsonStr);
      const ja = jaTxtStr || "";
      _guard(() => _loadLexIntoCurrent(zh, en, nan, ja));
      useEmbedded = false;
      savedLex = [zh, en, nan, ja];
      savedOverrides.length = 0;
      return true;
    }

    function applyCommunityOverrides(ovObjOrStr) {
      const s = typeof ovObjOrStr === "string" ? ovObjOrStr : JSON.stringify(ovObjOrStr || {});
      const res = _guard(() => _applyOvIntoCurrent(s));
      savedOverrides.push(s);
      return res;
    }

    function detectLang(text, mode) {
      return _guard(() => {
        const a = writeUtf8(text || "");
        const b = writeUtf8(mode || "auto");
        try { return unpackStr(ex.detect_lang(a[0], a[1], b[0], b[1])); }
        finally { freeUtf8(a[0], a[1]); freeUtf8(b[0], b[1]); }
      });
    }

    function textToPhonemes5L(text, mode) {
      return _guard(() => {
        const a = writeUtf8(text || "");
        const b = writeUtf8(mode || "auto");
        try { return JSON.parse(unpackStr(ex.g2p_json(a[0], a[1], b[0], b[1]))); }
        finally { freeUtf8(a[0], a[1]); freeUtf8(b[0], b[1]); }
      });
    }

    function textToPhonemesV6(text, mode) {
      return _guard(() => {
        const a = writeUtf8(text || "");
        const b = writeUtf8(mode || "auto");
        try { return JSON.parse(unpackStr(ex.g2p_v6_json(a[0], a[1], b[0], b[1]))); }
        finally { freeUtf8(a[0], a[1]); freeUtf8(b[0], b[1]); }
      });
    }

    function splitIntoChunks(text, maxChars = 56) {
      const n = Number(maxChars);
      const mc = Number.isFinite(n) && n > 0 ? Math.min(10000, Math.max(1, Math.floor(n))) : 56;
      return _guard(() => {
        const a = writeUtf8(text || "");
        try { return JSON.parse(unpackStr(ex.split_chunks_json(a[0], a[1], mc))); }
        finally { freeUtf8(a[0], a[1]); }
      });
    }

    return {
      PHONEMES, PH2ID, LANG2ID, engine: meta.engine, embedded: !!meta.embedded,
      initEmbedded, getStylesJson, initLexicons, applyCommunityOverrides, detectLang, textToPhonemes5L, textToPhonemesV6, splitIntoChunks,
    };
  }

  return { loadWasmG2p };
});
