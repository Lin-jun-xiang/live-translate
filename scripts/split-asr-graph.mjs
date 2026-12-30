// Makes public/asr/sensevoice-q4.graph.onnx: the SenseVoice graph without its weights.
//
// Large tensors become ONNX "external data" pointing at byte ranges INSIDE the original model_q4.onnx, so the
// browser can hand that file straight to WebGPU instead of copying it through WASM memory, which phones lack.
// Usage: node scripts/split-asr-graph.mjs path/to/model_q4.onnx
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";

const src = readFileSync(process.argv[2]);
const varint = (n) => { const b = []; while (n > 127) { b.push((n % 128) | 128); n = Math.floor(n / 128); } b.push(n); return Buffer.from(b); };
const field = (no, data) => Buffer.concat([varint(no * 8 + 2), varint(data.length), data]);
function* fields(start, end) { // yields { no, from, to, data: [start, end] | null }
  let p = start;
  const read = () => { let v = 0, m = 1, b; do { b = src[p++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
  while (p < end) {
    const from = p, tag = read(), no = Math.floor(tag / 8), wire = tag % 8;
    let data = null;
    if (wire === 0) read();
    else if (wire === 1) p += 8;
    else if (wire === 5) p += 4;
    else if (wire === 2) { const n = read(); data = [p, p + n]; p += n; }
    else throw new Error(`wire type ${wire}`);
    yield { no, from, to: p, data };
  }
}
let moved = 0, count = 0;
function tensor([start, end]) {
  const all = [...fields(start, end)], raw = all.find((f) => f.no === 9); // TensorProto.raw_data
  if (!raw || raw.data[1] - raw.data[0] < 4096) return src.subarray(start, end);
  const size = raw.data[1] - raw.data[0], entry = (k, v) => field(13, Buffer.concat([field(1, Buffer.from(k)), field(2, Buffer.from(String(v)))]));
  moved += size; count++;
  return Buffer.concat([...all.filter((f) => f !== raw).map((f) => src.subarray(f.from, f.to)),
    entry("location", "weights"), entry("offset", raw.data[0]), entry("length", size), Buffer.from([14 * 8, 1])]); // data_location = EXTERNAL
}
const rewrite = (range, no, fn) => Buffer.concat([...fields(...range)].map((f) => (f.no === no ? field(no, fn(f.data)) : src.subarray(f.from, f.to))));
const out = rewrite([0, src.length], 7, (graph) => rewrite(graph, 5, tensor)); // ModelProto.graph, GraphProto.initializer
mkdirSync("public/asr", { recursive: true });
writeFileSync("public/asr/sensevoice-q4.graph.onnx", out);
console.log(`${count} tensors, ${(moved / 1e6).toFixed(1)} MB external, graph ${(out.length / 1e6).toFixed(2)} MB, source sha256 ${createHash("sha256").update(src).digest("hex")}`);
