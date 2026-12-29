/**
 * 规则匹配：纯函数，无 I/O，便于单测。
 *
 * 判定顺序（先命中先赢）：
 *   ① sessions[]  —— 按 sessionId 钉死，最高优先
 *   ② rules[]     —— 有序，命中第一条即停
 *   ③ fallback    —— 兜底，默认 'official'（= 与官方默认完全一致）
 *
 * 所有 `when` 条件之间是 AND：任一条件为假即不命中。
 * 空 `when` / 未写的字段 = 不限制（该条件恒真）。
 *
 * @module match
 */

/** 星期缩写 → JS getDay() 值（周日为 0）。 */
const WEEKDAY_INDEX = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** CUA 授权问题的两个已知 id → 本插件的通道名。 */
export const QUESTION_CHANNEL = {
  'cua-system-input': 'systemInput',
  'cua-app-access': 'appAccess',
};

/**
 * 解析 `"22:00-08:00"` 这种时间窗。
 * 支持跨零点（start > end）。格式不合法时返回 null（视为该条件不命中）。
 *
 * @param {string} spec 时间窗文本，`HH:MM-HH:MM`。
 * @returns {{start:number,end:number}|null} 起止分钟数。
 */
export function parseWindow(spec) {
  if (typeof spec !== 'string') return null;
  const m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(spec);
  if (m === null) return null;
  const startHour = Number(m[1]);
  const startMin = Number(m[2]);
  const endHour = Number(m[3]);
  const endMin = Number(m[4]);
  if (startHour > 23 || endHour > 23 || startMin > 59 || endMin > 59) return null;
  return { start: startHour * 60 + startMin, end: endHour * 60 + endMin };
}

/**
 * 某个时刻是否落在时间窗内。
 *
 * @param {{start:number,end:number}|null} win 已解析的时间窗。
 * @param {number} minuteOfDay 当天的分钟数（0..1439）。
 * @returns {boolean} 是否在窗内；窗不可解析时为 false。
 */
export function inWindow(win, minuteOfDay) {
  if (win === null) return false;
  if (win.start === win.end) return false;
  // 跨零点：22:00-08:00 → [22:00,24:00) ∪ [00:00,08:00)
  if (win.start > win.end) return minuteOfDay >= win.start || minuteOfDay < win.end;
  return minuteOfDay >= win.start && minuteOfDay < win.end;
}

/**
 * 取一个 Date 在**本地时区**下的分钟数。
 *
 * @param {Date} date 时刻。
 * @returns {number} 0..1439。
 */
export function minuteOfDay(date) {
  return date.getHours() * 60 + date.getMinutes();
}

