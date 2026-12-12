/** @fileoverview 将台账校验返回的记号树按原有节点关系排成 LaTeX。 */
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

const MAX_DEPTH = 256
const MAX_NODES = 4096
type Render = (value: unknown) => string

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

function addHint(hints: Map<string, string>, label: string, title: string) {
  const previous = hints.get(label)
  hints.set(
    label,
    previous && previous !== title ? previous + ' / ' + title : title,
  )
}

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

function binary(node: NotationNode, render: Render): string {
  // 连续加减在后端是左深树，按原顺序展开，不为每一项消耗一层调用栈。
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

function outsideBudget(depth: number, remaining: number): boolean {
  return depth > MAX_DEPTH || remaining < 0
}

export function notationLatex(
  value: unknown,
  variable: VariablePrinter = columnText,
) {
  const hints = new Map<string, string>()
  let remaining = MAX_NODES
  function visit(raw: unknown, depth: number): string {
    const node = asNode(raw)
    if (!node) return '?'
    if (outsideBudget(depth, --remaining)) throw new RangeError()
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
