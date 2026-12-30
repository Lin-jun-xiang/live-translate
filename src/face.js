// Face-to-face view: the phone lies between two people. The lower half is for the owner (first language), the upper
// half is turned round for the other person, and each of them reads everything in their own language.
const TEXT = {
  zh: { hello: "請說話，我來翻譯", idle: "點一下中間的光球開始", loading: "準備中…", listening: "請說話", recording: "錄音中，說完點一下光球", thinking: "翻譯中…", speaking: "播放翻譯中，請稍候", failed: "翻譯不出來，請再說一次" },
  en: { hello: "Speak, and I’ll translate", idle: "Tap the orb to start", loading: "Getting ready…", listening: "Go ahead, speak", recording: "Recording. Tap the orb when done", thinking: "Translating…", speaking: "Playing translation, please wait", failed: "Couldn’t translate that. Please say it again" },
  ja: { hello: "お話しください。\n翻訳します", idle: "中央の光をタップして開始", loading: "準備中…", listening: "お話しください", recording: "録音中。終わったら光をタップ", thinking: "翻訳中…", speaking: "翻訳を再生中です。お待ちください", failed: "翻訳できませんでした。もう一度お話しください" },
  ko: { hello: "말씀하시면 통역해 드려요", idle: "가운데 빛을 눌러 시작하세요", loading: "준비 중…", listening: "말씀하세요", recording: "녹음 중입니다. 끝나면 빛을 누르세요", thinking: "번역 중…", speaking: "번역을 재생 중입니다. 잠시만요", failed: "번역하지 못했어요. 다시 말씀해 주세요" },
};
const KEEP = 30; // turns shown per side

/** halves: [upper, lower]; names, tags: language code -> display name, BCP 47 tag */
export function createFace(halves, names, tags) {
  const p = (cls, text) => Object.assign(document.createElement("p"), { className: cls, textContent: text });
  const long = (text) => text.length > (/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(text) ? 36 : 80);
  return {
    /** langs: [upper, lower]; turns: { from, to, src, dst, failed, playing }; partial: { lang, text } or null */
    draw(langs, turns, partial) {
      halves.forEach((half, i) => {
        const me = langs[i], [name, lines] = half.children;
        const shown = turns.filter((t) => t.from === me || t.to === me).slice(-KEEP).map((t) => {
          const mine = t.from === me, text = mine ? t.src : t.failed ? TEXT[me].failed : t.dst || "…";
          const el = p(`line ${mine ? "mine" : "theirs"}`, text);
          el.classList.toggle("playing", !!t.playing); el.classList.toggle("long", long(text));
          return el;
        });
        if (partial) shown.push(partial.lang === me ? p("line mine partial", partial.text) : p("line theirs wait", "…"));
        half.lang = tags[me];
        name.textContent = names[me];
        lines.replaceChildren(...(shown.length ? shown : [p("hello", TEXT[me].hello)]));
        lines.scrollTop = lines.scrollHeight;
      });
    },
    /** detail: a fuller message for the owner's half, such as download progress or an error */
    status(langs, state, detail, error) {
      halves.forEach((half, i) => {
        const el = half.lastElementChild, text = (i === 1 && detail) || TEXT[langs[i]][state];
        if (el.textContent !== text) el.textContent = text;
        el.classList.toggle("error", i === 1 && error);
      });
    },
  };
}
