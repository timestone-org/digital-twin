<script setup lang="ts">
/**
 * @fileoverview 分类正类判定阈值试算滑杆，根据所选阈值同步展示对应的混淆矩阵、指标卡片及参考位置。
 */
import { DtSlider } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { breakdownOf } from '../scripts/reportBlocks'
import { buildThresholdGrid, endsOf, standAt } from '../scripts/thresholdGrid'

import MatrixTable from './MatrixTable.vue'
import StatCards from './StatCards.vue'

const props = defineProps<{ payload: Record<string, unknown> }>()

const MARK_DIGITS = 2 // 基准阈值标记位置百分比小数位数
// 试算混淆矩阵说明文案
const MATRIX_CAPTION =
  '行表示实际类别，列表示预测类别。此矩阵随试算阈值更新，不影响原始评估结果。'

const grid = computed(() =>
  buildThresholdGrid(props.payload, breakdownOf(props.payload).baseline),
)

/** 用户当前选择的阈值档位，为空时使用评估基准档位。 */
const picked = ref<number | null>(null)

watch(grid, () => {
  picked.value = null
})

const seat = computed(() => picked.value ?? grid.value.trainedSeat)

const stand = computed(() => standAt(grid.value, seat.value))

const ends = computed(() => endsOf(grid.value))

const last = computed(() => Math.max(0, grid.value.rows.length - 1))

const range = computed(() => ({ min: 0, max: last.value, step: 1 }))

const hasGrid = computed(() => grid.value.rows.length > 0)

/** 评估基准阈值在滑杆轨道上的定位样式。 */
const markStyle = computed(() => {
  const span = last.value === 0 ? 1 : last.value
  const share = (grid.value.trainedSeat / span) * 100
  return { left: `${share.toFixed(MARK_DIGITS)}%` }
})

/** 评估基准阈值的位置说明文案。 */
const trainedText = computed(() => {
  const row = grid.value.rows[grid.value.trainedSeat]
  if (row === undefined) return ''
  const seat = `（第 ${grid.value.trainedSeat + 1} 档，共 ${grid.value.rows.length} 档）`
  const head = '竖线表示评估时预测为正类的最低概率'
  if (grid.value.isExact && row.text === '全判负类')
    return `评估时全部样本均判为负类，竖线标示对应位置${seat}`
  if (grid.value.isExact) return `${head} ${row.text}${seat}`
  return `${head}。该值不在候选阈值中，竖线标示最接近的阈值 ${row.text}${seat}，试算指标可能与原始评估结果不同。`
})

const readText = computed(
  () => `当前为第 ${seat.value + 1} 档，阈值为 ${stand.value.text}`,
)

/**
 * 选择指定索引的阈值档位。
 * @param value 目标阈值档位索引
 */
function pick(value: number): void {
  picked.value = Math.min(last.value, Math.max(0, Math.round(value)))
}
</script>

<template>
  <div v-if="hasGrid" class="dt-ml-threshold">
    <DtSlider
      :model-value="seat"
      :range="range"
      label="正类判定阈值"
      :show-value="false"
      :aria-valuetext="readText"
      @update:model-value="pick"
    />
    <div class="dt-ml-threshold__track">
      <span class="dt-ml-threshold__rail" />
      <span class="dt-ml-threshold__mark" :style="markStyle" />
    </div>
    <p class="dt-ml-threshold__ends">
      <span>最低 {{ ends.low }}</span>
      <span>向右移动可提高阈值，通常会减少预测为正类的样本数。</span>
      <span>最高 {{ ends.high }}</span>
    </p>
    <p class="dt-ml-threshold__read">{{ readText }}</p>
    <p class="dt-ml-threshold__note">{{ trainedText }}</p>
    <MatrixTable
      :labels="stand.labels"
      :matrix="stand.matrix"
      :caption="MATRIX_CAPTION"
    />
    <StatCards :items="stand.cards" space="column" />
    <p class="dt-ml-threshold__read">{{ stand.summary }}</p>
    <p class="dt-ml-threshold__note">{{ stand.offset }}</p>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-threshold {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;

  &__track {
    position: relative;
    height: 0.5rem;
    margin: 0 8px;
  }

  &__rail {
    position: absolute;
    top: 3px;
    right: 0;
    left: 0;
    height: 2px;
    background: rgba(var(--neutral-fg-rgb), 0.55);
  }

  &__mark {
    position: absolute;
    top: 0;
    width: 2px;
    height: 100%;
    background: var(--text-secondary);
  }

  &__ends {
    display: flex;
    gap: 0.5rem;
    justify-content: space-between;
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__read {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__note {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
