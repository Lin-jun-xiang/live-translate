import { readdirSync, rmSync } from "node:fs";

const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
// ONNX Runtime's WebGPU wasm is loaded from jsDelivr; the bundled copy is unused and
// exceeds Cloudflare Pages' 25 MiB per-file limit.
const dropUnusedOrt = {
  name: "drop-unused-ort",
  closeBundle() {
    for (const f of readdirSync("dist/assets")) if (/^ort-wasm.*\.wasm$/.test(f)) rmSync(`dist/assets/${f}`);
  },
};
export default {
  base: "./",
  plugins: [dropUnusedOrt],
  worker: { format: "es" },
  // Workers import these; without this the first dev run re-bundles mid-load and fetches fail.
  optimizeDeps: { include: ["onnxruntime-web/webgpu", "@huggingface/transformers", "opencc-js/cn2t"] },
  build: { target: "esnext" },
  server: { headers },
  preview: { headers },
};
