<script setup lang="ts">
/** @fileoverview 由本次推荐组合的达标时长倒推出目标时刻前的两种开机时间。 */
import { computed, ref } from 'vue'
import type { ModelRecommendEntry } from '@dt/contracts'
import { DtDateTimeInput, DtNotice, formatLocalMinute } from '@dt/ui'

const props = defineProps<{
  entries: readonly ModelRecommendEntry[]
  now: Date
}>()
const target = ref('')
const chosen = computed(() => props.entries.find((item) => item.is_recommended))
const targetMs = computed(() => Date.parse(target.value))
const elapsed = computed(() => targetMs.value <= props.now.getTime())
const starts = computed(() => {
  const entry = chosen.value
  if (!entry || !Number.isFinite(targetMs.value) || elapsed.value) return []
  return [
    { label: '预计开机（P50）', duration: entry.p50 },
    { label: '保守开机（P90）', duration: entry.p90 },
  ].flatMap(({ label, duration }) => {
    if (duration == null) return []
    const start = targetMs.value - duration * 60_000
    return {
      label,
      time: formatLocalMinute(start),
      passed: start < props.now.getTime(),
    }
  })
})
</script>

<template>
  <div
    v-if="chosen"
    class="grid items-center gap-3 rounded-md border border-border-subtle p-3 sm:grid-cols-[minmax(15rem,1fr)_1fr]"
  >
    <DtDateTimeInput
      v-model="target"
      size="sm"
      label="目标达标时刻"
      :hint="`按本次工况和推荐组合 ${chosen.set_key} 倒推开机时间。`"
    />
    <DtNotice v-if="target && elapsed" intent="warning"
      >目标时刻已过，请选择未来的达标时刻。</DtNotice
    >
    <dl
      v-if="starts.length"
      class="m-0 grid gap-2 sm:grid-cols-2"
      aria-live="polite"
    >
      <div v-for="start in starts" :key="start.label">
        <dt class="text-xs text-text-secondary">{{ start.label }}</dt>
        <dd class="m-0 text-sm font-semibold">
          {{ start.time }}
          <span v-if="start.passed" class="text-xs text-state-warning"
            >已错过</span
          >
        </dd>
      </div>
    </dl>
  </div>
</template>
