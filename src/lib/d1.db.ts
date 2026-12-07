/* eslint-disable no-console, @typescript-eslint/no-explicit-any, @typescript-eslint/no-non-null-assertion */

/**
 * Cloudflare D1 儲存後端
 *
 * 背景：MoonTV 上游用 Redis 的 hash / set / list / string 四種結構。
 * D1 是 Cloudflare 原生的 SQLite 資料庫（Workers 免費版可用），
 * 讓「單一 Cloudflare 帳號」就能完成整套部署，不依賴 EdgeOne Blob。
 *
 * ## Schema
 *
 *   docs(
 *     doc_key   TEXT NOT NULL,   -- Redis 的 key，例如 'u:admin:fav'
 *     type      TEXT NOT NULL,   -- 'string' | 'hash' | 'set' | 'list'
 *     field     TEXT NOT NULL,   -- hash 的欄位名；其他型別固定為 ''
 *     value     TEXT,            -- JSON 編碼的值
 *     updated_at INTEGER,
 *     PRIMARY KEY (doc_key, type, field)
 *   )
 *
 * ## 為什麼 hash 要「一個欄位一列」
 *
 * Redis 的 `HSET` 是**逐欄位原子**的。若照搬 Blob adapter 的做法
 * （把整個 hash 存成一個 JSON 物件再讀-改-寫），併發下會互相覆蓋。
 * 改成每欄位一列後，寫入是單列 `INSERT ... ON CONFLICT DO UPDATE`，
 * 天然等同 Redis 的 per-field 原子性，且不需要交易（transaction）。
 *
 * list / set 仍是「整個陣列一個值」（與 Redis 的 `LPUSH` / `SADD` 不同），
 * 因為 MoonTV 對這兩者的使用是單一使用者、低頻寫入，風險可接受；
 * 若要完全對齊 Redis 語意，可再細分 list 的每個元素為一列。
 */

import { AdminConfig } from './admin.types';
import { hashPassword, isHashed, verifyPassword } from './password';
import { Favorite, IStorage, PlayRecord, SkipConfig } from './types';

// 搜索历史最大条数
const SEARCH_HISTORY_LIMIT = 20;

/** D1 binding 名稱（對應 wrangler.jsonc 的 `d1_databases[].binding`） */
const D1_BINDING = 'MOONTV_DB';

/**
 * D1 的最小型別定義。
 *
 * 不引入 `@cloudflare/workers-types` 依賴（會增加安裝體積），
 * 只宣告本檔實際用到的部分，結構與官方 D1 API 相容。
 */
interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

interface D1Database {
  prepare(query: string): D1Statement;
}

type DocType = 'string' | 'hash' | 'set' | 'list';

function ensureString(value: any): string {
  return String(value);
}

function ensureStringArray(value: any[]): string[] {
  return value.map((item) => String(item));
}

/**
 * 取得 D1 binding。
 *
 * OpenNext 在 Worker 進入點把 Cloudflare 的 `env` 放進
 * `getCloudflareContext().env`，這是官方取得 binding 的方式
 * （D1 / KV / R2 都走這裡，不能用 `process.env`）。
 *
 * ⚠️ 用**動態 import**：@opennextjs/cloudflare 是純 ESM 套件，
 *    而本專案的 TS module 設定為 Node16/CommonJS → 靜態 import 會被
 *    TS 判為「require 一個 ESM 模組」而報錯。動態 import 同時避開
 *    這個問題，也讓 build 期（無 Worker runtime）不必載入該套件。
 *
 * ⚠️⚠️ **module 層級只能快取「值」，不能快取「Promise」。**
 *
 * Workers 的一個 isolate 會**並行**服務多個請求，而 module 層級的變數
 * 在 isolate 存活期間是共用的。若把 Promise 存在 module 層級，
 * 另一個請求會 await 到「前一個請求建立的 Promise」：
 *
 *   Error: This promise was created by a request that has since ended,
 *   so it can never settle. With the handle_cross_request_promise_resolution
 *   compatibility flag, a promise can only settle in the request that
 *   created it, and settling it after that request ends is dropped.
 *
 * → 症狀是**間歇性 500**（看 isolate 當下有沒有別的請求在跑），
 *   而且 CPU time 極低（3-4 ms），不會被 CPU 限流誤導成 1102。
 *   實測 /api/favorites 約 1/3 的請求會 500，其餘 200。
 *
 * 正確做法：`import()` 每次呼叫都會產生一個**屬於當前請求**的 Promise
 * （模組本身由 JS 引擎快取，重複 import 不會重複載入），
 * 只把**解析後的模組物件**存成 module 層級的值來重用。
 *
 * 另外 `getCloudflareContext()` 必須**在每個請求內**呼叫 ——
 * 它讀的是 global scope 上由 worker 進入點設定的當前請求 context。
 */
