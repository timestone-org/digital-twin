/** @fileoverview 信息牌原生 DOM 构建与字段渲染更新模块。 */
import type {
  TwinPanel,
  TwinPanelField,
  TwinPanelStyle,
  TwinPanelValues,
  TwinValueState,
} from '@dt/twin-config'
import {
  formatValueText,
  panelFieldRatio,
  panelFieldTone,
  panelFieldState,
  panelKindUsesState,
  panelKindUsesSeries,
  toFiniteNumber,
} from '@dt/twin-config'

import { createMiniBars, createSparkline, type PanelChart } from './panelChart'

export const NO_VALUE_TEXT = '—' // 无读数且无静态文案时的占位文本

const STALE_HINT = '数据可能过期' // 陈旧读数的提示文案

const BASE_FONT_PX = 11 // 信息牌基准字号（像素）

const DELTA_MARKS = { up: '▲', down: '▼', flat: '—' } as const // 升降角标符号映射

/** 信息牌单个字段对应的 DOM 节点与增量状态。 */
export interface PanelFieldView {
  field: TwinPanelField
  /** 字段实时值索引键。 */
  valueKey: string
  /** 字段行根元素。 */
  row: HTMLElement
  /** 字段值文本节点。 */
  valueEl: HTMLElement
  /** 独立单位文本节点。 */
  unitEl: HTMLElement | null
  /** 迷你图表实例。 */
  chart: PanelChart | null
  /** 升降角标节点。 */
  deltaEl: HTMLElement | null
  /** 上一次有效的数值读数。 */
  last: number | null
  /** 上一次渲染的原始读数值。 */
  lastRaw: unknown
}

const UNPAINTED: unique symbol = Symbol('unpainted') // 尚未渲染过读数的哨兵标识

/** 已构建完成的信息牌节点集合。 */
export interface PanelCard {
  /** 信息牌挂载根容器。 */
  mount: HTMLElement
  /** 信息牌卡片本体元素。 */
  card: HTMLElement
  /** 信息牌各字段视图列表。 */
  fields: PanelFieldView[]
}

/**
 * 将颜色规格转换为可用于样式属性的值。
 * @param spec CSS 变量名或颜色值字符串
 */
function cssColor(spec: string): string {
  return spec.startsWith('--') ? `var(${spec})` : spec
}

/**
 * 将信息牌外观配置写入挂载容器的样式变量与数据属性。
 * @param mount 挂载根容器元素
 * @param panel 归一化后的信息牌配置
 */
function styleMount(mount: HTMLElement, panel: TwinPanel): void {
  const { style } = panel
  mount.style.setProperty('--tp-accent', cssColor(style.accent))
  mount.style.setProperty(
    '--tp-bg',
    style.background === ''
      ? 'var(--surface-overlay)'
      : cssColor(style.background),
  )
  mount.style.setProperty(
    '--tp-font-size',
    `${(BASE_FONT_PX * style.fontScale).toFixed(1)}px`,
  )
  if (style.width > 0) mount.style.setProperty('--tp-width', `${style.width}px`)
  if (style.height > 0) {
    mount.style.setProperty('--tp-height', `${style.height}px`)
  }
  mount.dataset.orient = style.orient
  if (style.pulse) mount.dataset.pulse = 'on'
  if (style.animate) mount.dataset.animate = 'on'
}

/**
 * 为卡片本体设置密度与列数属性。
 * @param card 卡片本体元素
 * @param style 信息牌样式配置
 */
function flagCard(card: HTMLElement, style: TwinPanelStyle): void {
  card.dataset.density = style.density
  card.dataset.columns = String(style.columns)
}

/** 构建信息牌背景外壳节点。 */
function buildShell(): HTMLElement {
  const shell = span('twin-panel__shell')
  shell.setAttribute('aria-hidden', 'true')
  return shell
}

/**
 * 构建信息牌的装饰层节点列表。
 * @param style 信息牌样式配置
 */
function buildDecor(style: TwinPanelStyle): HTMLElement[] {
  const decor: HTMLElement[] = []
  if (style.grid) decor.push(span('twin-panel__grid'))
  if (style.scan) decor.push(span('twin-panel__scan'))
  if (style.corners) decor.push(span('twin-panel__corners'))
  for (const item of decor) item.setAttribute('aria-hidden', 'true')
  return decor
}

/**
 * 创建带类名与可选文本的 `span` 元素。
 * @param className CSS 类名
 * @param text 可选文本内容
 */
