<script setup lang="ts">
/** @fileoverview 点位历史趋势查询无数据时探查最近归档时间并提供快捷时间范围切换入口。 */
import { onBeforeUnmount, ref, watch } from 'vue'
import { DtButton, DtEmpty } from '@dt/ui'

import { fetchLatestPointArchive } from '@/api/pointHistories'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  rangeEndingAtRecord,
  type TrendRangeValue,
} from '@/features/trend/trendRange'
import { formatDateTime } from '@/utils/datetime'

const props = defineProps<{
  nodeKeys: readonly string[]
  preset: string
}>()
defineEmits<{ query: [range: TrendRangeValue] }>()

const latest = ref<string | null>(null)
const hint = ref('正在查找所选点位的最近归档记录…')
const raced = useRacedFetch()

/**
 * 并行查询所选点位的最新归档读数并返回最近时间戳。
 * @param nodeKeys 已选点位键列表
 * @param signal 请求取消信号
 */
async function readLatestTimestamp(
  nodeKeys: readonly string[],
  signal: AbortSignal,
): Promise<string | null> {
  const settled = await Promise.allSettled(
    nodeKeys.map((key) => fetchLatestPointArchive(key, signal)),
  )
  let latestTs: string | null = null
  let latestMs = Number.NEGATIVE_INFINITY
  let hasSuccess = false
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue
    hasSuccess = true
    const ts = item.value?.ts
    if (!ts) continue
    const ms = Date.parse(ts)
    if (!Number.isNaN(ms) && ms > latestMs) {
      latestMs = ms
      latestTs = ts
    }
  }
  if (!hasSuccess && settled.length > 0) {
    throw new Error('latest-archive-unavailable')
  }
  return latestTs
}

/** 根据当前已选点位刷新最近归档提示。 */
function probeLatest(): void {
  latest.value = null
  hint.value = '正在查找所选点位的最近归档记录…'
  void raced.run((signal) => readLatestTimestamp(props.nodeKeys, signal), {
    ok: (found) => {
      latest.value = found
      hint.value = found
        ? `所选点位最近归档：${formatDateTime(found)}`
        : '所选点位暂无历史归档记录，请确认数据源正在采集且已启用归档。'
    },
    fail: () => {
      hint.value = '暂时无法读取最近归档时间，可尝试切换更长时间范围后重查。'
    },
    settled: () => undefined,
  })
}

watch(
  () => `${props.preset}|${props.nodeKeys.join(',')}`,
  () => probeLatest(),
  { immediate: true },
)

onBeforeUnmount(raced.cancel)
</script>

<template>
  <DtEmpty
    class="min-h-0 flex-1"
    icon="chart-line"
    title="所选时段暂无历史数据"
    :hint="hint"
  >
    <div class="flex flex-wrap justify-center gap-2">
      <DtButton
        v-if="preset !== '7d' && preset !== '30d'"
        size="sm"
        variant="outline"
        data-test="trend-7d"
        @click="$emit('query', { preset: '7d', from: '', to: '' })"
      >
        查看最近 7 天
      </DtButton>
      <DtButton
        v-if="preset !== '30d'"
        size="sm"
        data-test="trend-30d"
        @click="$emit('query', { preset: '30d', from: '', to: '' })"
      >
        查看最近 30 天
      </DtButton>
      <DtButton
        v-if="latest"
        size="sm"
        variant="outline"
        data-test="trend-last"
        @click="$emit('query', rangeEndingAtRecord(latest))"
      >
        查看末条归档前 24 小时
      </DtButton>
    </div>
  </DtEmpty>
</template>
