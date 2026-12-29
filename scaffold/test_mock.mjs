// 语法与导出面检查：不依赖 DSH 运行时，只验证模块本身能被 Node 加载。
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = [];
let bad = 0;

/**
 * 把 `lib/index.js` 的相对导入与 schemastery 导入改写成绝对 file URL，
 * 写进 scaffold/_tmp/ 后再 import。
 *
 * 为什么不直接 import 原文件：link 安装的插件按真实路径解析依赖，裸 Node
 * 找不到只存在于 profile node_modules 里的 @deepseek-ai/schemastery。
 * 同门插件 dsh-nav-pins 用裸 Node import 报的是一模一样的错，说明这是
 * 环境特性而非本插件缺陷。改写后仍然校验真实源码的语法与导出面。
 */
async function importIndexWithStub() {
  const { mkdirSync, readFileSync, writeFileSync, rmSync } = await import('node:fs');
  const tmpDir = path.join(root, 'scaffold', '_tmp');
  mkdirSync(tmpDir, { recursive: true });
  const stubUrl = pathToFileURL(path.join(root, 'scaffold', '_schemastery_stub.mjs')).href;
  const source = readFileSync(path.join(root, 'lib', 'index.js'), 'utf8');
  const rewritten = source.replace(
    /from\s+'([^']+)'/g,
    (whole, spec) => {
      if (spec === '@deepseek-ai/schemastery') return `from '${stubUrl}'`;
      if (spec.startsWith('.')) {
        return `from '${pathToFileURL(path.join(root, 'lib', spec)).href}'`;
      }
      return whole;
    },
  );
  const tmpFile = path.join(tmpDir, 'index.mjs');
  writeFileSync(tmpFile, rewritten, 'utf8');
  try {
    return await import(pathToFileURL(tmpFile).href);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

const files = ['lib/match.js', 'lib/audit.js', 'lib/config.js'];
const loaded = {};
for (const rel of files) {
  try {
    const url = pathToFileURL(path.join(root, rel)).href;
    loaded[rel] = await import(url);
    out.push('OK   ' + rel);
  } catch (error) {
    bad += 1;
    out.push('FAIL ' + rel + ' :: ' + String(error && error.message));
  }
}

try {
  loaded['lib/index.js'] = await importIndexWithStub();
  out.push('OK   lib/index.js (with schemastery stub)');
} catch (error) {
  bad += 1;
  out.push('FAIL lib/index.js :: ' + String(error && error.message));
}

// match.js 关键纯函数抽查（跨零点、星期、环境变量、会话优先、关键词）
const m = loaded['lib/match.js'];
if (m) {
  const base = {
    sessionId: 'S1',
    cwd: 'G:\\work\\proj',
    origin: undefined,
    preset: 'default',
    turnText: '请无人值守跑完全部测试',
    now: new Date('2026-12-14T23:30:00'),
    env: { DSH_UNATTENDED: '1' },
  };
  const checks = [];
  const eq = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (!ok) bad += 1;
    checks.push((ok ? 'OK   ' : 'FAIL ') + label + ' => ' + JSON.stringify(actual));
  };

  // 跨零点：23:30 落在 22:00-08:00
  eq('cross-midnight in', m.inWindow(m.parseWindow('22:00-08:00'), m.minuteOfDay(base.now)), true);
  // 跨零点外：12:00 不在该窗
  eq('cross-midnight out', m.inWindow(m.parseWindow('22:00-08:00'), 12 * 60), false);
  // 非法格式
  eq('bad window', m.parseWindow('25:99-08:00'), null);
  // 时间窗命中
  eq('when timeWindows hit', m.matchWhen({ timeWindows: ['22:00-08:00'] }, base), true);
  // 星期不命中（2026-12-14 是周一）
  eq('weekday miss', m.matchWhen({ weekdays: ['SU'] }, base), false);
  eq('weekday hit', m.matchWhen({ weekdays: ['MO'] }, base), true);
  // 目录前缀（大小写、反斜杠不敏感）
  eq('cwd prefix hit', m.matchWhen({ cwdPrefix: 'g:/work' }, base), true);
  eq('cwd prefix miss', m.matchWhen({ cwdPrefix: 'D:/other' }, base), false);
  // 关键词
  eq('keyword hit', m.matchWhen({ keywords: ['无人值守'] }, base), true);
  eq('keyword miss', m.matchWhen({ keywords: ['不存在的词'] }, base), false);
  // 环境变量
  eq('env exists', m.matchWhen({ envVar: 'DSH_UNATTENDED' }, base), true);
  eq('env equals', m.matchWhen({ envVar: 'DSH_UNATTENDED=1' }, base), true);
  eq('env not equals', m.matchWhen({ envVar: 'DSH_UNATTENDED=2' }, base), false);
  eq('env missing', m.matchWhen({ envVar: 'NOT_SET_XYZ' }, base), false);
  // 多条件 AND
  eq('and all hit', m.matchWhen({ timeWindows: ['22:00-08:00'], keywords: ['无人值守'] }, base), true);
  eq('and one miss', m.matchWhen({ timeWindows: ['22:00-08:00'], keywords: ['xx'] }, base), false);
  // 空 when 恒真
  eq('empty when', m.matchWhen({}, base), true);

  // decide：会话优先于规则
  const cfg = {
    enabled: true,
    fallback: 'official',
    channels: { systemInput: true, appAccess: true },
    sessions: [{ id: 'S1', action: 'deny', silence: { action: 'official', timeoutMs: 0 } }],
    rules: [{ name: '夜间', when: { timeWindows: ['22:00-08:00'] }, then: { action: 'allow' } }],
  };
  const d1 = m.decide(cfg, base, 'systemInput');
  eq('session wins', [d1.action, d1.source], ['deny', 'session']);

  // 规则命中（去掉会话覆盖）
  const d2 = m.decide({ ...cfg, sessions: [] }, base, 'systemInput');
  eq('rule hit', [d2.action, d2.source, d2.ruleName], ['allow', 'rule', '夜间']);

  // 通道关闭
  const d3 = m.decide({ ...cfg, sessions: [], channels: { systemInput: false, appAccess: true } }, base, 'systemInput');
  eq('channel off', [d3.action, d3.source], ['official', 'channel-off']);

  // 子智能体系统键鼠
  const d4 = m.decide({ ...cfg, sessions: [] }, { ...base, origin: 'subagent' }, 'systemInput');
  eq('subagent blocked', [d4.action, d4.source], ['official', 'subagent-hard-block']);

  // 总开关关闭
  const d5 = m.decide({ ...cfg, enabled: false }, base, 'systemInput');
  eq('disabled', [d5.action, d5.source], ['official', 'disabled']);

  // 兜底
  const d6 = m.decide({ ...cfg, sessions: [], rules: [], fallback: 'deny' }, base, 'appAccess');
  eq('fallback deny', [d6.action, d6.source], ['deny', 'fallback']);

  // 非法 action 归一化
  eq('normalize bad', m.normalizeAction('whatever'), 'official');

  // QUESTION_CHANNEL
  eq('channel map', m.QUESTION_CHANNEL['cua-system-input'], 'systemInput');

  out.push(...checks);
}

