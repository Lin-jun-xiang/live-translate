// Downloads Mozilla's released translation models (MPL-2.0) into public/mt/, still gzipped and split
// into parts below the 25 MiB per-file limit of free static hosts. Run once: npm run models
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

const DB = "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json";
const PAIRS = { "zh-en": "zh_hant-en", "en-zh": "en-zh_hant", "ja-en": "ja-en", "en-ja": "en-ja", "ko-en": "ko-en", "en-ko": "en-ko" };
const PART = 20 * 1024 * 1024;

const db = await (await fetch(DB)).json();
mkdirSync("public/mt", { recursive: true });
const registry = {};
await Promise.all(Object.entries(PAIRS).map(async ([key, pair]) => {
  // "base-memory" is the size Mozilla ships on phones.
  const m = db.models[pair].find((x) => x.architecture === "base-memory" && x.releaseStatus?.startsWith("Release"));
  const entry = (registry[key] = { vocabs: [] });
  for (const { path } of Object.values(m.files)) {
    const name = path.split("/").pop();
    const kind = /^model/.test(name) ? "model" : /^lex/.test(name) ? "lex" : /vocab/.test(name) ? "vocab" : null;
    if (!kind) continue;
    const res = await fetch(`${db.baseUrl}/${path}`);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
    const bytes = Buffer.from(await res.arrayBuffer()), parts = [];
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error(`not gzip: ${path}`);
    for (let i = 0; i * PART < bytes.length; i++) {
      const file = `${key}.${name.split(".")[0]}.${m.version ?? "1"}.${i}.part`;
      writeFileSync(`public/mt/${file}`, bytes.subarray(i * PART, (i + 1) * PART));
      parts.push(file);
    }
    if (kind === "vocab") entry.vocabs[/^trg/.test(name) ? 1 : 0] = parts; else entry[kind] = parts;
  }
  if (!entry.model || !entry.lex || !entry.vocabs[0]) throw new Error(`incomplete: ${key}`);
}));
if (!existsSync("public/mt/LICENSE")) writeFileSync("public/mt/LICENSE", "Translation models by Mozilla (https://github.com/mozilla/translations), unmodified,\nlicensed under the Mozilla Public License 2.0: https://mozilla.org/MPL/2.0/\n");
writeFileSync("src/bergamot-models.json", JSON.stringify(registry, null, 1));
