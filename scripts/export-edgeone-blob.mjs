/**
 * 一次性匯出腳本：把 EdgeOne Blob store 的內容匯出成「Redis dump JSON」格式。
 *
 * 用法：
 *   EDGEONE_BLOB_TOKEN=... EDGEONE_BLOB_PROJECT_ID=... \
 *   node scripts/export-edgeone-blob.mjs [dump.json]
 *
 * 輸出格式（與 scripts/migrate-redis-to-d1.mjs 的輸入相同）：
 *   { "admin:config": { "type": "string", "data": "..." }, ... }
 *
 * 後續可直接轉成 D1 SQL：
 *   node scripts/migrate-redis-to-d1.mjs dump.json out.sql
 *   wrangler d1 execute cftv-db --remote --file=out.sql
 *
 * 型別對應（EdgeOne Blob 的 `{t, v}` 文件 → Redis 的四種結構）：
 *   {t:'string', v:'...'} → {type:'string', data:'...'}
 *   {t:'hash',   v:{...}} → {type:'hash',   data:{...}}
 *   {t:'list',   v:[...]} → {type:'list',   data:[...]}
 *   {t:'set',    v:[...]} → {type:'set',    data:[...]}
 *
 * ⚠️ 兩邊的差異只有「hash 的 value 編碼方式」：
 *    Redis 的 hash value 是 JSON 字串（上游會 JSON.parse），
 *    Blob 的 hash value 直接是物件。
 *    migrate-redis-to-d1.mjs 的 parseMaybeJson() 兩種都吃，所以不用先轉換。
 *
 * 憑證來源：
 *   EDGEONE_BLOB_TOKEN      → EdgeOne Pages API Token
 *   EDGEONE_BLOB_PROJECT_ID → 專案 ID（形如 makers-xxxxxxxx）
 *   EDGEONE_BLOB_STORE      → Blob store 名稱（預設 'moontv'）
 */

import { writeFileSync } from 'node:fs';

import { getStore } from '@edgeone/pages-blob';

const outPath = process.argv[2] || 'blob-dump.json';

const token = process.env.EDGEONE_BLOB_TOKEN;
const projectId = process.env.EDGEONE_BLOB_PROJECT_ID;
const storeName = process.env.EDGEONE_BLOB_STORE || 'moontv';

if (!token || !projectId) {
  console.error('需要 EDGEONE_BLOB_TOKEN 與 EDGEONE_BLOB_PROJECT_ID');
  process.exit(1);
}

const store = getStore({
  name: storeName,
  token,
  projectId,
  consistency: 'strong',
});

const listed = await store.list({
  prefix: '',
  limit: 1000,
  consistency: 'strong',
});

const dump = {};
for (const blob of listed.blobs || []) {
  const doc = await store.get(blob.key, { type: 'json', consistency: 'strong' });
  if (!doc || typeof doc.t !== 'string') {
    console.warn(`跳過 ${blob.key}（格式非預期）`);
    continue;
  }
  dump[blob.key] = { type: doc.t, data: doc.v };
  console.log(`✔ ${blob.key} (${doc.t})`);
}

writeFileSync(outPath, JSON.stringify(dump, null, 1), 'utf8');
console.log(
  `\n完成：${Object.keys(dump).length} 個 key 已匯出到 ${outPath}\n` +
    `下一步： node scripts/migrate-redis-to-d1.mjs ${outPath} out.sql`
);
