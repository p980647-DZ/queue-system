# 攤位電子叫號系統（Cloudflare Workers 免費版）

市集、展場攤位用的線上叫號系統。程式跑在 Cloudflare 免費雲端上，**用電腦部署一次後，攤主和來賓都只用手機**，活動當天不用帶電腦，也不需要 GitHub。

## 功能

- **掃 QR code 取號**：來賓付款後掃碼，選擇購買的服務項目（例如寫真套組簽名、拍立得 ×2、合照），然後取號
- **購買項目同步顯示**：叫到號時，攤主叫號台和來賓手機都會顯示這位來賓買了什麼，推播通知裡也有
- **手機推播通知**：前面剩 3 組時提醒，叫到號時通知，過號時通知
- **防止 LINE／IG 收不到通知**：用 LINE 掃碼時自動改用手機瀏覽器開啟；在 IG、FB 等內建瀏覽器開啟時，頁面會提示怎麼切換
- **找回號碼牌**：每張號碼牌有 4 位數驗證碼。換瀏覽器或號碼不見時，輸入號碼和驗證碼就能找回；小幫手也可以在叫號台按「補發」，讓來賓掃 QR code 找回
- **過號計時**：已叫號的來賓顯示「已叫 N 分」，超過設定時間變紅色；可以選擇時間到自動過號
- **現場動態 QR code**：可以改成 QR code 每幾分鐘自動更換，只有在現場、付完款的人掃得到，避免海報照片被傳到網路上給別人遠端取號
- **自動估算等待時間**：依照實際叫號速度計算每組要幾分鐘
- **今日統計與匯出**：取號人數、平均等待、各服務項目數量、各時段人數，可以下載成 Excel 表格（CSV）
- **Discord 通知（選用）**：來賓可以用 `/叫號` 指令綁定號碼牌，叫號時由機器人私訊，不用加入主畫面、完全免費；攤主也可以設定頻道公告，每次叫號自動發到 Discord 頻道
- **攤位個人化**：每個攤位可以選主題色、上傳 Logo，來賓頁、票券式號碼牌、海報和 App 圖示都會套用；海報有直式、橫式、桌上小卡三種版型
- **好按的叫號台**：「叫下一號」固定在畫面底部；處理中的來賓用大卡片顯示購買項目；按錯「完成／過號」可以在 6 秒內復原；叫號成功有大字確認和震動
- **來賓排隊進度條**：顯示從取號到輪到你走了多少，快輪到時變色
- **裝成 App**：攤主叫號台和平台管理頁都可以「加入主畫面」，有自己的圖示，打開是全螢幕，不用上架、免費
- **多攤位平台**：部署一次，就能在手機上的 `/platform` 頁面幫其他攤主建立攤位，每個攤位有獨立的網址、隊伍和密碼

## 頁面

| 網址 | 誰用 | 用途 |
|---|---|---|
| `/`（網站首頁） | 架設者 | 平台管理：看所有攤位、建立攤位、重設攤主密碼（第一次打開時設定平台密碼） |
| `/b/攤位代碼/admin` | 攤主 | 叫號台（第一次打開時攤主自己設定密碼） |
| `/b/攤位代碼/poster` | 攤主 | QR code 海報 |
| `/b/攤位代碼/` | 來賓 | 取號頁（掃海報 QR code 進來） |

## 部署（用電腦，只做一次）

1. 安裝 Node.js LTS 版：https://nodejs.org
2. 打開終端機，進到這個資料夾（Mac：輸入 `cd `，後面空一格，再把資料夾拖進終端機，按 Enter）
3. 依序執行：
   ```bash
   npm install
   npx wrangler login
   npx wrangler deploy --name booth-amy
   ```
4. 用手機打開 `https://booth-amy.你的子網域.workers.dev`（網站首頁就是平台管理頁），設定平台密碼

### 更新程式
換上新版資料夾後，再執行一次 `npx wrangler deploy --name booth-amy`。排隊資料、密碼和設定都會保留。

