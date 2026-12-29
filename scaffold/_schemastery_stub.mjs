/**
 * schemastery 的最小桩件（仅测试用，不随插件发布）。
 *
 * 目的：让 `lib/index.js` 能在裸 Node 下被 import，从而校验语法、导出面与
 * `Config` 的结构，而不必在插件目录里塞一份 node_modules。
 *
 * 为什么需要桩：`@deepseek-ai/schemastery` 只存在于 profile 的 node_modules，
 * 而 link 安装的插件按真实路径解析依赖，裸 Node 找不到它 ——
 * 这与插件是否正确无关（已用同门插件 dsh-nav-pins 复现同样的报错）。
 *
 * ## 关键：桩必须「行为等价」，不能只记标记
 *
 * 早先的桩只把 `.volatile()` 记成一个 boolean 标记，求值时原样返回默认值。
 * 于是 `test_mock` 的 Config 断言全部通过，而真机上一装就崩 —— 假通过。
 * 现在桩复刻真件（schemastery 3.20）的两条硬行为：
 *
 *   1. **volatile 包装**：标了 `.volatile()` 的字段求值后不是普通值，而是
 *      引用对象 `{ get(): T }`（真件见 @deepseek-ai/cosmokit `createVolatile`，
 *      返回 `{ get, [Symbol.for('cosmokit.volatile.write')] }`）。
 *   2. **禁止嵌套 volatile**：volatile 字段必须落在固定对象路径上，
 *      其祖先不能也是 volatile，数组元素里也不能有 volatile；
 *      违反就抛 `volatile fields require a fixed object path
 *      without an enclosing volatile field`（真件见 src/index.ts:493-495）。
 *
 * 对这两条做等价模拟后，本桩就能在 CI/裸 Node 下复现真机的 Config 崩溃，
 * 而不再是「测了个寂寞」。
 */

/** 与 cosmokit 一致的写入标记，供 isVolatile 判别。 */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

/** 真件在嵌套 volatile 时抛的原文。 */
const NESTED_VOLATILE_MESSAGE =
  'volatile fields require a fixed object path without an enclosing volatile field';

class ValidationError extends Error {
  constructor(message, options) {
    super(message);
    this.name = 'ValidationError';
    this.path = options?.path;
  }
}

class Node {
  constructor(kind, extra) {
    this.kind = kind;
    this.extra = extra ?? {};
    // 真件的 object 节点自带隐式默认 `{}`（实测 `Schema.object({}).meta.default === {}`），
    // 其它 kind 的默认值是 undefined。这一条必须复刻：否则「没写 default 的嵌套
    // object」在真机上能求出 `{systemInput:true}`，在桩上却求成 undefined。
    this.meta = {
      default: kind === 'object' ? {} : undefined,
      description: undefined,
      volatile: false,
    };
  }

  default(value) {
    this.meta.default = value;
    return this;
  }

  description(text) {
    this.meta.description = text;
    return this;
  }

  volatile() {
    // 真件：已经包过一次就报错，不允许重复包装。
    if (this.meta.volatile) throw new TypeError('volatile schema is already wrapped');
    this.meta.volatile = true;
    return this;
  }

  /**
   * 造一个与 cosmokit 同形的引用：冻结的 `{ get, [write] }`。
   *
   * 必须带 write 这个 symbol 键 —— `lib/config.js` 的 isVolatile 就是靠它判别的。
   * 用 symbol 而不是普通属性，是为了让 `JSON.stringify` 出来是 `{}`，
   * 与真件行为一致（这也正是当初「看到 {} 误以为是对象」的坑）。
   */
  static wrap(value) {
    const snapshot = deepFreeze(value);
    return Object.freeze({
      get: () => snapshot,
      [VOLATILE_WRITE]: () => {},
    });
  }
}

/** 递归冻结，模拟 cosmokit 的 snapshot()。 */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) return Object.freeze(value.map(deepFreeze));
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = deepFreeze(item);
  return Object.freeze(out);
}

