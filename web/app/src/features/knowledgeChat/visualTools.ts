/**
 * @fileoverview 流程图与结构化数据图表客户端工具的执行校验与回执解析模块。
 */
import type { AssistantToolCall } from '@dt/contracts'
import { toRaw } from 'vue'
import { readObject, type RunnerStep } from '@/features/ai/turnLoop'
import { validateMermaidCode } from './mermaidRender'

export const RENDER_DIAGRAM = 'diagram.render' // 渲染流程图工具名
export const RENDER_CHART = 'chart.render' // 渲染数据图表工具名
export const VISUAL_TOOLS = [RENDER_DIAGRAM, RENDER_CHART] as const // 可视化客户端工具清单

const MAX_DIAGRAM_CHARS = 12_000 // 流程图源码最大字符数
const MAX_TITLE_CHARS = 120 // 可视化卡片标题最大字符数
const MAX_CATEGORIES = 200 // 图表类目轴最大条目数
const MAX_SERIES = 8 // 图表最大数据系列数
const CHART_TYPES = ['line', 'bar', 'line_bar', 'pie'] as const // 支持的图表类型列表
const SERIES_TYPES = ['line', 'bar'] as const // 支持的单系列图元类型列表

/** 支持的对话数据图表类型。 */
export type ChatChartType = (typeof CHART_TYPES)[number]

/** 支持的单条数据系列图元类型。 */
export type ChatSeriesType = (typeof SERIES_TYPES)[number]

/** 已校验的流程图卡片产物结构。 */
export interface DiagramArtifact {
  kind: 'diagram.mermaid.v1'
  title: string
  code: string
  diagram_type: string
}

/** 数据图表纵轴标题与单位配置。 */
export interface ChartYAxisSpec {
  name: string
  unit?: string | undefined
}

/** 数据图表中的单条数据系列配置。 */
export interface ChartSeriesSpec {
  name: string
  type?: ChatSeriesType | undefined
  unit?: string | undefined
  y_axis_index?: 0 | 1 | undefined
  values: (number | null)[]
}

/** 已校验的数据图表卡片产物结构。 */
export interface ChartArtifact {
  kind: 'chart.echarts.v1'
  title: string
  chart_type: ChatChartType
  categories: string[]
  series: ChartSeriesSpec[]
  y_axes?: ChartYAxisSpec[] | undefined
}

/**
 * 去除 Mermaid 源码首尾可能包裹的 Markdown 代码围栏。
 * @param raw 原始流程图代码文本
 */
function stripMermaidFence(raw: string): string {
  const trimmed = raw.trim()
  const match = /^```(?:mermaid)?\s*\n([\s\S]*?)\n?```$/i.exec(trimmed)
  return match?.[1] === undefined ? trimmed : match[1].trim()
}

/**
 * 校验并裁剪非空可视化卡片标题。
 * @param raw 原始标题字段值
 */
function requireTitle(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('请提供非空的图表标题 title')
  }
  return raw.trim().slice(0, MAX_TITLE_CHARS)
}

/**
 * 校验单条图表系列的数值数组长度与数值合法性。
 * @param raw 原始数值数组
 * @param expectedLen 期望的数据点个数
 * @param index 当前系列索引
 */
function parseValues(
  raw: unknown,
  expectedLen: number,
  index: number,
): (number | null)[] {
  if (!Array.isArray(raw) || raw.length !== expectedLen) {
    throw new Error(
      `series[${index}].values 长度必须与 categories 长度（${expectedLen}）一致，请修正后重调 chart.render`,
    )
  }
  const values: (number | null)[] = []
  for (const item of raw) {
    if (item === null) {
      values.push(null)
      continue
    }
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      throw new Error(
        `series[${index}].values 只能包含有限数字或 null，请修正后重调 chart.render`,
      )
    }
    values.push(item)
  }
  return values
}

/**
 * 校验可选的纵轴标题与单位配置数组。
 * @param raw 原始纵轴配置入参
 */
