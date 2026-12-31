<script setup lang="ts">
/**
 * @fileoverview 行数变化说明块，展示步骤处理前后的行数、各阶段统计、按列归因与比例对比。
 */
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import type { BarListItem } from '../scripts/barList'
import {
  LEDGER_LIMITS,
  blameOf,
  degradedReasonOf,
  groupStages,
  noticesOf,
  ratioPairOf,
  rowsSummary,
  stagesOf,
  type FunnelGroup,
} from '../scripts/ledgerBlocks'
import type { ReportBlock } from '../scripts/reportBlocks'
import { rowsOf } from '../scripts/reportBlocks'

import BarList from './BarList.vue'

const props = defineProps<{ block: ReportBlock }>()

const counts = computed(() => rowsOf(props.block.payload))
const notices = computed(() => noticesOf(props.block.payload))
const degraded = computed(() => degradedReasonOf(props.block.payload))
const stages = computed(() => stagesOf(counts.value.funnel))
const groups = computed(() => groupStages(stages.value))
const blame = computed(() => blameOf(counts.value.byColumn))
const ratios = computed(() => ratioPairOf(counts.value))
const summary = computed(() => rowsSummary(counts.value, blame.value))

/** 无阶段明细时用于对比处理前后行数的条目。 */
const pairItems = computed<BarListItem[]>(() => [
  { name: '行数', before: counts.value.before, after: counts.value.after },
])

/**
 * 将阶段分组转换为柱状列表条目。
 * @param group 按单位分组的阶段集合
 */
function stageItems(group: FunnelGroup): BarListItem[] {
  return group.stages.map((stage) => ({ name: stage.name, value: stage.value }))
}

/**
 * 获取阶段分组的展示标题。
 * @param group 按单位分组的阶段集合
 */
function groupLabel(group: FunnelGroup): string {
  return group.unit === '' ? '逐级' : `按${group.unit}数`
}

const blameItems = computed<BarListItem[]>(() =>
  blame.value.map((item) => ({ name: item.key, value: item.count })),
)

/** 带有附加说明的阶段提示列表。 */
const hints = computed(() =>
  stages.value
    .filter((stage) => stage.note !== '')
    .map((stage) => ({
      key: stage.name,
      text: `${stage.name}：${stage.note}`,
    })),
)

/** 阶段数量被截断时的提示文案。 */
const funnelCut = computed(() => {
  const total = counts.value.funnelTotal
  const listed = counts.value.funnel.length
  if (total <= listed) return ''
  return `共 ${total} 个阶段，当前仅显示前 ${listed} 个阶段。`
})

const blameCut = computed(() =>
  blame.value.length >= LEDGER_LIMITS.blame
    ? `按列归因已经列到上限 ${LEDGER_LIMITS.blame} 列，摊得少的那些没有带出来`
    : '',
)
</script>

<template>
  <section class="dt-ml-rows">
    <h6 class="dt-ml-rows__title">{{ props.block.title }}</h6>
    <DtNotice
      v-for="text in notices.alerts"
      :key="text"
      intent="warning"
      icon="alert-triangle"
    >
      {{ text }}
    </DtNotice>
    <DtNotice v-if="degraded !== ''" intent="warning" icon="alert-triangle">
      {{ degraded }}
    </DtNotice>
    <dl v-if="ratios" class="dt-ml-rows__ratios">
      <dt>配的比例</dt>
      <dd>{{ ratios.configured }}</dd>
      <dt>实际达成</dt>
      <dd>{{ ratios.actual }}</dd>
    </dl>
    <p v-if="ratios?.isApart" class="dt-ml-rows__apart">
      两项数值存在差异，请以当前步骤的实际输出为准。
    </p>
    <div v-for="group in groups" :key="group.unit" class="dt-ml-rows__part">
      <p class="dt-ml-rows__label">{{ groupLabel(group) }}</p>
      <BarList :items="stageItems(group)" :unit="group.unit" />
    </div>
    <BarList v-if="groups.length === 0" :items="pairItems" mode="pairs" />
    <p v-if="funnelCut !== ''" class="dt-ml-rows__more">{{ funnelCut }}</p>
    <ul v-if="hints.length > 0" class="dt-ml-rows__hints">
      <li v-for="hint in hints" :key="hint.key">{{ hint.text }}</li>
    </ul>
    <div v-if="blameItems.length > 0" class="dt-ml-rows__part">
      <p class="dt-ml-rows__label">按列归因</p>
      <BarList :items="blameItems" unit="行" />
      <p v-if="blameCut !== ''" class="dt-ml-rows__more">{{ blameCut }}</p>
    </div>
    <p class="dt-ml-rows__read">{{ summary }}</p>
    <ul v-if="notices.notes.length > 0" class="dt-ml-rows__hints">
      <li v-for="text in notices.notes" :key="text">{{ text }}</li>
    </ul>
  </section>
</template>

<style scoped lang="scss">
.dt-ml-rows {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);

  &__title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
  }

  &__part {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  &__label {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__ratios {
    display: grid;
    grid-template-columns: max-content max-content;
    gap: 0.125rem 0.5rem;
    margin: 0;
    font-size: var(--ctl-hint-fs-sm);

    dt {
      color: var(--text-secondary);
    }

    dd {
      margin: 0;
      color: var(--text-title);
      font-family: var(--font-digit);
    }
  }

  &__apart {
    margin: 0;
    color: var(--state-warning-on-surface);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__hints {
    margin: 0;
    padding-left: 1.1rem;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__read {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__more {
    margin: 0;
    color: var(--state-warning-on-surface);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