### 幫其他攤主建立攤位（只用手機）
1. 打開網站首頁 `https://你的網址`，第一次會要你設定**平台密碼**
2. 輸入攤位名稱，按「建立攤位」
3. 按「複製給攤主的說明」，貼到 LINE 傳給攤主
4. 攤主打開叫號台網址，自己設定攤主密碼

攤主忘記密碼時，可以在平台頁面直接幫他重設。

## Discord 設定（選用）

架設者建立**一個** Discord 伺服器，裡面每個攤位一個頻道。來賓取號後按「用 Discord 接收通知」授權一次，就會自動加入伺服器並連結號碼牌；快輪到、叫到號、過號時，系統在該攤位的頻道 @ 他，手機鎖定也會跳通知。沒有連結 Discord 的來賓，頻道也會顯示「叫到幾號、買了什麼」給小幫手看。

1. 到 https://discord.com/developers/applications 建立 Application
   - General Information：複製 **Application ID**
   - OAuth2：複製 **Client Secret**（按 Reset Secret）
   - Bot：按 Reset Token 取得 **Bot Token**
2. 在 queue-system 資料夾依序執行，每一行貼上對應的值：
   ```bash
   npx wrangler secret put DISCORD_APPLICATION_ID --name booth-amy
   npx wrangler secret put DISCORD_BOT_TOKEN --name booth-amy
   npx wrangler secret put DISCORD_CLIENT_SECRET --name booth-amy
   ```
3. Developer Portal → OAuth2 → Redirects，加入 `https://你的網址/api/discord/callback`
4. 打開平台頁 →「💬 Discord 通知設定」：
   - 點「邀請機器人進你的 Discord 伺服器」（會要求：檢視頻道、傳送訊息、建立邀請、管理頻道）
   - 選擇平台使用的伺服器
5. 在「所有攤位」幫每個攤位選頻道，或按「建立新頻道」

### 攤主用自己的 Discord 伺服器
攤主在叫號台「⚙️ 設定 → Discord 叫號通知」按「連接我的 Discord 伺服器」，在 Discord 選自己的伺服器並授權（需要該伺服器的「管理伺服器」權限），回來選擇叫號頻道或建立新頻道即可。來賓會加入攤主的伺服器，並在攤主選的頻道被 @。伺服器以 Discord 授權回傳的結果為準，攤主無法連接自己沒有管理權限的伺服器。平台頁的攤位清單會顯示每個攤位用的是哪個伺服器和頻道。

沒有自己 Discord 的攤主，可以由架設者在平台頁指定平台伺服器裡的頻道；攤主的叫號台會顯示目前使用的頻道。
來賓不要把伺服器設成靜音，被 @ 時才會跳通知。

## 更新通知（攤主叫號台右上角 🔔）

每次更新程式時，在 `public/changelog.js` 最上面加一筆：

```js
{ id: '2026-12-20', date: '2026-12-20', title: '這次更新的標題', items: ['第一點', '第二點'] },
```

部署後，攤主叫號台的鈴鐺會出現紅點，點開就能看到更新內容。`id` 要比之前的新（用日期最簡單）。

## 免費額度
Cloudflare 免費方案每天有 10 萬次請求額度，即時更新用 WebSocket，很省額度。一般攤位一天幾百組來賓，大約可以讓 10～20 個攤位同時使用。

## 給開發者

```bash
npm install
npm run dev      # 本機測試：http://localhost:8787
npm run deploy
```

- `src/index.js`：路由（首頁 = 平台、`/b/<slug>/` 攤位）
- `src/booth.js`：每個攤位一個 Durable Object（排隊、項目、驗證碼、動態 QR、自動過號 alarm、統計匯出）
- `src/platform.js`：平台 Durable Object（攤位清單、平台密碼、共用推播金鑰）
- `src/discord.js`：Discord 指令（HTTP interactions、Ed25519 驗證）、私訊與頻道 Webhook
- `src/webpush.js`：只用 WebCrypto 寫成的 Web Push（RFC 8291）和 VAPID（RFC 8292）
- `public/`：前端頁面，所有攤位共用
- 選用環境變數：`PLATFORM_PIN`（平台固定密碼，忘記平台密碼時用）、`VAPID_SUBJECT`
