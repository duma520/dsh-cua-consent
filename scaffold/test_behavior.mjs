/**
 * 行为测试：真正把 `apply()` 注册的 `user-questions/request` 处理器跑起来，
 * 覆盖规则命中、会话钉死、超时兜底、子智能体、通道关闭、异常请求等场景。
 *
 * 与 test_mock.mjs 的分工：那个只校验纯函数与导出面；这里校验「拿到请求之后
 * 到底答了什么、以及有没有把请求正确交回官方」。
 */

import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = [];
let bad = 0;

const ok = (label, extra) => out.push('OK   ' + label + (extra === undefined ? '' : ' => ' + extra));
const fail = (label, extra) => { bad += 1; out.push('FAIL ' + label + (extra === undefined ? '' : ' => ' + extra)); };

// ---- 用桩件加载真实 index.js ----------------------------------------------
const stubUrl = pathToFileURL(path.join(root, 'scaffold', '_schemastery_stub.mjs')).href;
const source = readFileSync(path.join(root, 'lib', 'index.js'), 'utf8');
const rewritten = source.replace(/from\s+'([^']+)'/g, (whole, spec) => {
  if (spec === '@deepseek-ai/schemastery') return `from '${stubUrl}'`;
  if (spec.startsWith('.')) return `from '${pathToFileURL(path.join(root, 'lib', spec)).href}'`;
  return whole;
});
const tmpDir = path.join(root, 'scaffold', '_tmp_behavior');
mkdirSync(tmpDir, { recursive: true });
const tmpFile = path.join(tmpDir, 'index.mjs');
writeFileSync(tmpFile, rewritten, 'utf8');

let mod;
try {
  mod = await import(pathToFileURL(tmpFile).href);
} catch (error) {
  fail('import index.js', String(error && error.message));
  console.log(out.join('\n'));
  process.exit(1);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

// ---- 假的 Cordis 上下文 --------------------------------------------------
/**
 * 造一个只记录监听的 ctx。`on` 把处理器存起来，测试里手动触发。
 */
function makeCtx() {
  const handlers = new Map();
  const listenOptions = new Map();
  return {
    handlers,
    listenOptions,
    on(event, handler, opts) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      const optList = listenOptions.get(event) ?? [];
      optList.push(opts);
      listenOptions.set(event, optList);
      return () => {};
    },
  };
}

/** 造一个假 Agent（只需要 session.header 与身份）。 */
function makeAgent(header) {
  const session = { header };
  return { session, name: 'lead' };
}

/** 官方形态的授权问题。 */
function approvalQuestion(id, approve, reject) {
  return { id, question: 'q-' + id, options: [{ label: approve }, { label: reject }], intent: { kind: 'approval', approve, reject } };
}

/**
 * 跑一次请求，返回处理器给出的结果。
 *
 * @param {object} ctx 假上下文。
 * @param {object} config 配置。
 * @param {object} request {agent, questions}
 * @param {Function} next 下游（默认返回 'DOWNSTREAM'）。
 */
async function run(ctx, config, request, next) {
  const handler = ctx.handlers.get('user-questions/request')[0];
  let calls = 0;
  const downstream = next ?? (() => { calls += 1; return 'DOWNSTREAM'; });
  const result = await handler(request, downstream);
  return { result, nextCalls: calls };
}

const SYSTEM_INPUT = approvalQuestion('cua-system-input', 'Allow', 'Deny');
const APP_ACCESS = approvalQuestion('cua-app-access', 'Allow for this session', 'Deny');

const agentMain = makeAgent({ id: 'S1', cwd: 'G:\\work\\proj', isSeeded: false });
const agentSub = makeAgent({ id: 'S2', cwd: 'G:\\work\\proj', isSeeded: false, origin: 'subagent' });

// 审计落盘到临时文件，避免污染用户目录
const auditPath = path.join(root, 'scaffold', '_audit_behavior.jsonl');
if (existsSync(auditPath)) rmSync(auditPath, { force: true });
const auditCfg = { audit: { enabled: true, path: auditPath, maxBytes: 4 * 1024 * 1024 } };