function parseYAxes(raw: unknown): ChartYAxisSpec[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 2) {
    throw new Error('y_axes 需为 1–2 个纵轴配置数组')
  }
  const axes: ChartYAxisSpec[] = []
  for (const item of raw) {
    const row = readObject(item)
    if (typeof row.name !== 'string' || row.name.trim() === '') {
      throw new Error('y_axes 每项必须包含非空 name')
    }
    const unit =
      typeof row.unit === 'string' && row.unit.trim() !== ''
        ? row.unit.trim()
        : undefined
    axes.push(
      unit === undefined
        ? { name: row.name.trim() }
        : { name: row.name.trim(), unit },
    )
  }
  return axes
}

/**
 * 校验图表工具参数并构造标准图表产物对象。
 * @param args 图表工具参数字典
 */
function parseChartArguments(args: Record<string, unknown>): ChartArtifact {
  const title = requireTitle(args.title)
  const chartType = CHART_TYPES.find((one) => one === args.chart_type)
  if (chartType === undefined) {
    throw new Error(
      `chart_type 无效，可选：${CHART_TYPES.join('、')}，请修正后重调 chart.render`,
    )
  }
  if (
    !Array.isArray(args.categories) ||
    args.categories.length === 0 ||
    args.categories.length > MAX_CATEGORIES
  ) {
    throw new Error(
      `categories 须为 1–${MAX_CATEGORIES} 项非空字符串数组，请修正后重调 chart.render`,
    )
  }
  const categories = args.categories.map((one) => String(one))
  if (
    !Array.isArray(args.series) ||
    args.series.length === 0 ||
    args.series.length > MAX_SERIES
  ) {
    throw new Error(
      `series 须包含 1–${MAX_SERIES} 条数据系列，请修正后重调 chart.render`,
    )
  }
  const yAxes = parseYAxes(args.y_axes)
  const series: ChartSeriesSpec[] = args.series.map((rawItem, index) => {
    const row = readObject(rawItem)
    if (typeof row.name !== 'string' || row.name.trim() === '') {
      throw new Error(`series[${index}].name 不能为空`)
    }
    const seriesType = SERIES_TYPES.find((one) => one === row.type)
    const unit =
      typeof row.unit === 'string' && row.unit.trim() !== ''
        ? row.unit.trim()
        : undefined
    const yAxisIndex: 0 | 1 | undefined =
      row.y_axis_index === 0 || row.y_axis_index === 1
        ? row.y_axis_index
        : undefined
    return {
      name: row.name.trim(),
      values: parseValues(row.values, categories.length, index),
      ...(seriesType === undefined ? {} : { type: seriesType }),
      ...(unit === undefined ? {} : { unit }),
      ...(yAxisIndex === undefined ? {} : { y_axis_index: yAxisIndex }),
    }
  })

  return {
    kind: 'chart.echarts.v1',
    title,
    chart_type: chartType,
    categories,
    series,
    ...(yAxes === undefined ? {} : { y_axes: yAxes }),
  }
}

/**
 * 执行流程图或数据图表客户端工具并返回校验后的序列化产物。
 * @param call 客户端工具调用载荷
 * @param signal 可选的请求取消信号
 */
