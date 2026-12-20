<script setup lang="ts">
/** @fileoverview 特征重要性视图，按降序条形展示各特征评分变化并列出无变化特征。 */
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import type { BarListItem } from '../scripts/barList'
import { grouped } from '../scripts/numbers'

import BarList from './BarList.vue'

const props = defineProps<{
  /** 特征名到置换后评分降幅的列表。 */
  metrics: readonly (readonly [string, number | null])[]
}>()

const LAST = Number.NEGATIVE_INFINITY // 缺失值排序哨兵

const MAX_NAMES = 12 // 无变化特征最多展示名称数

const sorted = computed(() =>
  [...props.metrics].sort(
    ([, left], [, right]) => (right ?? LAST) - (left ?? LAST),
  ),
)

const unused = computed(() =>
  sorted.value.filter(([, value]) => value === 0).map(([name]) => name),
)

const rows = computed<BarListItem[]>(() =>
  sorted.value
    .filter(([, value]) => value !== 0)
    .map(([name, value]) =>
      value !== null && value < 0
        ? { name, value, tone: 'dropped' as const }
        : { name, value },
    ),
)

const unusedText = computed(() => {
  const names = unused.value
  if (names.length === 0) return ''
  const rest = names.length - MAX_NAMES
  const tail = rest > 0 ? `，另有 ${grouped(rest)} 列` : ''
  const head = `以下 ${grouped(names.length)} 列置换后评分不变：`
  return `${head}${names.slice(0, MAX_NAMES).join('、')}${tail}`
})

const emptyText = computed(() =>
  unused.value.length > 0
    ? '各特征置换后模型评分均未变化'
    : '暂无特征重要性结果',
)
</script>

<template>
  <div class="dt-ml-importance">
    <BarList
      :items="rows"
      caption="数值表示随机置换单个特征后的平均评分降幅。负值（斜纹）表示置换后评分上升。"
      :empty-text="emptyText"
    />
    <p v-if="unusedText !== ''" class="dt-ml-importance__unused">
      {{ unusedText }}
    </p>
    <DtNotice intent="info">
      当前摘要未包含基准评分，无法判断评分下降的相对幅度。
    </DtNotice>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-importance {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &__unused {
    margin: -0.5rem 0 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