// audit.js 真写一条到临时文件，验证 JSONL 形态
const a = loaded['lib/audit.js'];
if (a) {
  const tmp = path.join(root, 'scaffold', '_audit_probe.jsonl');
  const okWrite = a.writeAudit({ enabled: true, path: tmp, maxBytes: 1024 * 1024 }, [
    { at: '2026-12-14T13:00:00.000Z', channel: 'systemInput', action: 'allow' },
    { at: '2026-12-14T13:00:01.000Z', channel: 'appAccess', action: 'deny' },
  ]);
  const { readFileSync, existsSync, rmSync } = await import('node:fs');
  const lines = existsSync(tmp) ? readFileSync(tmp, 'utf8').trim().split('\n') : [];
  const twoLines = lines.length === 2 && lines.every((line) => line.startsWith('{') && line.endsWith('}'));
  if (!okWrite || !twoLines) bad += 1;
  out.push((okWrite && twoLines ? 'OK   ' : 'FAIL ') + 'audit jsonl rows=' + lines.length);
  if (existsSync(tmp)) rmSync(tmp, { force: true });
}

// index.js 导出面
const idx = loaded['lib/index.js'];
if (idx) {
  out.push('index exports: ' + Object.keys(idx).join(', '));
  if (idx.name !== 'cua-consent') { bad += 1; out.push('FAIL index name'); }
  if (idx.Config === undefined) { bad += 1; out.push('FAIL index Config missing'); }
  if (typeof idx.apply !== 'function') { bad += 1; out.push('FAIL index apply missing'); }
  // Config 结构抽查：三个顶层开关必须是 boolean 且默认 true
  const shape = idx.Config?.extra?.shape;
  if (!shape) {
    bad += 1;
    out.push('FAIL Config shape unreadable');
  } else {
    const want = ['enabled', 'fallback', 'channels', 'sessions', 'rules', 'audit'];
    const missing = want.filter((key) => shape[key] === undefined);
    if (missing.length > 0) { bad += 1; out.push('FAIL Config missing keys: ' + missing.join(',')); }
    if (shape.enabled?.meta?.default !== true) { bad += 1; out.push('FAIL Config.enabled default'); }
    if (shape.channels?.extra?.shape?.systemInput?.meta?.default !== true) { bad += 1; out.push('FAIL Config.channels.systemInput default'); }
    if (shape.channels?.extra?.shape?.appAccess?.meta?.default !== true) { bad += 1; out.push('FAIL Config.channels.appAccess default'); }
    if (shape.fallback?.meta?.default !== 'official') { bad += 1; out.push('FAIL Config.fallback default'); }
    if (shape.audit?.extra?.shape?.enabled?.meta?.default !== true) { bad += 1; out.push('FAIL Config.audit.enabled default'); }
    out.push('OK   Config keys=' + Object.keys(shape).join(','));
  }

  // Config 真求值 + 按生产读法（plainConfig）取值。
  //
  // 这一段是本轮修复 volatile 崩溃后补的防护：只查 meta.default 不够，
  // 因为 .volatile() 会让字段在求值后被包成引用对象；必须真的调用 Config({})
  // 再经 plainConfig 读回，才能发现「默认值读不到」这类问题。
  const { plainConfig } = loaded['lib/config.js'] ?? {};
  if (typeof plainConfig !== 'function') {
    bad += 1;
    out.push('FAIL lib/config.js 未导出 plainConfig');
  } else {
    let cfg;
    try {
      cfg = plainConfig(idx.Config({}));
      out.push('OK   Config({}) 求值成功');
    } catch (error) {
      bad += 1;
      out.push('FAIL Config({}) 求值 :: ' + String(error && error.message));
    }
    if (cfg) {
      const pairs = [
        ['enabled', cfg.enabled, true],
        ['fallback', cfg.fallback, 'official'],
        ['channels.systemInput', cfg.channels?.systemInput, true],
        ['channels.appAccess', cfg.channels?.appAccess, true],
        ['audit.enabled', cfg.audit?.enabled, true],
      ];
      for (const [label, actual, want] of pairs) {
        if (actual !== want) {
          bad += 1;
          out.push('FAIL 默认值 ' + label + ' 期望 ' + want + ' 实得 ' + String(actual));
        }
      }
      if (Array.isArray(cfg.sessions) && cfg.sessions.length === 0
        && Array.isArray(cfg.rules) && cfg.rules.length === 0) {
        out.push('OK   Config({}) 默认值与生产读法一致');
      } else {
        bad += 1;
        out.push('FAIL Config({}) sessions/rules 默认不是空数组');
      }

      // 显式值必须被如实读到 —— 「关掉总开关」这类操作不能静默失效。
      const off = plainConfig(idx.Config({ enabled: false, channels: { systemInput: false } }));
      if (off.enabled === false && off.channels?.systemInput === false) {
        out.push('OK   Config 显式 false 被如实读到');
      } else {
        bad += 1;
        out.push('FAIL Config 显式 false 丢失（enabled=' + String(off.enabled) + '）');
      }
    }
  }
}

