/** @fileoverview 将台账公式校验返回的记号树渲染为 LaTeX 表达式及变量提示映射。 */
import {
  aggregateLatex,
  columnText,
  type VariablePrinter,
  casesLatex,
  functionLatex,
  mathOperator,
  numberLatex,
} from '@/features/dataset-formula/ledgerLatex'
import { mathText } from '@/utils/mathText'
import {
  asNode,
  nodeKind,
  nodeText,
  nodeNumber,
  hasNodeList,
  nodeSlots,
  type NotationNode,
} from './notationTree'

const MAX_DEPTH = 256 // 最大渲染深度
const MAX_NODES = 4096 // 最大节点处理数
/** 节点渲染函数类型。 */
type Render = (value: unknown) => string

/**
 * 渲染列引用节点并记录其提示信息。
 * @param node 列引用节点
 * @param hints 变量提示映射
 * @param variable 变量渲染函数
 */
function reference(
  node: NotationNode,
  hints: Map<string, string>,
  variable: VariablePrinter,
): string {
  const external = nodeKind(node) === 'ext'
  const key = nodeText(node, 'key')
  const unit = nodeText(node, 'unit')
  const name = nodeText(node, 'name') || key
  const table = nodeText(node, 'table_code')
  const label = external ? `${nodeText(node, 'table') || table}·${name}` : name
  const title = `{${external ? table + '.' : ''}${key}}${unit ? '（' + unit + '）' : ''}`
  if (!name || (external && !table)) return '?'
  addHint(hints, label, title)
  return variable(label, title)
}

/**
 * 记录或合并变量标签对应的提示文本。
 * @param hints 变量提示映射
 * @param label 变量展示标签
 * @param title 变量提示文本
 */
function addHint(hints: Map<string, string>, label: string, title: string) {
  const previous = hints.get(label)
  hints.set(
    label,
    previous && previous !== title ? previous + ' / ' + title : title,
  )
}

/**
 * 渲染包含子列表的公式记号节点。
 * @param node 列表型记号节点
 * @param render 子节点渲染函数
 */
function listLatex(node: NotationNode, render: Render): string {
  const kind = nodeKind(node)
  const field = kind === 'cases' ? 'arms' : 'args'
  if (!hasNodeList(node, field)) return '?'
  const args = nodeSlots(node, field).map((slot) => render(slot.node))
  if (kind === 'cases') return casesLatex(args, render(node['else']))
  if (kind === 'logic')
    return args.join(' ' + mathOperator(nodeText(node, 'op')) + ' ') || '?'
  const name = nodeText(node, 'name')
  return name ? functionLatex(name, args) : '?'
}

/**
 * 渲染单目或包装型公式记号节点。
 * @param node 单目记号节点
 * @param render 子节点渲染函数
 */
function unaryLatex(node: NotationNode, render: Render): string {
  const body = render(node['x'])
  switch (nodeKind(node)) {
    case 'paren':
      return `\\left(${body}\\right)`
    case 'sqrt':
      return `\\sqrt{${body}}`
    case 'neg':
      return '-' + body
    case 'not':
      return '\\text{非}\\, ' + body
    case 'agg':
      return aggregateLatex(
        nodeText(node, 'sym') || '?',
        mathText(nodeText(node, 'label') || '?'),
        body,
      )
    case 'prev': {
      const n = nodeNumber(node, 'n', 1)
      return mathText(n === 1 ? '上一条的' : `上第 ${n} 条的`) + '\\,' + body
    }
    default:
      return '?'
  }
}

/**
 * 渲染运算与分支型公式记号节点。
 * @param node 运算记号节点
 * @param render 子节点渲染函数
 */
function operation(node: NotationNode, render: Render): string {
  switch (nodeKind(node)) {
    case 'bin':
      return binary(node, render)
    case 'cmp':
      return `${render(node['l'])} ${mathOperator(nodeText(node, 'op'))} ${render(node['r'])}`
    case 'frac':
      return `\\frac{${render(node['num'])}}{${render(node['den'])}}`
    case 'pow': {
      const base = render(node['base'])
      const grouped =
        nodeKind(node['base']) === 'pow' ? `\\left(${base}\\right)` : base
      return `{${grouped}}^{${render(node['exp'])}}`
    }
    case 'arm':
      return `${render(node['then'])} & \\text{若}\\; ${render(node['cond'])}`
    default:
      return unaryLatex(node, render)
  }
}

/**
 * 渲染二元运算链节点。
 * @param node 二元运算节点
 * @param render 子节点渲染函数
 */
function binary(node: NotationNode, render: Render): string {
  const tail: NotationNode[] = []
  let cursor: NotationNode | null = node
  while (cursor && nodeKind(cursor) === 'bin') {
    if (tail.length >= MAX_NODES) throw new RangeError()
    tail.push(cursor)
    cursor = asNode(cursor['l'])
  }
  return [
    render(cursor),
    ...tail
      .reverse()
      .map(
        (item) => mathOperator(nodeText(item, 'op')) + ' ' + render(item['r']),
      ),
  ].join(' ')
}

/**
 * 判断渲染深度或剩余节点预算是否越界。
 * @param depth 当前递归深度
 * @param remaining 剩余节点预算
 */
function outsideBudget(depth: number, remaining: number): boolean {
  return depth > MAX_DEPTH || remaining < 0
}

/**
 * 将记号树转换为 LaTeX 字符串及变量提示映射；无法渲染时 latex 为 null。
 * @param value 记号树根值
 * @param variable 变量渲染函数
 */
export function notationLatex(
  value: unknown,
  variable: VariablePrinter = columnText,
) {
  const hints = new Map<string, string>()
  let remaining = MAX_NODES
  /**
   * 渲染单个记号节点并检查预算。
   * @param raw 原始节点值
   * @param depth 当前深度
   */
  function visit(raw: unknown, depth: number): string {
    const node = asNode(raw)
    if (!node) return '?'
    if (outsideBudget(depth, --remaining)) throw new RangeError()
    /**
     * 渲染下一层子节点。
     * @param child 子节点值
     */
    const render: Render = (child) => visit(child, depth + 1)
    switch (nodeKind(node)) {
      case 'col':
      case 'ext':
        return reference(node, hints, variable)
      case 'num':
        return numberLatex(nodeText(node, 'v'))
      case 'text':
        return mathText(`「${nodeText(node, 'v')}」`)
      case 'fn':
      case 'cases':
      case 'logic':
        return listLatex(node, render)
      default:
        return operation(node, render)
    }
  }
  try {
    return { latex: visit(value, 0), hints }
  } catch {
    return { latex: null, hints }
  }
}
