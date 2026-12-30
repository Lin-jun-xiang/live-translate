// Decides which part of a partial transcript is stable enough to translate now.
import { joinTokens } from "./sensevoice.js";

const STRONG = /[。？！?!.]$/, WEAK = /[，,、；;]$/, PUNCT = /^[▁\s。？！?!.，,、；;]+$/;
const size = (s) => (s.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0) + (s.match(/[A-Za-z0-9']+/g)?.length ?? 0) * 1.5;

/** Returns { text, cut } (cut = sample offset) or null. `previous` is the last partial's text. */
export function stableClause(tokens, previous) {
  for (let i = tokens.length - 3; i > 0; i--) {
    const { p } = tokens[i];
    if (!PUNCT.test(p)) continue;
    const after = tokens.slice(i + 1).filter((t) => !PUNCT.test(t.p));
    if (after.length < 2 || (p.endsWith(".") && /^\d/.test(after[0].p))) continue;
    const text = joinTokens(tokens.slice(0, i + 1)), n = size(text);
    if (!(STRONG.test(p) ? n >= 2 : WEAK.test(p) && n >= 6)) continue;
    const bare = text.slice(0, -1);
    if (!previous.startsWith(bare)) continue; // must survive two decodes in a row
    let b = i - 1;
    while (b > 0 && PUNCT.test(tokens[b].p)) b--;
    return { text, cut: Math.round((tokens[b].at + after[0].at) / 2) };
  }
  return null;
}
