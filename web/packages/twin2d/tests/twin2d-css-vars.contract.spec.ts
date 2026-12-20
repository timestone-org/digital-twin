/**
 * @fileoverview 验证 twin2d.scss 与渲染样式函数之间的 CSS 变量注入、消费及类名定义一致性契约。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB_ROOT = process.cwd() // 前端工作区根目录
const PKG = join(WEB_ROOT, 'packages', 'twin2d', 'src') // twin2d 源码目录
const SCSS = join(PKG, 'render', 'twin2d.scss') // twin2d 主样式文件
const PAINT_COMMON = join(PKG, 'paintCommon.ts') // 通用绘制样式模块
const PAINT_TEXT = join(PKG, 'paintText.ts') // 文本绘制样式模块

// 渲染层组件负责注入的 CSS 变量及对应责任文件映射
const RENDER_INJECTED: Readonly<Record<string, string>> = Object.freeze({
  '--t2-dash-end': join(PKG, 'render', 'Twin2dEdgeLayer.vue'),
  '--t2-bg': join(PKG, 'canvasBackdrop.ts'),
  '--t2-pattern': join(PKG, 'canvasBackdrop.ts'),
})

// 仅用于内联样式消费而不出现在样式表中的 CSS 变量清单
const INLINE_ONLY: readonly string[] = [
  '--t2-accent',
  '--t2-badge',
  '--t2-fill-a',
  '--t2-fill-b',
  '--t2-status',
]

const VAR_USAGE = /var\(\s*(--t2-[a-z0-9-]+)/g // 样式表变量引用正则
const VAR_INJECTION = /['"](--t2-[a-z0-9-]+)['"]/g // 变量注入字面量正则
const CLASS_LITERAL = /['"](t2-[a-z0-9-]+)['"]/g // 类名字面量正则
const RULE_SELECTOR = /\.(t2-[a-z0-9-]+)/g // 样式表类选择器正则

/**
 * 移除源码文本中的块注释与单行注释。
 * @param source 待处理的源码文本
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * 按指定正则提取第一捕获组并去重为集合。
 * @param source 待扫描的源码文本
 * @param pattern 包含单个捕获组的全局正则表达式
 */
function collect(source: string, pattern: RegExp): Set<string> {
  const found = new Set<string>()
  for (const match of source.matchAll(pattern)) {
    const name = match[1]
    if (name !== undefined) found.add(name)
  }
  return found
}

/**
 * 读取指定文件并移除其中注释。
 * @param path 目标文件路径
 */
function readStripped(path: string): string {
  return stripComments(readFileSync(path, 'utf8'))
}

const scss = readStripped(SCSS)
const scssVars = collect(scss, VAR_USAGE)
const scssSelectors = collect(scss, RULE_SELECTOR)
const injectedVars = collect(readStripped(PAINT_COMMON), VAR_INJECTION)

/** 验证样式表与绘制模块之间的 CSS 自定义属性契约。 */
describe('twin2d.scss 与 paint* 的 CSS 变量契约', () => {
  /** 验证样式表引用的每个变量均有对应注入点。 */
  it('scss 引用的每个 --t2-* 都有注入点，没有解析不到的名字', () => {
    const known = new Set([...injectedVars, ...Object.keys(RENDER_INJECTED)])
    const unresolved = [...scssVars].filter((name) => !known.has(name))
    expect(unresolved).toEqual([])
  })

  /** 验证样式表引用了动画时长变量。 */
  it('scss 至少真的用到了 --t2-anim-dur，否则四档动画的时长全落空', () => {
    expect(scssVars.has('--t2-anim-dur')).toBe(true)
  })

  /** 验证绘制模块注入的每个变量均有消费方。 */
  it('paint* 注入的每个 --t2-* 都有人消费', () => {
    const consumed = new Set([...scssVars, ...INLINE_ONLY])
    const orphans = [...injectedVars].filter((name) => !consumed.has(name))
    expect(orphans).toEqual([])
  })

  /** 验证仅内联消费清单中的变量仍在被注入。 */
  it('留给内联消费的那几个确实还在被注入，没有改过名', () => {
    const stale = INLINE_ONLY.filter((name) => !injectedVars.has(name))
    expect(stale).toEqual([])
  })

  /** 验证仅内联消费清单与样式表引用变量互不重叠。 */
  it('留给内联消费的那几个没有偷偷被 scss 用上', () => {
    const overlap = INLINE_ONLY.filter((name) => scssVars.has(name))
    expect(overlap).toEqual([])
  })

  /** 验证渲染层组件负责注入的变量名与责任文件一致。 */
  it('渲染件负责注入的那几个，落地之后名字要对得上', () => {
    for (const [name, owner] of Object.entries(RENDER_INJECTED)) {
      expect(scssVars.has(name)).toBe(true)
      if (!existsSync(owner)) continue
      expect(collect(readStripped(owner), VAR_INJECTION).has(name)).toBe(true)
    }
  })
})

/** 验证样式表与绘制模块之间的类名契约。 */
describe('twin2d.scss 与 paint* 的类名契约', () => {
  /** 验证全部动画类名在样式表中均存在对应规则。 */
  it('paintCommon 挂的四档动画类在 scss 里都有规则', () => {
    const anim = [...collect(readStripped(PAINT_COMMON), CLASS_LITERAL)].filter(
      (name) => name.startsWith('t2-anim-'),
    )
    expect(anim).toHaveLength(4)
    expect(anim.filter((name) => !scssSelectors.has(name))).toEqual([])
  })

  /** 验证等宽数字类名在样式表中存在对应规则。 */
  it('paintText 挂的等宽数字类在 scss 里有规则', () => {
    const classes = collect(readStripped(PAINT_TEXT), CLASS_LITERAL)
    expect(classes.has('t2-digit')).toBe(true)
    expect(scssSelectors.has('t2-digit')).toBe(true)
  })
})
