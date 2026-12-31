<script setup lang="ts">
/** @fileoverview 交叉验证评分汇总视图，展示平均分、波动范围及最差一折评分。 */
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import type { BarListItem } from '../scripts/barList'
import { niceNumber } from '../scripts/numbers'

import BarList from './BarList.vue'

const props = withDefaults(
  defineProps<{
    /** 交叉验证汇总指标列表。 */
    metrics: readonly (readonly [string, number | null])[]
    /** 是否已同时展示逐折评分与折划分明细。 */
    hasFoldBlocks?: boolean
  }>(),
  { hasFoldBlocks: false },
)

const table = computed(() => new Map(props.metrics))

/**
 * 按指标键名读取数值，缺失时返回 null。
 * @param key 指标键名
 */
function valueOf(key: string): number | null {
  return table.value.get(key) ?? null
}

const rows = computed<BarListItem[]>(() => {
  const mean = valueOf('score_mean')
  const worst = valueOf('score_worst')
  const made: BarListItem[] = []
  if (mean !== null) {
    made.push({ name: '平均分', value: mean, spread: valueOf('score_std') })
  }
  if (worst !== null) {
    made.push({ name: '最差一折', value: worst, tone: 'dropped' })
  }
  return made
})

const stability = computed(() => {
  const mean = valueOf('score_mean')
  const sd = valueOf('score_std')
  if (mean === null || sd === null || mean === 0) return ''
  return `标准差与平均分绝对值之比为 ${niceNumber(Math.abs(sd / mean))}，比值越大表示各折评分波动越大。`
})

const caption = computed(
  () =>
    `各折评分采用回归 R² 或分类准确率，误差棒表示 ±1 个标准差。${stability.value}`,
)
</script>

<template>
  <div class="dt-ml-folds">
    <BarList :items="rows" :caption="caption" empty-text="暂无交叉验证评分" />
    <DtNotice v-if="!props.hasFoldBlocks" intent="info">
      当前摘要仅包含各折评分的均值、标准差及最低分，未提供逐折评分与训练集、测试集的划分明细。
    </DtNotice>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-folds {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
</style>
