/**
 * dsh-cua-consent — Host 半身。
 *
 * 定位：给官方「自动电脑操作」(CUA) 的授权卡片加一层**可配置的自动作答器**。
 * 它不替代官方审批，只在水位规则命中时抢先作答；规则未命中时一律 `next()`，
 * 把请求交回官方浏览器弹卡 —— 所以「什么规则都不配」时，行为与官方默认完全一致。
 *
 * 三层判定（先命中先赢，详见 lib/match.js）：
 *   ① sessions[]  按会话 id 钉死（最高优先，用于「这个会话就一直免确认」）
 *   ② rules[]     有序情景规则（时间窗 / 星期 / 工作目录 / 关键词 / 环境变量 …）
 *   ③ fallback    兜底，默认 'official' = 照官方弹卡
 *
 * 两条通道分开控：
 *   cua-system-input  允许使用系统鼠标键盘（真正会抢占用户输入的那类）
 *   cua-app-access   允许读取/截屏/控制某个应用
 *   → 可整体放开，也可只放开其一。
 *
 * 三条必须知道的硬限制（官方实现决定，插件无法绕过）：
 *   1. 官方按 Agent 缓存过一次决定（`WeakMap<Agent, boolean|'asking'>`），
 *      同一会话内答过一次就不再询问 —— 本插件对同一个会话只生效一次。
 *   2. 子智能体（origin === 'subagent'）的系统键鼠在官方 `resolve()` 开头就被
 *      直接拒绝，根本不进入提问阶段，因此本插件无权也无法为其放行。
 *   3. 超时兜底是在官方卡片已弹出后才补答，界面上可能留下一张待处理残卡。
 *
 * @module index.js
 */

import Schema from '@deepseek-ai/schemastery';

import { plainConfig } from './config.js';
import { QUESTION_CHANNEL, decide } from './match.js';
import { writeAudit } from './audit.js';

export const name = 'cua-consent';

/** 一条请求里允许的最大问题数，防止异常请求把循环拖长（官方目前恒为 1）。 */
const MAX_QUESTIONS = 16;

/** 超时兜底的定时器上限，避免用户误填超大值导致永远不落。 */
const MAX_SILENCE_MS = 10 * 60 * 1000;

/**
 * 每个会话「当前轮的用户原话」。
 *
 * 为什么用 WeakMap：Session 对象随会话销毁而回收，键跟着消失，不必手工清理，
 * 也不会在长会话里越积越多。关键词规则只读这一份文本，不回头翻历史事件
 * （翻历史既慢又会把上一轮的话误当成本轮）。
 */
const turnTexts = new WeakMap();

/** 竞速标记：超时先到（此时由本插件代答）。 */
const TIMED_OUT = Symbol('cua-consent/timeout');

export const Config = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .description('总开关。关闭后本插件完全不接管，行为与官方默认一致。')
    .volatile(),
  fallback: Schema.string()
    .default('official')
    .description('所有规则都没命中时的做法：official=照官方弹卡（默认）；allow=直接允许；deny=直接拒绝。')
    .volatile(),
  channels: Schema.object({
    systemInput: Schema.boolean()
      .default(true)
      .description('是否允许本插件接管「系统鼠标键盘」通道。关掉它=这一类永远走官方弹卡。'),
    appAccess: Schema.boolean()
      .default(true)
      .description('是否允许本插件接管「应用访问」通道（读取/截屏/控制某个应用）。'),
  })
    .description('按通道分别开关，用于只放开其中一类。')
    .volatile(),
  sessions: Schema.array(
    Schema.object({
      id: Schema.string().description('会话 id（会话 header.id）。'),
      action: Schema.string().default('allow').description('该会话的做法：allow / deny / official。'),
      silence: Schema.object({
        action: Schema.string().default('official').description('超时未点击后的做法：allow / deny / official。'),
        timeoutMs: Schema.number().default(0).description('等待毫秒数；0=不启用超时兜底。'),
      })
        .description('本会话的超时兜底（覆盖规则级设置）。'),
    }).description('单个会话的固定策略'),
  )
    .default([])
    .description('会话级钉死策略，优先于所有情景规则。适合「这个会话就别问了」。')
    .volatile(),
  rules: Schema.array(
    Schema.any().description('一条情景规则：{name, enabled, when, then}')
  )
    .default([])
    .description(
      '情景规则数组，按顺序取第一条命中的。每条形如 '
        + '{ name: "夜间无人值守", when: { timeWindows: ["22:00-08:00"] }, '
        + 'then: { action: "allow", silence: { action: "allow", timeoutMs: 60000 } } }。'
        + 'when 支持 timeWindows / weekdays / cwdPrefix / sessionIds / origin / preset / '
        + 'keywords / envVar；条件之间是 AND。'
    )
    .volatile(),
  audit: Schema.object({
    enabled: Schema.boolean().default(true).description('是否把每次决策记到 JSONL，便于事后核对。'),
    path: Schema.string()
      .default('')
      .description('审计文件路径；留空=~/.dsh/cua-consent.jsonl。支持 ~ 开头。'),
    maxBytes: Schema.number()
      .default(4 * 1024 * 1024)
      .description('审计文件上限；超过后把旧文件改名为 .1（只保留一份），避免无限增长。'),
  })
    .description('决策审计（只记录决定，不记录画面内容）。')
    .volatile(),
})
  .description(
    'CUA 授权免确认：按会话 / 时间窗 / 工作目录 / 关键词等情景规则，'
      + '自动允许或拒绝「自动电脑操作」的授权卡片；规则未命中时保持官方弹卡。'
  );