function span(className: string, text = ''): HTMLElement {
  const el = document.createElement('span')
  el.className = className
  if (text !== '') {
    el.textContent = text
    el.title = text
  }
  return el
}

/**
 * 创建带类名的 `div` 元素。
 * @param className CSS 类名
 */
function div(className: string): HTMLElement {
  const el = document.createElement('div')
  el.className = className
  return el
}

/**
 * 构建信息牌页眉区域，标题与副标题均为空时返回 `null`。
 * @param panel 归一化后的信息牌配置
 */
function buildHead(panel: TwinPanel): HTMLElement | null {
  if (panel.name === '' && panel.subtitle === '') return null
  const head = div('twin-panel__head')
  if (panel.subtitle !== '') {
    head.append(span('twin-panel__eyebrow', panel.subtitle))
  }
  if (panel.name !== '') {
    const title = div('twin-panel__title')
    title.textContent = panel.name
    head.append(title)
  }
  return head
}

/**
 * 构建信息牌页脚区域，脚注为空时返回 `null`。
 * @param panel 归一化后的信息牌配置
 */
function buildFoot(panel: TwinPanel): HTMLElement | null {
  if (panel.footnote === '') return null
  const foot = div('twin-panel__foot')
  foot.append(span('twin-panel__note', panel.footnote))
  const ticks = div('twin-panel__ticks')
  for (let index = 0; index < 3; index += 1) {
    ticks.append(document.createElement('i'))
  }
  foot.append(ticks)
  return foot
}

/**
 * 生成字段的标签展示文本。
 * @param field 信息牌字段配置
 */
function labelText(field: TwinPanelField): string {
  if (field.kind !== 'hero' && field.kind !== 'gauge') return field.label
  return [field.prefix, field.label].filter((part) => part !== '').join(' ')
}

/**
 * 构建常规字段的标签与读数行。
 * @param field 信息牌字段配置
 */
function buildLine(field: TwinPanelField): {
  line: HTMLElement
  valueEl: HTMLElement
} {
  const line = div('twin-panel__line')
  line.append(span('twin-panel__label', labelText(field)))
  const valueEl = span('twin-panel__value', NO_VALUE_TEXT)
  line.append(valueEl)
  return { line, valueEl }
}

/**
 * 构建状态徽标类字段的节点结构。
 * @param field 信息牌字段配置
 */
function buildState(field: TwinPanelField): {
  row: HTMLElement
  valueEl: HTMLElement
} {
  const row = div('twin-panel__row')
  row.dataset.kind = field.kind
  row.setAttribute('role', 'status')
  const line = div('twin-panel__line')
  line.append(span('twin-panel__label', field.label))
  const badge = span('twin-panel__state')
  const mark = span('twin-panel__state-mark')
  mark.setAttribute('aria-hidden', 'true')
  const valueEl = span('twin-panel__state-text')
  badge.append(mark, valueEl)
  line.append(badge)
  row.append(line)
  return { row, valueEl }
}

/** 数值与单位分离展示的字段行结构。 */
interface SplitRow {
  row: HTMLElement
  valueEl: HTMLElement
  unitEl: HTMLElement
}

/**
 * 构建大字主指标字段的节点结构。
 * @param field 信息牌字段配置
 */
function buildHero(field: TwinPanelField): SplitRow {
  const row = div('twin-panel__row')
  row.dataset.kind = 'hero'
  row.append(span('twin-panel__label', labelText(field)))
  const stack = div('twin-panel__hero')
  const valueEl = span('twin-panel__num', NO_VALUE_TEXT)
  const unitEl = span('twin-panel__unit', field.unit)
  stack.append(valueEl, unitEl)
  row.append(stack)
  return { row, valueEl, unitEl }
}

/**
 * 构建环形仪表字段的节点结构。
 * @param field 信息牌字段配置
 */
function buildGauge(field: TwinPanelField): SplitRow {
  const row = div('twin-panel__row')
  row.dataset.kind = 'gauge'
  const ring = div('twin-panel__ring')
  const valueEl = span('twin-panel__num', NO_VALUE_TEXT)
  ring.append(valueEl)
  const meta = div('twin-panel__ring-meta')
  const unitEl = span('twin-panel__unit', field.unit)
  meta.append(span('twin-panel__label', labelText(field)), unitEl)
  row.append(ring, meta)
  return { row, valueEl, unitEl }
}

/**
 * 构建带可选附属图形的字段行节点。
 * @param field 信息牌字段配置
 * @param extra 可选附属图形元素
 */
