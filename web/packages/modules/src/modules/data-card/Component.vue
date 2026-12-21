<script setup lang="ts">
/**
 * @fileoverview 可组合卡片主组件，负责数据格排布、分组切换与告警状态分发。
 */
import type {
  InteractionEvent,
  ModuleMeta,
  ModuleSlotMeta,
} from '@dt/contracts'
import { computed, ref, type CSSProperties } from 'vue'

import type {
  CardCellView,
  CardPartMeta,
  CardSlotKey,
} from '../../cardParts/types'
import { CARD_SLOT_KEYS } from '../../cardParts/types'
import {
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readText,
} from '../../shared/config'
import { toNumOrNull } from '../../shared/format'
import { rowClickEmitter } from '../../shared/interaction'
import ModulePanel from '../../shared/ModulePanel.vue'
import { readScrollSettings } from '../../shared/scroll'
import ScrollList from '../../shared/ScrollList.vue'
import { normalizeValueRules } from '../../shared/valueRules'
import Cell from './Cell.vue'
import {
  CARD_GROUPINGS,
  evaluateCells,
  pickGroup,
  toCardGroups,
} from './groups'
import type { CardCell } from './cells'
import {
  DATA_CARD_CELLS_KEY,
  DATA_CARD_PARTS_KEY,
  DATA_CARD_SLOT_KEY,
  cellFormat,
  readCells,
  readParts,
} from './cells'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const onPick = rowClickEmitter(emit)

const COLUMNS = ['auto', '1', '2', '3', '4'] as const // 可选列数模式
const ALIGNS = ['start', 'center', 'end'] as const // 格内对齐选项
const SHELLS = ['plain', 'card', 'accent'] as const // 格外壳样式选项
const MIN_COLUMN = 120 // 自适应列最小宽度（px）

const cells = computed<CardCell[]>(() =>
  readCells(props.config[DATA_CARD_CELLS_KEY]),
)
const parts = computed(() => readParts(props.config[DATA_CARD_PARTS_KEY]))

const formatDefaults = computed(() => ({
  emptyText: readText(props.config.emptyText, '—'),
  thousands: readBoolean(props.config.thousands, false),
  fixedDecimals: readBoolean(props.config.fixedDecimals, false),
}))

/**
 * 读取指定数据格与子槽位的元数据。
 * @param index 数据格下标
 * @param key 子槽位键名
 */
function slotMetaAt(
  index: number,
  key: CardSlotKey,
): ModuleSlotMeta | undefined {
  return props.meta?.slots?.[`${DATA_CARD_SLOT_KEY}[${String(index)}].${key}`]
}

/**
 * 读取指定数据格与子槽位的可信取值。
 * @param index 数据格下标
 * @param key 子槽位键名
 */
function trustedSlotValue(index: number, key: CardSlotKey): unknown {
  const raw = readRecord(readArray(props.values[DATA_CARD_SLOT_KEY])[index])[
    key
  ]
  const meta = slotMetaAt(index, key)
  return meta !== undefined && meta.state !== 'ok' ? undefined : raw
}

/**
 * 汇总指定数据格的所有有效子槽位取值。
 * @param index 数据格下标
 */
function slotValues(index: number): CardCellView['values'] {
  const out: Partial<Record<CardSlotKey, unknown>> = {}
  for (const key of CARD_SLOT_KEYS) {
    const value = trustedSlotValue(index, key)
    if (value !== undefined) out[key] = value
  }
  return out
}

/**
 * 汇总指定数据格的各子槽位元数据。
 * @param index 数据格下标
 */
function slotMeta(index: number): CardPartMeta {
  const table = props.meta?.slots
  const out: Partial<Record<CardSlotKey, ModuleSlotMeta>> = {}
  if (table === undefined) return { slots: out, hasSlots: false }
  for (const key of CARD_SLOT_KEYS) {
    const found = slotMetaAt(index, key)
    if (found !== undefined) out[key] = found
  }
  return { slots: out, hasSlots: true }
}

const slotTotals = computed<CardCellView['totals']>(() => {
  const rows = readArray(props.values[DATA_CARD_SLOT_KEY])
  const out: Partial<Record<CardSlotKey, number>> = {}
  for (const key of CARD_SLOT_KEYS) {
    let sum = 0
    let seen = false
    for (let index = 0; index < rows.length; index += 1) {
      const num = toNumOrNull(trustedSlotValue(index, key))
      if (num === null) continue
      sum += num
      seen = true
    }
    if (seen) out[key] = sum
  }
  return out
})

const rendered = computed(() =>
  cells.value.map((cell, index) => ({
    key: `cell-${String(index)}`,
    index,
    emitValue: cell.emitValue,
    view: {
      label: cell.label,
      color: cell.color,
      icon: cell.icon,
      values: slotValues(index),
      totals: slotTotals.value,
      format: cellFormat(cell, formatDefaults.value),
    } satisfies CardCellView,
    meta: slotMeta(index),
  })),
)

