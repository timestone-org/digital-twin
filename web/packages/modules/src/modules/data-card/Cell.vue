<script setup lang="ts">
/**
 * @fileoverview 可组合卡片的单个数据格渲染组件。
 */
import { DtTooltip, keyedList } from '@dt/ui'
import { computed, type CSSProperties } from 'vue'

import CardPartRenderer from '../../cardParts/CardPartRenderer.vue'
import { CARD_PART_PLACE_KEY } from '../../cardParts/define'
import { readPlace, toCardLines } from '../../cardParts/lines'
import {
  CARD_SLOT_KEYS,
  type CardCellView,
  type CardPartMeta,
  type CardSlotKey,
} from '../../cardParts/types'
import { reasonOf } from '../../shared/slotState'
import type { CardPartRow } from './cells'
import type { CardAlarm } from './groups'

const props = defineProps<{
  isDuplicate?: boolean
  cellIndex?: number
  cell: CardCellView
  meta: CardPartMeta
  parts: readonly CardPartRow[]
  shell: string
  align: string
  vars: CSSProperties
  emitValue: string
  alarm: CardAlarm | null
}>()

const emit = defineEmits<{ pick: [value: string] }>()

const isPickable = computed(() => props.emitValue !== '')

// 子槽位显示名称映射
const SLOT_LABELS: Readonly<Record<CardSlotKey, string>> = {
  value: '主读数',
  aux: '副读数',
  aux2: '第三个数',
  ratio: '占比',
  state: '状态',
  extra1: '附加字段一',
  extra2: '附加字段二',
  extra3: '附加字段三',
}

const issue = computed(() => {
  for (const state of ['error', 'pending'] as const) {
    for (const key of CARD_SLOT_KEYS) {
      const slot = props.meta.slots[key]
      if (slot?.state !== state) continue
      return {
        state,
        mark: state === 'error' ? '✕' : '⋯',
        reason: `${SLOT_LABELS[key]}：${reasonOf(state, slot)}`,
      }
    }
  }
  return null
})

const alarmVars = computed<CSSProperties>(() => {
  const color = props.alarm?.hit?.color ?? ''
  return color === '' ? {} : { '--dc-alarm': color }
})

const colorVars = computed<CSSProperties>(() =>
  props.cell.color === ''
    ? {}
    : {
        '--dc-cell-color': props.cell.color,
        '--dt-meter-base': props.cell.color,
      },
)

const lines = computed(() => {
  const parts = keyedList(props.parts, (item) => JSON.stringify(item))
  return toCardLines(parts, ({ item }) =>
    readPlace(item[CARD_PART_PLACE_KEY]),
  ).map((line) => ({
    ...line,
    key: (line.block ?? line.left[0] ?? line.right[0])?.part.key,
  }))
})

/**
 * 存在格级联动值时触发联动事件。
 * @param event 鼠标点击事件
 */
function onPick(event: MouseEvent): void {
  if (!isPickable.value) return
  event.stopPropagation()
  emit('pick', props.emitValue)
}
</script>

<template>
  <div
    class="dc-cell"
    :data-cell-index="cellIndex"
    :class="[
      `dc-cell--${shell}`,
      `dc-cell--${align}`,
      {
        'dc-cell--pick': isPickable,
        'dc-cell--alarm': alarm?.hit != null,
        'dc-cell--blink': alarm?.blink === true,
      },
    ]"
    :style="[vars, colorVars, alarmVars]"
    @click="onPick"
  >
    <DtTooltip
      v-if="issue !== null"
      class="dc-cell__status-tip"
      :content="issue.reason"
    >
      <span
        class="dc-cell__status"
        :class="`dc-cell__status--${issue.state}`"
        :tabindex="isDuplicate ? undefined : 0"
        :aria-label="issue.reason"
        >{{ issue.mark }}</span
      >
    </DtTooltip>
    <template v-for="line in lines" :key="line.key">
      <CardPartRenderer
        v-if="line.block !== null"
        :key="line.block.part.key"
        :kind="line.block.part.item.kind"
        :row="line.block.part.item"
        :cell="cell"
        :meta="meta"
      />
      <div v-else class="dc-line">
        <span class="dc-line__side">
          <CardPartRenderer
            v-for="one in line.left"
            :key="one.part.key"
            :kind="one.part.item.kind"
            :row="one.part.item"
            :cell="cell"
            :meta="meta"
          />
        </span>
        <span class="dc-line__side dc-line__side--end">
          <CardPartRenderer
            v-for="one in line.right"
            :key="one.part.key"
            :kind="one.part.item.kind"
            :row="one.part.item"
            :cell="cell"
            :meta="meta"
          />
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss">
.dc-cell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--dc-part-gap, 4px);
  min-width: 0;
  padding: var(--dc-cell-py, 8px) var(--dc-cell-px, 12px);
}

.dc-cell__status-tip {
  position: absolute;
  z-index: 1;
  top: 2px;
  right: 2px;
}

.dc-cell__status {
  color: var(--text-secondary);
  font-size: 10px;
}

.dc-cell__status--error {
  color: var(--state-danger);
}

.dc-cell__status:focus-visible {
  border-radius: var(--radius-sm);
  outline: 2px solid var(--border-focus);
  outline-offset: 2px;
}

.dc-line {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.dc-line__side {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dc-line__side--end {
  justify-content: flex-end;
}

.dc-cell--start {
  align-items: flex-start;
  text-align: left;
}

.dc-cell--center {
  align-items: center;
  text-align: center;
}

.dc-cell--end {
  align-items: flex-end;
  text-align: right;
}

.dc-cell--card,
.dc-cell--accent {
  border: 1px solid var(--card-border, var(--border-subtle));
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}

.dc-cell--accent {
  border-left: 3px solid var(--dc-cell-color, var(--accent-primary));
}

.dc-cell--pick {
  cursor: pointer;
}

.dc-cell--alarm {
  border-color: var(--dc-alarm, var(--state-danger));
}

@media (prefers-reduced-motion: no-preference) {
  .dc-cell--alarm {
    animation: dc-cell-alarm 1.2s ease-in-out infinite;
  }

  .dc-cell--blink {
    animation: dc-cell-blink 1s steps(1, end) infinite;
  }

  .dc-cell--alarm.dc-cell--blink {
    animation:
      dc-cell-alarm 1.2s ease-in-out infinite,
      dc-cell-blink 1s steps(1, end) infinite;
  }
}
</style>
