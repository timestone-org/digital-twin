<script lang="ts">
/** @fileoverview 信息列表单行渲染组件，负责段位编排、三列对齐布局、状态提示与行点击联动。 */ import type {
  ListLead,
  ListSegment,
} from './options'
import type { BadgeView, MeterView } from './rowAlarm'
import type { ListRow } from './rows'
import type { CellState } from './rowValue'

/** 行内单元格类型。 */
type CellKind =
  | 'label'
  | 'value'
  | 'sub'
  | 'badge'
  | 'tag'
  | 'meter'
  | 'alarmText'
  | 'desc'
  | 'time'
  | 'icon'
  | 'rank'
  | 'extra'
  | 'unit'

/** 单个可渲染单元格数据。 */
interface RowCell {
  key: string
  kind: CellKind
  /** 单元格前置小字；空串表示不显示。 */
  label: string
  text: string
  /** 读数单位；非正常状态下为空串。 */
  unit: string
  /** 图标地址；空串表示显示占位圆点。 */
  src: string
  /** 读数取数状态。 */
  state: CellState
  /** 异常或等待说明文案；正常时为空串。 */
  reason: string
  badge: BadgeView | null
  meter: MeterView | null
}

/** 不含渲染键的单元格描述。 */
type CellSpec = Omit<RowCell, 'key'>

/** 同一段位内的单元格集合。 */
interface RowGroup {
  key: string
  at: RowSlot
  pieces: RowCell[]
}

/** 行网格逻辑列名。 */
type ColKey = 'lead' | 'left' | 'right' | 'tail' | 'tail2' | 'wide'

// 空白单元格模板对象
const BLANK: CellSpec = {
  kind: 'label',
  label: '',
  text: '',
  unit: '',
  src: '',
  state: 'ok',
  reason: '',
  badge: null,
  meter: null,
}

// 段位件到单元格构造函数的映射
const CELL_OF: Record<ListSegment, (row: ListRow) => CellSpec | null> = {
  none: () => null,
  label: (row) => ({ ...BLANK, kind: 'label', text: row.label }),
  value: (row) => ({
    ...BLANK,
    kind: 'value',
    text: row.value.text,
    unit: row.value.unit,
    state: row.value.state,
    reason: row.value.reason,
  }),
  sub: (row) => ({
    ...BLANK,
    kind: 'sub',
    label: row.subLabel,
    text: row.sub.text,
    unit: row.sub.unit,
    state: row.sub.state,
    reason: row.sub.reason,
  }),
  badge: (row) =>
    row.badge.kind === 'none'
      ? null
      : { ...BLANK, kind: 'badge', badge: row.badge },
  tag: (row) =>
    row.tag === '' ? null : { ...BLANK, kind: 'tag', text: row.tag },
  meter: (row) =>
    row.meter.show ? { ...BLANK, kind: 'meter', meter: row.meter } : null,
  meter2: (row) =>
    row.meter2.show ? { ...BLANK, kind: 'meter', meter: row.meter2 } : null,
  alarmText: (row) =>
    row.alarmText === ''
      ? null
      : { ...BLANK, kind: 'alarmText', text: row.alarmText },
  desc: (row) =>
    row.desc === '' ? null : { ...BLANK, kind: 'desc', text: row.desc },
  time: (row) =>
    row.time === '' ? null : { ...BLANK, kind: 'time', text: row.time },
}

// 读数取数状态对应的修饰类名
const STATE_CLASS: Record<CellState, string> = {
  ok: 'il-cell--ok',
  pending: 'il-cell--pending',
  error: 'il-cell--error',
  unbound: 'il-cell--unbound',
}

// 前导列类型到单元格构造函数的映射
const LEAD_OF: Record<
  ListLead,
  (row: ListRow, position: number) => CellSpec | null
> = {
  rank: (row, position) => ({
    ...BLANK,
    kind: 'rank',
    text: row.numericValue === null ? '—' : String(position),
  }),
  none: () => null,
  icon: (row) => ({ ...BLANK, kind: 'icon', src: row.icon }),
  badge: (row) =>
    row.badge.kind === 'none'
      ? null
      : { ...BLANK, kind: 'badge', badge: row.badge },
}

