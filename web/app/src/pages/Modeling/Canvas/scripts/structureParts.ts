/** @fileoverview 将模型结构报告块转换为重要性、区间、部分依赖、碎石图、载荷矩阵与代表树视图数据。 */
import type { BarListItem } from './barList'
import type { BlockNote } from './blockNotes'
import { notesOf, sortedNotes } from './blockNotes'
import { grouped, niceNumber, percentText } from './numbers'
import type { PdpCurve } from './reportBlocks'
import { recordOf, structureOf } from './reportBlocks'

/** 通用报告对象字典。 */
type Item = Record<string, unknown>

export const MAX_IMPORTANCES = 60 // 特征重要性展示上限
export const MAX_RANGES = 60 // 训练取值区间展示上限
export const MAX_TREE_NODES = 31 // 代表树节点展示上限
export const MAX_PDP = 10 // 部分依赖曲线展示上限
export const MAX_LOADING_WIDTH = 20 // 载荷矩阵列展示上限
export const MAX_EXPLAINED = 20 // 解释方差主成分展示上限

const ENOUGH = 0.8 // 碎石图累计解释方差参考线阈值

const CELL = 16 // 载荷单元格尺寸（SVG 单位）
const LABEL_WIDTH = 68 // 载荷行标签区域宽度
const HEAD_HEIGHT = 44 // 载荷列标签区域高度
const PAD = 6 // 载荷画幅底部边距
const RIGHT_PAD = 44 // 载荷画幅右侧留白
const NAME_CHARS = 8 // 行列短名称最大字符数

/**
 * 将未知值安全读取为字符串。
 * @param value 原始值
 */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 将未知值安全读取为有限数值。
 * @param value 原始值
 */
function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 将未知值安全读取为计数数值，无效时返回 0。
 * @param value 原始值
 */
function countOf(value: unknown): number {
  return numberOf(value) ?? 0
}

/**
 * 将未知值安全读取为数组。
 * @param value 原始值
 */
function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 将未知数组转换为字符串数组。
 * @param value 原始值
 */
function textsOf(value: unknown): string[] {
  return listOf(value).map((one) => textOf(one))
}

/**
 * 提取未知数组中的有限数值列表。
 * @param value 原始值
 */
function numbersOf(value: unknown): number[] {
  const kept: number[] = []
  for (const one of listOf(value)) {
    const found = numberOf(one)
    if (found !== null) kept.push(found)
  }
  return kept
}

/**
 * 生成达到展示上限时的截断提示。
 * @param count 当前获取项数
 * @param limit 展示上限
 * @param what 展示内容名称
 */
export function capNote(count: number, limit: number, what: string): string {
  return count < limit
    ? ''
    : `${what}已达到 ${limit} 项的展示上限，部分结果可能未包含在摘要中。`
}

/**
 * 提取并排序报告块上的提示信息。
 * @param payload 报告块载荷
 */
export function blockNotes(payload: Item): BlockNote[] {
  return sortedNotes(notesOf(payload))
}

/**
 * 按最大字符数截断显示名称。
 * @param name 原始名称
 */
function shortName(name: string): string {
  const glyphs = [...name]
  return glyphs.length <= NAME_CHARS
    ? name
    : `${glyphs.slice(0, NAME_CHARS).join('')}…`
}

/**
 * 提取特征重要性条形图行数据。
 * @param payload 报告块载荷
 */
export function importanceRows(payload: Item): BarListItem[] {
  return structureOf(payload).importances.map((item) => ({
    name: textOf(item['key']) || textOf(item['name']),
    value: numberOf(item['value']),
    tone: 'primary',
  }))
}

/**
 * 提取特征训练取值区间条形图行数据。
 * @param payload 报告块载荷
 */
export function rangeRows(payload: Item): BarListItem[] {
  return structureOf(payload).ranges.map((item) => ({
    name: textOf(item['key']),
    low: numberOf(item['low']),
    high: numberOf(item['high']),
    tone: 'neutral',
  }))
}

