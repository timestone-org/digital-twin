/**
 * @fileoverview 锁住全仓业务表格的统一视觉契约：圆角卡片外框、定宽布局、
 * 操作列右对齐贴边以及行内无填充幽灵操作按钮。
 */
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

const PAGES = join(process.cwd(), 'app', 'src', 'pages') // 页面源码目录
/** Vue 单文件组件模板 AST 根节点类型。 */
type TemplateAst = NonNullable<
  NonNullable<ReturnType<typeof parse>['descriptor']['template']>['ast']
>
/** 模板 AST 子节点联合类型。 */
type TemplateNode = TemplateAst['children'][number]
/** 模板 AST 元素节点类型。 */
type TemplateElement = Extract<TemplateNode, { tag: string }>

const MATRIX_EXCEPTION = 'Modeling/Canvas/components/MatrixTable.vue' // 免卡片包裹的矩阵表格路径

/**
 * 读取模板元素的静态属性值。
 * @param node 模板元素节点
 * @param name 属性名
 */
function attribute(node: TemplateElement, name: string): string | undefined {
  const prop = node.props.find((entry) => entry.name === name)
  return prop && 'value' in prop ? prop.value?.content : undefined
}

/**
 * 读取模板元素的动态绑定表达式源码。
 * @param node 模板元素节点
 * @param name 绑定的属性名
 */
function boundProp(node: TemplateElement, name: string): string | undefined {
  const prop = node.props.find(
    (entry) =>
      entry.name === 'bind' &&
      'arg' in entry &&
      entry.arg &&
      'isStatic' in entry.arg &&
      entry.arg.isStatic &&
      entry.arg.content === name,
  )
  return prop && 'exp' in prop && prop.exp ? prop.exp.loc.source : undefined
}

/**
 * 判断模板元素是否为指定名称的具名插槽模板。
 * @param node 模板元素节点
 * @param name 目标插槽名
 */
function matchesSlot(node: TemplateElement, name: string): boolean {
  return (
    node.tag === 'template' &&
    node.props.some(
      (prop) =>
        prop.name === 'slot' &&
        'arg' in prop &&
        prop.arg &&
        'isStatic' in prop.arg &&
        prop.arg.isStatic &&
        prop.arg.content === name,
    )
  )
}

/**
 * 深度遍历模板元素并附带其祖先元素链。
 * @param nodes 待遍历的模板节点列表
 * @param ancestors 当前祖先元素列表
 */
function* walk(
  nodes: readonly TemplateNode[],
  ancestors: readonly TemplateElement[] = [],
): Generator<{ node: TemplateElement; ancestors: readonly TemplateElement[] }> {
  for (const node of nodes) {
    if (!('tag' in node)) continue
    yield { node, ancestors }
    yield* walk(node.children, [...ancestors, node])
  }
}

/** 返回页面目录下排序后的所有 Vue 文件相对路径。 */
function vueFiles(): string[] {
  return globSync('**/*.vue', { cwd: PAGES }).sort()
}

/** 校验全仓业务表格的统一视觉契约。 */
describe('全仓表格样式统一契约', () => {
  /** 校验 DtDataView 未关闭卡片外框。 */
  it('DtDataView 一律保留圆角描边卡片外框，不关闭 tableCard', () => {
    const offenders = vueFiles().filter((file) =>
      /\btableCard\s*:\s*false\b/.test(readFileSync(join(PAGES, file), 'utf8')),
    )
    expect(offenders).toEqual([])
  })

  /** 校验 DtDataView 未误传顶层 fill 且启用了定宽布局。 */
  it('DtDataView 不在顶层误传 :fill，且统一开启 fixedLayout', () => {
    const topLevelFill: string[] = []
    const unfixed: string[] = []
    for (const file of vueFiles()) {
      const source = readFileSync(join(PAGES, file), 'utf8')
      if (!source.includes('<DtDataView')) continue
      const ast = parse(source).descriptor.template?.ast
      if (!ast) continue
      for (const { node } of walk(ast.children)) {
        if (node.tag !== 'DtDataView') continue
        if (boundProp(node, 'fill') !== undefined) topLevelFill.push(file)
        const layoutExpr = boundProp(node, 'layout') ?? ''
        const inlineFixed = /\bfixedLayout\s*:\s*true\b/.test(layoutExpr)
        const scriptFixed = /\bfixedLayout\s*:\s*true\b/.test(source)
        if (!inlineFixed && !scriptFixed) unfixed.push(file)
      }
    }
    expect(topLevelFill).toEqual([])
    expect(unfixed).toEqual([])
  })

  /** 校验独立使用的 DtTable 均被无内边距 DtCard 包裹。 */
  it('独立使用的 DtTable 一律包在无内边距 DtCard 外框中', () => {
    const bare: string[] = []
    for (const file of vueFiles()) {
      if (file === MATRIX_EXCEPTION) continue
      const source = readFileSync(join(PAGES, file), 'utf8')
      if (!source.includes('<DtTable')) continue
      const ast = parse(source).descriptor.template?.ast
      if (!ast) continue
      for (const { node, ancestors } of walk(ast.children)) {
        if (node.tag !== 'DtTable') continue
        const framed = ancestors.some(
          (ancestor) =>
            ancestor.tag === 'DtCard' &&
            attribute(ancestor, 'padding') === 'none',
        )
        if (!framed) bare.push(file)
      }
    }
    expect(bare).toEqual([])
  })

  /** 校验表格操作列右对齐并声明 actions 卡片标记。 */
  it('表格操作列统一右对齐并声明 card: actions 以启用贴右分隔线', () => {
    const files = globSync('**/*.{vue,ts}', { cwd: PAGES }).sort()
    const offenders: string[] = []
    for (const file of files) {
      const source = readFileSync(join(PAGES, file), 'utf8')
      for (const match of source.matchAll(
        /\{[^{}]*\bkey:\s*['"]actions['"][^{}]*\}/g,
      )) {
        const block = match[0]
        if (
          !/\balign:\s*['"]right['"]/.test(block) ||
          !/\bcard:\s*['"]actions['"]/.test(block)
        ) {
          offenders.push(`${file}: ${block.replace(/\s+/g, ' ')}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  /** 校验表格操作列按钮不使用填充风格变体。 */
  it('表格操作列按钮使用无底色幽灵样式，不出现 soft 或 solid 填充块', () => {
    const offenders: string[] = []
    for (const file of vueFiles()) {
      const source = readFileSync(join(PAGES, file), 'utf8')
      const ast = parse(source).descriptor.template?.ast
      if (!ast) continue
      for (const { node, ancestors } of walk(ast.children)) {
        const inActionsCell = ancestors.some((item) =>
          matchesSlot(item, 'cell-actions'),
        )
        if (!inActionsCell) continue
        if (node.tag !== 'DtButton' && node.tag !== 'DtIconButton') continue
        const variant = attribute(node, 'variant')
        if (variant === 'soft' || variant === 'solid') {
          offenders.push(`${file}: <${node.tag} variant="${variant}">`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