/**
 * 从 Session 事件里抽出用户原话。
 *
 * 只认 `source.kind === 'user'`：系统注入的 instructions、工具结果等都带别的
 * kind，把它们算进「用户说了什么」会让关键词规则误判。
 *
 * @param {object} event 一条 Session 事件。
 * @returns {string} 文本；非用户消息或没有文字时为空串。
 */
function userTextOf(event) {
  if (event?.type !== 'user/message') return '';
  const source = event.data?.source;
  if (source?.kind !== 'user') return '';
  const content = event.data?.content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('\n').trim();
}

/**
 * 组装判定上下文。
 *
 * 只读 `session.header` 里的稳定字段（id / cwd / origin / agentPreset），
 * 不去碰会话快照，避免在授权这种对时效敏感的时刻做重活。
 *
 * @param {object} agent 触发授权请求的 Agent。
 * @param {Date} now 当前时刻。
 * @returns {object} match.decide 需要的 ctx。
 */
function contextOf(agent, now) {
  const session = agent?.session;
  const header = session?.header;
  return {
    sessionId: header?.id === undefined ? '' : String(header.id),
    cwd: typeof header?.cwd === 'string' ? header.cwd : '',
    origin: header?.origin,
    preset: typeof header?.agentPreset === 'string' ? header.agentPreset : '',
    turnText: turnTexts.get(session) ?? '',
    now,
    env: process.env,
  };
}

/**
 * 把一批问题判成答案；任一条只能交给官方时返回 undefined。
 *
 * 只在**全部**问题都是认识的授权问题、且都命中非 official 规则时才作答 ——
 * 混着一条不认识的，就整体交回官方，避免答漏一格造成官方校验失败。
 *
 * @param {Array} questions 请求里的问题列表。
 * @param {object} config 插件配置。
 * @param {object} ctx 判定上下文。
 * @param {Array} log 收集审计记录的可变数组。
 * @returns {{answers:Array}|undefined} 答案包，或 undefined（交给官方）。
 */
function answerAll(questions, config, ctx, log) {
  const answers = [];
  for (const question of questions) {
    if (question?.intent?.kind !== 'approval') return undefined;
    const channel = QUESTION_CHANNEL[question.id];
    if (channel === undefined) return undefined;
    const decision = decide(config, ctx, channel);
    if (decision.action === 'official') return undefined;
    const chosen = decision.action === 'allow' ? question.intent.approve : question.intent.reject;
    // 官方 `parseHostAnswer` 要求每个问题恰好出现一次；这里逐条对应，天然满足。
    answers.push({ id: question.id, selected: [chosen] });
    log.push({
      channel,
      decision,
      question,
      chosen,
      verdict: decision.action,
    });
  }
  return answers.length === questions.length ? { answers } : undefined;
}

/**
 * 找本次请求可用的超时兜底配置。
 *
 * 只有「action=official（会去弹卡）+ 配了 timeoutMs + 兜底动作是 allow/deny」
 * 三件事同时成立才启用；否则返回 undefined，直接等用户点。
 *
 * @param {Array} questions 请求里的问题列表。
 * @param {object} config 插件配置。
 * @param {object} ctx 判定上下文。
 * @returns {object|undefined} `{action, timeoutMs}`。
 */
function silenceOf(questions, config, ctx) {
  for (const question of questions) {
    const channel = QUESTION_CHANNEL[question?.id];
    if (channel === undefined) continue;
    const decision = decide(config, ctx, channel);
    const silence = decision.silence;
    if (silence === undefined || silence.action === 'official') continue;
    const timeoutMs = Number(silence.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) continue;
    return { action: silence.action, timeoutMs: Math.min(timeoutMs, MAX_SILENCE_MS) };
  }
  return undefined;
}

/**
 * 按兜底动作造一个答案包。
 *
 * @param {Array} questions 请求里的问题列表。
 * @param {'allow'|'deny'} action 兜底动作。
 * @returns {{answers:Array}|undefined} 答案包；有问题不是授权意图时 undefined。
 */
function answerForced(questions, action) {
  const answers = [];
  for (const question of questions) {
    if (question?.intent?.kind !== 'approval') return undefined;
    answers.push({
      id: question.id,
      selected: [action === 'allow' ? question.intent.approve : question.intent.reject],
    });
  }
  return answers.length === questions.length ? { answers } : undefined;
}

/**
 * 插件主体：注册两个监听。
 *
 * @param {object} ctx Cordis 上下文。
 * @param {object} config 已合并默认值的配置。
 */
