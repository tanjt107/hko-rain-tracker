# 香港天文台降雨預報驗證器（v1 極簡版）

用香港天文台官方 Open Data API 自動定時記錄「九天天氣預報（`fnd`）」歷史快照及「天文台總部（`RF023`）」每小時實測雨量，客觀檢驗天文台降雨預報係咪「唔準又成日轉」。

## 系統架構（零資料庫・純 GitHub 一條龍）

- **數據抓取**：`.github/workflows/scrape.yml` 每小時 `:05` 透過 GitHub Actions 執行 `scripts/scrape.mjs`（Node.js 零外部套件），自動抓取並去重寫入：
  - `data/fnd.json`：九天天氣預報快照（只於 `updateTime` 有更新時追加）
  - `data/hko_rain.json`：天文台總部（`RF023`）每小時實測雨量及自動匯總之每日總雨量
- **公開 Dashboard**：`index.html` 單頁繁體中文靜態網頁，直接由 GitHub Pages 託管並讀取 `data/*.json`：
  1. **PSR 5 級實際落雨率對照**：對比天文台標稱機率（高至低）與實際達標率，可切換 `≥10mm（官方顯著降雨）` 或 `≥0.5mm（體感有雨）` 及提前日數。
  2. **單日預報改口時間線**：檢視任何目標日子由 9 日前到當日嘅每次改口記錄、彈出彈入標記與最終實測雨量。

## 上線步驟（5 分鐘開通 24/7 自動儲數）

1. **喺 GitHub 建立一個公開（Public）Repository**（例如 `hko-rain-tracker`）
   > 公開 Repo 享有免費無限 GitHub Actions 分鐘及免費 GitHub Pages。
2. **將本機專案推上 GitHub**：
   ```bash
   cd hko-rain-tracker
   git init
   git branch -M main
   git add .
   git commit -m "feat: initial HKO rain forecast tracker v1"
   git remote add origin https://github.com/<你的用戶名>/hko-rain-tracker.git
   git push -u origin main
   ```
3. **開啟 GitHub Pages**：
   - 進入 Repo → **Settings** → **Pages**
   - Source 揀 **Deploy from a branch**
   - Branch 揀 **`main`**，資料夾揀 **`/ (root)`** → 按 **Save**
   - 等約 1 分鐘即可開啟 `https://<你的用戶名>.github.io/hko-rain-tracker/`
4. **手動觸發測試第一次自動抓取**：
   - 進入 Repo → **Actions** → 點選 **Scrape HKO Rain Forecast & Rainfall** → 按 **Run workflow** 測試，之後系統就會每小時自動跑一次！

## 本機測試

```bash
# 手動抓一次最新官方數據
node scripts/scrape.mjs

# 開啟本機靜態伺服器預覽 Dashboard（唔好直接 file:// 雙擊開啟）
npx serve .
# 或用 Python：python -m http.server 8000
```
