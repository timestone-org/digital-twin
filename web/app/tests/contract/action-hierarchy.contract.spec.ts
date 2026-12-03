/** @fileoverview 弹窗取消与页面顶栏新增动作的视觉约定。 */
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

const SRC = join(process.cwd(), 'app', 'src')
type TemplateAst = NonNullable<
  NonNullable<ReturnType<typeof parse>['descriptor']['template']>['ast']
>
type TemplateNode = TemplateAst['children'][number]
type TemplateElement = Extract<TemplateNode, { tag: string }>

function attribute(node: TemplateElement, name: string): string | undefined {
  const prop = node.props.find((entry) => entry.name === name)
  return prop && 'value' in prop ? prop.value?.content : undefined
}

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

describe('公共操作层级', () => {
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
