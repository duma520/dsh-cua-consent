/**
 * 配置解包：把 schemastery 的 volatile 引用还原成普通值。
 *
 * 为什么需要这一层：本插件的配置项都标了 `.volatile()`，而 volatile 字段在求值后
 * **不是普通值，而是一个引用对象** `{ get(): T }`（实现见 @deepseek-ai/cosmokit 的
 * `createVolatile`）。直接写 `config.enabled === false` 永远为 false —— 因为
 * `config.enabled` 是那个引用对象，不是布尔。这是必须解包的原因，与风格无关。
 *
 * 为什么每次请求都重新解包、而不是在 apply() 里取一次：volatile 的意义就是
 * **热更新**。用户在设置页改完后，DSH 只把新快照写进引用，不会重跑 apply()；
 * 若在 apply() 时取一次并存成闭包变量，改了设置就必须重启才生效。
 * 所以这里导出的是「按需解包」函数，调用方每处理一条请求解一次。
 *
 * @module config
 */

/** cosmokit 的 volatile 标记：一个 symbol 键，跨 ESM/CJS 副本也成立。 */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

/**
 * 判断一个值是不是 volatile 引用。
 *
 * 不用 cosmokit 的 `isVolatile` 是为了少一层运行时依赖：插件的 peerDependencies
 * 只声明了 cordis 与 schemastery，cosmokit 是 schemastery 的间接依赖，
 * 直接 import 它在 pnpm 的严格 node_modules 布局下可能解析失败。
 *
 * @param {unknown} value 待判断的值。
 * @returns {boolean} 是引用则 true。
 */
function isVolatile(value) {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value;
}

/**
 * 取一个字段的当前值：是引用就 `.get()`，否则原样返回。
 *
 * @param {unknown} value 可能是引用的值。
 * @returns {unknown} 解包后的普通值。
 */
export function unwrap(value) {
  return isVolatile(value) ? value.get() : value;
}

/**
 * 把整份配置解包成普通对象，形状与原始配置一致。
 *
 * 只解包顶层：本插件的 Config 约定是「顶层六个键各自整体 volatile、子字段不标」，
 * 因为 schemastery 禁止嵌套 volatile（会抛
 * `volatile fields require a fixed object path without an enclosing volatile field`）。
 * 所以解包一层就够，多余的递归反而会把子对象的普通字段也当成引用去试。
 *
 * @param {object|undefined} raw apply() 收到的原始配置。
 * @returns {object} 可安全用 `=== false` 之类的普通值比较的配置。
 */
export function plainConfig(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {};
  return {
    enabled: unwrap(source.enabled),
    fallback: unwrap(source.fallback),
    channels: unwrap(source.channels),
    sessions: unwrap(source.sessions),
    rules: unwrap(source.rules),
    audit: unwrap(source.audit),
  };
}
