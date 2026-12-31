# 注释规范：TypeScript / Vue

适用于本仓所有 TypeScript、JavaScript 与 Vue SFC 源码及测试代码。Python 见 [`comment-style-python.md`](comment-style-python.md)，两份文档的原则一致，只是落到各自语言的写法。

## 核心原则

1. **只描述功能，不描述实现细节**：文件头、类、类型与函数的注释只说明对外职责与契约，不写底层 API 细节、降级步骤、内部状态流转或历史演进，确保在功能不变的前提下替换实现方案时无需修改注释。
2. **所有文件、类、类型、函数与测试块必须有功能注释**：覆盖所有文件头 `@fileoverview`、所有 `class` 及其全部方法/构造器/存取器、所有 `interface` / `type`、所有顶层函数与箭头函数变量、所有具名嵌套函数、以及所有 Vitest `describe` / `it` / `test` 测试块（内联匿名回调如 `items.map(x => ...)` 不加）。
3. **函数内部禁止任何解释性注释**：除必需的工具与静态检查指令、具名嵌套函数的 JSDoc 以及 `describe` 内紧贴 `it`/`test`/嵌套 `describe` 上方的 JSDoc 外，函数体内部不写任何注释。
4. **Vue `.vue` 文件清空 `<template>` 与 `<style>` 注释**：整份单文件组件仅在 `<script>` 内保留文件头、类/函数/类型注释、常量行内注释与必需工具指令。
5. **常量使用简短行内注释**：模块级与类级常量使用简短 `//` 行内注释说明作用。

| # | 类别 | 写法与要求 |
|---|---|---|
| 1 | 文件头 `@fileoverview` | 1–3 行纯功能说明（Vue 放 `<script>` 顶部），不写实现细节 |
| 2 | 类、接口、类型、函数与测试块 JSDoc | 一句话纯功能说明；有参数的函数保留精简 `@param`，严禁 `{type}` 与 `@returns` |
| 3 | 模块级/类级常量注释 | 行内简短 `// 作用`（多行对象/数组若受 Prettier 排版限制可退回紧邻上一行） |
| 4 | 工具与静态检查指令 | 仅保留会导致工具/CI 报错的指令（`eslint-disable*`、`@ts-expect-error`、`@vitest-environment` 等） |

## 1. 文件头

每个 TS / JS 文件顶部及每个 Vue SFC 的 `<script>` 顶部必须包含 `@fileoverview` 纯功能说明：

```ts
/**
 * @fileoverview 跨标签页会话刷新互斥锁，用于串行化令牌轮换任务；无法获取锁时仍直接执行任务。
 */
```

手工维护的 `@author` / `@date` / 最后更新时间头块一律不写。

## 2. 类、接口、类型、函数与测试块

所有具名 `class` 及方法、`interface` / `type`、顶层与嵌套具名函数/箭头函数以及 Vitest `describe` / `it` / `test` 块均需编写纯功能 JSDoc：

- **无参数函数 / 类型 / 测试块**：单行 `/** 功能说明。 */`。
- **有参数函数**：一句话功能说明 + 每个参数的精简 `@param name 简短功能含义`。
- 严禁在 TS 中写 JSDoc 类型标注（`@param {string}`、`@returns {Config}`），也不写实现细节。

```ts
/** 跨标签页互斥锁请求接口。 */
interface LockRequester {
  /**
   * 申请指定名称的互斥锁并在持有期间执行异步回调。
   * @param name 锁名称
   * @param options 申请锁的控制选项
   * @param callback 获锁后执行的异步任务
   */
  request(
    name: string,
    options: { signal: AbortSignal },
    callback: () => Promise<unknown>,
  ): Promise<unknown>
}

/**
 * 在跨标签页互斥锁内执行异步任务；无法获取锁时直接执行任务。
 * @param task 需要串行执行的异步任务
 */
export async function withSessionLock<T>(task: () => Promise<T>): Promise<T>
```

> 临界行数兜底：若某个 `.vue`（≤700 行）或 composable（≤350 行）已贴近 CI 行数上限，优先使用紧凑单行 JSDoc；若仍会突破上限且当前任务不允许拆分代码，则优先保证 CI 绿灯并记录例外。

## 3. 函数内部与 Vue 模板/样式禁止注释

- 函数体内部严禁任何解释性注释（包括过程说明、原理说明与 `// ⚠` 段落）；如需保留空 `catch {}` 避免触发 ESLint `no-empty`，仅在 `catch` 上方保留工具指令 `// eslint-disable-next-line no-empty`。
- `.vue` 文件的 `<template>` HTML 注释（`<!-- ... -->`）与 `<style>` CSS/SCSS 注释（`/* ... */`、`// ...`）一律清空（必需工具指令除外）。

## 4. 常量注释

模块级与类级常量（不含函数体内部局部常量）使用简短行内注释描述作用：

```ts
const LOCK_NAME = 'dt.auth.refresh' // 会话刷新锁名
const LOCK_WAIT_MS = 5_000 // 等锁超时毫秒数
```

若多行对象/数组常量受 Prettier 排版限制无法在首行尾部放置行内注释，可将简短 `//` 注释放在声明正上方一行。

## 直接删掉，不要搬家

- 函数体内部的一切过程与实现说明注释、Vue `<template>` / `<style>` 内的普通注释
- 复述代码或类型签名的注释
- 注释掉的死代码
- 变更史叙事（"改造前 / 改造后 / 原先 / 之前是 / 旧实现"等）
- 分隔用的 ASCII 大横幅与作者/日期头块

## 保留不动——给工具与运行时的指令

- 静态检查与格式化指令：`// eslint-disable*`、`// @ts-expect-error <理由>`、`/* istanbul ignore */`、`// prettier-ignore`
- `/// <reference types="..." />` 三斜线指令与 `// @vitest-environment ...` 框架指令
- 许可证/版权头
- 第三方原样产物（如 `web/app/public/draco/**`）与 OpenAPI 自动生成的类型文件
