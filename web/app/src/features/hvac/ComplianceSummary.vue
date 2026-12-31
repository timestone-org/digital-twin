<script setup lang="ts">
/** @fileoverview 显示某次开机或预测采用的逐台季节与达标范围。 */
import { computed } from 'vue'
import type { AcEffectiveCompliance } from '@dt/contracts'

const props = defineProps<{ items: readonly AcEffectiveCompliance[] }>()
const rows = computed(() =>
  props.items.map((item) => ({
    serial: item.serial,
    season: item.season === 'winter' ? '冬季' : '非冬季',
    ranges: item.limits
      .map((limit) => {
        const name = limit.metric === 'workshop_temp_avg' ? '温度' : '湿度'
        const unit = limit.metric === 'workshop_temp_avg' ? '℃' : '%RH'
        return `${name} ${limit.lower_limit ?? '不限'}～${limit.upper_limit ?? '不限'} ${unit}`
      })
      .join('，'),
  })),
)
const groups = computed(() => {
  const byRange = new Map<string, string[]>()
  for (const row of rows.value) {
    const label = row.season + ' · ' + (row.ranges || '未限制范围')
    const serials = byRange.get(label) ?? []
    serials.push(row.serial)
    byRange.set(label, serials)
  }
  return Array.from(byRange, ([label, serials]) => ({ label, serials }))
})
</script>

<template>
  <div
    v-if="rows.length > 0"
    class="grid gap-2 rounded-md border border-border-subtle bg-surface-sunken px-3 py-2 text-xs text-text-secondary"
    aria-label="本次采用的达标范围"
  >
    <p class="m-0 font-medium text-text-primary">本次采用的达标范围</p>
    <div v-for="group in groups" :key="group.label" class="leading-5">
      <span class="font-mono text-accent-on-surface">{{
        group.serials.join('、')
      }}</span>
      · {{ group.label }}
    </div>
  </div>
</template>
