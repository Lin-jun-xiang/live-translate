// Face-to-face use means loudspeakers: our own speech gets back into the mic, in the *other* language,
// and would be translated back forever. Browser echo cancellation removes most of it; this catches the rest
// by comparing what was heard with what was playing at that moment.
const grams = (s) => {
  const t = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), out = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out.length ? out : t ? [t] : [];
};
/** played: [{ text, from, to }] in ms. True if `text`, heard during [from, to], is mostly playback. */
export function isEcho(text, from, to, played, margin = 600) {
  const near = played.filter((p) => p.from < to && p.to + margin > from);
  if (!near.length) return false;
  const heard = grams(text);
  if (!heard.length) return true;
  const said = near.map((p) => p.text).join(" ").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return heard.filter((g) => said.includes(g)).length / heard.length >= 0.6;
}