// 各行段对应的左右段位名
const LINE_SLOTS: readonly (readonly [RowSlot, RowSlot])[] = [
  ['left1', 'right1'],
  ['left2', 'right2'],
  ['left3', 'right3'],
]

const TAIL_SLOTS = ['tail', 'tail2'] as const // 尾列段位名清单

// 各段位在行网格中的列与行号配置
const STACK_AT = {
  lead: { col: 'lead', line: 0 },
  tail: { col: 'tail', line: 0 },
  tail2: { col: 'tail2', line: 0 },
  extras: { col: 'wide', line: 0 },
  left1: { col: 'left', line: 1 },
  right1: { col: 'right', line: 1 },
  left2: { col: 'left', line: 2 },
  right2: { col: 'right', line: 2 },
  left3: { col: 'left', line: 3 },
  right3: { col: 'right', line: 3 },
  'col-name': { col: 'left', line: 1 },
  'col-value': { col: 'right', line: 1 },
  'col-unit': { col: 'tail', line: 1 },
} as const satisfies Record<string, { col: ColKey; line: number }>

/** 行内段位标识。 */
type RowSlot = keyof typeof STACK_AT

// 三列对齐模式的列号映射
const COLUMN_INDEX: Partial<Record<RowSlot, number>> = {
  'col-name': 1,
  'col-value': 2,
  'col-unit': 3,
}

// 三列对齐模式的列宽模板
const COLUMNS_TPL =
  'var(--il-cols-tpl, minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, 8em))'

const BODY_COL = 'minmax(0, 1fr)' // 正文左列宽模板
const LAYOUT_COLUMNS_CLASS = 'il--layout-columns' // 三列对齐布局修饰类名
const UNIT_COLUMN_CLASS = 'il--unit-column' // 单位独占列修饰类名
</script>

<script setup lang="ts">
import { DtTooltip } from '@dt/ui'
import { computed, type CSSProperties } from 'vue'

import CellBadge from './CellBadge.vue'
import MeterBar from '../../shared/MeterBar.vue'
import type { ListLook } from './look'

const props = defineProps<{
  row: ListRow
  look: ListLook
  position?: number
  isDuplicate?: boolean
}>()

const emit = defineEmits<{ pick: [value: string] }>()

const isColumns = computed(() =>
  props.look.classes.includes(LAYOUT_COLUMNS_CLASS),
)

/**
 * 生成指定段位件对应的单元格数据，无内容时返回 null。
 * @param seg 段位件类型
 * @param key 单元格唯一键
 */
function segCell(seg: ListSegment, key: string): RowCell | null {
  const made = CELL_OF[seg](props.row)
  return made === null ? null : { key, ...made }
}

/**
 * 收集一组段位件中可渲染的单元格列表。
 * @param segs 段位件类型列表
 * @param prefix 单元格键前缀
 */
function cellsOf(segs: readonly ListSegment[], prefix: string): RowCell[] {
  const out: RowCell[] = []
  segs.forEach((seg, index) => {
    const cell = segCell(seg, `${prefix}${String(index)}`)
    if (cell !== null) out.push(cell)
  })
  return out
}

/** 生成前导列单元格分组。 */
function leadGroups(): RowGroup[] {
  const made = LEAD_OF[props.look.shape.lead](props.row, props.position ?? 1)
  return made === null
    ? []
    : [{ key: 'lead', at: 'lead', pieces: [{ key: 'lead', ...made }] }]
}

