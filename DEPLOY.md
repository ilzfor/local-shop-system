# 開放到外網

這份文件是框架：列出三種常見做法和每一種都必須做到的安全事項。實際指令依你的主機、網域和服務商而不同，可以交給 AI 助手照著這份文件幫你完成（請它同時讀 [AGENTS.md](AGENTS.md)）。

## 上線前必做（不管用哪一種方式）

- [ ] **已設定管理密碼**，而且夠長（建議 12 個字元以上）。目前擋猜密碼只有「打錯等 1 秒」。
- [ ] **一定要走 HTTPS**，否則密碼和登入 cookie 會以明碼傳送。
- [ ] 走 HTTPS 後設定 `COOKIE_SECURE=1`。
- [ ] 伺服器放在代理或通道後面時，設定 `HOST=127.0.0.1`，不要讓外面繞過代理直接連 3000 埠。
- [ ] 定期備份 `data.json` 和 `uploads/`。
- [ ] 只開放 443（和 80 轉址）；不要把 3000 埠直接對外開放。

## 做法一：Cloudflare Tunnel（免費、不用固定 IP、不用開防火牆）

適合放在自己的電腦或家裡的伺服器。

- **快速測試**：`cloudflared tunnel --url http://localhost:3000`，會拿到一個隨機的 `https://*.trycloudflare.com` 網址。網址每次重開都會變，只適合測試。
- **正式使用**：網域要放在 Cloudflare 管理，建立「具名通道」（named tunnel），把自訂網域（例如 `form.example.com`）指到 `http://localhost:3000`。
- 啟動伺服器時：`HOST=127.0.0.1 COOKIE_SECURE=1 npm start`
- 費用：通道免費，只需要付網域費。

## 做法二：ngrok（免費版有一個固定網址）

- `ngrok http 3000`
- 同樣設 `HOST=127.0.0.1 COOKIE_SECURE=1`
- 免費版有流量和連線數限制，訪客第一次開會看到 ngrok 的提示頁。

## 做法三：雲端主機 + Nginx + Let's Encrypt

適合要長期、穩定對外服務。

1. 開一台 Linux 雲端主機，安裝 Node.js 24.2 以上。
2. 把專案放上去，用 systemd（或 pm2）讓 `node server.mjs` 開機自動執行，環境變數設 `HOST=127.0.0.1`、`COOKIE_SECURE=1`。
3. 網域的 DNS 加一筆 A 紀錄指到主機 IP。
4. Nginx 反向代理到 `http://127.0.0.1:3000`，並設定 `client_max_body_size 6m;`（圖片上限 5 MB）。
5. 用 certbot 申請 Let's Encrypt 免費憑證，並開啟 HTTP 轉 HTTPS。
6. 防火牆只開 22、80、443。

## 已知限制（對外前請評估）

- **登入狀態存在記憶體**：伺服器重開大家要重新登入；不能同時跑多個伺服器程序。
- **資料存在單一 JSON 檔**：適合小量使用（幾千筆回覆以內）。量大或多人同時大量填答，應改用資料庫（Node 內建的 `node:sqlite` 就可以）。
- **沒有防灌單**：填答頁沒有驗證碼或頻率限制。公開販售前建議加上（例如 Cloudflare Turnstile，或在代理層依 IP 限流）。
- **猜密碼防護很弱**：只有每次錯誤等 1 秒。對外前建議加上連續失敗鎖定，或在代理層限制 `/api/login` 的請求頻率。
- **不會刪除沒用到的圖片**：`uploads/` 只會變大。
