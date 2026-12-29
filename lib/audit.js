/**
 * 审计日志：每一条决策写一行 JSONL。
 *
 * 为什么自己做轮转：审计是自动放行时唯一的追溯手段，不能因为文件长大而失效，
 * 也不能因为写盘失败而影响授权流程本身（任何异常都吞掉，只走 next()）。
 *
 * @module audit
 */

import { appendFileSync, mkdirSync, statSync, renameSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const DEFAULT_PATH = join(homedir(), '.dsh', 'cua-consent.jsonl');
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

/** 把 `~` 展开成家目录。 */
function expandHome(value) {
  if (typeof value !== 'string' || value === '') return DEFAULT_PATH;
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return value;
}

/**
 * 追加审计记录。任何失败都被吞掉：审计绝不能影响授权本身。
 *
 * 入参既接受单条记录，也接受记录数组（一次请求可能同时触及两条通道）：
 * 两种情况都写成**一行一条**的 JSONL，保证 `jq` / 记事本都能逐条读。
 *
 * @param {object} options 审计配置（enabled / path / maxBytes）。
 * @param {object|object[]} records 一条或多条要记录的内容。
 * @returns {boolean} 是否真的写入（一条都没写时为 false）。
 */
export function writeAudit(options, records) {
  if (options?.enabled === false) return false;
  const list = Array.isArray(records) ? records : [records];
  if (list.length === 0) return false;
  const path = expandHome(options?.path);
  const maxBytes = Number(options?.maxBytes ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES;
  try {
    mkdirSync(dirname(path), { recursive: true });
    // 超过上限就轮转一份 .1（保留上一份即可，不做无限备份）
    if (existsSync(path)) {
      let size = 0;
      try {
        size = statSync(path).size;
      } catch {
        size = 0;
      }
      if (size >= maxBytes) {
        try {
          renameSync(path, `${path}.1`);
        } catch {
          // 轮转失败不影响继续写
        }
      }
    }
    // 一次性拼接再写，避免同一请求的多条记录之间插入别的进程的写入。
    const text = list.map((record) => `${JSON.stringify(record)}\n`).join('');
    appendFileSync(path, text, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** 审计文件的默认路径，供 README 与本模块共用。 */
export const auditDefaultPath = DEFAULT_PATH;
