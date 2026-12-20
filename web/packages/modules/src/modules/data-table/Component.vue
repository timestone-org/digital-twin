<script setup lang="ts">
/**
 * @fileoverview 数据表格模块渲染组件，用于展示表头、数据行、单元格状态与行依据入口。
 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { DtIcon } from '@dt/ui'
import { computed, inject, ref } from 'vue'
import { TABLE_EVIDENCE, type TableEvidence } from '../../shared/tableEvidence'

import { readText } from '../../shared/config'
import ModulePanel from '../../shared/ModulePanel.vue'
import {
  buildTableView,
  cellFieldKey,
  CELL_SLOT_KEY,
  type TableRowView,
} from './cells'
import { readTableLook, type TableVars } from './look'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const showEvidence = inject<((row: TableEvidence) => void) | null>(
  TABLE_EVIDENCE,
  null,
)
const activeRow = ref('')
/**
 * 打开指定行的依据查看视图。
 * @param row 选中的表格行数据
 */
function inspectRow(row: TableRowView) {
  if (!showEvidence || !props.meta?.nodeId) return
  activeRow.value = row.key
  showEvidence({
    nodeId: props.meta.nodeId,
    name: row.name,
    clear: () => {
      activeRow.value = ''
    },
    cells: row.cells.map((cell) => ({
      fieldKey: cellFieldKey(row.index, cell.key),
      label:
        view.value.columns.find((col) => col.key === cell.key)?.name ||
        cell.key,
      text: cell.text,
    })),
  })
}
const title = computed(() => readText(props.config.title))

const look = computed(() => readTableLook(props.config))

const view = computed(() =>
  buildTableView({
    config: props.config,
    rows: props.values[CELL_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const vars = computed<TableVars>(() => ({
  ...look.value.vars,
  '--dtb-cols-tpl': view.value.columnsTemplate,
}))

/**
 * 处理行点击并向上派发行联动事件。
 * @param row 被点击的行数据
 * @param event 点击事件对象
 */
function onPick(row: TableRowView, event: MouseEvent): void {
  if (row.emitValue === '') return
  event.stopPropagation()
  emit('interaction', { event: 'click', value: row.emitValue })
}
</script>

<template>
  <ModulePanel :title="title">
    <div class="dtb" :class="look.classes" :style="vars">
      <p v-if="view.empty.isEmpty" class="dtb-empty">{{ view.empty.text }}</p>
      <div v-else class="dtb-scroll" role="table">
        <div v-if="look.header.show" class="dtb-head" role="row">
          <span class="dtb-headcell dtb-headcell--name" role="columnheader">
            {{ look.header.name }}
          </span>
          <span
            v-for="column in view.columns"
            :key="column.key"
            class="dtb-headcell"
            :class="`dtb--align-${column.align}`"
            role="columnheader"
            :title="column.name === '' ? undefined : column.name"
          >
            {{ column.name === '' ? column.key : column.name }}
          </span>
        </div>
        <div
          v-for="(row, at) in view.rows"
          :key="row.key"
          class="dtb-row"
          :class="{
            'dtb-row--pick': row.emitValue !== '',
            'dtb-row--alt': at % 2 === 1,
            'dtb-row--active': activeRow === row.key,
          }"
          role="row"
          @click="onPick(row, $event)"
        >
          <span class="dtb-name" role="rowheader" :title="row.name">
            <span class="dtb-name-text">{{ row.name }}</span>
            <button
              v-if="showEvidence && meta?.nodeId"
              type="button"
              class="dtb-evidence"
              data-test="table-evidence"
              title="查看依据"
              :aria-label="row.name + ' 查看依据'"
              @click.stop="inspectRow(row)"
              @keydown.stop
            >
              <DtIcon name="scan-eye" :size="12" aria-hidden="true" />
            </button>
          </span>
          <span
            v-for="cell in row.cells"
            :key="cell.key"
            class="dtb-cell"
            :class="[
              `dtb-cell--${cell.state}`,
              `dtb--align-${cell.align}`,
              { 'dtb-cell--blink': cell.blink },
            ]"
            role="cell"
            :style="cell.color === '' ? undefined : { color: cell.color }"
            :title="cell.title === '' ? undefined : cell.title"
          >
            {{ cell.text }}
            <span
              v-if="cell.percentRail !== null"
              class="dtb-percent-rail"
              :style="{ backgroundSize: cell.percentRail + '% 100%' }"
              aria-hidden="true"
            />
          </span>
        </div>
      </div>
      <p v-for="note in view.notes" :key="note" class="dtb-note">{{ note }}</p>
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
@use './variants';

.dtb-evidence {
  position: absolute;
  top: 50%;
  right: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-base);
  color: var(--accent-on-surface);
  box-shadow: -0.375rem 0 0.5rem var(--surface-base);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transform: translateY(-50%);
  transition:
    opacity 0.15s ease,
    border-color 0.15s ease;
}

.dtb-row:hover .dtb-evidence,
.dtb-row:focus-within .dtb-evidence,
.dtb-row--active .dtb-evidence {
  opacity: 1;
  pointer-events: auto;
}

.dtb-evidence:hover,
.dtb-evidence:focus-visible {
  border-color: var(--accent-primary);
}

.dtb-row.dtb-row--active {
  outline: 2px solid var(--accent-primary);
  outline-offset: -2px;
}

@media (hover: none) {
  .dtb-evidence {
    opacity: 0.72;
    pointer-events: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dtb-evidence {
    transition: none;
  }
}
</style>