out.push('');
// 桩件自检：证明它真的会拒绝嵌套 volatile。
//
// 为什么要有这一段：早先的桩只把 volatile 记成 boolean 标记，于是
// 「channels 与它的子字段都标了 volatile」这种真机会崩的写法在测试里全绿。
// 自检保证桩件本身不会退化成假件 —— 否则后面所有 Config 断言都不作数。
{
  const stubUrl2 = pathToFileURL(path.join(root, 'scaffold', '_schemastery_stub.mjs')).href;
  const Stub = (await import(stubUrl2)).default;
  let threw = false;
  try {
    Stub.object({
      channels: Stub.object({
        systemInput: Stub.boolean().default(true).volatile(),
      }).volatile(),
    })({});
  } catch (error) {
    threw = String(error && error.message).includes('volatile');
  }
  if (threw) {
    out.push('OK   桩件自检：嵌套 volatile 会被拒绝');
  } else {
    bad += 1;
    out.push('FAIL 桩件自检：嵌套 volatile 未被拒绝（桩已退化，Config 断言不可信）');
  }

  // 反向自检：合规写法（只顶层标 / 子字段不标）必须能求值并返回引用。
  let passed = false;
  try {
    const okRes = Stub.object({
      channels: Stub.object({ systemInput: Stub.boolean().default(true) }).volatile(),
    })({});
    passed = typeof okRes.channels?.get === 'function' && okRes.channels.get().systemInput === true;
  } catch {
    passed = false;
  }
  if (passed) {
    out.push('OK   桩件自检：合规写法可求值且返回引用');
  } else {
    bad += 1;
    out.push('FAIL 桩件自检：合规写法求值失败');
  }
}

out.push('');
out.push(bad === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILURES=' + bad);
console.log(out.join('\n'));
process.exitCode = bad === 0 ? 0 : 1;
