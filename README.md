# dsh-cua-consent — 让「自动电脑操作」的授权卡按你的规矩来

> **一句话说清**：DSH 自带的「自动电脑操作」每次要动你的鼠标键盘或读取某个窗口时，都会弹一张授权卡等人点。本插件让你事先定好规矩 —— 哪类请求直接允许、哪类直接拒绝、哪类照旧弹卡，并且在夜间、无人值守、某个项目目录、某句关键词出现时自动切换策略。
>
> **适合谁**：经常让 agent 操作桌面、又被反复弹卡打断的人；以及反过来，想让某些危险操作**默认就拒掉**而不用每次亲眼看的人。
>
> **解决什么问题**：把「每次都要亲手点一下」变成「按情景自动判」，同时保留随时切回官方弹卡的能力。

---

## 目录

- [零基础入门](#零基础入门)
- [先弄清官方的四条硬规则](#先弄清官方的四条硬规则)
- [安装](#安装)
- [配置项逐个讲](#配置项逐个讲)
- [情景规则写法](#情景规则写法)
- [三个完整实战场景](#三个完整实战场景)
- [配置文件完整示例](#配置文件完整示例)
- [工作原理](#工作原理)
- [排错手册](#排错手册)
- [FAQ](#faq)
- [版本更新简介](#版本更新简介)
- [已知限制与安全说明](#已知限制与安全说明)
- [目录结构与开发](#目录结构与开发)
- [许可](#许可)

---

## 零基础入门

### 这是什么

DSH 有个能力叫「自动电脑操作」，能替你点按钮、敲键盘、读窗口内容。为了安全，官方在真正动手之前会弹一张卡片问你「允不允许」。比如：

```
┌─────────────────────────────────────────────┐
│  允许使用系统鼠标和键盘？                     │
│                                             │
│  [ 允许 ]        [ 拒绝 ]                    │
└─────────────────────────────────────────────┘
```

如果你什么都不点，它就**一直等**，agent 那边就卡住了。

本插件就是一个「替你按按钮的小助手」：你可以提前告诉它 ——
- 「晚上十点以后我在睡觉，这种请求直接允许，别问我了」
- 「在 `D:\客户资料` 目录下的任何操作，一律拒绝」
- 「如果我说了『无人值守』三个字，那就全程别弹卡」
- 「什么都不配的时候，保持官方原样：弹卡、等人点」

### 装在哪

插件装在 DSH 的 profile 里，跟其他插件一样。具体路径见 [安装](#安装) 一节。

### 第一次用要点哪几下

1. 装上插件、重启 DSH。
2. 打开「插件」面板，找到 **dsh-cua-consent**，点开它的设置卡片。
3. 先别改任何东西 —— 默认配置就是「完全等于官方行为」，装了跟没装一样。这一步用来确认插件没把授权链弄坏。
4. 找到 `rules`（情景规则），加第一条规则试试，比如「关键词出现『无人值守』就允许」。
5. 随便让 agent 做一次需要授权的操作，观察它是不是**没弹卡直接过了**。

如果第 5 步没生效，看 [排错手册](#排错手册)。

---

## 先弄清官方的四条硬规则

这四条不是本插件的限制，是**官方实现决定的**，本插件绕不过去。不先说清，你会觉得「插件有 bug」。

### 第一条：同一会话只问一次

官方的授权结果是**按会话缓存**的。同一个会话里，你答过一次「允许使用系统键鼠」，之后这个会话再要就不会再问。

> **对本插件的影响**：本插件对同一个会话的同类请求**只会生效一次**。你配的规则在第二次同类请求时不会被再次触发 —— 因为官方根本不会发第二次请求。

想看到插件反复生效，需要**开新会话**。

### 第二条：子智能体的系统键鼠一律被官方拒掉

当请求来自子智能体（subagent），官方在流程最开头就直接拒绝系统键鼠访问，**根本不会进入「提问」阶段**。

> **对本插件的影响**：本插件无法为子智能体放行系统键鼠 —— 没机会插手。但**应用访问**（读取窗口/截屏）不受这条限制，本插件可以正常处理。
>
> 配置里的 `fallback: allow` 也不会让子智能体拿到系统键鼠。这是官方安全边界。

### 第三条：「允许请求使用系统鼠标和键盘」这个开关不是「自动允许」

这是最容易误会的一条。DSH 设置页里那个开关：

- **打开** = 允许 agent **请求**使用系统键鼠（但仍要弹卡问人）
- **关闭** = 彻底禁止系统键鼠，agent 连问都不能问

「自动允许」是另一回事，对应官方配置 `requireSystemInputApproval: false`（默认为 `true`）。

> **对本插件的影响**：如果你把那个开关关掉，本插件**什么也做不了** —— 请求根本发不出来。想用本插件，那个开关必须是**打开**的。

### 第四条：官方弹卡没有任何超时 —— 你不点，它就一直等

这一条很容易想错。很多人以为「弹卡放着不管，过一会儿会自动拒绝或自动允许」。

**真相是：官方两种授权（系统键鼠 / 应用访问）发起请求时都不带 `wait` 参数。**

在 DSH 官方类型声明里，`wait` 的三种含义是：

| `wait` 取值 | 含义 |
|---|---|
| 不带 `wait` | **阻塞式请求，无卡片键** —— 一直等 |
| 带 `wait` 但不带 `timed: true` | 无限期的卡片式请求 —— 一直等 |
| `wait.timed === true` | 有界的计时等待，到点后 agent 先继续跑，卡片留着后补答案 |

官方的 CUA 授权走的是第一种和第二种 —— **都属于「一直等」**。

倒计时从哪里来？只有 `wait.timed === true` 时，宿主才会给这次请求分配一个 `deadline`；客户端的卡片看到 `channel.deadline !== undefined` 才会启用倒计时（内部字段 `#timedWait`，默认 `false`）。CUA 两条授权都不满足这个条件，所以**卡片上没有倒计时，`timeout()` 永远不会被调用**。

那「超时」这个词在官方代码里到底对应什么？只有一处：工具侧有界等待（`TimedQuestionWait`）到点后，把结果标成

```js
{ pending: true, callId }   // 不是拒绝，是"先挂起，你回头再答"
```

也就是说，**即使真的触发了官方唯一的计时路径，结果也是「转为待答」，而不是「自动拒绝」**，更不是「自动允许」。

官方三种终局，逐字如下（`rejectionMessages`）：

| 错误码 | 官方原文 |
|---|---|
| `ASK_ABORTED` | `ask_user_question was aborted before the user answered` |
| `ASK_CANCELLED` | `the user cancelled ask_user_question` |
| `ASK_TIMED_OUT` | `ask_user_question timed out before the user answered` |

CUA 对这两条只处理 `ASK_CANCELLED`：

- 系统键鼠：`SYSTEM_INPUT_APPROVAL_CANCELLED`（"The system input request was dismissed…"）
- 应用访问：`denied(identity)`（`SYSTEM_INPUT_DENIED` / 拒绝）

**没有 `ASK_TIMED_OUT` 分支** —— 因为对 CUA 来说它根本不会发生。

> **对本插件的影响（很重要）**：
>
> 1. **无人值守时，官方不会替你慢慢放行，也不会替你拒绝 —— 它会一直卡在那里。** 这正是本插件存在的意义：你想无人值守，就得有人（插件）替你点下去。
> 2. **「不点」= 无限阻塞，不是「超时拒绝」。** 如果你的目的是「我不在的时候别卡住」，必须用本插件的 `silence`（超时兜底）显式配一个毫秒数，官方这边没有任何自动行为可以依赖。
> 3. **反向也要注意**：本插件的 `silence.action: allow` 是「我替你点了允许」，不是「官方超时放行」。配置时请分清这两件事。
> 4. 本插件写答案给官方时，官方那侧的卡片仍然存在 —— 这就是下面「抢答会留残卡」这条限制的来源。

---

## 安装

### 方式一：从本地目录装（开发调试用）

把插件目录放到任意位置，然后在 profile 的 `package.json` 里加一条 `link:` 依赖，再在 `dsh.profile.bundles` 里登记。

### 方式二：装进现有 profile

1. 把插件目录（整个 `dsh-cua-consent` 文件夹）放到：
   `D:\dsh-plugins\dsh-cua-consent`
2. 编辑 profile 的 `package.json`：`%USERPROFILE%\.dsh\profiles\desktop\package.json`，在 `dependencies` 里加：
   ```json
   "@duma520/dsh-cua-consent": "link:D:/dsh-plugins/dsh-cua-consent"
   ```
3. 在同一个文件的 `dsh.profile.bundles` 数组里加上包名：
   ```json
   "@duma520/dsh-cua-consent"
   ```
4. 在 profile 目录下执行 `pnpm install`（DSH 的插件面板装插件时也会自动做）。
5. **重启 DSH**。
6. 打开插件面板，确认能看到 `dsh-cua-consent`。

### 确认装好了没有

命令行方式：

```powershell
Get-Content %USERPROFILE%\.dsh\profiles\desktop\package.json | Select-String 'cua-consent'
```

能看到两行（dependencies 一行、bundles 一行）就对了。

### 卸载

1. 从 `dsh.profile.bundles` 里删掉 `"@duma520/dsh-cua-consent"`。
2. 从 `dependencies` 里删掉对应的 `link:` 行。
3. 重启 DSH。

卸载后授权行为**立刻回到官方默认**（弹卡等人点），不会有任何残留影响 —— 本插件不写任何持久状态。

---

## 配置项逐个讲

所有配置都在插件的设置卡片里，改完**实时生效并落盘**，重启不丢。

### `enabled` — 总开关

| | |
|---|---|
| 类型 | 布尔 |
| 默认 | `true` |
| 推荐 | 保持 `true`，用 `rules` 精细控制 |

- `true`：插件接管授权请求（按你的规则判断）
- `false`：**完全不接管**，所有请求都走官方弹卡

> 什么时候改：想临时「全身而退」但不想卸载插件时，把它关掉。效果与卸载一致。

### `fallback` — 什么都不命中时怎么办

| | |
|---|---|
| 类型 | 字符串 |
| 默认 | `official` |
| 可选值 | `official` / `allow` / `deny` |

- `official`（推荐）：照旧弹卡等人点 —— **与官方默认完全一致**
- `allow`：所有没被规则拦住的请求，直接允许
- `deny`：所有没被规则放行的请求，直接拒绝

> **安全建议**：除非你明确要「全局免确认」，否则保持 `official`。
>
> `fallback: allow` 意味着「规则没提到的一切操作都自动放行」，包括 agent 想读任何窗口、控制任何应用。这是最强的放权。

### `channels` — 按通道分别开关

官方有**两类**授权，本插件可以只接管其中一类：

| 字段 | 管什么 | 默认 |
|---|---|---|
| `systemInput` | 系统鼠标键盘（会抢占你正在用的鼠标键盘） | `true` |
| `appAccess` | 应用访问（读取/截屏/控制某个窗口） | `true` |

- 设为 `false` = 这一类**永远走官方弹卡**，本插件不碰
- 设为 `true` = 这一类**允许本插件按规则判断**

> **典型用法**：只放开 `appAccess`、保留 `systemInput` 的弹卡 —— 让 agent 自由读窗口，但动鼠标键盘时仍然问你。这样最不容易撞车。

### `sessions` — 按会话钉死

最高优先级。给某个具体会话定死策略。

| 字段 | 说明 |
|---|---|
| `id` | 会话 id（在会话信息里能看到） |
| `action` | `allow` / `deny` / `official` |
| `silence.action` | 超时没人点时的做法 |
| `silence.timeoutMs` | 等多少毫秒；`0` = 不启用超时兜底 |
| `note` | 备注（会写进审计，方便事后认） |

> 适合「这个会话我就是要全程免确认」或「这个会话太危险，全部拒绝」。

### `rules` — 情景规则（核心）

有序列表，**从上往下匹配，命中第一条就停**。每条：

```yaml
- name: 规则名字（会写进审计）
  enabled: true
  when: { ...条件... }
  then:
    action: allow | deny | official
    channels: { systemInput: true, appAccess: true }
    silence: { action: allow|deny|official, timeoutMs: 0 }
```

### `audit` — 决策审计

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 是否记录 |
| `path` | 空 = `~/.dsh/cua-consent.jsonl` | 记录文件；支持 `~` |
| `maxBytes` | `4194304`（4MB） | 超过后旧文件改名 `.1`（只留一份） |

记录内容**只有决定**，不含画面内容、不含截图。一行一条：

```json
{"at":"2026-12-14T14:20:00.000Z","sessionId":"S1","cwd":"D:\\work\\proj","origin":"main","preset":"","channel":"systemInput","action":"allow","source":"rule","rule":"夜间","verdict":"allow","question":"Allow use of system mouse and keyboard?","chosen":"Allow","turnText":"请无人值守跑完全部测试"}
```

> **为什么要审计**：当授权被自动放行时，事后你得能查「谁、什么时候、按哪条规则放的行」。不记录就等于黑箱。

---

## 情景规则写法

### 可用的 `when` 条件（全部为 AND）

| 条件 | 类型 | 说明 | 示例 |
|---|---|---|---|
| `timeWindows` | 数组 | 时间窗，支持跨零点；多个窗之间 OR | `["22:00-08:00"]` |
| `weekdays` | 数组 | 星期，`SU MO TU WE TH FR SA` | `["SA","SU"]` |
| `cwdPrefix` | 字符串/数组 | 工作目录前缀，不区分大小写与斜杠方向 | `"D:/work"` |
| `sessionIds` | 数组 | 指定会话 id | `["S1"]` |
| `origin` | 数组 | 会话来源：`main` / `subagent` / `side` / `rewind` | `["main"]` |
| `preset` | 数组 | agent preset 名 | `["default"]` |
| `keywords` | 数组 | 关键词，大小写不敏感子串匹配 | `["无人值守","自己跑"]` |
| `envVar` | 字符串 | `NAME` = 存在且非空；`NAME=值` = 等值 | `"DSH_UNATTENDED=1"` |

**留空 = 不限制**。写 `when: {}` 表示「恒成立」，通常用作最后一条兜底规则。

### 关于 `keywords` 的实话

关键词**只读当前轮你说的话**，不读历史、不读会话标题。

> 为什么不能读会话标题：DSH 没有向插件暴露这个接口。官方实现里 `titleOf()` 只服务于 GUI 内部渲染。本插件因此**不提供** `keywordScope` 这种看起来能用、实际永远不命中的开关。

### 关于 `timeWindows` 的细节

- 格式严格为 `HH:MM-HH:MM`，25:00 这类非法值视为**不命中**
- 支持跨零点：`22:00-08:00` = 晚十点到次日早八点
- 起止相同（`08:00-08:00`）= 空窗，永不命中
- 用的是**本地时区**

### 规则之间的优先级

```
sessions[]（会话钉死）
    ↓ 没命中
rules[]（从上往下，第一条命中即停）
    ↓ 没命中
fallback（兜底）
```

注意三件事：

1. `channels` 里的关闭是**前置门槛**：通道关了，后面的规则全不看。
2. 子智能体的 `systemInput` 在官方层面就被拒，规则救不回来。
3. 单条规则里写了 `then.channels` 也可以只对某个通道生效。

---

## 三个完整实战场景

### 场景一：最简单 —— 出现「无人值守」就全程免确认

**想干什么**：我在 prompt 里说「无人值守跑完」，那这一轮就别再弹卡问我了。

**配置**：

```yaml
rules:
  - name: 无人值守
    enabled: true
    when:
      keywords: ["无人值守", "无人值守跑完", "自己跑"]
    then:
      action: allow
```

**实际操作**：

1. 你在对话框里输入：`无人值守，把这个项目的测试全部跑一遍，失败就自己重试`
2. agent 开始干活，需要操作桌面
3. 插件读到当前轮有「无人值守」→ 直接答「允许」
4. 你不被打断

> **注意**：因为官方按会话缓存决定，这条规则**只在本次会话的第一次系统键鼠请求时生效**。之后同类请求官方根本不会再问。

### 场景二：常见组合 —— 夜里免确认，白天照旧问，白天敏感目录一律拒

**想干什么**：上班时间正常弹卡（我要盯着）；晚上十点后自动允许；但无论在什么时候，`D:\客户资料` 一律拒绝。

**配置**（顺序很重要）：

```yaml
rules:
  # 第一条：最危险的东西永远拒绝，放最上面
  - name: 客户资料一律拒绝
    enabled: true
    when:
      cwdPrefix: "D:/客户资料"
    then:
      action: deny

  # 第二条：夜间自动允许
  - name: 夜间免确认
    enabled: true
    when:
      timeWindows: ["22:00-08:00"]
    then:
      action: allow

  # 第三条：只有应用访问免确认，键鼠仍然问
  - name: 白天只放行读窗口
    enabled: true
    when:
      timeWindows: ["08:00-22:00"]
    then:
      action: allow
      channels:
        systemInput: false   # 系统键鼠不走这条
```

**为什么这样排**：
- 拒绝规则放最上面，优先级最高，不会被夜间规则抢走
- 白天那条用 `channels.systemInput: false` 只放开读窗口，动键鼠仍然弹卡

### 场景三：进阶 —— 按环境变量切「全局免确认」，无人值守任务专用

**想干什么**：跑自动化脚本时设一个环境变量，DSH 就全局免确认；平时不设，就正常弹卡。

**为什么用环境变量**：比起改配置文件，环境变量可以只在某次启动时生效，不用来回改配置。

**配置**：

```yaml
enabled: true
fallback: official          # 兜底仍是官方，安全
channels:
  systemInput: true
  appAccess: true
rules:
  - name: 自动化模式下全放行
    enabled: true
    when:
      envVar: "DSH_CUA_AUTO=1"
    then:
      action: allow

  # 无人值守时间窗 + 关键词双保险
  - name: 夜间且无人值守
    enabled: true
    when:
      timeWindows: ["23:00-07:00"]
      keywords: ["无人值守", "自动"]
    then:
      action: allow
      silence:
        action: deny        # 但万一半路出事没人点，就拒绝（安全优先）
        timeoutMs: 120000
```

**怎么用**：

```powershell
# 启动 DSH 前设环境变量
$env:DSH_CUA_AUTO = "1"
# 然后正常启动 DSH
```

**关键设计**：`fallback` 保持 `official`，`silence.action` 设为 `deny`。这样即使环境变量配错、或者时间窗判断意外命中，最坏结果也是「没放行」，而不是「乱放行」。

---

## 配置文件完整示例

真实落在 profile 的 `cordis.patch.yml` 里的样子（`%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`）：

```yaml
- id: cua-consent
  name: '@duma520/dsh-cua-consent'
  config:
    enabled: true
    fallback: official
    channels:
      systemInput: true
      appAccess: true
    sessions: []
    rules:
      - name: 客户资料一律拒绝
        enabled: true
        when:
          cwdPrefix: ["D:/客户资料", "D:/合同"]
        then:
          action: deny
      - name: 无人值守
        enabled: true
        when:
          keywords: ["无人值守"]
        then:
          action: allow
      - name: 夜间免确认
        enabled: true
        when:
          timeWindows: ["22:00-08:00"]
        then:
          action: allow
          silence:
            action: allow
            timeoutMs: 60000
    audit:
      enabled: true
      path: ''
      maxBytes: 4194304
```

### 每个字段的类型与取值范围

| 字段路径 | 类型 | 默认 | 取值 | 改错会怎样 |
|---|---|---|---|---|
| `enabled` | 布尔 | `true` | `true`/`false` | 写成字符串会被当假值？不会 —— 只认 `false` 字面量，其他值按开启处理 |
| `fallback` | 字符串 | `official` | `official`/`allow`/`deny` | 非法值自动退成 `official`（安全） |
| `channels.systemInput` | 布尔 | `true` | `true`/`false` | 只有 `false` 才关闭 |
| `channels.appAccess` | 布尔 | `true` | `true`/`false` | 同上 |
| `sessions[].id` | 字符串 | — | 会话 id | 写错 id 则该条永不命中（无副作用） |
| `sessions[].action` | 字符串 | `allow` | 三值 | 非法值退成 `official` |
| `sessions[].silence.timeoutMs` | 数字 | `0` | `0` 或正数 | 负数/非数字 = 不启用 |
| `rules[].enabled` | 布尔 | `true` | `true`/`false` | `false` 跳过该条 |
| `rules[].when.timeWindows[]` | 字符串 | — | `HH:MM-HH:MM` | 格式错 = 该条件不命中（整条规则失效） |
| `rules[].when.weekdays[]` | 字符串 | — | 两字母缩写 | 拼错 = 不命中 |
| `rules[].when.cwdPrefix` | 字符串/数组 | — | 路径前缀 | 不区分大小写与斜杠方向 |
| `rules[].when.keywords[]` | 字符串 | — | 任意文本 | 子串匹配，大小写不敏感 |
| `rules[].when.envVar` | 字符串 | — | `NAME` 或 `NAME=值` | 环境变量不存在 = 不命中 |
| `rules[].then.action` | 字符串 | `official` | 三值 | 非法值退成 `official` |
| `rules[].then.channels.<名>` | 布尔 | — | `false` = 该通道不适用 | — |
| `rules[].then.silence.action` | 字符串 | `official` | 三值 | 设成 `official` = 不启用超时兜底 |
| `rules[].then.silence.timeoutMs` | 数字 | `0` | `0`~`600000`（10分钟上限） | 超上限自动截断 |
| `audit.enabled` | 布尔 | `true` | `true`/`false` | — |
| `audit.path` | 字符串 | 空 = 默认路径 | 文件路径，支持 `~` | 写不进去只吞掉，不影响授权 |
| `audit.maxBytes` | 数字 | 4MB | 正数 | — |

---

## 工作原理

### 数据怎么流动

```
agent 要操作桌面
        ↓
官方 @deepseek-ai/dsh-cua-mcp 发起授权请求
        ↓
发出 waterfall 事件 "user-questions/request"
        ↓
  ┌──────────────────────────────────────┐
  │ 本插件（prepend 注册，始终排在官方前面）│
  │  ① 看 channels 开关 → 关了？→ 交给官方 │
  │  ② 子智能体 + 系统键鼠？→ 交给官方    │
  │  ③ 查 sessions[] → 命中？→ 按它答      │
  │  ④ 查 rules[] → 命中？→ 按它答         │
  │  ⑤ 有 silence 配置？→ 竞速兜底         │
  │  ⑥ 都没命中 → next() 交给官方         │
  └──────────────────────────────────────┘
        ↓ next()
官方弹卡，等人点
```

### 关键点：为什么本插件能抢在官方前面

Cordis 的 `waterfall` 语义是**监听数组顺序决定执行顺序**：`_resolve()` 取原序，`waterfall()` 从 `hooks[0]` 开始往外层跑，谁不调用 `next()` 谁就否决整条链。`ctx.on(name, fn, options)` 的 `options.prepend` 为 `true` 时用 `unshift` 插到数组最前面，默认 `push` 追加到末尾。

**本插件用 `{ prepend: true }` 注册**，所以不管首次加载还是热重载（卸载再加载），都排在第 0 位、先于官方 answerer 拿到请求。

> 为什么必须这样：v0.1.3 及以前用的是默认注册。首次加载时碰巧排在官方前面所以能接管，但 2026-12-17 05:47 热重载 cua-consent 后，官方 answerer 仍在数组前面、插件被 push 到末尾 → 官方先弹卡把请求拦走，插件永远轮不到（实测 05:48 的 `c5-iced` 授权卡没被接住）。v0.1.4 改成 `prepend: true` 后热重载实测通过（`c5-gpui` 未授权应用直接放行并写审计）。

一旦本插件返回了答案包（`{ answers: [...] }`），官方就拿不到这次请求了 —— 请求被「消化」掉了。

如果返回 `next()`，请求继续往下走，官方照常弹卡。

### 答案包长什么样

官方要求严格匹配。本插件给出的是：

```js
{
  answers: [
    { id: 'cua-system-input', selected: ['Allow'] }
  ]
}
```

**关键**：`selected` 里的标签必须**逐字等于**问题里 `intent.approve`（或 `intent.reject`）的值，不能硬编码英文。所以本插件是从问题对象里读标签，而不是自己写死 `'Allow'`。

### 审计的时机

只在**本插件真的答了**的时候写审计。交给官方的不写（那属于官方行为，本插件没参与决策）。

### 性能

- 判定是纯内存计算（字符串比较、时间换算），微秒级
- 不读文件、不发网络请求
- 审计写盘是同步的，但因为只在作答时才写，频次极低

---

## 排错手册

### 症状：装了插件，但授权卡还是照常弹，规则完全不生效

按顺序查：

**① 检查插件是否真的加载了**

```powershell
Get-Content %USERPROFILE%\.dsh\profiles\desktop\package.json | Select-String 'cua-consent'
```

必须**同时**出现在 `dependencies` 和 `dsh.profile.bundles` 里。只在 dependencies 里 = 下载了但没挂载。

**② 检查总开关**

打开插件设置卡片，看 `enabled` 是不是 `true`。

**③ 检查通道开关**

如果你只想要「应用访问免确认」，那 `channels.appAccess` 必须是 `true`。反过来如果请求是系统键鼠类，而你把 `channels.systemInput` 设成了 `false`，那它当然走官方。

**④ 检查是不是「第二次请求」**

官方按会话缓存。同一个会话里的第二次系统键鼠请求，官方**根本不会发**，所以插件没机会插手。**开一个新会话**再试。

**⑤ 检查规则是否真的命中了**

看审计文件：

```powershell
Get-Content $env:USERPROFILE\.dsh\cua-consent.jsonl -Tail 5
```

如果文件根本不存在 = 插件从没作答过。如果存在但 `action` 是 `official`，说明命中的是兜底。

### 症状：规则明明写了，但就是没命中

逐个排查 `when` 条件：

- **`timeWindows`**：格式必须 `HH:MM-HH:MM`。`25:00-08:00` 这种非法值会让**整条规则失效**。注意用的是本地时区。
- **`weekdays`**：必须是两字母缩写 `MO TU WE TH FR SA SU`（不区分大小写）。
- **`cwdPrefix`**：不区分大小写与斜杠方向，但**前缀必须真的匹配**。`D:/work` 匹配 `D:\work\proj`，但不匹配 `D:\Other`。
- **`keywords`**：**只读当前轮的用户原话**。如果关键词写在上一轮，本轮是读不到的。而且它读的是你发给 agent 的文本，不是 agent 的回复。
- **`envVar`**：`DSH_UNATTENDED` 要求变量存在且非空；`DSH_UNATTENDED=1` 要求**精确等于** `1`。

### 症状：超时兜底到点了，但界面上还留着一张卡片

**这是已知限制，不是 bug**。

原因：官方的弹卡是阻塞式的，一旦交出去就收不回来。本插件要让「卡片可见 + 可超时」，只能让官方先跑起来，再用超时抢答。抢答之后下游那条请求就成了孤儿。

**处理**：手动点掉那张残留卡片即可，不影响结果（本插件已经作答了）。或者把 `silence.timeoutMs` 设成 `0` 关掉超时兜底。

### 症状：子智能体拿不到系统键鼠

**官方硬限制，插件无法解决**。官方在流程最开头就拒绝了子智能体的系统键鼠请求，根本不会发授权问题。

**变通**：如果确实需要子智能体操作桌面，让它通过 `send_message` 请求主 agent 去做。

### 症状：审计文件越来越大

默认上限 4MB，超过后旧文件改名为 `.1`（只保留一份）。如果觉得还大，把 `audit.enabled` 设 `false`。

### 症状：改了配置没生效

本插件的配置字段都带 `.volatile()`，改动**原地更新、立即生效**，不需要重启。

如果改了确实没反应，检查是不是改在了错误的位置 —— 应该在 profile 的 `cordis.patch.yml`，而不是插件目录自己的 `cordis.patch.yml`（后者只是默认值的来源）。

---

## FAQ

**Q1：装了插件会不会让官方审批失效、失去保护？**

不会。默认配置下插件行为与官方**完全一致**（`fallback: official`）。只有你显式配了规则，才会改变行为。

**Q2：我不想用了，直接删掉插件会不会有问题？**

不会。本插件不写任何持久状态。卸载后立刻回到官方默认。

**Q3：「允许请求使用系统鼠标和键盘」这个开关，关掉是不是就自动允许了？**

**不是**。关掉表示**彻底禁用**系统键鼠，agent 连请求都发不出来。自动允许是另一回事（`requireSystemInputApproval: false`）。

**Q4：为什么我配了规则，第二次就失效了？**

官方按会话缓存授权结果。同一会话的第二次同类请求官方根本不会发。开新会话。

**Q5：`fallback: allow` 是不是就等于「全局免确认」？**

基本是。它会让所有**没被规则拦住**的请求直接放行。但注意子智能体的系统键鼠仍然被官方拒掉，`allow` 也救不回来。

**Q6：能不能按「会话标题」匹配关键词？**

**不能**。DSH 没有向插件暴露读取会话标题的接口。本插件因此不提供这个开关（避免给你一个永远不生效的假配置）。

**Q7：时间窗用的是本地时区还是 UTC？**

本地时区。`22:00-08:00` 指的是你电脑上的 22 点到 8 点。

**Q8：审计文件会记录截图或窗口内容吗？**

不会。只记录：时间、会话 id、工作目录、来源、通道、动作、命中规则名、问题原文、你的选择、当前轮文本前 300 字。

**Q9：多个规则同时命中怎么办？**

只看**第一条**。规则是有序列表，从上往下，命中即停。所以**把最严格的规则放最上面**。

**Q10：能不能只对某个 agent preset 生效？**

可以，用 `when.preset: ["default"]`。

**Q11：超时兜底的 `timeoutMs` 最大能设多少？**

10 分钟（600000ms）。超过会自动截断，防止你误填一个超大值导致永远不落。

**Q12：插件崩了会不会把授权链弄断、导致 agent 永远卡住？**

不会。任何内部异常都会退回官方（`return next()`）。代码里专门处理了「已经调过 next 就不能再调」的情况，避免弹出第二张卡。

**Q13：`channels` 全局开关和规则里的 `then.channels` 有什么区别？**

- `channels`（顶层）= **前置门槛**。关了就是彻底不接管这类，后面的规则全不看。
- `rules[].then.channels` = **单条规则的作用范围**。让某条规则只对某个通道生效，其他通道继续往下匹配。

**Q14：为什么我的 deny 规则没拦住夜间允许规则？**

因为规则顺序。deny 规则必须放在**上面**。命中即停。

**Q15：弹卡放着不管，过一会儿官方会自动拒绝吗？**

**不会。官方的 CUA 授权没有任何超时机制 —— 你不点，它就一直等，agent 就卡在那儿。**

这条特别容易想错，所以再说一遍：官方两种授权（系统键鼠 / 应用访问）发起请求时都不带 `wait` 参数，而倒计时只在 `wait.timed === true` 时才会被宿主分配 `deadline`。CUA 不满足这个条件，卡片上没有倒计时，`timeout()` 永远不会被触发。

官方确实有三条「终止」错误码（`ASK_ABORTED` / `ASK_CANCELLED` / `ASK_TIMED_OUT`），但：
- `ASK_CANCELLED` 是你点了拒绝或关掉卡片 —— 这是**你**的动作，不是超时
- `ASK_TIMED_OUT` 只在工具侧有界等待那条路径上出现，而且结果是 `{ pending: true, callId }`（先挂起、让 agent 继续跑、卡片留着后补答案），**不是拒绝**
- CUA 的代码里根本没有 `ASK_TIMED_OUT` 分支

所以「我不在的时候别卡住」这件事，官方帮不了你，只能靠本插件的 `silence`（超时兜底）显式配毫秒数。

**Q16：`activate()` 能不能自己给自己授权？**

不能。`activate()` 只负责把目标窗口**切到前台**，它不申请、也不产生任何授权。首次使用某个应用，仍然必须由人工在弹卡上点一次「允许本次会话」或「始终允许」。

「始终允许」对应官方 `intent.remember` 里的 `Always allow`，选中后写进 `$DSH_HOME/storages/cua_permissions_<sha256>.json`（`<sha256>` 是 profile 真实目录的摘要），所以它是**跨会话持久**的；而「允许本次会话」只写内存，重启或换会话就没了。

本插件的作用，是在这两者之外再加一层「按情景替你点」—— 它没法让 `activate()` 自带授权。

---

## 版本更新简介

| 版本 | 日期 | 一句话变更 |
|---|---|---|
| 0.1.4 | 2026-12-17 | **修复热重载后失效**：授权监听用 `prepend: true` 注册，始终排在官方 answerer 之前；新增回归断言 |
| 0.1.3 | 2026-12-17 | **修复超时兜底分支审计失效**：把 volatile 解包后的配置传给 flush；补齐两个 volatile 回归场景；真实 DSH 运行时首次实测接管两类授权成功 |
| 0.1.2 | 2026-12-14 | **修复致命 bug**：volatile 配置写法非法导致插件加载即崩；通道/审计开关改为读解包值，开关真正生效 |
| 0.1.1 | 2026-12-14 | 澄清官方超时行为（无超时，不点就一直等）+ FAQ 补到 16 条 |
| 0.1.0 | 2026-12-14 | 首个版本：按会话/情景自动处理 CUA 两类授权，支持超时兜底与决策审计 |

---

## 已知限制与安全说明

### 四条硬限制（官方决定，无法绕过）

1. **同一会话只问一次** —— 官方按会话缓存决定，本插件对同类请求只生效一次
2. **子智能体的系统键鼠被官方直接拒** —— 根本不进提问阶段，本插件无权放行
3. **官方弹卡没有超时** —— 不点就一直等，官方既不自动允许也不自动拒绝；「别卡住」只能靠本插件的 `silence` 显式兜底
4. **超时抢答会留残卡** —— 官方弹卡收不回来，抢答后界面可能有待处理卡片（点掉即可）

### 安全设计

- **默认零改变**：`fallback: official` + 空规则 = 与官方完全一致
- **失败即退回官方**：任何异常都 `next()`，绝不让插件把授权链弄断
- **`next()` 至多一次**：内部有 `handedDown` 标志，避免重复弹卡
- **审计可追溯**：每次自动作答都留痕
- **不记录敏感内容**：不存截图、不存窗口文本，只存决策元数据

### 使用建议

- **不要**用 `fallback: allow` 做日常配置。它是「规则遗漏也放行」的意思
- **优先**用 `channels` 只放开 `appAccess`，保留系统键鼠的人工确认
- **把拒绝规则放最上面**，优先级最高
- **定期看审计**，确认自动放行的都是你想要的

---

## 目录结构与开发

```
dsh-cua-consent/
├── lib/
│   ├── index.js        # 插件主体：注册监听、组装答案、落审计（374 行）
│   ├── match.js        # 规则匹配纯函数：时间窗/星期/路径/关键词/环境变量（234 行）
│   └── audit.js        # JSONL 审计写入 + 体积滚动（69 行）
├── scaffold/
│   ├── test_mock.mjs      # 静态测试：纯函数 + 导出面 + Config 结构（36 项）
│   ├── test_behavior.mjs  # 行为测试：真跑 waterfall 处理器（23 项）
│   └── _schemastery_stub.mjs  # 测试用 schemastery 桩件
├── cordis.patch.yml    # bundle patch：一行 insert 挂载
├── package.json
├── README.md
├── INSTALL.txt
├── LICENSE
├── 软件升级迭代记录.md
└── version/            # 每次改动前的快照
```

### 跑测试

```powershell
# 静态：语法、导出面、Config 结构、纯函数行为
node scaffold\test_mock.mjs

# 行为：真正执行 waterfall 处理器，覆盖 13 个场景
node scaffold\test_behavior.mjs
```

两套测试都应以 `RESULT: ALL PASS` 结束。

### 为什么测试要用 schemastery 桩件

`@deepseek-ai/schemastery` 只存在于 profile 的 `node_modules`。link 安装的插件按真实路径解析依赖，裸 Node 找不到它 —— 这与插件是否正确无关（同门插件 `dsh-nav-pins` 用裸 Node import 报的是一模一样的错）。

测试因此用一个最小桩件替代它，仍然校验真实源码的语法与导出面。

### 关键 API

| API | 用途 |
|---|---|
| `ctx.on('user-questions/request', async (request, next) => {...}, { prepend: true })` | 拦截授权请求（prepend 保证排在官方前面，热重载也成立） |
| `ctx.on('session/event', (session, event) => {...})` | 记录当前轮用户原话 |
| `request.agent.session.header` | 读会话 id / cwd / origin / agentPreset |
| `question.intent.approve` / `.reject` | 取批准/拒绝标签（**不能硬编码**） |
| `return { answers: [...] }` | 作答 |
| `return next()` | 交给官方 |

---

## 许可

AGPL-3.0。与同作者的其他 DSH 插件保持一致。

---

*本插件只改变「授权卡怎么被回答」，不改变「官方允不允许做这件事」的能力边界。安全策略的决定权始终在你手上。*
