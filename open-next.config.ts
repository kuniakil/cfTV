// OpenNext for Cloudflare 設定檔
// 文件：https://opennext.js.org/cloudflare
//
// 本專案（cfTV）刻意使用 **dummy** 的 incremental cache / tag cache / queue /
// cache purge：
//   - 免去建立 R2 / KV bucket 的額外依賴，符合「單一 CF 帳號即可部署」的分享目標。
//   - 副作用是每次請求都會真的跑 SSR，沒有 ISR 命中 → CPU 成本比有快取時高。
//     在 Workers 免費版（10 ms CPU/請求）下這點特別重要，請務必搭配
//     README〈免費方案實測資料〉的流量建議使用。
import { defineCloudflareConfig } from '@opennextjs/cloudflare/config';

export default defineCloudflareConfig({
  incrementalCache: 'dummy',
  tagCache: 'dummy',
  queue: 'dummy',
  cachePurge: 'dummy',
  enableCacheInterception: false,
  routePreloadingBehavior: 'none',
});