/**
 * 生成特征重要性排行摘要文案。
 * @param rows 重要性条形图行列表
 */
export function importanceSummary(rows: readonly BarListItem[]): string {
  const known = rows.filter(
    (row): row is BarListItem & { value: number } =>
      typeof row.value === 'number',
  )
  const [top] = [...known].sort((one, two) => two.value - one.value)
  if (top === undefined) return `共 ${rows.length} 列，没有一列算得出重要性`
  const total = known.reduce((sum, row) => sum + Math.abs(row.value), 0)
  const share =
    total > 0
      ? `，占全部重要性的 ${percentText((Math.abs(top.value) / total) * 100)}`
      : ''
  return `共 ${rows.length} 列，最重要的是「${top.name}」${niceNumber(top.value)}${share}`
}

/**
 * 生成特征训练取值区间摘要文案。
 * @param rows 取值区间行列表
 */
export function rangeSummary(rows: readonly BarListItem[]): string {
  const [first] = rows
  if (first === undefined) return '暂无各特征的训练取值范围'
  const head = `${rows.length} 列各自的训练取值区间，例如「${first.name}」${niceNumber(first.low ?? null)} ~ ${niceNumber(first.high ?? null)}`
  return `${head}。输入超出训练范围时，树模型仍会返回对应叶节点的预测值，请谨慎解读。`
}

/** 部分依赖曲线面板视图数据。 */
export interface PdpPanel {
  readonly key: string
  readonly name: string
  readonly points: readonly (readonly [number, number])[]
  readonly summary: string
}

/**
 * 生成单条部分依赖曲线的摘要文案。
 * @param curve 部分依赖曲线数据
 */
function pdpSummary(curve: PdpCurve): string {
  const points = curve.points
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) {
    return `「${curve.key}」缺少采样点，无法绘制曲线。`
  }
  if (points.length === 1) {
    return `「${curve.key}」在训练集中的取值均为 ${niceNumber(first[0])}，无法绘制曲线。`
  }
  const heights = points.map((point) => point[1])
  const span = Math.max(...heights) - Math.min(...heights)
  return `「${curve.key}」从 ${niceNumber(first[0])} 走到 ${niceNumber(last[0])}，预测值随之从 ${niceNumber(first[1])} 变到 ${niceNumber(last[1])}，上下跨度 ${niceNumber(span)}`
}

/**
 * 提取所有部分依赖曲线面板数据。
 * @param payload 报告块载荷
 */
export function pdpPanels(payload: Item): PdpPanel[] {
  return structureOf(payload).pdp.map((curve, seat) => ({
    key: `${seat}:${curve.key}`,
    name: curve.key,
    points: curve.points,
    summary: pdpSummary(curve),
  }))
}

/** 解释方差碎石图视图数据。 */
export interface ExplainedView {
  readonly isBlank: boolean
  readonly rows: readonly BarListItem[]
  readonly curve: readonly (readonly [number, number])[]
  readonly enoughRule: number // 累计解释方差参考线位置
  readonly summary: string
}

/**
 * 获取或累加主成分的累计解释方差曲线。
 * @param payload 报告块载荷
 * @param shares 各主成分解释方差占比
 */
function cumulativeOf(payload: Item, shares: readonly number[]): number[] {
  const given = numbersOf(payload['cumulative'])
  if (given.length === shares.length) return given
  let running = 0
  return shares.map((share) => {
    running += share
    return running
  })
}

/**
 * 计算累计解释方差首次达到阈值的主成分数量，未达到返回 0。
 * @param cumulative 累计解释方差序列
 */
function enoughAt(cumulative: readonly number[]): number {
  const seat = cumulative.findIndex((value) => value >= ENOUGH)
  return seat < 0 ? 0 : seat + 1
}

/**
 * 构建解释方差与碎石图视图数据。
 * @param payload 报告块载荷
 */
