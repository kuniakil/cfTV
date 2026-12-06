-- cfTV / MoonTV on Cloudflare Workers + D1
--
-- D1 是 Cloudflare 原生 SQLite，用來取代 Redis 的四種資料結構
-- （hash / set / list / string）。
--
-- Schema 設計重點：
--   * hash **一個欄位一列** → 寫入是單列 UPSERT，天然等同 Redis HSET 的
--     per-field 原子性，不需要交易，也不會出現整個 hash 被併發覆蓋。
--   * set / list / string → 同一個 (doc_key, type, field='') 一列。
--
-- 套用方式：
--   wrangler d1 migrations apply cftv-db --remote

CREATE TABLE IF NOT EXISTS docs (
  doc_key    TEXT    NOT NULL, -- Redis 的 key，例如 'u:admin:fav'
  type       TEXT    NOT NULL, -- 'string' | 'hash' | 'set' | 'list'
  field      TEXT    NOT NULL, -- hash 的欄位名；其他型別固定為 ''
  value      TEXT,            -- JSON 編碼的值
  updated_at INTEGER NOT NULL, -- Unix 毫秒
  PRIMARY KEY (doc_key, type, field)
);

-- listKeys(prefix) 會掃描 doc_key 前綴 → 給它一個索引
CREATE INDEX IF NOT EXISTS idx_docs_doc_key ON docs (doc_key);

-- 密碼遷移會掃描 'u:%:pwd' → 這個部分索引讓掃描只碰到密碼列
CREATE INDEX IF NOT EXISTS idx_docs_type ON docs (type);