/** 生成有效行段对应的左右单元格分组，跳过全空行段。 */
function lineGroups(): RowGroup[] {
  const out: RowGroup[] = []
  let line = 0
  for (const spec of props.look.lines) {
    const left = cellsOf([spec.left, spec.left2], `${spec.key}:l`)
    const right = cellsOf([spec.right, spec.right2], `${spec.key}:r`)
    if (left.length === 0 && right.length === 0) continue
    const slots = LINE_SLOTS[line]
    if (slots === undefined) break
    line += 1
    if (left.length > 0) out.push({ key: slots[0], at: slots[0], pieces: left })
    if (right.length > 0) {
      out.push({ key: slots[1], at: slots[1], pieces: right })
    }
  }
  return out
}

/** 生成尾列单元格分组。 */
function tailGroups(): RowGroup[] {
  const out: RowGroup[] = []
  for (const at of TAIL_SLOTS) {
    const cell = segCell(props.look.shape[at], at)
    if (cell !== null) out.push({ key: at, at, pieces: [cell] })
  }
  return out
}

/** 生成扩展指标行单元格分组。 */
function extrasGroups(): RowGroup[] {
  if (!props.look.shape.extras || props.row.extras.length === 0) return []
  const pieces = props.row.extras.map((extra) => ({
    ...BLANK,
    kind: 'extra' as const,
    key: extra.key,
    label: extra.label,
    text: extra.text,
    unit: extra.unit,
  }))
  return [{ key: 'extras', at: 'extras', pieces }]
}

/** 生成三列对齐布局的名称、数值与可选单位分组。 */
function columnGroups(): RowGroup[] {
  const row = props.row
  const split = props.look.classes.includes(UNIT_COLUMN_CLASS)
  const value: RowCell = {
    ...BLANK,
    key: 'value',
    kind: 'value',
    text: row.value.text,
    unit: split ? '' : row.value.unit,
    state: row.value.state,
    reason: row.value.reason,
  }
  const out: RowGroup[] = [
    {
      key: 'col-name',
      at: 'col-name',
      pieces: [{ ...BLANK, key: 'name', kind: 'label', text: row.label }],
    },
    { key: 'col-value', at: 'col-value', pieces: [value] },
  ]
  if (!split || row.value.unit === '') return out
  out.push({
    key: 'col-unit',
    at: 'col-unit',
    pieces: [{ ...BLANK, key: 'unit', kind: 'unit', text: row.value.unit }],
  })
  return out
}

const groups = computed<RowGroup[]>(() =>
  isColumns.value
    ? columnGroups()
    : [...leadGroups(), ...lineGroups(), ...tailGroups(), ...extrasGroups()],
)

const grid = computed(() => {
  const index: Partial<Record<ColKey, number>> = {}
  if (isColumns.value) {
    return { template: COLUMNS_TPL, index, lines: 1, bodyEnd: 4 }
  }
  const used = new Set<ColKey>()
  let lines = 0
  for (const group of groups.value) {
    const at = STACK_AT[group.at]
    used.add(at.col)
    lines = Math.max(lines, at.line)
  }
  const parts: string[] = []
  if (used.has('lead')) index.lead = parts.push('auto')
  index.left = parts.push(BODY_COL)
  if (used.has('right')) index.right = parts.push('auto')
  if (used.has('tail')) index.tail = parts.push('auto')
  if (used.has('tail2')) index.tail2 = parts.push('auto')
  const bodyEnd = (index.right ?? index.left) + 1
  return { template: parts.join(' '), index, lines, bodyEnd }
})

const hasExtras = computed(() =>
  groups.value.some((group) => group.at === 'extras'),
)

const totalRows = computed(() =>
  Math.max(1, grid.value.lines + (hasExtras.value ? 1 : 0)),
)

/**
 * 计算单元格分组在行网格中的位置样式。
 * @param group 单元格分组
 */
function groupStyle(group: RowGroup): CSSProperties {
  if (isColumns.value) {
    return { gridColumn: String(COLUMN_INDEX[group.at] ?? 1), gridRow: '1' }
  }
  const at = STACK_AT[group.at]
  const span = grid.value
  if (at.col === 'wide') {
    return {
      gridColumn: `${String(span.index.left ?? 1)} / ${String(span.bodyEnd)}`,
      gridRow: String(span.lines + 1),
    }
  }
  const column = String(span.index[at.col] ?? 1)
  return at.line === 0
    ? { gridColumn: column, gridRow: `1 / span ${String(totalRows.value)}` }
    : { gridColumn: column, gridRow: String(at.line) }
}