export function apply(ctx, config) {
  // 记录每个会话「最近一条用户原话」，供关键词规则读取。
  ctx.on('session/event', (session, event) => {
    const text = userTextOf(event);
    if (text !== '') turnTexts.set(session, text);
  });

  // 授权请求：必须 prepend，才能排在官方 answerer 之前。
  // Cordis waterfall 按 hooks 数组顺序外层最先跑（_resolve 取原序，prepend 用
  // unshift，默认 push）。默认注册在热重载后会被排到官方之后，官方先弹卡就把
  // 请求拦走了 —— 2026-12-17 实测热重载后 c5-iced 的卡没被接住即因此。
  ctx.on('user-questions/request', async (request, next) => {
    const log = [];
    // 是否已经把请求交给官方下游。用于保证 next() 至多调用一次 ——
    // 官方的弹卡是阻塞式的，重复调用会弹出第二张卡。
    let handedDown = false;
    // 每次请求都重新解包 volatile 引用：用户在设置页改完后 DSH 只更新快照、
    // 不重跑 apply()，所以不能在这里之外的地方缓存解包结果。
    const cfg = plainConfig(config);
    try {
      if (cfg.enabled === false) return next();
      const agent = request?.agent;
      if (agent === undefined || agent === null) return next();
      // 不裁剪问题列表：官方 parseHostAnswer 要求答案与问题一一对应、数量相等，
      // 少答一条就会整批判为 BAD_ANSWER。异常超长时直接交回官方。
      const questions = Array.isArray(request.questions) ? request.questions : [];
      if (questions.length === 0) return next();
      if (questions.length > MAX_QUESTIONS) return next();

      const now = new Date();
      const context = contextOf(agent, now);
      const granted = answerAll(questions, cfg, context, log);
      if (granted !== undefined) {
        flush(cfg, context, granted, log, now);
        return granted;
      }

      // 走到这里说明这批请求要交给官方弹卡；看是否配了超时兜底。
      const silence = silenceOf(questions, cfg, context);
      if (silence === undefined) return next();

      // 超时兜底：让官方把卡片照常弹出来（用户随时可以点），
      // 同时在旁边计时；到点没人点就由本插件代答。
      //
      // 为什么只能竞速、不能「先等再交」：官方弹卡是阻塞式等待用户点击，
      // 一旦 next() 交出去就收不回来。所以想要「卡片可见 + 可超时」，
      // 只能让 next() 先跑起来，再用超时抢答。
      //
      // 代价（如实记在 README 里）：抢答之后下游那条挂着的弹卡请求成了孤儿，
      // 界面上可能残留一张待处理卡片。官方弹卡不带 callId，插件无法事后补答或撤销。
      const forced = answerForced(questions, silence.action);
      if (forced !== undefined) {
        let timer;
        let downstream;
        try {
          handedDown = true;
          downstream = Promise.resolve(next())
            // 抢答后下游必然落空（或迟到），吞掉它，别变成未处理拒绝。
            .catch(() => undefined);
          const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve(TIMED_OUT), silence.timeoutMs);
            if (typeof timer.unref === 'function') timer.unref();
          });
          const settled = await Promise.race([
            downstream.then((value) => ({ kind: 'downstream', value })),
            timeout.then(() => ({ kind: 'timeout' })),
          ]);
          if (settled.kind === 'downstream') return settled.value;
          flush(cfg, context, forced, [{
            channel: QUESTION_CHANNEL[questions[0]?.id] ?? 'unknown',
            decision: { action: silence.action, source: 'silence', ruleName: '超时兜底' },
            question: questions[0],
            chosen: silence.action,
            verdict: silence.action,
          }], new Date());
          return forced;
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
      return next();
    } catch {
      // 任何意外都退回官方，绝不让插件把授权链弄断。
      // 只在「还没交给下游」时补一次；已经交过就不能再调，
      // 否则会弹出第二张卡把授权链搞乱。
      if (handedDown) return undefined;
      try {
        return next();
      } catch {
        return undefined;
      }
    }
  }, { prepend: true });
}


/**
 * 落审计。写盘失败只吞掉，不影响授权结论。
 *
 * @param {object} config 插件配置。
 * @param {object} context 判定上下文。
 * @param {object} answer 已给出的答案包。
 * @param {Array} log 本次涉及的每条通道决策。
 * @param {Date} now 记录时间。
 */
function flush(config, context, answer, log, now) {
  if (config?.audit?.enabled === false) return;
  const records = [];
  for (const item of log) {
    records.push({
      at: now.toISOString(),
      sessionId: context.sessionId,
      cwd: context.cwd,
      origin: context.origin ?? 'main',
      preset: context.preset,
      channel: item.channel,
      action: item.decision?.action ?? '',
      source: item.decision?.source ?? '',
      rule: item.decision?.ruleName ?? '',
      verdict: item.verdict ?? '',
      question: item.question?.question ?? '',
      chosen: item.chosen ?? '',
      turnText: context.turnText.length > 300 ? `${context.turnText.slice(0, 300)}…` : context.turnText,
    });
  }
  writeAudit(config?.audit, records);
  void answer;
}
