/**
 * 一次性遷移腳本：把 N100 Redis 的資料搬到 Cloudflare D1。
 *
 * 用法：
 *   node scripts/migrate-redis-to-d1.mjs <redis-dump.json> [out.sql]
 *
 * 資料格式（由 redis-cli --json 產生）：
 *   { "admin:config": { "type": "string", "data": "..." }, ... }
 *
 * 對應關係（與 src/lib/d1.db.ts 的 adapter 一致）：
 *   Redis string → type='string', field='', value = JSON 編碼的字串
 *   Redis hash   → type='hash'   , 每個 field 一列
 *   Redis list   → type='list'   , field='', value = JSON 編碼的陣列
 *   Redis set    → type='set'    , field='', value = JSON 編碼的陣列
 *
 * ⚠️ Redis 的 hash value 是 **JSON 字串**（上游 `getPlayRecord` 會 JSON.parse），
 *    而 D1 adapter 直接存物件 → 遷移時必須把可解析的 JSON 字串轉成物件。
 *
 * 輸出是一支 SQL 檔（預設 out.sql），套用方式：
 *   wrangler d1 execute cftv-db --remote --file=out.sql
 */

import { readFileSync, writeFileSync } from 'node:fs';

const dumpPath = process.argv[2];
const outPath = process.argv[3] || 'out.sql';
if (!dumpPath) {
  console.error(
    'usage: node scripts/migrate-redis-to-d1.mjs <redis-dump.json> [out.sql]'
  );
  process.exit(1);
}

/** Redis hash 的 value 是 JSON 字串 → 盡量轉成物件 */
function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

/** SQL 字串值 escaping（單引號） */
function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

const rows = [];

/**
 * 寫入一列。
 *
 * ⚠️ `type` 決定 value 要不要做 JSON 編碼 —— 必須與
 *    `src/lib/d1.db.ts` 的 adapter 行為一致，否則資料讀不出來：
 *
 *   * `'string'` → **raw 字串**（adapter 的 `writeValue` 不做 JSON 編碼）
 *     - `u:<user>:pwd` 存的是 `salt:hash`，多一層引號會讓
 *       `verifyPassword` 的格式檢查失敗 → 密碼驗證失效
 *     - `admin:config` 存的本身已是 JSON 字串，adapter 端
 *       `getAdminConfig` 會 `JSON.parse` 它 → 再編碼一次就變成字串
 *   * `'hash'` / `'list'` / `'set'` → JSON 編碼
 *     （adapter 的 `writeHashField` / `writeArray` 本身會 `JSON.stringify`）
 */
function pushRow(docKey, type, field, value) {
  const encoded =
    type === 'string' ? String(value ?? '') : JSON.stringify(value ?? null);
  rows.push(
    `INSERT INTO docs (doc_key, type, field, value, updated_at) VALUES (${sqlString(
      docKey
    )}, ${sqlString(type)}, ${sqlString(field)}, ${sqlString(
      encoded
    )}, ${Date.now()}) ON CONFLICT (doc_key, type, field) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
  );
}

const raw = JSON.parse(readFileSync(dumpPath, 'utf8'));

for (const key of Object.keys(raw).sort()) {
  const entry = raw[key];
  switch (entry.type) {
    case 'string':
      pushRow(key, 'string', '', entry.data);
      break;
    case 'hash': {
      for (const [field, value] of Object.entries(entry.data || {})) {
        pushRow(key, 'hash', field, parseMaybeJson(value));
      }
      break;
    }
    case 'list':
      pushRow(key, 'list', '', entry.data || []);
      break;
    case 'set':
      pushRow(key, 'set', '', entry.data || []);
      break;
    default:
      throw new Error(`不支援的 Redis 型別: ${entry.type}`);
  }
}

// ⚠️ 不要包 BEGIN/COMMIT：D1 明確拒絕 SQL 層的交易指令
//    （「To execute a transaction, please use the state.storage.transaction() APIs」）。
//    這裡每一列都是單獨的 UPSERT，重複執行也安全（ON CONFLICT DO UPDATE）。
const sql = [
  '-- 由 scripts/migrate-redis-to-d1.mjs 產生',
  ...rows,
  '',
].join('\n');

writeFileSync(outPath, sql, 'utf8');
console.log(
  `完成：${Object.keys(raw).length} 個 Redis key → ${
    rows.length
  } 列，已寫入 ${outPath}`
);
console.log(`套用： wrangler d1 execute cftv-db --remote --file=${outPath}`);