/**
 * `@opennextjs/cloudflare/cloudflare-context` 的最小型別。
 *
 * 不能用 `typeof import('...')`：該套件是純 ESM，而本檔是 CommonJS
 * module → TS1542（型別層級的 import 也要標 resolution-mode）。
 * 這裡手動宣告實際用到的部分即可。
 */
interface CloudflareContextModule {
  getCloudflareContext(options?: { async: boolean }): {
    env: Record<string, unknown>;
  };
}

let contextModule: CloudflareContextModule | null = null;

async function getEnv(): Promise<Record<string, unknown>> {
  if (!contextModule) {
    // 這個 Promise 屬於當前請求，不會跨請求共用
    const mod = (await import(
      '@opennextjs/cloudflare/cloudflare-context'
    )) as unknown as CloudflareContextModule;
    contextModule = mod;
  }
  try {
    // ⚠️ 每次請求都要重新呼叫（不可快取結果）
    return contextModule.getCloudflareContext().env;
  } catch (e) {
    throw new Error(
      '無法取得 Cloudflare context（getCloudflareContext 失敗）。' +
        '本 adapter 只在 OpenNext for Cloudflare 的 Worker runtime 內可用。' +
        `原始錯誤：${String((e as Error)?.message || e)}`
    );
  }
}

async function getD1(): Promise<D1Database> {
  const env = await getEnv();
  const db = env[D1_BINDING] as D1Database | undefined;
  if (!db) {
    throw new Error(
      `找不到 D1 binding "${D1_BINDING}"。請確認 wrangler.jsonc 的 d1_databases 已設定，且 binding 名稱一致。`
    );
  }
  return db;
}

export class D1Storage implements IStorage {
  /**
   * 是否處於 `next build` 階段。
   *
   * build 期（頁面資料收集）沒有 Worker runtime，拿不到 D1 binding，
   * 而 build 期不需要真實資料 → 讀取回 null、寫入直接略過。
   */
  private get isBuildPhase(): boolean {
    return process.env.NEXT_PHASE === 'phase-production-build';
  }

  // ---------- D1 底層操作 ----------

  /** 讀取單一欄位值（hash 之外的型別都用這個） */
  private async readValue(
    docKey: string,
    type: DocType
  ): Promise<string | null> {
    if (this.isBuildPhase) return null;
    const row = await (await getD1())
      .prepare(
        'SELECT value FROM docs WHERE doc_key = ? AND type = ? AND field = ?'
      )
      .bind(docKey, type, '')
      .first<{ value: string | null }>();
    return row ? row.value : null;
  }

  /** 寫入單一欄位值（hash 之外的型別都用這個） */
  private async writeValue(
    docKey: string,
    type: DocType,
    value: string
  ): Promise<void> {
    if (this.isBuildPhase) return;
    (await getD1())
      .prepare(
        `INSERT INTO docs (doc_key, type, field, value, updated_at)
         VALUES (?, ?, '', ?, ?)
         ON CONFLICT (doc_key, type, field) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`
      )
      .bind(docKey, type, value, Date.now())
      .run();
  }

  /** 刪除整個 key（所有型別的所有列） */
  private async deleteKey(docKey: string): Promise<void> {
    if (this.isBuildPhase) return;
    (await getD1())
      .prepare('DELETE FROM docs WHERE doc_key = ?')
      .bind(docKey)
      .run();
  }