const gridStyle = computed<CSSProperties>(() => {
  const columns = readEnum(props.config.columns, COLUMNS, 'auto')
  return {
    gridTemplateColumns:
      columns === 'auto'
        ? `repeat(auto-fit, minmax(${String(MIN_COLUMN)}px, 1fr))`
        : `repeat(${columns}, minmax(0, 1fr))`,
    columnGap: `${String(readNumber(props.config.gapX, 10))}px`,
    rowGap: `${String(readNumber(props.config.gapY, 10))}px`,
    padding: `${String(readNumber(props.config.padY, 6))}px ${String(readNumber(props.config.padX, 10))}px`,
  }
})

const cellVars = computed<CSSProperties>(() => ({
  '--dc-cell-px': `${String(readNumber(props.config.cellPadX, 12))}px`,
  '--dc-cell-py': `${String(readNumber(props.config.cellPadY, 8))}px`,
  '--dc-part-gap': `${String(readNumber(props.config.partGap, 4))}px`,
}))

const shell = computed(() => readEnum(props.config.cellShell, SHELLS, 'plain'))
const align = computed(() => readEnum(props.config.align, ALIGNS, 'center'))
const title = computed(() => readText(props.config.title))

const grouping = computed(() =>
  readEnum(props.config.grouping, CARD_GROUPINGS, 'none'),
)

const groups = computed(() =>
  grouping.value === 'none'
    ? []
    : toCardGroups(cells.value.map((cell) => cell.group)),
)

const picked = ref('')

const activeGroup = computed(() =>
  pickGroup(groups.value, picked.value || readText(props.config.defaultGroup)),
)

const alarmSlot = computed<CardSlotKey>(() =>
  readEnum(props.config.alarmOn, CARD_SLOT_KEYS, 'value'),
)

const alarms = computed(() =>
  evaluateCells(
    cells.value.map((_cell, index) => slotValues(index)[alarmSlot.value]),
    normalizeValueRules(props.config.rules),
  ),
)

const UNGROUPED_SECTION = Symbol() // 未分组段落唯一标识

const sections = computed(() => {
  if (grouping.value === 'none') {
    return [{ key: UNGROUPED_SECTION, name: '', cells: rendered.value }]
  }
  const shown =
    grouping.value === 'tabs'
      ? groups.value.filter((one) => one.name === activeGroup.value)
      : groups.value
  return shown.map((group) => ({
    key: group.name,
    name: grouping.value === 'tabs' ? '' : group.name,
    cells: group.indexes.flatMap((at) => {
      const one = rendered.value[at]
      return one === undefined ? [] : [one]
    }),
  }))
})

const shownCount = computed(() =>
  sections.value.reduce((n, part) => n + part.cells.length, 0),
)

const scroll = computed(() =>
  readScrollSettings({
    autoScroll: props.config.autoScroll,
    scrollSpeed: props.config.scrollSpeed,
  }),
)
</script>

<template>
  <ModulePanel :title="title">
    <p v-if="rendered.length === 0" class="dc-empty">暂无数据格</p>
    <p v-else-if="parts.length === 0" class="dc-empty">暂无显示部件</p>
    <template v-else>
      <div v-if="grouping === 'tabs'" class="dc-tabs" role="tablist">
        <button
          v-for="group in groups"
          :key="group.name"
          type="button"
          class="dc-tabs__one"
          :class="{ 'dc-tabs__one--on': group.name === activeGroup }"
          role="tab"
          :aria-selected="group.name === activeGroup"
          @click="picked = group.name"
        >
          {{ group.name }}
          <i class="dc-tabs__n">{{ group.indexes.length }}</i>
        </button>
      </div>
      <ScrollList
        v-slot="{ isDuplicate }"
        :item-count="shownCount"
        :auto-scroll="scroll.autoScroll"
        :seconds-per-item="scroll.scrollSpeed"
      >
        <section v-for="part in sections" :key="part.key" class="dc-sec">
          <h4 v-if="part.name !== ''" class="dc-sec__head">{{ part.name }}</h4>
          <div class="dc-grid" :style="gridStyle">
            <Cell
              v-for="one in part.cells"
              :key="one.key"
              :cell-index="one.index"
              :cell="one.view"
              :meta="one.meta"
              :parts="parts"
              :shell="shell"
              :align="align"
              :vars="cellVars"
              :emit-value="one.emitValue"
              :is-duplicate="isDuplicate"
              :alarm="alarms[one.index] ?? null"
              @pick="onPick"
            />
          </div>
        </section>
      </ScrollList>
    </template>
  </ModulePanel>
</template>

<style scoped lang="scss">
.dc-tabs {
  display: flex;
  flex: none;
  gap: 4px;
  overflow-x: auto;
  padding: 2px 10px 6px;
  scrollbar-width: none;
}

.dc-tabs__one {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 12px;
}

.dc-tabs__one--on {
  border-color: color-mix(in srgb, var(--accent-primary) 55%, transparent);
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
  color: var(--accent-primary);
}

.dc-tabs__n {
  color: var(--text-disabled);
  font-size: 11px;
  font-style: normal;
}

.dc-sec__head {
  margin: 0;
  padding: 4px 10px 2px;
  color: var(--text-disabled);
  font-size: 11px;
  letter-spacing: 0.06em;
}

.dc-grid {
  display: grid;
  container-type: inline-size;
  min-height: 100%;
  align-content: safe center;
  box-sizing: border-box;
}

.dc-empty {
  margin: 0;
  padding: 12px;
  color: var(--text-disabled);
  font-size: 12px;
  text-align: center;
}
</style>