function baseConfig(extra) {
  return {
    enabled: true,
    fallback: 'official',
    channels: { systemInput: true, appAccess: true },
    sessions: [],
    rules: [],
    ...auditCfg,
    ...extra,
  };
}

/** 从审计文件读最后一次决策的 action。 */
function lastAuditAction() {
  if (!existsSync(auditPath)) return null;
  const lines = readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean);
  if (lines.length === 0) return null;
  try {
    return JSON.parse(lines[lines.length - 1]).action;
  } catch {
    return null;
  }
}

/** 断言答案包选中了某个标签。 */
function selectedOf(result) {
  const answers = result?.answers;
  if (!Array.isArray(answers) || answers.length !== 1) return undefined;
  const selected = answers[0].selected;
  if (!Array.isArray(selected) || selected.length !== 1) return undefined;
  return selected[0];
}

// ---- 场景 1：规则命中 allow（按时间窗 + 关键词） -------------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({
    rules: [{ name: '夜间', enabled: true, when: { keywords: ['无人值守'] }, then: { action: 'allow' } }],
  }));
  // 先喂一条用户原话，关键词才读得到
  ctx.handlers.get('session/event')[0](agentMain.session, {
    type: 'user/message',
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请无人值守跑完' }] },
  });
  const { result, nextCalls } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] });
  const sel = selectedOf(result);
  if (sel === 'Allow' && nextCalls === 0) ok('规则命中 allow', sel);
  else fail('规则命中 allow', 'selected=' + sel + ' nextCalls=' + nextCalls);
  if (lastAuditAction() === 'allow') ok('审计写入 allow');
  else fail('审计写入 allow', String(lastAuditAction()));
}

// ---- 场景 2：会话钉死 deny 优先于规则 ------------------------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({
    sessions: [{ id: 'S1', action: 'deny' }],
    rules: [{ name: '夜间', enabled: true, when: {}, then: { action: 'allow' } }],
  }));
  const { result } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] });
  const sel = selectedOf(result);
  if (sel === 'Deny') ok('会话钉死优先', sel);
  else fail('会话钉死优先', String(sel));
}

// ---- 场景 3：没有规则 → 交回官方（next 被调用一次） ----------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({}));
  const { result, nextCalls } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] });
  if (result === 'DOWNSTREAM' && nextCalls === 1) ok('无规则交回官方');
  else fail('无规则交回官方', 'result=' + result + ' nextCalls=' + nextCalls);
}

// ---- 场景 4：通道关闭 → 交回官方 ----------------------------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({
    channels: { systemInput: false, appAccess: true },
    fallback: 'allow',
  }));
  const { result, nextCalls } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] });
  if (result === 'DOWNSTREAM' && nextCalls === 1) ok('通道关闭交回官方');
  else fail('通道关闭交回官方', 'result=' + result + ' nextCalls=' + nextCalls);
}

// ---- 场景 5：子智能体的系统键鼠恒交回官方 --------------------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({ fallback: 'allow' }));
  const { result, nextCalls } = await run(ctx, null, { agent: agentSub, questions: [SYSTEM_INPUT] });
  if (result === 'DOWNSTREAM' && nextCalls === 1) ok('子智能体系统键鼠交回官方');
  else fail('子智能体系统键鼠交回官方', 'result=' + result + ' nextCalls=' + nextCalls);
  // 但应用访问不受此限
  const appResult = await run(ctx, null, { agent: agentSub, questions: [APP_ACCESS] });
  if (selectedOf(appResult.result) === 'Allow for this session') ok('子智能体应用访问可放行');
  else fail('子智能体应用访问可放行', String(selectedOf(appResult.result)));
}

