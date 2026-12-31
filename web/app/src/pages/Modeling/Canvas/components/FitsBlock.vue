<script setup lang="ts">
/** @fileoverview 拟合参数结果块，展示逐列参数表、结论、公式及提示信息。 */
import { DtCard, DtEmpty, DtTable, DtTooltip } from '@dt/ui'
import { computed } from 'vue'

import { notesOf, sortedNotes } from '../scripts/blockNotes'
import {
  BLANK,
  fitColumnsOf,
  fitFormulasOf,
  fitRowsOf,
  fitTableRowsOf,
  fitsSummary,
  hasSkipped,
  type FitColumn,
} from '../scripts/fitsTable'
import type { ReportBlock } from '../scripts/reportBlocks'
import { fitsOf } from '../scripts/reportBlocks'

import FormulaBlock from './FormulaBlock.vue'

const props = defineProps<{ block: ReportBlock }>()

const NAME_REM = 12 // 列名列宽（rem）
const PARAM_REM = 8 // 参数列宽（rem）
const REASON_REM = 14 // 未处理原因列宽（rem）

// 列名列配置
const NAME_COLUMN: FitColumn = {
  key: 'key',
  label: '列',
  width: `${NAME_REM}rem`,
  align: 'left',
  slot: 'cell-key',
}

// 未处理原因列配置
const REASON_COLUMN: FitColumn = {
  key: 'reason',
  label: '没处理的原因',
  width: `${REASON_REM}rem`,
  align: 'left',
  slot: 'cell-reason',
}

const fit = computed(() => fitsOf(props.block.payload))
const rows = computed(() => fitRowsOf(fit.value))
const paramColumns = computed(() => fitColumnsOf(rows.value))
const isSkipShown = computed(() => hasSkipped(rows.value))

const columns = computed<FitColumn[]>(() => [
  NAME_COLUMN,
  ...paramColumns.value,
  ...(isSkipShown.value ? [REASON_COLUMN] : []),
])

const tableRows = computed(() => fitTableRowsOf(rows.value, paramColumns.value))

const minWidth = computed(
  () =>
    `${NAME_REM + paramColumns.value.length * PARAM_REM + (isSkipShown.value ? REASON_REM : 0)}rem`,
)

const summary = computed(() => fitsSummary(fit.value, rows.value))

const CAPTION = '逐行一列的拟合参数' // 表格标题

const formulas = computed(() => fitFormulasOf(rows.value))
const notes = computed(() => sortedNotes(notesOf(props.block.payload)))
</script>

<template>
  <div class="dt-ml-fits">
    <p class="dt-ml-fits__title">{{ props.block.title }}</p>
    <DtEmpty
      v-if="rows.length === 0"
      size="inline"
      title="当前步骤暂无可核对的拟合参数"
    />
    <template v-else>
      <DtCard padding="none" class="overflow-hidden">
        <DtTable
          :columns="columns"
          :rows="tableRows"
          :min-width="minWidth"
          :caption="CAPTION"
        >
          <template #cell-key="{ row }">
            <DtTooltip class="dt-ml-fits__name" :content="row.name">
              <span class="dt-ml-fits__label">{{ row.name }}</span>
            </DtTooltip>
          </template>
          <template
            v-for="column in paramColumns"
            :key="column.key"
            #[column.slot]="{ row }"
          >
            {{ row.values[column.key] ?? BLANK }}
          </template>
          <template #cell-reason="{ row }">
            <span class="dt-ml-fits__reason">{{
              row.reason === '' ? BLANK : row.reason
            }}</span>
          </template>
        </DtTable>
      </DtCard>
      <p class="dt-ml-fits__summary">{{ summary }}</p>
      <section v-if="formulas.length > 0" class="dt-ml-fits__fx">
        <p class="dt-ml-fits__fx-title">各列计算公式</p>
        <FormulaBlock
          v-for="one in formulas"
          :key="one.key"
          class="dt-ml-fits__fx-row"
          :nodes="one.nodes"
        />
      </section>
      <ul v-if="notes.length > 0" class="dt-ml-fits__notes">
        <li
          v-for="one in notes"
          :key="one.text"
          :class="`dt-ml-fits__note--${one.level}`"
        >
          {{ one.text }}
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-fits {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;

  &__title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
  }

  &__name {
    display: flex;
    max-width: 12rem;
    min-width: 0;
  }

  &__label {
    overflow: hidden;
    min-width: 0;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__reason {
    color: var(--text-secondary);
  }

  &__summary {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
    line-height: 1.6;
  }

  &__fx {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding-top: 0.25rem;
    border-top: 1px solid var(--border-subtle);
  }

  &__fx-title {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    font-weight: 600;
  }

  &__fx-row {
    padding: 0.125rem 0;
  }

  &__notes {
    margin: 0;
    padding-left: 1.1rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    line-height: 1.6;
  }

  &__note--alert {
    padding: 0.125rem 0.375rem;
    border-left: 3px solid rgba(var(--state-warning-rgb), 0.7);
    background: rgba(var(--state-warning-rgb), 0.08);
    color: var(--text-primary);
    list-style: none;
  }
}
</style>