export function explainedView(payload: Item): ExplainedView {
  const shares = structureOf(payload).explained
  const names = textsOf(payload['loading_rows'])
  const cumulative = cumulativeOf(payload, shares)
  const enough = enoughAt(cumulative)
  const last = cumulative[cumulative.length - 1]
  const covered = last === undefined ? '—' : percentText(last * 100)
  const reach =
    enough === 0
      ? `${shares.length} 个主成分的累计解释方差比例为 ${covered}，低于 80%`
      : `前 ${enough} 个主成分的累计解释方差比例达到 80%，全部 ${shares.length} 个主成分合计为 ${covered}`
  return {
    isBlank: shares.length === 0,
    rows: shares.map((share, seat) => ({
      name: names[seat] ?? `第 ${seat + 1} 主成分`,
      value: share,
      tone: 'primary',
    })),
    curve: [
      [0, 0],
      ...cumulative.map((value, seat): [number, number] => [seat + 1, value]),
    ],
    enoughRule: ENOUGH,
    summary:
      shares.length === 0
        ? '未提供解释方差数据，无法绘制碎石图。'
        : `各主成分的解释方差比例（0–1）。${reach}`,
  }
}

/** 载荷矩阵单个单元格视图数据。 */
export interface LoadingCell {
  readonly key: string
  readonly left: number
  readonly top: number
  readonly size: number
  readonly isNegative: boolean
  readonly hint: string
}

/** 载荷矩阵坐标轴标签视图数据。 */
interface LoadingLabel {
  readonly key: string
  readonly text: string
  readonly full: string
  readonly x: number
  readonly y: number
}

/** 载荷矩阵热力格视图数据。 */
export interface LoadingsView {
  readonly isBlank: boolean
  readonly viewBox: string
  readonly rowLabels: readonly LoadingLabel[]
  readonly columnLabels: readonly LoadingLabel[]
  readonly cells: readonly LoadingCell[]
  readonly isCut: boolean
  readonly cutNote: string
  readonly summary: string
}

// 空载荷矩阵占位视图
const BLANK_LOADINGS: LoadingsView = {
  isBlank: true,
  viewBox: '0 0 1 1',
  rowLabels: [],
  columnLabels: [],
  cells: [],
  isCut: false,
  cutNote: '',
  summary: '暂无载荷矩阵',
}

/**
 * 获取载荷矩阵指定行的展示名称。
 * @param names 行名列表
 * @param seat 行索引
 */
function rowName(names: readonly string[], seat: number): string {
  return names[seat] ?? `第 ${seat + 1} 主成分`
}

/**
 * 获取载荷矩阵指定列的展示名称。
 * @param names 列名列表
 * @param seat 列索引
 */
function columnName(names: readonly string[], seat: number): string {
  return names[seat] ?? `第 ${seat + 1} 列`
}

/** 载荷矩阵绝对值峰值描述。 */
interface Peak {
  readonly size: number
  readonly text: string
}

/**
 * 查找载荷矩阵中绝对值最大的项及其描述。
 * @param loadings 载荷二维数组
 * @param rows 行名列表
 * @param columns 列名列表
 */
function peakOf(
  loadings: readonly (readonly number[])[],
  rows: readonly string[],
  columns: readonly string[],
): Peak {
  let size = 0
  let text = ''
  for (const [top, row] of loadings.entries()) {
    for (const [left, value] of row.entries()) {
      if (Math.abs(value) <= size) continue
      size = Math.abs(value)
      text = `「${rowName(rows, top)} × ${columnName(columns, left)}」${niceNumber(value)}`
    }
  }
  return { size, text }
}

/**
 * 生成载荷矩阵全部单元格的几何与提示数据。
 * @param loadings 载荷二维数组
 * @param names 行列名集合
 * @param peak 矩阵最大绝对值
 */
