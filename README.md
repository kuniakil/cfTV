# cfTV (MoonTV Cloudflare Workers Edition)

> 🌐 **Fork 說明**：本專案 fork 自 [MoonTV / LunaTV](https://github.com/MoonTechLab/LunaTV)（`v100.1.3`），
> 並針對 **Cloudflare Workers** 進行適配改造 —— 目標是**一個 Cloudflare 帳號就能完成部署**，
> 無需自建 Docker、Redis 或 VPS。
>
> **主要改動**：
> - 採用 [OpenNext for Cloudflare](https://opennext.js.org/cloudflare) adapter 產生 Worker bundle
>   （`wrangler.jsonc` + `open-next.config.ts`）。
> - `next.config.js` 在 `CLOUDFLARE_PAGES=1`（或 `SERVERLESS_PAGES=1`）時停用 `output: 'standalone'`
>   與 `next-pwa`，相容 OpenNext SSR 打包。
> - **新增 D1 儲存層 adapter**（`src/lib/d1.db.ts`）：Cloudflare 原生 D1，單一 CF 帳號即可完整部署。
> - 隨附 Redis → D1 遷移腳本（`scripts/migrate-redis-to-d1.mjs`）與 Redis → Blob 遷移腳本
>   （`scripts/migrate-redis-to-blob.mjs`，EdgeOne 部署用）。
> - **結構化 HLS 去廣告**（`src/lib/hls-ad-filter.ts` + `/api/proxy/adfree/{m3u8,key}`）：
>   網頁版播放器與外部播放器（如 Selene）皆可使用，僅移除切段插播廣告並維持 EXTINF/PTS 時間軸一致。
>
> **建置期環境變數**（`NEXT_PUBLIC_*` 為建置期常數，換值必須 rebuild）：
> - `NEXT_PUBLIC_STORAGE_TYPE=d1`
>
> **執行期 secrets**（`wrangler secret put`，不要寫進 repo）：
> - `USERNAME=<管理員帳號>`（選填）
> - `PASSWORD=<管理員密碼>`（選填）
>
> 📖 部署步驟見下方〈[部署到 Cloudflare Workers](#部署到-cloudflare-workers)〉。
>
> ---
>
> ## 🧹 去廣告說明
>
> - **瀏覽器網頁版**：已內建於播放頁（`src/app/play/page.tsx`），開啟影片即自動過濾 m3u8 切段廣告，**無需額外設定**。
> - **外部播放器（如 Selene）**：在客戶端的「M3U8 代理 URL」填入：
>   ```text
>   https://<你的網域>/api/proxy/adfree/m3u8?url=
>   ```
>   此路由已放行免登入驗證，且只改寫 m3u8 playlist、segment 仍直連上游 CDN，不消耗 Worker 流量。
> - **適用範圍**：可過濾來源端以 `#EXT-X-DISCONTINUITY` 切段插播的廣告並修復播完廣告後「跳不回去」的問題；若廣告在原片壓制時已直接燒錄進視訊軌（進度條連續、可正常拖曳），則無法從 m3u8 層移除。
>
> ---
>
> ## ⚠️ 免費方案能不能跑？先看這段
>
> **2026-12-07 的實測結論：Workers 免費版「低流量可用，高併發會 1102」。**
>
> Cloudflare Workers 免費版官方限制是 **每次請求 10 ms CPU**、**50 次 subrequests**、
> **6 個同時開啟的連線**、**每日 100,000 次請求**。MoonTV 的 Next.js SSR 每請求 CPU
> **p50 落在 4–19 ms**（已高於 10 ms 官方值，靠 isolate 的寬限預算存活），所以：
>
> | 流量型態 | 實測結果 |
> |---|---|
> | 0.5 秒間隔（≈2 rps）× 465 請求 | **零失敗** ✅ |
> | 2 秒間隔（≈0.5 rps）× 210 請求 | **零失敗** ✅ |
> | 20 併發 × 3 輪 = 180 請求 | **7 個 `503 error code: 1102`** ⚠️ |
> | 只打 `/api/server-config`（CPU 4 ms）× 500 請求 | 零失敗 ✅ |
>
> **所以：個人自用、影音庫好友小圈子的分享 → 沒問題。**
> **公開給不特定流量、或預期有人同時搜尋 → 會踩 1102。**
>
> 想穩定 → Workers **Paid $5/月**（CPU 30 秒、subrequests 10,000），或自架 VPS / EdgeOne Pages。
> 完整實測數據與方法論見〈[免費方案實測資料](#免費方案實測資料)〉。

<div align="center">
  <img src="public/logo.png" alt="MoonTV Logo" width="120">
</div>

> 🎬 **MoonTV** 是一个开箱即用的、跨平台的影视聚合播放器。它基于 **Next.js 14** + **Tailwind&nbsp;CSS** + **TypeScript** 构建，支持多资源搜索、在线播放、收藏同步、播放记录、云端存储，让你可以随时随地畅享海量免费影视内容。

<div align="center">

![Next.js](https://img.shields.io/badge/Next.js-14-000?logo=nextdotjs)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS-3-38bdf8?logo=tailwindcss)
![TypeScript](https://img.shields.io/badge/TypeScript-4.x-3178c6?logo=typescript)
![License](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-green)
![Docker Ready](https://img.shields.io/badge/Docker-ready-blue?logo=docker)

</div>

---

## ✨ 功能特性

- 🔍 **多源聚合搜索**：一次搜索立刻返回全源结果。
- 📄 **丰富详情页**：支持剧集列表、演员、年份、简介等完整信息展示。
- ▶️ **流畅在线播放**：集成 HLS.js & ArtPlayer。
- ❤️ **收藏 + 继续观看**：支持 Kvrocks/Redis/Upstash 存储，多端同步进度。
- 📱 **PWA**：离线缓存、安装到桌面/主屏，移动端原生体验。
- 🌗 **响应式布局**：桌面侧边栏 + 移动底部导航，自适应各种屏幕尺寸。
- 👿 **智能去广告**：自动跳过视频中的切片广告（实验性）。

### 注意：部署后项目为空壳项目，无内置播放源和直播源，需要自行收集

<details>
  <summary>点击查看项目截图</summary>
  <img src="public/screenshot1.png" alt="项目截图" style="max-width:600px">
  <img src="public/screenshot2.png" alt="项目截图" style="max-width:600px">
  <img src="public/screenshot3.png" alt="项目截图" style="max-width:600px">
</details>

### 请不要在 B站、小红书、微信公众号、抖音、今日头条或其他中国大陆社交平台发布视频或文章宣传本项目，不授权任何“科技周刊/月刊”类项目或站点收录本项目。

## 🗺 目录

- [技术栈](#技术栈)
- [部署](#部署)
  - [部署到 Cloudflare Workers](#部署到-cloudflare-workers)
  - [免費方案實測資料](#免費方案實測資料)
  - [從既有 Redis / EdgeOne Blob 遷移資料](#從既有-redis--edgeone-blob-遷移資料)
  - [EdgeOne Pages 部署](#edgeone-pages-部署免費版推薦)
  - [一键部署](#zeabur-一键部署)
  - [Docker 部署](#Kvrocks-存储推荐)
- [配置文件](#配置文件)
- [订阅](#订阅)
- [自动更新](#自动更新)
- [环境变量](#环境变量)
- [客户端](#客户端)
- [AndroidTV 使用](#AndroidTV-使用)
- [Roadmap](#roadmap)
- [安全与隐私提醒](#安全与隐私提醒)
- [License](#license)
- [致谢](#致谢)

## 技术栈

| 分类      | 主要依赖                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------- |
| 前端框架  | [Next.js 14](https://nextjs.org/) · App Router                                                        |
| UI & 样式 | [Tailwind&nbsp;CSS 3](https://tailwindcss.com/)                                                       |
| 语言      | TypeScript 4                                                                                          |
| 播放器    | [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) · [HLS.js](https://github.com/video-dev/hls.js/) |
| 代码质量  | ESLint · Prettier · Jest                                                                              |
| 部署      | Docker                                                                    |

## 部署

### 部署到 Cloudflare Workers

本分支已針對 **Cloudflare Workers** 完成適配，使用 [OpenNext for Cloudflare](https://opennext.js.org/cloudflare)
把 Next.js 14 SSR 打包成 Worker。目標是**一個 Cloudflare 帳號就能部署**（Worker + D1）。

> ⚠️ **先讀 README 開頭的〈免費方案能不能跑？〉那一段**：
> 免費版每次請求只有 10 ms CPU、50 次 subrequests、每日 10 萬次請求。
> 低流量可用，高併發會回 `503 error code: 1102`。

#### 0. 需求

- Cloudflare 帳號（免費即可）
- Node.js 20+、pnpm

#### 1. 安裝依賴

```bash
pnpm install
```

#### 2. 建立 D1 資料庫

```bash
npx wrangler d1 create cftv-db
```

輸出裡會有一個 `database_id`（UUID）。把它填進 `wrangler.jsonc`：

```jsonc
"d1_databases": [
  {
    "binding": "MOONTV_DB",
    "database_name": "cftv-db",
    "database_id": "YOUR_D1_DATABASE_ID",   // ← 換成上一步的 UUID
    "migrations_dir": "migrations"
  }
]
```

> ⚠️ **別直接貼 `wrangler d1 create` 印出來的整段**：它會依 database 名稱
> 自動產生 binding（例如 `cftv_readme`），**必須改成 `MOONTV_DB`** ——
> 程式碼是按這個 binding 名稱取得 D1 的（`src/lib/d1.db.ts` 的 `D1_BINDING`）。
> binding 名稱不一致會在第一次讀寫時才爆「找不到 D1 binding」。

套用 schema：

```bash
npx wrangler d1 execute cftv-db --remote --file=./migrations/0001_init.sql
```

> Schema 只有一張表 `docs(doc_key, type, field, value, updated_at)`，
> 主鍵 `(doc_key, type, field)` —— hash 採「一個欄位一列」，
> 寫入是單列 UPSERT，等同 Redis `HSET` 的 per-field 原子性。

#### 3. 建置 Worker bundle

```bash
# NEXT_PUBLIC_STORAGE_TYPE 是「建置期常數」，換值必須 rebuild
NEXT_PUBLIC_STORAGE_TYPE=d1 pnpm build:opennext
```

產出 `.open-next/worker.js`（Worker 進入點）與 `.open-next/assets/`（靜態資源）。

> ⚠️ `pnpm build:opennext` 必須讓 OpenNext 自己去跑 `next build`
> —— **不要**加 `SKIP_NEXT_APP_BUILD=1`，否則會拿到殘缺的 bundle。

#### 4. 設定 Worker 名稱與環境變數

編輯 `wrangler.jsonc`：

```jsonc
{
  "name": "your-worker-name",   // ← 改成你自己的 Worker 名稱
  "vars": {
    "NEXT_PUBLIC_STORAGE_TYPE": "d1"
  }
}
```

設定 runtime secrets（**不要寫進 repo**）：

```bash
npx wrangler secret put USERNAME     # 選填，管理員帳號
npx wrangler secret put PASSWORD     # 選填，管理員密碼
```

#### 5. 部署

```bash
npx wrangler deploy
```

部署完成後會得到 `https://<your-worker-name>.<your-subdomain>.workers.dev` 網址。

首次進入後請到後台填入你自己的**影片來源 / 直播源**（本專案是空殼，不內建任何來源），
以及**設定密碼並關閉公開註冊**。

#### 6. 本機預覽

```bash
pnpm preview:cf
```

#### 儲存層比較

| | KV | **D1** ✅ | EdgeOne Blob |
|---|---|---|---|
| 免費額度 | 100k 讀/日、**1k 寫/日** | 5M 行讀/日、100k 行寫/日 | 依 EdgeOne 方案 |
| 最終一致性 | 60 秒 | 讀己寫即時 | 強一致 |
| 需要 EdgeOne 帳號 | ❌ | ❌ | ✅ |

KV 的 1,000 寫入/日與 60 秒最終一致性對「收藏 / 播放記錄」這種讀多寫少的場景是致命的
（使用者按了收藏，另一個裝置要等 60 秒才看得到）。D1 沒有這個問題，且是 CF 原生 binding，
CPU 成本比走網路的 Blob 更低。

---

#### 免費方案實測資料

> 全部在 Cloudflare Workers **免費版**、MoonTV + D1 的實際部署上量測（2026-12-07）。

**MoonTV SSR 每請求 CPU（p50，Workers tail 觀測）**

| 端點 | CPU p50 |
|---|---|
| `/api/server-config` | 4 ms |
| `/login` | 8 ms |
| `/api/search` | 16 ms |
| `/search` | 17 ms |
| `/`（首頁 SSR） | 19 ms |

**持續流量下的失敗率**（上表）

**機制說明**

官方文件寫免費版 CPU 上限 10 ms/請求，但實測發現：

- 單一請求偶爾可以跑到 50–178 ms 仍回 200 —— 官方稱之為 isolate 的
  *"built-in flexibility"*，允許 Worker **偶爾**超出設定限制。
- 但「**若持續超標，執行會被按設定值（10 ms）終止**」→ 回 `503 error code: 1102`。
- **每請求 CPU 越高，寬限預算耗盡得越快。** 用固定迭代次數的 burner 量到：

| 每請求 CPU | 結果 |
|---|---|
| 5 ms | 400 次連續全 200 |
| 14 ms | 400 次連續全 200 |
| 50 ms | **217 次後**開始 1102 |
| 178 ms | **第 4 次**就 1102 |

**另一條獨立硬限制：50 subrequests / 請求。** 實測同一個 invocation 發 60 個 `fetch`，
只有 50 個成功，其餘拋 `Too many subrequests by single Worker invocation`。
MoonTV 的 `/api/search` 會對所有可用來源平行扇出（實測 39 個來源、686 筆結果），
**很容易踩到這條** —— 這也是限制搜尋來源數量的原因之一。

> 💡 **量測方法論（重要）**：不要用 `while (Date.now() - t0 < ms)` 型 burner。
> **workerd 會量化時間**，忙碌迴圈裡 `Date.now()` 不推進 → 變成無限循環，
> 量到的是另一個（更高的）限制而不是 CPU 牆。請用**固定迭代次數**，
> 並量「持續流量下第 N 個請求失敗」，而不是「單一請求能跑多少 ms」。

---

#### ⚠️ Workers 專屬的坑：module 層級的 Promise 不能跨請求共用

這一條**只會在 Workers 上炸**，同一份程式碼搬到 EdgeOne Pages（Node.js
Cloud Function，單請求序列化）不會有問題 —— 所以很容易在移植時踩到。

Workers 的一個 isolate 會**並行**服務多個請求，而 module 層級的變數在
isolate 存活期間是共用的。若把 Promise 存在 module 層級讓其他請求 await，
會撞上 `handle_cross_request_promise_resolution` 相容性旗標：

```
Error: This promise was created by a request that has since ended,
so it can never settle.
```

**症狀**：間歇性 500，而且 **CPU time 只有 3–4 ms** —— 不會被誤導成 CPU 限流。
實測 `/api/favorites` 約 1/3 的請求回 500、其餘 200。

**規則**：

| 可以 module 層級共用 | 不可以 |
|---|---|
| 純值（`cachedConfig`、`migrated` 旗標） | **Promise**（`envPromise`、`pendingConfig`、`runningJob`） |

正確寫法是「**旗標 + 各自執行**」：需要跨請求去重時，用布林旗標標示
「有人正在做」，其他請求輪詢等結果，而不是 await 別人的 Promise。

本 repo 實測踩到並已修正的三處：

- `src/lib/d1.db.ts` — 快取 env 的 Promise → 改成只快取解析後的模組物件
  （`getCloudflareContext()` 仍需每個請求重新呼叫，它讀的是 global scope 上
  由 worker 進入點設定的當前請求 context）
- `src/lib/config.ts` — `pendingConfig` → 改成 `configLoadInFlight` 旗標 + 輪詢
- `src/lib/db.ts` — `migrationPromise` → 改成 `migrated` 旗標
  （遷移本身冪等，storage 端有 marker，重複執行安全）

---

#### CF Workers vs EdgeOne Pages

兩個免費方案的 Cloud Function / Worker 執行環境差異很大：

| | **Cloudflare Workers（本分支主線）** | EdgeOne Pages |
|---|---|---|
| 執行位置 | 離使用者最近的 PoP（台灣 ~5–15 ms） | 固定 `ap-singapore`（台灣 RTT 150–250 ms，且**不可改**） |
| CPU 限制 | Free **10 ms/請求**（靠寬限存活，高併發 1102） | 無同等嚴苛的 per-request CPU 牆 |
| 儲存層 | D1（原生 binding，免費額度充足） | EdgeOne Blob（需 EdgeOne 帳號 + API Token） |
| 依賴 | 單一 Cloudflare 帳號 | Cloudflare + EdgeOne 兩個帳號 |
| 適合 | 自用、低流量分享、極低延遲 | 公開分享、流量較大 |

→ **延遲敏感（台灣使用者）＋低流量** → Workers。
→ **公開給不特定流量** → EdgeOne Pages 或 Workers Paid。

---

### 從既有 Redis / EdgeOne Blob 遷移資料

若你原本用 Redis / Kvrocks / EdgeOne Blob 跑 MoonTV，可以搬資料進 D1。

#### 從 EdgeOne Blob 遷移（本 repo 的前身就是 EdgeOne 版）

```bash
# 1. 匯出 Blob store（需 EDGEONE_BLOB_TOKEN / EDGEONE_BLOB_PROJECT_ID）
EDGEONE_BLOB_TOKEN=... EDGEONE_BLOB_PROJECT_ID=makers-xxxx \
  node scripts/export-edgeone-blob.mjs dump.json

# 2. 轉成 D1 SQL
node scripts/migrate-redis-to-d1.mjs dump.json out.sql

# 3. 匯入
npx wrangler d1 execute cftv-db --remote --file=out.sql
```

> 匯出的 JSON 格式與 Redis dump **完全相同**（`{ "<key>": { "type": ..., "data": ... } }`），
> 所以兩條路徑可以共用同一支遷移腳本。

#### 從 Redis 遷移

```bash
# 1. 匯出 Redis 成 JSON（每個 key 對應一筆 {type, data}）
#    格式：{ "admin:config": { "type": "string", "data": "..." }, ... }
redis-cli --json ... > dump.json

# 2. 轉成 D1 SQL（預設輸出 out.sql）
node scripts/migrate-redis-to-d1.mjs dump.json out.sql

# 3. 匯入
npx wrangler d1 execute cftv-db --remote --file=out.sql
```

型別對應（與 `src/lib/d1.db.ts` 一致）：

| Redis | D1 |
|---|---|
| string | `type='string'`, `field=''`，**value 存 raw 字串** |
| hash | `type='hash'`，**每個 field 一列**，value 為 JSON |
| list | `type='list'`, `field=''`，value 為 JSON 陣列 |
| set | `type='set'`, `field=''`，value 為 JSON 陣列 |

> ⚠️ Redis 的 hash value 是 **JSON 字串**，遷移時腳本會自動把可解析的轉成物件。

> ⚠️ `string` 型別的值**不做 JSON 編碼**，這是刻意的：
> `u:<user>:pwd` 存的是 `salt:hash`，多包一層引號會讓密碼驗證的格式檢查失效；
> `admin:config` 存的本身已是 JSON 字串，再編碼一次會讓後端讀不出設定。

> ⚠️ 產生的 SQL **不含 `BEGIN`/`COMMIT`** —— D1 明確拒絕 SQL 層的交易指令。
> 每列都是獨立的 UPSERT，重複執行安全。


### EdgeOne Pages 部署（免費版推薦）

本分支已針對 **Tencent Cloud EdgeOne Pages（Makers）** 免費版完成適配，後端運行於新加坡節點（`ap-singapore`）的 Node.js Cloud Function，資料儲存使用 **EdgeOne Blob**（無需自建 Docker / Redis）。

1. **安裝 CLI 並登入**
   ```bash
   npm i -g edgeone
   edgeone login
   ```
2. **建立專案並設定環境變數**（於 EdgeOne Console 或使用 `edgeone makers env set`）：
   - `NEXT_PUBLIC_STORAGE_TYPE=edgeone-blob`
   - `EDGEONE_PAGES=1`
   - `EDGEONE_BLOB_TOKEN=<你的 EdgeOne Pages API Token>`
   - `EDGEONE_BLOB_PROJECT_ID=<你的 Pages Project ID，如 makers-xxxxxx>`
   - `EDGEONE_BLOB_STORE=moontv`（選填，預設 `moontv`）
   - `USERNAME=admin`、`PASSWORD=<你的管理員密碼>`
3. **建置與部署**
   ```bash
   pnpm install
   edgeone makers deploy
   ```
4. **（選用）從既有的 Redis 遷移資料**
   ```bash
   EDGEONE_BLOB_TOKEN=... EDGEONE_BLOB_PROJECT_ID=... \
     node scripts/migrate-redis-to-blob.mjs <redis-dump.json>
   ```
   > ⚠️ 遷移前建議先 redeploy 一次重置 warm function instances，避免記憶體快取覆蓋新資料。
5. **綁定自訂網域**
   - 在 EdgeOne Console「域名管理」新增自訂網域並完成 TXT 歸屬權驗證。
   - 在 DNS 服務商（如 Cloudflare）新增顯式 `CNAME` 指向 EdgeOne 提供的位址（`*.pages.dnsoe*.com`），**務必關閉代理（DNS-only / 灰雲）**。
   - 在 EdgeOne Console「HTTPS 配置」申請免費 SSL 憑證（自動驗證、90 天自動續簽）。

---

本项目**仅支持 Docker 或其他基于 Docker 的平台** 部署。

### zeabur 一键部署

点击下方按钮即可一键部署，自动配置 LunaTV + Kvrocks 数据库：

[![Deploy on Zeabur](https://zeabur.com/button.svg)](https://zeabur.com/templates/8MPTQU/deploy)

**优势**：
- ✅ 无需配置，一键启动（自动部署完整环境）
- ✅ 自动 HTTPS 和全球 CDN 加速
- ✅ 持久化存储，数据永不丢失
- ✅ 免费额度足够个人使用

**⚠️ 重要提示**：部署完成后，需要在 Zeabur 中为 LunaTV 服务设置访问域名（Domain）才能在浏览器中访问。详见下方 [设置访问域名](#5-设置访问域名必须) 步骤。

### Kvrocks 存储（推荐）

```yml
services:
  moontv-core:
    image: ghcr.io/moontechlab/lunatv:latest
    container_name: moontv-core
    restart: on-failure
    ports:
      - '3000:3000'
    environment:
      - USERNAME=admin
      - PASSWORD=admin_password
      - NEXT_PUBLIC_STORAGE_TYPE=kvrocks
      - KVROCKS_URL=redis://moontv-kvrocks:6666
    networks:
      - moontv-network
    depends_on:
      - moontv-kvrocks
  moontv-kvrocks:
    image: apache/kvrocks
    container_name: moontv-kvrocks
    restart: unless-stopped
    volumes:
      - kvrocks-data:/var/lib/kvrocks
    networks:
      - moontv-network
networks:
  moontv-network:
    driver: bridge
volumes:
  kvrocks-data:
```

### Redis 存储（有一定的丢数据风险）

```yml
services:
  moontv-core:
    image: ghcr.io/moontechlab/lunatv:latest
    container_name: moontv-core
    restart: on-failure
    ports:
      - '3000:3000'
    environment:
      - USERNAME=admin
      - PASSWORD=admin_password
      - NEXT_PUBLIC_STORAGE_TYPE=redis
      - REDIS_URL=redis://moontv-redis:6379
    networks:
      - moontv-network
    depends_on:
      - moontv-redis
  moontv-redis:
    image: redis:alpine
    container_name: moontv-redis
    restart: unless-stopped
    networks:
      - moontv-network
    # 请开启持久化，否则升级/重启后数据丢失
    volumes:
      - ./data:/data
networks:
  moontv-network:
    driver: bridge
```

### Upstash 存储

1. 在 [upstash](https://upstash.com/) 注册账号并新建一个 Redis 实例，名称任意。
2. 复制新数据库的 **HTTPS ENDPOINT 和 TOKEN**
3. 使用如下 docker compose
```yml
services:
  moontv-core:
    image: ghcr.io/moontechlab/lunatv:latest
    container_name: moontv-core
    restart: on-failure
    ports:
      - '3000:3000'
    environment:
      - USERNAME=admin
      - PASSWORD=admin_password
      - NEXT_PUBLIC_STORAGE_TYPE=upstash
      - UPSTASH_URL=上面 https 开头的 HTTPS ENDPOINT
      - UPSTASH_TOKEN=上面的 TOKEN
```

### ☁️ Zeabur 部署（推荐）

Thanks to @SzeMeng76

Zeabur 是一站式云端部署平台，使用预构建的 Docker 镜像可以快速部署，无需等待构建。

**部署步骤：**

1. **添加 KVRocks 服务**（先添加数据库）
   - 点击 "Add Service" > "Docker Images"
   - 输入镜像名称：`apache/kvrocks`
   - 配置端口：`6666` (TCP)
   - **记住服务名称**（通常是 `apachekvrocks`）
   - **配置持久化卷（重要）**：
     * 在服务设置中找到 "Volumes" 部分
     * 点击 "Add Volume" 添加新卷
     * Volume ID: `kvrocks-data`（可自定义，仅支持字母、数字、连字符）
     * Path: `/var/lib/kvrocks/db`
     * 保存配置

   > 💡 **重要提示**：持久化卷路径必须设置为 `/var/lib/kvrocks/db`（KVRocks 数据目录），这样配置文件保留在容器内，数据库文件持久化，重启后数据不会丢失！

2. **添加 LunaTV 服务**
   - 点击 "Add Service" > "Docker Images"
   - 输入镜像名称：`ghcr.io/moontechlab/lunatv:latest`
   - 配置端口：`3000` (HTTP)

3. **配置环境变量**

   在 LunaTV 服务的环境变量中添加：

   ```env
   # 必填：管理员账号
   USERNAME=admin
   PASSWORD=your_secure_password

   # 必填：存储配置
   NEXT_PUBLIC_STORAGE_TYPE=kvrocks
   KVROCKS_URL=redis://apachekvrocks:6666

   # 可选：站点配置
   SITE_BASE=https://your-domain.zeabur.app
   NEXT_PUBLIC_SITE_NAME=LunaTV Enhanced
   ANNOUNCEMENT=欢迎使用 LunaTV Enhanced Edition

   # 可选：豆瓣代理配置（推荐）
   NEXT_PUBLIC_DOUBAN_PROXY_TYPE=cmliussss-cdn-tencent
   NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE=cmliussss-cdn-tencent
   ```

   **注意**：
   - 使用服务名称作为主机名：`redis://apachekvrocks:6666`
   - 如果服务名称不同，请替换为实际名称
   - 两个服务必须在同一个 Project 中

4. **部署完成**
   - Zeabur 会自动拉取镜像并启动服务
   - 等待服务就绪后，需要手动设置访问域名（见下一步）

#### 5. 设置访问域名（必须）

   - 在 LunaTV 服务页面，点击 "Networking" 或 "网络" 标签
   - 点击 "Generate Domain" 生成 Zeabur 提供的免费域名（如 `xxx.zeabur.app`）
   - 或者绑定自定义域名：
     * 点击 "Add Domain" 添加你的域名
     * 按照提示配置 DNS CNAME 记录指向 Zeabur 提供的目标地址
   - 设置完域名后即可通过域名访问 LunaTV

6. **绑定自定义域名（可选）**
   - 在服务设置中点击 "Domains"
   - 添加你的自定义域名
   - 配置 DNS CNAME 记录指向 Zeabur 提供的域名

#### 🔄 更新 Docker 镜像

当 Docker 镜像有新版本发布时，Zeabur 不会自动更新。需要手动触发更新。

**更新步骤：**

1. **进入服务页面**
   - 点击需要更新的服务（LunaTV 或 KVRocks）

2. **重启服务**
   - 点击 **"服务状态"** 页面，再点击 **"重启当前版本"** 按钮
   - Zeabur 会自动拉取最新的 `latest` 镜像并重新部署

> 💡 **提示**：
> - 使用 `latest` 标签时，Restart 会自动拉取最新镜像
> - 生产环境推荐使用固定版本标签（如 `v5.5.6`）避免意外更新

## 配置文件

完成部署后为空壳应用，无播放源，需要站长在管理后台的配置文件设置中填写配置文件（后续会支持订阅）

配置文件示例如下：

```json
{
  "cache_time": 7200,
  "api_site": {
    "dyttzy": {
      "api": "http://xxx.com/api.php/provide/vod",
      "name": "示例资源",
      "detail": "http://xxx.com"
    }
    // ...更多站点
  },
  "custom_category": [
    {
      "name": "华语",
      "type": "movie",
      "query": "华语"
    }
  ]
}
```

- `cache_time`：接口缓存时间（秒）。
- `api_site`：你可以增删或替换任何资源站，字段说明：
  - `key`：唯一标识，保持小写字母/数字。
  - `api`：资源站提供的 `vod` JSON API 根地址。
  - `name`：在人机界面中展示的名称。
  - `detail`：（可选）部分无法通过 API 获取剧集详情的站点，需要提供网页详情根 URL，用于爬取。
- `custom_category`：自定义分类配置，用于在导航中添加个性化的影视分类。以 type + query 作为唯一标识。支持以下字段：
  - `name`：分类显示名称（可选，如不提供则使用 query 作为显示名）
  - `type`：分类类型，支持 `movie`（电影）或 `tv`（电视剧）
  - `query`：搜索关键词，用于在豆瓣 API 中搜索相关内容

custom_category 支持的自定义分类已知如下：

- movie：热门、最新、经典、豆瓣高分、冷门佳片、华语、欧美、韩国、日本、动作、喜剧、爱情、科幻、悬疑、恐怖、治愈
- tv：热门、美剧、英剧、韩剧、日剧、国产剧、港剧、日本动画、综艺、纪录片

也可输入如 "哈利波特" 效果等同于豆瓣搜索

MoonTV 支持标准的苹果 CMS V10 API 格式。

## 订阅

将完整的配置文件 base58 编码后提供 http 服务即为订阅链接，可在 MoonTV 后台/Helios 中使用。

## 自动更新

可借助 [watchtower](https://github.com/containrrr/watchtower) 自动更新镜像容器

dockge/komodo 等 docker compose UI 也有自动更新功能

## 环境变量

| 变量                                | 说明                                         | 可选值                           | 默认值                                                                                                                     |
| ----------------------------------- | -------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| USERNAME                            | 站长账号           | 任意字符串                       | 无默认，必填字段                                                                                                                     |
| PASSWORD                            | 站长密码           | 任意字符串                       | 无默认，必填字段                                                                                                                     |
| SITE_BASE                           | 站点 url              |       形如 https://example.com                  | 空                                                                                                                     |
| NEXT_PUBLIC_SITE_NAME               | 站点名称                                     | 任意字符串                       | MoonTV                                                                                                                     |
| ANNOUNCEMENT                        | 站点公告                                     | 任意字符串                       | 本网站仅提供影视信息搜索服务，所有内容均来自第三方网站。本站不存储任何视频资源，不对任何内容的准确性、合法性、完整性负责。 |
| NEXT_PUBLIC_STORAGE_TYPE            | 播放记录/收藏的存储方式                      | redis、kvrocks、upstash、**d1**、**edgeone-blob** | 无默认，必填字段                                                                                                               |
| EDGEONE_BLOB_TOKEN                  | EdgeOne Blob API Token（edgeone-blob 儲存層必填） | 任意字符串                | 空                                                                                                                         |
| EDGEONE_BLOB_PROJECT_ID             | EdgeOne Pages Project ID（edgeone-blob 儲存層必填） | 形如 makers-xxxxxx         | 空                                                                                                                         |
| EDGEONE_BLOB_STORE                  | EdgeOne Blob store 名稱                       | 任意字符串                       | moontv                                                                                                                    |
| KVROCKS_URL                           | kvrocks 连接 url                               | 连接 url                         | 空                                                                                                                         |
| REDIS_URL                           | redis 连接 url                               | 连接 url                         | 空                                                                                                                         |
| UPSTASH_URL                         | upstash redis 连接 url                       | 连接 url                         | 空                                                                                                                         |
| UPSTASH_TOKEN                       | upstash redis 连接 token                     | 连接 token                       | 空                                                                                                                         |
| NEXT_PUBLIC_SEARCH_MAX_PAGE         | 搜索接口可拉取的最大页数                     | 1-50                             | 5                                                                                                                          |
| NEXT_PUBLIC_DOUBAN_PROXY_TYPE       | 豆瓣数据源请求方式                           | 见下方                           | direct                                                                                                                     |
| NEXT_PUBLIC_DOUBAN_PROXY            | 自定义豆瓣数据代理 URL                       | url prefix                       | (空)                                                                                                                       |
| NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE | 豆瓣图片代理类型                             | 见下方                           | direct                                                                                                                     |
| NEXT_PUBLIC_DOUBAN_IMAGE_PROXY      | 自定义豆瓣图片代理 URL                       | url prefix                       | (空)                                                                                                                       |
| NEXT_PUBLIC_DISABLE_YELLOW_FILTER   | 关闭色情内容过滤                             | true/false                       | false                                                                                                                      |
| NEXT_PUBLIC_FLUID_SEARCH | 是否开启搜索接口流式输出 | true/ false | true |

NEXT_PUBLIC_DOUBAN_PROXY_TYPE 选项解释：

- direct: 由服务器直接请求豆瓣源站
- cors-proxy-zwei: 浏览器向 cors proxy 请求豆瓣数据，该 cors proxy 由 [Zwei](https://github.com/bestzwei) 搭建
- cmliussss-cdn-tencent: 浏览器向豆瓣 CDN 请求数据，该 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，并由腾讯云 cdn 提供加速
- cmliussss-cdn-ali: 浏览器向豆瓣 CDN 请求数据，该 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，并由阿里云 cdn 提供加速
- custom: 用户自定义 proxy，由 NEXT_PUBLIC_DOUBAN_PROXY 定义

NEXT_PUBLIC_DOUBAN_IMAGE_PROXY_TYPE 选项解释：

- direct：由浏览器直接请求豆瓣分配的默认图片域名
- server：由服务器代理请求豆瓣分配的默认图片域名
- img3：由浏览器请求豆瓣官方的精品 cdn（阿里云）
- cmliussss-cdn-tencent：由浏览器请求豆瓣 CDN，该 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，并由腾讯云 cdn 提供加速
- cmliussss-cdn-ali：由浏览器请求豆瓣 CDN，该 CDN 由 [CMLiussss](https://github.com/cmliu) 搭建，并由阿里云 cdn 提供加速
- custom: 用户自定义 proxy，由 NEXT_PUBLIC_DOUBAN_IMAGE_PROXY 定义

## 客户端

v100.0.0 以上版本可配合 [Selene](https://github.com/MoonTechLab/Selene) 使用，移动端体验更加友好，数据完全同步

## AndroidTV 使用

目前该项目可以配合 [OrionTV](https://github.com/zimplexing/OrionTV) 在 Android TV 上使用，可以直接作为 OrionTV 后端

已实现播放记录和网页端同步

## 安全与隐私提醒

### 请设置密码保护并关闭公网注册

为了您的安全和避免潜在的法律风险，我们要求在部署时**强烈建议关闭公网注册**：

### 部署

部署方式（Cloudflare Workers / EdgeOne Pages / Docker）請見上方〈[部署](#部署)〉章節。
無論用哪種平台，**都務必**：

- 設定 `PASSWORD` 環境變數 / secret，開啟密碼保護
- 關閉公網註冊（避免被拿來當免費 API 轉載）
- 不要把 `.dev.vars` / `.env` / secret 的值提交到 git

---要求

1. **设置环境变量 `PASSWORD`**：为您的实例设置一个强密码
2. **仅供个人使用**：请勿将您的实例链接公开分享或传播
3. **遵守当地法律**：请确保您的使用行为符合当地法律法规

### 重要声明

- 本项目仅供学习和个人使用
- 请勿将部署的实例用于商业用途或公开服务
- 如因公开分享导致的任何法律问题，用户需自行承担责任
- 项目开发者不对用户的使用行为承担任何法律责任
- 本项目不在中国大陆地区提供服务。如有该项目在向中国大陆地区提供服务，属个人行为。在该地区使用所产生的法律风险及责任，属于用户个人行为，与本项目无关，须自行承担全部责任。特此声明

## License

[CC BY-NC-SA 4.0](LICENSE) © 2025 MoonTV & Contributors

本项目采用 [知识共享 署名-非商业性使用-相同方式共享 4.0 国际许可协议](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh)：禁止任何商业化行为；任何衍生项目必须保留本项目地址与版权署名，并以相同协议开源。

## 致谢

- [ts-nextjs-tailwind-starter](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter) — 项目最初基于该脚手架。
- [LibreTV](https://github.com/LibreSpark/LibreTV) — 由此启发，站在巨人的肩膀上。
- [ArtPlayer](https://github.com/zhw2590582/ArtPlayer) — 提供强大的网页视频播放器。
- [HLS.js](https://github.com/video-dev/hls.js) — 实现 HLS 流媒体在浏览器中的播放支持。
- [Zwei](https://github.com/bestzwei) — 提供获取豆瓣数据的 cors proxy
- [CMLiussss](https://github.com/cmliu) — 提供豆瓣 CDN 服务
- 感谢所有提供免费影视接口的站点。

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=MoonTechLab/LunaTV&type=Date)](https://www.star-history.com/#MoonTechLab/LunaTV&Date)