function buildLined(
  field: TwinPanelField,
  extra: Element | null,
): { row: HTMLElement; valueEl: HTMLElement; deltaEl: HTMLElement | null } {
  const row = div('twin-panel__row')
  row.dataset.kind = field.kind
  const { line, valueEl } = buildLine(field)
  let deltaEl: HTMLElement | null = null
  if (field.kind === 'dot') {
    line.prepend(span('twin-panel__dot'))
  }
  if (field.kind === 'delta') {
    deltaEl = span('twin-panel__delta', DELTA_MARKS.flat)
    line.append(deltaEl)
  }
  row.append(line)
  if (extra !== null) row.append(extra)
  return { row, valueEl, deltaEl }
}

/** 构建进度条轨道节点。 */
function buildTrack(): HTMLElement {
  const track = div('twin-panel__track')
  track.append(document.createElement('i'))
  return track
}

/**
 * 根据字段类型创建对应的附属图形与迷你图实例。
 * @param field 信息牌字段配置
 */
function extraOf(field: TwinPanelField): {
  element: Element | null
  chart: PanelChart | null
} {
  if (field.kind === 'bar') return { element: buildTrack(), chart: null }
  if (field.kind === 'sparkline') {
    const chart = createSparkline()
    return { element: chart.el, chart }
  }
  if (field.kind === 'bars') {
    const chart = createMiniBars()
    return { element: chart.el, chart }
  }
  return { element: null, chart: null }
}

/**
 * 构建单个字段的完整视图对象。
 * @param panelId 所属信息牌标识
 * @param field 信息牌字段配置
 */
function buildFieldView(
  panelId: string,
  field: TwinPanelField,
): PanelFieldView {
  const valueKey = `${panelId}::${field.key}`
  const shared = {
    field,
    valueKey,
    chart: null,
    deltaEl: null,
    last: null,
    lastRaw: UNPAINTED,
  }
  if (panelKindUsesState(field.kind)) {
    return { ...shared, ...buildState(field), unitEl: null }
  }
  if (field.kind === 'hero') return { ...shared, ...buildHero(field) }
  if (field.kind === 'gauge') return { ...shared, ...buildGauge(field) }
  const { element, chart } = extraOf(field)
  return { ...shared, ...buildLined(field, element), unitEl: null, chart }
}

/**
 * 构建整张信息牌的原生 DOM 结构。
 * @param panel 归一化后的信息牌配置
 */
export function buildPanelCard(panel: TwinPanel): PanelCard {
  const mount = div('twin-panel-mount')
  styleMount(mount, panel)

  const card = div('twin-panel')
  card.classList.add(`twin-panel--${panel.style.variant}`)
  flagCard(card, panel.style)

  card.append(buildShell())
  const head = buildHead(panel)
  if (head !== null) card.append(head)
  const body = div('twin-panel__body')
  const fields = panel.fields.map((field) => {
    const view = buildFieldView(panel.id, field)
    body.append(view.row)
    return view
  })
  card.append(body)
  const foot = buildFoot(panel)
  if (foot !== null) card.append(foot)
  card.append(...buildDecor(panel.style))

  if (panel.style.orient !== 'center') {
    mount.append(div('twin-panel-lead'), div('twin-panel-anchor'))
  }
  mount.append(card)
  return { mount, card, fields }
}

/** 字段当前待展示的读数信息。 */
interface Reading {
  /** 格式化后的数值文本或占位文案。 */
  num: string
  /** 拼接前缀与单位后的完整展示文本。 */
  text: string
  unit: string
  /** 是否存在有效实时读数。 */
  live: boolean
  /** 有效实时读数的原始值。 */
  raw: unknown
  /** 已绑定槽位的取数状态。 */
  slotState: TwinValueState | undefined
  /** 当前读数是否处于陈旧状态。 */
  isStale: boolean
}

/**
 * 更新字段行上的槽位状态与陈旧标记属性。
 * @param row 字段行元素
 * @param slotState 槽位取数状态
 * @param isStale 是否为陈旧读数
 */
function paintSlotFlags(
  row: HTMLElement,
  slotState: TwinValueState | undefined,
  isStale: boolean,
): void {
  if (isStale) row.dataset.stale = 'on'
  else delete row.dataset.stale
  if (slotState === 'pending' || slotState === 'error') {
    row.dataset.slotState = slotState
  } else {
    delete row.dataset.slotState
  }
}

/**
 * 解析字段在当前值映射下对应的展示读数。
 * @param view 字段视图对象
 * @param values 信息牌字段实时值映射
 */