function cellsOf(
  loadings: readonly (readonly number[])[],
  names: { rows: readonly string[]; columns: readonly string[] },
  peak: number,
): LoadingCell[] {
  const made: LoadingCell[] = []
  for (const [top, row] of loadings.entries()) {
    for (const [left, value] of row.entries()) {
      const share = peak > 0 ? Math.sqrt(Math.abs(value) / peak) : 0
      const size = (CELL - 3) * share
      made.push({
        key: `${top}:${left}`,
        left: LABEL_WIDTH + left * CELL + (CELL - size) / 2,
        top: HEAD_HEIGHT + top * CELL + (CELL - size) / 2,
        size,
        isNegative: value < 0,
        hint: `${rowName(names.rows, top)} × ${columnName(names.columns, left)}：${niceNumber(value)}`,
      })
    }
  }
  return made
}

/**
 * 构建载荷矩阵图表视图数据。
 * @param payload 报告块载荷
 */
export function loadingsView(payload: Item): LoadingsView {
  const loadings = structureOf(payload).loadings
  const width = Math.max(0, ...loadings.map((row) => row.length))
  if (loadings.length === 0 || width === 0) return BLANK_LOADINGS
  const names = {
    rows: textsOf(payload['loading_rows']),
    columns: textsOf(payload['loading_columns']),
  }
  const peak = peakOf(loadings, names.rows, names.columns)
  const isCut = payload['is_loadings_cut'] === true
  return {
    isBlank: false,
    viewBox: `0 0 ${LABEL_WIDTH + width * CELL + RIGHT_PAD} ${HEAD_HEIGHT + loadings.length * CELL + PAD}`,
    rowLabels: loadings.map((_, seat) => ({
      key: `r${seat}`,
      text: shortName(rowName(names.rows, seat)),
      full: rowName(names.rows, seat),
      x: LABEL_WIDTH - 6,
      y: HEAD_HEIGHT + seat * CELL + CELL / 2 + 2.5,
    })),
    columnLabels: Array.from({ length: width }, (_, seat) => ({
      key: `c${seat}`,
      text: shortName(columnName(names.columns, seat)),
      full: columnName(names.columns, seat),
      x: LABEL_WIDTH + seat * CELL + CELL / 2,
      y: HEAD_HEIGHT - 5,
    })),
    cells: cellsOf(loadings, names, peak.size),
    isCut,
    cutNote: isCut
      ? `载荷矩阵已截断，仅显示前 ${loadings.length} 行 × ${width} 列`
      : '',
    summary:
      peak.size === 0
        ? `${loadings.length} 行 × ${width} 列的载荷均为零，无可显示的载荷标记。`
        : `矩阵共 ${loadings.length} 行 × ${width} 列。方块面积表示载荷绝对值，空心方块表示负载荷。绝对值最大项为 ${peak.text}。`,
  }
}

/** 代表树原始节点数据。 */
interface TreeNode {
  readonly id: number
  readonly parent: number
  readonly branch: string
  readonly key: string
  readonly threshold: number | null
  readonly value: number | null
  readonly samples: number
  readonly isLeaf: boolean
}

/** 代表树层级分支视图节点。 */
export interface TreeBranch {
  readonly key: string
  readonly condition: string // 进入该分支的条件描述，根节点为空串
  readonly text: string
  readonly children: readonly TreeBranch[]
}

/** 代表树整体视图数据。 */
export interface TreeView {
  readonly isBlank: boolean
  readonly depth: number
  readonly count: number
  readonly roots: readonly TreeBranch[]
  readonly cutNote: string
  readonly summary: string
}

// 空代表树占位视图
const BLANK_TREE: TreeView = {
  isBlank: true,
  depth: 0,
  count: 0,
  roots: [],
  cutNote: '',
  summary: '暂无代表树数据',
}

/**
 * 将原始字典解析为代表树节点对象。
 * @param raw 原始节点字典
 */
function nodeOf(raw: Item): TreeNode {
  return {
    id: countOf(raw['id']),
    parent: numberOf(raw['parent']) ?? -1,
    branch: textOf(raw['branch']),
    key: textOf(raw['key']),
    threshold: numberOf(raw['threshold']),
    value: numberOf(raw['value']),
    samples: countOf(raw['samples']),
    isLeaf: raw['is_leaf'] === true,
  }
}