/**
 * 递归校验 volatile 约束，等价于真件的 validateVolatileSchema。
 *
 * @param {Node} schema 待检查的节点。
 * @param {Array} path 当前路径，用于错误信息。
 * @param {boolean} blocked 是否已经处于 volatile 祖先之下（或数组元素里）。
 */
function validateVolatile(schema, path = [], blocked = false) {
  // 注意：makeCallable 返回的是**函数**，所以这里不能只认 'object'。
  // 早先写成 `typeof schema !== 'object'` 直接 return，导致嵌套 volatile 永远查不到，
  // 桩件自检两项全废（测试变假通过）。
  if (!schema || (typeof schema !== 'object' && typeof schema !== 'function')) return;
  if (schema.meta?.volatile && blocked) {
    throw new ValidationError(NESTED_VOLATILE_MESSAGE, { path });
  }
  const nested = blocked || Boolean(schema.meta?.volatile);
  if (schema.extra.shape) {
    for (const [key, child] of Object.entries(schema.extra.shape)) {
      validateVolatile(child, [...path, key], nested);
    }
  }
  if (schema.extra.inner) {
    // 数组元素：真件把数组内部一律视为 blocked（path 里用 * 表示）。
    validateVolatile(schema.extra.inner, [...path, '*'], true);
  }
}

/** 取默认值；volatile 字段返回引用。 */
function defaultOf(schema) {
  const value = schema.meta.default;
  return schema.meta.volatile ? Node.wrap(value) : value;
}

function resolve(data, schema, path = []) {
  validateVolatile(schema, path);
  if (schema.meta.volatile) {
    const inner = Object.create(schema);
    inner.meta = { ...schema.meta, volatile: false };
    return [Node.wrap(resolveValue(data, inner, path))];
  }
  return [resolveValue(data, schema, path)];
}

function resolveValue(data, schema, path) {
  const fallback = schema.meta.default;
  const value = data === undefined || data === null ? fallback : data;
  switch (schema.kind) {
    case 'object': {
      if (value === undefined || value === null) return value;
      const out = {};
      for (const [key, child] of Object.entries(schema.extra.shape ?? {})) {
        const [v] = resolve(value[key], child, [...path, key]);
        // 未提供的键且无默认值时，保持真件行为：不写进结果。
        if (v !== undefined) out[key] = v;
      }
      return out;
    }
    case 'array': {
      const list = Array.isArray(value) ? value : [];
      return list.map((item, index) => resolve(item, schema.extra.inner, [...path, index])[0]);
    }
    case 'boolean':
      return typeof value === 'boolean' ? value : Boolean(value);
    case 'string':
      return typeof value === 'string' ? value : value;
    case 'number':
      return typeof value === 'number' ? value : value;
    default:
      return value;
  }
}

/**
 * 顶层 Schema 调用：把配置对象求值成带 volatile 引用的结果。
 *
 * 真件里 `Schema.object(...)` 返回的节点本身就是可调用函数；桩件用一个普通函数
 * 包一层即可满足「Config({}) 能求出结果」这一用法。
 */
function makeCallable(node) {
  const fn = (data, options) => resolve(data ?? {}, node, options?.path ?? [])[0];
  // 把链式方法挂到可调用对象上，保留 default/description/volatile。
  fn.default = (value) => { node.default(value); return fn; };
  fn.description = (text) => { node.description(text); return fn; };
  fn.volatile = () => { node.volatile(); return fn; };
  fn.meta = node.meta;
  Object.defineProperty(fn, 'extra', { get: () => node.extra });
  Object.defineProperty(fn, 'kind', { get: () => node.kind });
  return fn;
}

const Schema = {
  object: (shape) => makeCallable(new Node('object', { shape })),
  array: (inner) => makeCallable(new Node('array', { inner })),
  boolean: () => makeCallable(new Node('boolean')),
  string: () => makeCallable(new Node('string')),
  number: () => makeCallable(new Node('number')),
  any: () => makeCallable(new Node('any')),
};

Schema.resolve = resolve;

export default Schema;
export { Node as SchemaNode, Schema, ValidationError, VOLATILE_WRITE };