const busyLines = computed(() => {
  const busy = new Set<number>()
  for (const group of groups.value) {
    const at = STACK_AT[group.at]
    if (at.line === 0) continue
    if (at.col === 'right' || group.pieces.length > 1) busy.add(at.line)
  }
  return busy
})

/**
 * 判断单元格是否允许在独占行段时折行截断。
 * @param group 单元格所在分组
 * @param cell 目标单元格
 */
function isClamped(group: RowGroup, cell: RowCell): boolean {
  if (cell.kind !== 'label' || isColumns.value) return false
  const at = STACK_AT[group.at]
  return at.line > 0 && !busyLines.value.has(at.line)
}

/**
 * 获取读数单元格对应的取数状态修饰类名。
 * @param cell 目标单元格
 */
function stateClass(cell: RowCell): string {
  return cell.kind === 'value' || cell.kind === 'sub'
    ? STATE_CLASS[cell.state]
    : ''
}

const rowStyle = computed<CSSProperties>(() => ({
  ...props.row.vars,
  gridTemplateColumns: grid.value.template,
}))

const rowClasses = computed(() => [
  ...props.look.classes,
  {
    'il-row--rank': props.look.shape.lead === 'rank' && !isColumns.value,
    'il-row--top':
      props.look.shape.lead === 'rank' &&
      (props.position ?? 1) <= 3 &&
      props.row.numericValue !== null,
    'il-row--alarm': props.row.isAlarm,
    'il-row--blink': props.row.blink,
    'il-row--pick': props.row.emitValue !== '',
  },
])

/** 处理行点击事件，已配置行联动值时阻止冒泡并触发联动事件。 @param event 鼠标点击事件 */ function onPick(
  event: MouseEvent,
): void {
  if (props.row.emitValue === '') return
  event.stopPropagation()
  emit('pick', props.row.emitValue)
}
</script>

<template>
  <div class="il-row" :class="rowClasses" :style="rowStyle" @click="onPick">
    <DtTooltip
      v-if="row.issue !== null"
      class="il-status-tip"
      :content="row.issue.reason"
    >
      <span
        class="il-status"
        :class="`il-status--${row.issue.state}`"
        :tabindex="isDuplicate ? undefined : 0"
        :aria-label="row.issue.reason"
        >{{ row.issue.mark }}</span
      >
    </DtTooltip>
    <div
      v-for="group in groups"
      :key="group.key"
      class="il-group"
      :class="`il-group--${group.at}`"
      :style="groupStyle(group)"
    >
      <template v-for="cell in group.pieces" :key="cell.key">
        <img
          v-if="cell.kind === 'icon' && cell.src !== ''"
          class="il-icon"
          :src="cell.src"
          alt=""
        />
        <i
          v-else-if="cell.kind === 'icon'"
          class="il-icon-dot"
          aria-hidden="true"
        />
        <CellBadge
          v-else-if="cell.badge !== null"
          :badge="cell.badge"
          :variant="look.badge.style"
        />
        <MeterBar
          v-else-if="cell.meter !== null"
          :meter="cell.meter"
          :dot="look.meter.dot"
        />
        <p v-else-if="cell.kind === 'desc'" class="il-desc">{{ cell.text }}</p>
        <span
          v-else
          class="il-text"
          :class="[
            `il-text--${cell.kind}`,
            stateClass(cell),
            { 'il-text--clamp': isClamped(group, cell) },
          ]"
          :title="cell.reason === '' ? undefined : cell.reason"
        >
          <i v-if="cell.label !== ''" class="il-text__label">{{
            cell.label
          }}</i>
          <span class="il-text__num">{{ cell.text }}</span>
          <i v-if="cell.unit !== ''" class="il-text__unit">{{ cell.unit }}</i>
        </span>
      </template>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use './row';
</style>
