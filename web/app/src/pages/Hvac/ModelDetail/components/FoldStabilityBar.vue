<script setup lang="ts">
/** @fileoverview 展示各验证折非零时长样本的平均绝对误差稳定性对比。 */
import { computed } from 'vue'
import { DtHelpTip, DtProgress } from '@dt/ui'

import { formatMinutes } from '@/features/hvac/modelView'
import type { FoldStat } from '../scripts/foldStats'

// 按折稳定性指标说明文案
const FOLD_HELP =
  '按开机时间将样本分段，分别计算每个验证段中实际达标时长大于零的样本的平均绝对误差（MAE）。' +
  '若某段误差明显偏大，可结合该时段的工况进一步核查。'

const props = defineProps<{ stats: readonly FoldStat[] }>()

const top = computed(() =>
  Math.max(1, ...props.stats.map((stat) => stat.hotMae ?? 0)),
)
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1">
    <p class="flex items-center gap-1 text-xs font-medium text-text-primary">
      各折误差（非零时长样本 MAE）
      <DtHelpTip label="按折稳定性" :text="FOLD_HELP" />
    </p>
    <p v-if="props.stats.length === 0" class="text-xs text-text-secondary">
      当前组合暂无折外预测，无法评估各折稳定性。
    </p>
    <ul v-else class="m-0 grid list-none grid-cols-2 gap-x-3 gap-y-1 p-0">
      <li
        v-for="stat in props.stats"
        :key="stat.fold"
        class="flex min-w-0 items-center gap-2"
        :class="{ 'opacity-50': stat.hotMae === null }"
      >
        <span class="w-10 shrink-0 text-2xs text-text-secondary">
          折{{ stat.fold }}
        </span>
        <DtProgress
          v-if="stat.hotMae !== null"
          class="min-w-0 flex-1"
          size="sm"
          :value="stat.hotMae"
          :max="top"
        />
        <span v-else class="min-w-0 flex-1 text-2xs text-text-disabled">
          无非零样本
        </span>
        <span class="shrink-0 text-2xs text-text-primary">
          {{ stat.hotMae === null ? '—' : formatMinutes(stat.hotMae) }}
        </span>
      </li>
    </ul>
  </div>
</template>
