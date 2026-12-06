// OpenNext for Cloudflare 設定檔
// 文件：https://opennext.js.org/cloudflare
//
// 本專案（cfTV）刻意使用 **dummy** 的 incremental cache / tag cache / queue /
// cache purge：
//   - 實驗目的是量測「每次 SSR 的真實 CPU 成本」，dummy cache 讓每次請求都真的跑 SSR
//     （若啟用快取，第二次以後會命中快取 → 量不到真實成本 → 得出假的「可行」結論）。
//   - 免去建立 R2 / KV bucket 的額外依賴，符合「單一 CF 帳號即可部署」的分享目標。
import { defineCloudflareConfig } from '@opennextjs/cloudflare/config';

export default defineCloudflareConfig({
  incrementalCache: 'dummy',
  tagCache: 'dummy',
  queue: 'dummy',
  cachePurge: 'dummy',
  enableCacheInterception: false,
  routePreloadingBehavior: 'none',
});