/**
 * 根据父节点切分信息生成分支条件文本。
 * @param parent 父节点定义
 * @param branch 分支方向标识
 */
function conditionOf(parent: TreeNode | undefined, branch: string): string {
  if (parent === undefined || parent.key === '' || parent.threshold === null) {
    return branch === '' ? '' : '（无法解析切分条件）'
  }
  const sign = branch === 'low' ? '≤' : '>'
  return `${parent.key} ${sign} ${niceNumber(parent.threshold)}`
}

/**
 * 生成代表树节点的展示文案。
 * @param node 树节点定义
 */
function nodeText(node: TreeNode): string {
  const rows = `${grouped(node.samples)} 行`
  if (node.isLeaf) return `预测 ${niceNumber(node.value)} · ${rows}`
  return node.key === ''
    ? `再切一层 · ${rows}`
    : `再按「${node.key}」切 · ${rows}`
}

/**
 * 构造单个节点及其后代的分支视图。
 * @param node 当前节点
 * @param kids 父节点到子节点列表的映射
 * @param parent 父节点
 * @param seen 已访问节点编号集合
 */
function branchOf(
  node: TreeNode,
  kids: Map<number, TreeNode[]>,
  parent: TreeNode | undefined,
  seen: Set<number>,
): TreeBranch {
  seen.add(node.id)
  const mine = (kids.get(node.id) ?? []).filter((one) => !seen.has(one.id))
  return {
    key: `n${node.id}`,
    condition: conditionOf(parent, node.branch),
    text: nodeText(node),
    children: mine.map((one) => branchOf(one, kids, node, seen)),
  }
}

/**
 * 构建有效父节点编号到直接子节点列表的映射。
 * @param nodes 树节点列表
 * @param seats 全部有效节点编号集合
 */
function kidsOf(
  nodes: readonly TreeNode[],
  seats: ReadonlySet<number>,
): Map<number, TreeNode[]> {
  const kids = new Map<number, TreeNode[]>()
  for (const node of nodes) {
    if (!seats.has(node.parent) || node.parent === node.id) continue
    kids.set(node.parent, [...(kids.get(node.parent) ?? []), node])
  }
  return kids
}

/**
 * 生成代表树结构摘要文案。
 * @param root 根节点
 * @param count 节点总数
 */
function treeSummary(root: TreeNode | undefined, count: number): string {
  if (root === undefined) return '代表树中没有节点'
  if (root.isLeaf || root.key === '' || root.threshold === null) {
    return `代表树仅含一个节点，${nodeText(root)}`
  }
  return `共 ${count} 个节点。根节点按「${root.key}」的阈值 ${niceNumber(root.threshold)} 将 ${grouped(root.samples)} 行样本划分为两个分支。`
}

/**
 * 构建代表树层级视图数据。
 * @param payload 报告块载荷
 */
export function treeView(payload: Item): TreeView {
  const raw = structureOf(payload).tree
  if (raw === null) return BLANK_TREE
  const nodes = listOf(raw['nodes']).map((one) => nodeOf(recordOf(one)))
  if (nodes.length === 0) return BLANK_TREE
  const seats = new Set(nodes.map((one) => one.id))
  const owner = new Map<number, TreeNode>(nodes.map((one) => [one.id, one]))
  const kids = kidsOf(nodes, seats)
  const seen = new Set<number>()
  const heads = nodes.filter((one) => !seats.has(one.parent))
  const roots = heads.map((one) => branchOf(one, kids, undefined, seen))
  for (const node of nodes) {
    if (seen.has(node.id)) continue
    roots.push(branchOf(node, kids, owner.get(node.parent), seen))
  }
  const count = nodes.length
  return {
    isBlank: false,
    depth: countOf(raw['depth']),
    count,
    roots,
    cutNote:
      count >= MAX_TREE_NODES
        ? `已达到 ${MAX_TREE_NODES} 个节点的展示上限，更深层节点未包含在摘要中。`
        : '',
    summary: treeSummary(heads[0] ?? nodes[0], count),
  }
}
