# 面對面翻譯

選兩種語言（中文、英文、日文、韓文），按下語音球開始。會自動判斷是哪一種語言並唸出翻譯。

**線上使用：<https://lin-jun-xiang.github.io/live-translate/>**

| 開始 | 即時翻譯 | 面對面 | 設定 |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/start.webp" width="200" alt="開始畫面：選擇語言與模式"> | <img src="docs/screenshots/live.webp" width="200" alt="即時翻譯：中英對話逐句翻譯"> | <img src="docs/screenshots/face-to-face.webp" width="200" alt="面對面模式：上半部轉向對方，各看各的語言"> | <img src="docs/screenshots/settings.webp" width="200" alt="設定：聲音、輪流說話、已下載的檔案"> |

<sub>實際執行畫面：在電腦版 Chrome 以手機尺寸、播放測試錄音擷取。</sub>

- 即時翻譯：邊聽邊翻，再按一次停止。
- 錄音翻譯：按一次開始錄音，再按一次結束並輸出翻譯。
- 面對面：右上角進入，畫面分成上下兩半，上半部轉向對方，各看各的語言。兩種模式都能用。
- 用過一次之後，網頁、引擎和模型都存在裝置上，再開不用重新下載，沒有網路也能用。

全部在瀏覽器執行，沒有後端。

麥克風 → Silero VAD → SenseVoice（辨識＋語言判斷）→ 翻譯 → Furedo-TTS-1-Nano → 喇叭

## 使用

    npm install
    npm run models   # 下載 Mozilla 翻譯模型到 public/mt（約 214 MB，只需一次）
    npm run dev

## 部署

推送到 `main` 後，GitHub Actions 會建置並部署到 GitHub Pages（`.github/workflows/pages.yml`）。
GitHub Pages 不能設定多執行緒所需的標頭，由 `public/coi-sw.js` 補上。
也可以把 `npm run build` 產生的 `dist/` 放到 Cloudflare Pages 或 Netlify。

## 設計重點

- 邊講邊翻：每 0.3 秒重新辨識，標點之後的內容穩定就先送出該子句（`src/segmenter.js`）。
- 防回音迴圈：除了瀏覽器消音，也會比對「聽到的」和「正在播放的」（`src/echo.js`）。
- 輪流說話：手機預設開啟。播放翻譯時不收音，並等對方講完才播放；戴耳機可在設定關閉。
- 手機省記憶體：SenseVoice 的權重直接交給 WebGPU（`scripts/split-asr-graph.mjs`），引擎依序載入，手機只保留一塊翻譯記憶體，換方向時清零並重啟引擎（`src/bergamot.js`）；下載可續傳（`src/fetch-cached.js`）。
- 翻譯預設用 Chrome 內建，不支援時改用 Bergamot（`src/mt-worker.js`）。

## 授權

本專案自己的程式碼採用 [PolyForm Noncommercial 1.0.0](./LICENSE)：可檢視、修改及用於非商業用途，**不得商用**。
需要商業授權請在 GitHub 開 issue 聯絡。

第三方元件不在上述範圍，各自適用原授權（見 [NOTICE](./NOTICE)）：

- Furedo-TTS：Furedo Community License 1.0。集團年營收超過新台幣一億元的商業使用須另取得授權；介面須顯示 Built with Furedo-TTS。
- SenseVoiceSmall：FunASR Model License，須標示來源與模型名稱。
- Mozilla 翻譯模型與引擎：MPL-2.0。Hy-MT3：Apache-2.0。
