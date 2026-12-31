/**
 * Splits an ONNX model in memory: returns a small graph whose large tensors are "external data" pointing at byte ranges
 * of the original file, called `location`. ONNX Runtime then copies each tensor once to its final place, instead of
 * first holding the whole file next to its unpacked copy.
 */
export function detach(src, location) {
  const varint = (n) => { const b = []; while (n > 127) { b.push((n % 128) | 128); n = Math.floor(n / 128); } b.push(n); return Uint8Array.from(b); };
  const concat = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
  const field = (no, data) => concat([varint(no * 8 + 2), varint(data.length), data]), text = (s) => new TextEncoder().encode(String(s));
  function* fields([p, end]) {
    const read = () => { let v = 0, m = 1, b; do { b = src[p++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
    while (p < end) {
      const from = p, tag = read(), wire = tag % 8;
      let data = null;
      if (wire === 0) read(); else if (wire === 1) p += 8; else if (wire === 5) p += 4;
      else if (wire === 2) { const n = read(); data = [p, p + n]; p += n; } else throw new Error(`ONNX wire type ${wire}`);
      yield { no: Math.floor(tag / 8), from, to: p, data };
    }
  }
  const rewrite = (range, no, fn) => concat([...fields(range)].map((f) => (f.no === no ? field(no, fn(f.data)) : src.subarray(f.from, f.to))));
  const entry = (k, v) => field(13, concat([field(1, text(k)), field(2, text(v))]));
  const tensor = (range) => {
    const all = [...fields(range)], raw = all.find((f) => f.no === 9), size = raw ? raw.data[1] - raw.data[0] : 0; // raw_data
    if (size < 4096) return src.subarray(...range);
    return concat([...all.filter((f) => f !== raw).map((f) => src.subarray(f.from, f.to)),
      entry("location", location), entry("offset", raw.data[0]), entry("length", size), Uint8Array.of(14 * 8, 1)]); // data_location = EXTERNAL
  };
  return { graph: rewrite([0, src.length], 7, (graph) => rewrite(graph, 5, tensor)) }; // ModelProto.graph, GraphProto.initializer
}
