/** @fileoverview 弹窗取消与页面顶栏新增动作的视觉约定。 */
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

const SRC = join(process.cwd(), 'app', 'src') // 前端应用源码目录
/** 单文件组件模板根节点类型。 */
type TemplateAst = NonNullable<
  NonNullable<ReturnType<typeof parse>['descriptor']['template']>['ast']
>
/** 模板抽象语法树子节点类型。 */
type TemplateNode = TemplateAst['children'][number]
/** 模板元素节点类型。 */
type TemplateElement = Extract<TemplateNode, { tag: string }>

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
 * 判断模板元素是否声明了指定的静态插槽。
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
 * 遍历收集指定插槽下的所有模板元素。
 * @param nodes 待遍历的模板节点列表
 * @param slot 目标插槽名
 * @param inSlot 当前是否已位于目标插槽内
 */
function* slotElements(
  nodes: readonly TemplateNode[],
  slot: string,
  inSlot = false,
): Generator<TemplateElement> {
  for (const node of nodes) {
    if (!('tag' in node)) continue
    const contained = inSlot || matchesSlot(node, slot)
    if (contained) yield node
    yield* slotElements(node.children, slot, contained)
  }
}

/**
 * 找出指定插槽中违反规则的组件文件列表。
 * @param slot 目标插槽名
 * @param violates 元素违规判断函数
 */
function offenders(
  slot: string,
  violates: (node: TemplateElement) => boolean,
): string[] {
  return globSync('**/*.vue', { cwd: SRC })
    .sort()
    .filter((file) => {
      const vue = readFileSync(join(SRC, file), 'utf8')
      const ast = parse(vue).descriptor.template?.ast
      return ast && [...slotElements(ast.children, slot)].some(violates)
    })
}

/** 校验公共操作按钮的层级与展示规范。 */
describe('公共操作层级', () => {
  /** 验证弹窗页脚取消按钮采用常规尺寸与中性幽灵样式。 */
  it('弹窗页脚的取消使用常规尺寸和中性幽灵按钮', () => {
    expect(
      offenders(
        'footer',
        (node) =>
          node.tag === 'DtButton' &&
          node.children.some((child) => child.loc.source.trim() === '取消') &&
          (attribute(node, 'intent') !== 'neutral' ||
            attribute(node, 'variant') !== 'ghost' ||
            !['md', undefined].includes(attribute(node, 'size'))),
      ),
    ).toEqual([])
  })

  /** 验证顶栏实心新增按钮展示可见文字。 */
  it('顶栏实心新增动作展示文字', () => {
    expect(
      offenders(
        'actions',
        (node) =>
          node.tag === 'DtIconButton' &&
          attribute(node, 'variant') === 'solid' &&
          attribute(node, 'icon') === 'plus' &&
          /^(新建|新增)/.test(attribute(node, 'label') ?? ''),
      ),
    ).toEqual([])
  })
})