// ---- 场景 6：超时兜底（下游永不返回 → 到点自动允许） --------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({
    rules: [{ name: '静默', enabled: true, when: {}, then: { action: 'official', silence: { action: 'allow', timeoutMs: 120 } } }],
  }));
  const started = Date.now();
  // 插件里的兜底定时器是 unref 的（不拖住宿主退出），所以这里要自己撑住事件循环，
  // 否则 Node 会因为「只有 unref 定时器在等」而直接退出。
  const keepAlive = setInterval(() => {}, 20);
  let result;
  try {
    ({ result } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] }, () => new Promise(() => {})));
  } finally {
    clearInterval(keepAlive);
  }
  const elapsed = Date.now() - started;
  const sel = selectedOf(result);
  if (sel === 'Allow') ok('超时兜底自动允许', 'elapsed=' + elapsed + 'ms');
  else fail('超时兜底自动允许', 'selected=' + sel);
  if (elapsed >= 100 && elapsed < 2000) ok('超时兜底计时合理', elapsed + 'ms');
  else fail('超时兜底计时合理', elapsed + 'ms');
}

// ---- 场景 7：超时兜底（用户先点了 → 采用下游答案，不抢答） --------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({
    rules: [{ name: '静默', enabled: true, when: {}, then: { action: 'official', silence: { action: 'allow', timeoutMs: 5000 } } }],
  }));
  const downstreamAnswer = { answers: [{ id: 'cua-system-input', selected: ['Deny'] }] };
  const started = Date.now();
  const { result } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] }, async () => {
    await new Promise((r) => setTimeout(r, 60));
    return downstreamAnswer;
  });
  const elapsed = Date.now() - started;
  if (result === downstreamAnswer) ok('用户先点则采用终点答案', 'elapsed=' + elapsed + 'ms');
  else fail('用户先点则采用终点答案', JSON.stringify(result));
}

// ---- 场景 8：异常请求全部交回官方，且 next 只调一次 ---------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({ fallback: 'allow' }));

  const cases = [
    ['无 agent', { questions: [SYSTEM_INPUT] }],
    ['空 questions', { agent: agentMain, questions: [] }],
    ['无 intent 的问题', { agent: agentMain, questions: [{ id: 'cua-system-input', question: 'q' }] }],
    ['未知 id 的问题', { agent: agentMain, questions: [approvalQuestion('mystery', 'A', 'B')] }],
  ];
  for (const [label, request] of cases) {
    const { result, nextCalls } = await run(ctx, null, request);
    if (result === 'DOWNSTREAM' && nextCalls === 1) ok('兜底交回官方：' + label);
    else fail('兜底交回官方：' + label, 'result=' + JSON.stringify(result) + ' nextCalls=' + nextCalls);
  }

  // 多个问题混合（一个认识、一个不认识）→ 整体交回官方，不能只答一个
  const mixed = { agent: agentMain, questions: [SYSTEM_INPUT, approvalQuestion('mystery', 'A', 'B')] };
  const mixedRun = await run(ctx, null, mixed);
  if (mixedRun.result === 'DOWNSTREAM' && mixedRun.nextCalls === 1) ok('混合未知问题整体交回');
  else fail('混合未知问题整体交回', 'result=' + JSON.stringify(mixedRun.result));
}

// ---- 场景 9：总开关关闭 → 完全不接管 ------------------------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({ enabled: false, fallback: 'allow' }));
  const { result, nextCalls } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] });
  if (result === 'DOWNSTREAM' && nextCalls === 1) ok('总开关关闭不接管');
  else fail('总开关关闭不接管', 'result=' + result + ' nextCalls=' + nextCalls);
}

// ---- 场景 10：下游抛错时不会重复调用 next ------------------------------
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig({
    rules: [{ name: '静默', enabled: true, when: {}, then: { action: 'official', silence: { action: 'allow', timeoutMs: 5000 } } }],
  }));
  let calls = 0;
  const throwing = () => { calls += 1; throw new Error('下游炸了'); };
  const handler = ctx.handlers.get('user-questions/request')[0];
  const result = await handler({ agent: agentMain, questions: [SYSTEM_INPUT] }, throwing);
  if (calls === 1) ok('下游抛错不重复调用', 'calls=' + calls);
  else fail('下游抛错不重复调用', 'calls=' + calls);
  if (result === undefined) ok('下游抛错返回 undefined');
  else out.push('NOTE 下游抛错返回 ' + JSON.stringify(result));
}