/** 统一路径分隔符并小写，用于 Windows 下的前缀比较。 */
function normPath(value) {
  return String(value).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** 把 `when` 里可能写成单值或数组的字段统一成数组。 */
function asArray(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * 判断一条规则的 `when` 是否命中。
 *
 * 上下文 `ctx` 的字段：
 * - `sessionId`  会话 id
 * - `cwd`        会话工作目录
 * - `origin`     `undefined`(主会话) / `'subagent'` / `'side'` / `'rewind'`
 * - `preset`     agent preset 名
 * - `turnText`   当前轮的可见用户文本（用于关键词）
 * - `now`        当前时刻
 * - `env`        环境变量表
 *
 * @param {object} when 规则条件。
 * @param {object} ctx 判定上下文。
 * @returns {boolean} 是否命中。
 */
export function matchWhen(when, ctx) {
  if (when === undefined || when === null) return true;

  // 时间窗：多个窗之间是 OR
  const windows = asArray(when.timeWindows);
  if (windows.length > 0) {
    const minute = minuteOfDay(ctx.now);
    const hit = windows.some((spec) => inWindow(parseWindow(spec), minute));
    if (!hit) return false;
  }

  // 星期：命中其一即可
  const weekdays = asArray(when.weekdays);
  if (weekdays.length > 0) {
    const day = ctx.now.getDay();
    const hit = weekdays.some((label) => WEEKDAY_INDEX[String(label).toUpperCase()] === day);
    if (!hit) return false;
  }

  // 工作目录前缀：任一路径前缀匹配即可
  const prefixes = asArray(when.cwdPrefix);
  if (prefixes.length > 0) {
    const cwd = normPath(ctx.cwd ?? '');
    if (cwd === '') return false;
    const hit = prefixes.some((prefix) => cwd.startsWith(normPath(prefix)));
    if (!hit) return false;
  }

  // 指定会话
  const ids = asArray(when.sessionIds);
  if (ids.length > 0 && !ids.includes(ctx.sessionId)) return false;

  // 会话来源：'main' 表示 origin 为空
  const origins = asArray(when.origin);
  if (origins.length > 0) {
    const actual = ctx.origin ?? 'main';
    if (!origins.includes(actual)) return false;
  }

  // agent preset
  const presets = asArray(when.preset);
  if (presets.length > 0 && !presets.includes(ctx.preset)) return false;

  // 关键词：大小写不敏感的子串匹配，命中其一即可
  //
  // 只读当前轮的用户原话。**不支持按会话标题匹配**：DSH 没有向插件暴露
  // 「读取会话标题」的接口（官方实现里 titleOf() 只服务于 GUI 内部的 workspace
  // 标题渲染），所以这里不留一个永远不命中的假开关。
  const keywords = asArray(when.keywords);
  if (keywords.length > 0) {
    const haystack = String(ctx.turnText ?? '').toLowerCase();
    if (haystack === '') return false;
    const hit = keywords.some((word) => haystack.includes(String(word).toLowerCase()));
    if (!hit) return false;
  }

  // 环境变量：`NAME` 表示存在且非空；`NAME=value` 表示等值
  const envSpec = when.envVar;
  if (typeof envSpec === 'string' && envSpec !== '') {
    const eq = envSpec.indexOf('=');
    if (eq < 0) {
      const value = ctx.env?.[envSpec];
      if (value === undefined || value === '') return false;
    } else {
      const name = envSpec.slice(0, eq);
      const expected = envSpec.slice(eq + 1);
      if (ctx.env?.[name] !== expected) return false;
    }
  }

  return true;
}

/** 归一化动作取值，非法值一律退成 'official'。 */
export function normalizeAction(value, allowed = ['allow', 'deny', 'official']) {
  return allowed.includes(value) ? value : 'official';
}

/**
 * 选出本次请求要执行的动作。
 *
 * @param {object} config 插件配置。
 * @param {object} ctx 判定上下文（见 matchWhen）。
 * @param {string} channel 'systemInput' | 'appAccess'。
 * @returns {{action:string,source:string,ruleName?:string,silence:object}} 决策。
 */
export function decide(config, ctx, channel) {
  const official = { action: 'official', source: 'fallback', silence: { action: 'official', timeoutMs: 0 } };
  if (config?.enabled === false) return { ...official, source: 'disabled' };

  // 通道级开关：关掉的通道完全不接管
  const channelOn = config?.channels?.[channel];
  if (channelOn === false) return { ...official, source: 'channel-off' };

  // 子智能体的系统键鼠在官方实现里根本不会走到提问，这里只是把结论说清
  if (channel === 'systemInput' && ctx.origin === 'subagent') {
    return { ...official, source: 'subagent-hard-block' };
  }

  // ① 会话级覆盖
  const sessions = asArray(config?.sessions);
  for (const entry of sessions) {
    if (entry === null || typeof entry !== 'object') continue;
    if (entry.id !== ctx.sessionId) continue;
    const action = normalizeAction(entry.action);
    return {
      action,
      source: 'session',
      ruleName: entry.note ?? entry.id,
      silence: { action: normalizeAction(entry.silence?.action), timeoutMs: Number(entry.silence?.timeoutMs ?? 0) },
    };
  }

  // ② 情景规则
  const rules = asArray(config?.rules);
  for (const rule of rules) {
    if (rule === null || typeof rule !== 'object') continue;
    if (rule.enabled === false) continue;
    const ruleChannels = rule.then?.channels;
    if (ruleChannels !== undefined && ruleChannels !== null && ruleChannels[channel] === false) continue;
    if (!matchWhen(rule.when, ctx)) continue;
    const action = normalizeAction(rule.then?.action);
    return {
      action,
      source: 'rule',
      ruleName: rule.name ?? '(未命名)',
      silence: {
        action: normalizeAction(rule.then?.silence?.action),
        timeoutMs: Number(rule.then?.silence?.timeoutMs ?? 0),
      },
    };
  }

  // ③ 兜底
  return {
    action: normalizeAction(config?.fallback),
    source: 'fallback',
    silence: { action: 'official', timeoutMs: 0 },
  };
}