  // ---------- hash 底層操作（每欄位一列，寫入具原子性） ----------

  private async readHash(docKey: string): Promise<Record<string, any>> {
    if (this.isBuildPhase) return {};
    const { results } = await (
      await getD1()
    )
      .prepare(
        `SELECT field, value FROM docs
         WHERE doc_key = ? AND type = 'hash'`
      )
      .bind(docKey)
      .all<{ field: string; value: string | null }>();
    const result: Record<string, any> = {};
    for (const row of results) {
      if (row.value == null) continue;
      try {
        result[row.field] = JSON.parse(row.value);
      } catch {
        result[row.field] = row.value;
      }
    }
    return result;
  }

  private async writeHashField(
    docKey: string,
    field: string,
    value: any
  ): Promise<void> {
    if (this.isBuildPhase) return;
    (await getD1())
      .prepare(
        `INSERT INTO docs (doc_key, type, field, value, updated_at)
         VALUES (?, 'hash', ?, ?, ?)
         ON CONFLICT (doc_key, type, field) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`
      )
      .bind(docKey, field, JSON.stringify(value ?? null), Date.now())
      .run();
  }

  private async deleteHashField(docKey: string, field: string): Promise<void> {
    if (this.isBuildPhase) return;
    (await getD1())
      .prepare(
        `DELETE FROM docs
         WHERE doc_key = ? AND type = 'hash' AND field = ?`
      )
      .bind(docKey, field)
      .run();
  }

  // ---------- 陣列（list / set）底層操作 ----------