export async function runVisualTool(
  call: AssistantToolCall,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  if (call.name === RENDER_DIAGRAM) {
    const title = requireTitle(call.arguments.title)
    const rawCode = call.arguments.code
    if (typeof rawCode !== 'string' || rawCode.trim().length < 5) {
      throw new Error('请提供完整的 Mermaid 源码 code')
    }
    const code = stripMermaidFence(rawCode)
    if (code.length > MAX_DIAGRAM_CHARS) {
      throw new Error(`Mermaid 代码过长（上限 ${MAX_DIAGRAM_CHARS} 字符）`)
    }
    try {
      const { diagramType } = await validateMermaidCode(code)
      signal?.throwIfAborted()
      const artifact: DiagramArtifact = {
        kind: 'diagram.mermaid.v1',
        title,
        code,
        diagram_type: diagramType,
      }
      return JSON.stringify(artifact)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Mermaid 语法校验未通过：${detail.slice(0, 260)}。` +
          '请检查：含 () : # >= 等符号的节点文字须用英文双引号包住，classDef 须放在图表声明之后，修正后重调。',
      )
    }
  }
  if (call.name === RENDER_CHART) {
    return JSON.stringify(parseChartArguments(call.arguments))
  }
  throw new Error('不支持这个可视化工具')
}

/**
 * 从工具回执文本解析并校验流程图卡片产物。
 * @param raw 原始工具回执载荷
 */
export function parseDiagramArtifact(raw: unknown): DiagramArtifact | null {
  if (typeof raw !== 'string' || raw.length > 20_000) return null
  try {
    const row = readObject(JSON.parse(raw))
    if (
      row.kind !== 'diagram.mermaid.v1' ||
      typeof row.title !== 'string' ||
      typeof row.code !== 'string' ||
      row.code.trim() === ''
    ) {
      return null
    }
    return {
      kind: 'diagram.mermaid.v1',
      title: row.title,
      code: row.code,
      diagram_type:
        typeof row.diagram_type === 'string' ? row.diagram_type : 'flowchart',
    }
  } catch {
    return null
  }
}

/**
 * 从工具回执文本解析并校验数据图表卡片产物。
 * @param raw 原始工具回执载荷
 */
export function parseChartArtifact(raw: unknown): ChartArtifact | null {
  if (typeof raw !== 'string' || raw.length > 40_000) return null
  try {
    const row = readObject(JSON.parse(raw))
    if (row.kind !== 'chart.echarts.v1') return null
    return parseChartArguments(row)
  } catch {
    return null
  }
}

/** 单个工具步骤的可视化产物解析缓存条目。 */
interface StepArtifactCache<T> {
  name: string
  state: RunnerStep['state']
  output: RunnerStep['output']
  value: T | null
}

const diagramStepCache = new WeakMap<
  RunnerStep,
  StepArtifactCache<DiagramArtifact>
>() // 按步骤对象缓存流程图产物解析结果
const chartStepCache = new WeakMap<
  RunnerStep,
  StepArtifactCache<ChartArtifact>
>() // 按步骤对象缓存数据图表产物解析结果

/**
 * 按步骤引用复用或重新解析可视化工具产物。
 * @param step 对话时间线中的工具执行步骤
 * @param cache 目标产物的弱引用缓存表
 * @param toolName 期望的工具名称
 * @param parse 原始回执解析函数
 */
function readCachedArtifact<T>(
  step: RunnerStep,
  cache: WeakMap<RunnerStep, StepArtifactCache<T>>,
  toolName: string,
  parse: (raw: unknown) => T | null,
): T | null {
  const rawStep = toRaw(step)
  const cached = cache.get(rawStep)
  if (
    cached !== undefined &&
    cached.name === step.name &&
    cached.state === step.state &&
    cached.output === step.output
  ) {
    return cached.value
  }
  const value =
    step.name === toolName && step.state === 'succeeded'
      ? parse(step.output)
      : null
  cache.set(rawStep, {
    name: step.name,
    state: step.state,
    output: step.output,
    value,
  })
  return value
}

/**
 * 提取成功执行步骤中的流程图产物。
 * @param step 对话时间线中的工具执行步骤
 */
export function diagramOfStep(step: RunnerStep): DiagramArtifact | null {
  return readCachedArtifact(
    step,
    diagramStepCache,
    RENDER_DIAGRAM,
    parseDiagramArtifact,
  )
}

/**
 * 提取成功执行步骤中的数据图表产物。
 * @param step 对话时间线中的工具执行步骤
 */
export function chartOfStep(step: RunnerStep): ChartArtifact | null {
  return readCachedArtifact(
    step,
    chartStepCache,
    RENDER_CHART,
    parseChartArtifact,
  )
}