// ---- 场景 11：volatile 引用配置 → 超时兜底也必须用解包后的配置写审计 -----
{
  const V = Symbol.for('cosmokit.volatile.write');
  const ref = (value) => ({ [V]: true, get: () => value });
  const plain = baseConfig({
    rules: [{ name: '静默', enabled: true, when: {}, then: { action: 'official', silence: { action: 'allow', timeoutMs: 80 } } }],
  });
  const volatileRaw = Object.fromEntries(Object.entries(plain).map(([key, value]) => [key, ref(value)]));
  const ctx = makeCtx();
  mod.apply(ctx, volatileRaw);
  if (existsSync(auditPath)) rmSync(auditPath, { force: true });
  const keepAlive = setInterval(() => {}, 20);
  let result;
  try {
    ({ result } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] }, () => new Promise(() => {})));
  } finally {
    clearInterval(keepAlive);
  }
  if (selectedOf(result) === 'Allow') ok('volatile 配置超时兜底自动允许');
  else fail('volatile 配置超时兜底自动允许', String(selectedOf(result)));
  if (lastAuditAction() === 'allow') ok('volatile 配置超时兜底写审计到配置路径');
  else fail('volatile 配置超时兜底写审计到配置路径', String(lastAuditAction()));
}

// ---- 场景 12：volatile 配置下 audit.enabled=false 超时分支也不得写审计 ---
{
  const V = Symbol.for('cosmokit.volatile.write');
  const ref = (value) => ({ [V]: true, get: () => value });
  const plain = baseConfig({
    audit: { enabled: false, path: auditPath, maxBytes: 4 * 1024 * 1024 },
    rules: [{ name: '静默', enabled: true, when: {}, then: { action: 'official', silence: { action: 'deny', timeoutMs: 80 } } }],
  });
  const volatileRaw = Object.fromEntries(Object.entries(plain).map(([key, value]) => [key, ref(value)]));
  const ctx = makeCtx();
  mod.apply(ctx, volatileRaw);
  if (existsSync(auditPath)) rmSync(auditPath, { force: true });
  const keepAlive = setInterval(() => {}, 20);
  let result;
  try {
    ({ result } = await run(ctx, null, { agent: agentMain, questions: [SYSTEM_INPUT] }, () => new Promise(() => {})));
  } finally {
    clearInterval(keepAlive);
  }
  if (selectedOf(result) === 'Deny') ok('volatile 配置超时兜底自动拒绝');
  else fail('volatile 配置超时兜底自动拒绝', String(selectedOf(result)));
  if (!existsSync(auditPath)) ok('volatile 配置 audit.enabled=false 时不写审计');
  else fail('volatile 配置 audit.enabled=false 时不写审计', 'file exists');
}

// ---- 场景 13：授权监听必须 prepend，才能排在官方 answerer 之前 ------------
// 为什么：Cordis 的 waterfall 按 hooks 数组顺序外层最先跑，热重载时若用默认
// push，我们的监听会被排到官方之后，官方先弹卡就把请求拦走了（2026-12-17
// 实测热重载后 c5-iced 的卡没被接住）。所以注册第三个参数必须带 prepend:true。
{
  const ctx = makeCtx();
  mod.apply(ctx, baseConfig());
  const opts = ctx.listenOptions.get('user-questions/request') ?? [];
  if (opts.length === 1 && opts[0] && opts[0].prepend === true) ok('授权监听注册时带 prepend:true');
  else fail('授权监听注册时带 prepend:true', JSON.stringify(opts));
}

if (existsSync(auditPath)) rmSync(auditPath, { force: true });

out.push('');
out.push(bad === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILURES=' + bad);
console.log(out.join('\n'));
process.exitCode = bad === 0 ? 0 : 1;