  private async readArray(
    docKey: string,
    type: 'set' | 'list'
  ): Promise<string[]> {
    const raw = await this.readValue(docKey, type);
    if (raw == null) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? ensureStringArray(parsed) : [];
    } catch {
      return [];
    }
  }

  private async writeArray(
    docKey: string,
    type: 'set' | 'list',
    value: string[]
  ): Promise<void> {
    await this.writeValue(docKey, type, JSON.stringify(value));
  }

  /** 列出所有符合前綴的 key（用於密碼遷移掃描） */
  private async listKeys(prefix: string): Promise<string[]> {
    if (this.isBuildPhase) return [];
    // 用「範圍掃描」而非 LIKE → 可直接走 (doc_key, ...) 主鍵索引
    const { results } = await (
      await getD1()
    )
      .prepare(
        `SELECT DISTINCT doc_key FROM docs
         WHERE doc_key >= ? AND doc_key < ?
         ORDER BY doc_key`
      )
      .bind(prefix, `${prefix}\uffff`)
      .all<{ doc_key: string }>();
    return results.map((r: { doc_key: string }) => r.doc_key);
  }

  // ---------- 播放记录 ----------
  private prHashKey(user: string) {
    return `u:${user}:pr`;
  }

  async getPlayRecord(
    userName: string,
    key: string
  ): Promise<PlayRecord | null> {
    const hash = await this.readHash(this.prHashKey(userName));
    const val = hash[key];
    return val ? (val as PlayRecord) : null;
  }

  async setPlayRecord(
    userName: string,
    key: string,
    record: PlayRecord
  ): Promise<void> {
    await this.writeHashField(this.prHashKey(userName), key, record);
  }

  async getAllPlayRecords(
    userName: string
  ): Promise<Record<string, PlayRecord>> {
    const all = await this.readHash(this.prHashKey(userName));
    const result: Record<string, PlayRecord> = {};
    for (const [field, raw] of Object.entries(all)) {
      if (raw) {
        result[field] = JSON.parse(JSON.stringify(raw)) as PlayRecord;
      }
    }
    return result;
  }

  async deletePlayRecord(userName: string, key: string): Promise<void> {
    await this.deleteHashField(this.prHashKey(userName), key);
  }

  async deleteAllPlayRecords(userName: string): Promise<void> {
    await this.deleteKey(this.prHashKey(userName));
  }

  // ---------- 收藏 ----------
  private favHashKey(user: string) {
    return `u:${user}:fav`;
  }

  async getFavorite(userName: string, key: string): Promise<Favorite | null> {
    const hash = await this.readHash(this.favHashKey(userName));
    const val = hash[key];
    return val ? (val as Favorite) : null;
  }

  async setFavorite(
    userName: string,
    key: string,
    favorite: Favorite
  ): Promise<void> {
    await this.writeHashField(this.favHashKey(userName), key, favorite);
  }

  async getAllFavorites(userName: string): Promise<Record<string, Favorite>> {
    const all = await this.readHash(this.favHashKey(userName));
    const result: Record<string, Favorite> = {};
    for (const [field, raw] of Object.entries(all)) {
      if (raw) {
        result[field] = JSON.parse(JSON.stringify(raw)) as Favorite;
      }
    }
    return result;
  }

  async deleteFavorite(userName: string, key: string): Promise<void> {
    await this.deleteHashField(this.favHashKey(userName), key);
  }

  async deleteAllFavorites(userName: string): Promise<void> {
    await this.deleteKey(this.favHashKey(userName));
  }

  // ---------- 用户注册 / 登录 ----------
  private userPwdKey(user: string) {
    return `u:${user}:pwd`;
  }

  async registerUser(userName: string, password: string): Promise<void> {
    const hashed = hashPassword(password);
    await this.writeValue(this.userPwdKey(userName), 'string', hashed);
    // 维护用户集合
    const users = await this.readArray(this.usersSetKey(), 'set');
    if (!users.includes(userName)) {
      users.push(userName);
      await this.writeArray(this.usersSetKey(), 'set', users);
    }
  }

  async verifyUser(userName: string, password: string): Promise<boolean> {
    const storedStr = await this.readValue(this.userPwdKey(userName), 'string');
    if (storedStr == null) return false;
    const ok = verifyPassword(password, storedStr);
    // 平滑迁移：如果是明文密码且验证通过，自动升级为加盐哈希
    if (ok && !isHashed(storedStr)) {
      await this.writeValue(
        this.userPwdKey(userName),
        'string',
        hashPassword(password)
      );
    }
    return ok;
  }

  async checkUserExist(userName: string): Promise<boolean> {
    const raw = await this.readValue(this.userPwdKey(userName), 'string');
    return raw != null;
  }

  async changePassword(userName: string, newPassword: string): Promise<void> {
    await this.writeValue(
      this.userPwdKey(userName),
      'string',
      hashPassword(newPassword)
    );
  }

  async deleteUser(userName: string): Promise<void> {
    // 删除用户密码
    await this.deleteKey(this.userPwdKey(userName));

    // 从用户集合中移除
    const users = await this.readArray(this.usersSetKey(), 'set');
    const idx = users.indexOf(userName);
    if (idx >= 0) {
      users.splice(idx, 1);
      await this.writeArray(this.usersSetKey(), 'set', users);
    }

    // 删除搜索历史
    await this.deleteKey(this.shKey(userName));

    // 删除播放记录
    await this.deleteKey(this.prHashKey(userName));

    // 删除收藏夹
    await this.deleteKey(this.favHashKey(userName));

    // 删除跳过片头片尾配置
    await this.deleteKey(this.skipHashKey(userName));
  }

  // ---------- 搜索历史 ----------
  private shKey(user: string) {
    return `u:${user}:sh`;
  }

  async getSearchHistory(userName: string): Promise<string[]> {
    return this.readArray(this.shKey(userName), 'list');
  }

  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    const key = this.shKey(userName);
    const kw = ensureString(keyword);
    // 先去重
    let list = (await this.readArray(key, 'list')).filter((k) => k !== kw);
    // 插入到最前
    list.unshift(kw);
    // 限制最大长度
    list = list.slice(0, SEARCH_HISTORY_LIMIT);
    await this.writeArray(key, 'list', list);
  }

  async deleteSearchHistory(userName: string, keyword?: string): Promise<void> {
    const key = this.shKey(userName);
    if (keyword) {
      const kw = ensureString(keyword);
      const list = (await this.readArray(key, 'list')).filter((k) => k !== kw);
      await this.writeArray(key, 'list', list);
    } else {
      await this.deleteKey(key);
    }
  }

  // ---------- 获取全部用户 ----------
  private usersSetKey() {
    return 'sys:users';
  }

  async getAllUsers(): Promise<string[]> {
    return this.readArray(this.usersSetKey(), 'set');
  }

  // ---------- 管理员配置 ----------
  private adminConfigKey() {
    return 'admin:config';
  }

  async getAdminConfig(): Promise<AdminConfig | null> {
    const raw = await this.readValue(this.adminConfigKey(), 'string');
    if (raw == null) return null;
    try {
      return JSON.parse(raw) as AdminConfig;
    } catch (e) {
      console.error('Failed to parse admin config:', e);
      return null;
    }
  }

  async setAdminConfig(config: AdminConfig): Promise<void> {
    await this.writeValue(
      this.adminConfigKey(),
      'string',
      JSON.stringify(config)
    );
  }

  // ---------- 跳过片头片尾配置 ----------
  private skipHashKey(user: string) {
    return `u:${user}:skip`;
  }

  private skipField(source: string, id: string) {
    return `${source}+${id}`;
  }

  async getSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<SkipConfig | null> {
    const hash = await this.readHash(this.skipHashKey(userName));
    const val = hash[this.skipField(source, id)];
    return val ? (val as SkipConfig) : null;
  }

  async setSkipConfig(
    userName: string,
    source: string,
    id: string,
    config: SkipConfig
  ): Promise<void> {
    await this.writeHashField(
      this.skipHashKey(userName),
      this.skipField(source, id),
      config
    );
  }

  async deleteSkipConfig(
    userName: string,
    source: string,
    id: string
  ): Promise<void> {
    await this.deleteHashField(
      this.skipHashKey(userName),
      this.skipField(source, id)
    );
  }

  async getAllSkipConfigs(
    userName: string
  ): Promise<Record<string, SkipConfig>> {
    const all = await this.readHash(this.skipHashKey(userName));
    const configs: Record<string, SkipConfig> = {};
    for (const [field, raw] of Object.entries(all)) {
      if (raw) {
        configs[field] = JSON.parse(JSON.stringify(raw)) as SkipConfig;
      }
    }
    return configs;
  }

  // ---------- 数据迁移（D1 版為 no-op） ----------
  // D1 一開始就是 hash/list/set 結構，沒有「舊扁平 key」需要遷移。
  // 保留方法以符合 IStorage 介面，避免 DbManager 啟動時報錯。
  async migrateData(): Promise<void> {
    // no-op：D1 儲存原生就是 hash/list/set 結構
  }

  // ---------- 密码迁移（明文 → 加盐哈希） ----------
  private pwdMigrationKey() {
    return 'sys:migration:pwd_hash_v1';
  }

  async migratePasswords(): Promise<void> {
    const marker = await this.readValue(this.pwdMigrationKey(), 'string');
    if (marker === 'done') return;

    console.log('开始密码迁移：明文 → 加盐哈希...');

    try {
      const pwdKeys = await this.listKeys('u:');
      const userPwdKeys = pwdKeys.filter((k) => /^u:.+:pwd$/.test(k));
      let count = 0;

      for (const key of userPwdKeys) {
        const storedStr = await this.readValue(key, 'string');
        if (storedStr == null) continue;
        // 跳过已经是哈希格式的
        if (isHashed(storedStr)) continue;
        // 将明文密码转为加盐哈希
        await this.writeValue(key, 'string', hashPassword(storedStr));
        count++;
      }

      await this.writeValue(this.pwdMigrationKey(), 'string', 'done');
      console.log(`密码迁移完成，共迁移 ${count} 个用户`);
    } catch (error) {
      console.error('密码迁移失败:', error);
    }
  }

  // ---------- 清空所有数据 ----------
  async clearAllData(): Promise<void> {
    try {
      const allUsers = await this.getAllUsers();
      for (const username of allUsers) {
        await this.deleteUser(username);
      }
      await this.deleteKey(this.adminConfigKey());
      console.log('所有数据已清空');
    } catch (error) {
      console.error('清空数据失败:', error);
      throw new Error('清空数据失败');
    }
  }
}