function readingOf(view: PanelFieldView, values: TwinPanelValues): Reading {
  const live = values[view.valueKey]
  const slotState = live?.state
  const unavailable = slotState === 'pending' || slotState === 'error'
  const numeric =
    live === undefined || unavailable
      ? ''
      : formatValueText(
          { prefix: '', unit: '', decimals: view.field.decimals },
          live.value,
        )
  const hasLive = numeric !== ''
  const fallback =
    slotState !== undefined || view.field.staticText === ''
      ? NO_VALUE_TEXT
      : view.field.staticText
  const num = hasLive ? numeric : fallback
  return {
    num,
    text: [view.field.prefix, num, view.field.unit]
      .filter((part) => part !== '')
      .join(' '),
    unit: view.field.unit,
    live: hasLive,
    raw: hasLive ? live?.value : undefined,
    slotState,
    isStale: hasLive && live?.isStale === true,
  }
}

/**
 * 根据读数更新字段行的语义色档属性。
 * @param view 字段视图对象
 * @param reading 解析后的读数信息
 */
function paintTone(view: PanelFieldView, reading: Reading): void {
  const tone = reading.live ? panelFieldTone(view.field, reading.raw) : null
  if (tone === null) delete view.row.dataset.tone
  else view.row.dataset.tone = tone
}

/**
 * 根据当前读数与上次有限值更新升降角标。
 * @param view 字段视图对象
 * @param reading 解析后的读数信息
 */
function paintDelta(view: PanelFieldView, reading: Reading): void {
  if (view.deltaEl === null) return
  const now = reading.live ? toFiniteNumber(reading.raw) : null
  const previous = view.last
  const direction =
    now === null || previous === null
      ? 'flat'
      : now > previous
        ? 'up'
        : now < previous
          ? 'down'
          : 'flat'
  view.deltaEl.dataset.dir = direction
  view.deltaEl.textContent = DELTA_MARKS[direction]
  if (now !== null) view.last = now
}

/**
 * 渲染状态类字段的徽标文本、语义属性与无障碍标签。
 * @param view 字段视图对象
 * @param values 信息牌字段实时值映射
 */
function paintState(view: PanelFieldView, values: TwinPanelValues): void {
  const live = values[view.valueKey]
  const unavailable = live?.state === 'pending' || live?.state === 'error'
  const state = panelFieldState(
    view.field.state,
    unavailable ? undefined : live?.value,
  )
  const isStale =
    !unavailable && state.state !== 'unknown' && live?.isStale === true
  view.row.dataset.state = state.state
  view.row.dataset.tone = state.tone
  view.valueEl.textContent = state.label
  view.valueEl.title = isStale ? `${state.label}（${STALE_HINT}）` : state.label
  view.row.setAttribute(
    'aria-label',
    isStale
      ? `${view.field.label}：${state.label}（${STALE_HINT}）`
      : `${view.field.label}：${state.label}`,
  )
  if (state.state === 'unknown') view.row.dataset.empty = 'on'
  else delete view.row.dataset.empty
  paintSlotFlags(view.row, live?.state, isStale)
}

/**
 * 使用最新值更新信息牌单个字段行的显示内容与视觉状态。
 * @param view 字段视图对象
 * @param values 信息牌字段实时值映射
 */
export function paintPanelField(
  view: PanelFieldView,
  values: TwinPanelValues,
): void {
  if (panelKindUsesState(view.field.kind)) {
    paintState(view, values)
    return
  }
  const reading = readingOf(view, values)
  view.valueEl.title = reading.isStale
    ? `${reading.text}（${STALE_HINT}）`
    : reading.text
  if (view.unitEl === null) {
    view.valueEl.textContent = reading.text
  } else {
    view.valueEl.textContent = reading.num
    view.unitEl.textContent = reading.unit
  }
  paintTone(view, reading)
  if (reading.live) delete view.row.dataset.empty
  else view.row.dataset.empty = 'on'
  paintSlotFlags(view.row, reading.slotState, reading.isStale)
  const ratio = reading.live ? panelFieldRatio(view.field, reading.raw) : null
  if (ratio === null) view.row.style.removeProperty('--tp-fill')
  else view.row.style.setProperty('--tp-fill', ratio.toFixed(3))
  if (Object.is(view.lastRaw, reading.raw)) return
  view.lastRaw = reading.raw
  if (panelKindUsesSeries(view.field.kind)) view.chart?.push(ratio)
  paintDelta(view, reading)
}
