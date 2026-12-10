# 給 AI 助手的專案說明

修改這個專案前請先讀完本檔。回覆使用者時用使用者的語言；介面文字一律用繁體中文（台灣用語）。

## 架構

零相依：只用 Node.js 24.2+ 內建模組，**不要加 npm 套件**，除非使用者明確同意。

| 檔案 | 用途 |
|------|------|
| `server.mjs` | 全部後端：HTTP 路由、驗證、登入、JSON 存檔、CSV/XLSX 匯出（手寫 zip） |
| `admin.html` | 管理頁（單頁，用網址 `#/`、`#/edit/<id>`、`#/results/<id>` 切換畫面） |
| `fill.html` | 填答頁 `/f/<表單id>`；有「商品」題時套用商城外觀 |
| `style.css` | 共用樣式；`body.shop` 開頭的是商城外觀 |
| `test.mjs` | 自我檢查（`npm test`），只測純函式 |
| `data.json` | 執行時資料：`{ forms, responses, admin }`，不進 Git |
| `uploads/` | 上傳的圖片，不進 Git |

### 資料模型

- 題目：`{ id, type, label, required, options[], image, optionImages{選項: 檔名}, prices{商品: 整數} }`
- `type`：`text`、`paragraph`、`radio`、`checkbox`、`select`、`product`
- 答案以**題目 id** 對應，絕對不要改成用順序或題目文字對應（編輯題目後舊回覆會錯位）
- 商品題的答案是 `{ 商品名: 數量 }`；回覆有 `no`（訂單編號）和 `total`（伺服器計算的金額）

### API

公開：`GET /api/forms/:id`、`POST /api/forms/:id/responses`、`GET /img/:name`、`GET /api/session`、`POST /api/login`、`POST /api/setup`。
其餘 `/api/*` 都要登入（cookie `sid`）。

## 不能破壞的規則

1. **信任邊界在伺服器**：表單定義用 `cleanForm()` 清理，答案用 `validate()` 驗證。不要依賴前端檢查。
2. **金額一律由伺服器用 `orderTotal()` 計算**，不接受前端傳來的價格或總額。
3. **不要用 `innerHTML`** 顯示任何使用者輸入；前端都用 `el()` 加 `textContent` 建立 DOM。
4. **靜態檔案用白名單**（`PAGES`、`IMG_NAME`），不要把網址直接對應到檔案路徑。
5. **不收 SVG 圖片**，因為 SVG 可以夾帶程式碼。
6. **寫檔用先寫暫存檔再改名**（`save()`），避免寫到一半資料損毀。
7. **CSV 要有 BOM**，開頭是 `= + - @` 的儲存格要加 `'`；XLSX 一律用文字儲存格。
8. **管理功能都要檢查 `isAdmin`**；新增管理用的 API 時記得加。

## 修改後

- 跑 `npm test`；新增邏輯時在 `test.mjs` 補一個 assert。
- 實際啟動伺服器，在瀏覽器裡把改到的流程走一次。

## 常見延伸方向

- **開放到外網**：照 [DEPLOY.md](DEPLOY.md) 做。屬於部署設定，盡量不要改 `server.mjs`，需要的話用環境變數（已有 `PORT`、`HOST`、`COOKIE_SECURE`）。
- **金流**：要由伺服器建立付款單並驗證回呼簽章；付款成功前，訂單狀態不能算已付款。目前沒有訂單狀態欄位，要先加。
- **資料量變大**：把 `load()`、`save()` 和 `db` 的讀寫換成 `node:sqlite`。
