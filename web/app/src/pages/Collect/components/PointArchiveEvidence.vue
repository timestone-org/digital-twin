<script setup lang="ts">
/** @fileoverview 展示点位最近一条保留的原始归档和查询状态。 */
import { onBeforeUnmount, ref, watch } from 'vue'
import type { CollectPoint } from '@dt/contracts'
import { DtIconButton, DtNotice } from '@dt/ui'
import {
  fetchLatestPointArchive,
  type HistoryPointWire,
} from '@/api/pointHistories'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatTimeOfDay, formatDateTime } from '@/utils/datetime'
import { formatPointValue, qualityLabel } from '../scripts/liveFormat'

const props = defineProps<{ point: CollectPoint }>()
const row = ref<HistoryPointWire | null>(null)
const error = ref('')
const loading = ref(false)
const queried = ref('')
const request = useRacedFetch()

/** 重新查询当前点位最近一条原始归档记录。 */
async function reload(): Promise<void> {
  loading.value = true
  error.value = ''
  row.value = null
  const point = props.point
  await request.run(
    (signal) => fetchLatestPointArchive(point.node_key, signal),
    {
      ok: (found) => {
        row.value = found
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        queried.value = formatTimeOfDay()
        loading.value = false
      },
    },
  )
}
watch(
  () => props.point.id,
  () => void reload(),
  { immediate: true },
)
onBeforeUnmount(request.cancel)
</script>

<template>
  <section
    class="flex flex-col gap-1 rounded border border-border-subtle p-3"
    aria-label="最近实际归档"
  >
    <div class="flex items-center gap-2">
      <h3 class="m-0 text-sm font-semibold">最近实际归档</h3>
      <span v-if="queried && !loading" class="text-xs text-text-secondary"
        >归档查询结果 · 查询于 {{ queried }}</span
      >
      <DtIconButton
        label="刷新归档记录"
        icon="refresh-cw"
        size="sm"
        variant="ghost"
        :loading="loading"
        @click="reload"
      />
    </div>
    <p v-if="loading" class="m-0 text-sm text-text-secondary" role="status">
      正在读取归档记录…
    </p>
    <DtNotice v-else-if="error" intent="danger"
      >归档读取失败。{{ error }}</DtNotice
    >
    <p v-else-if="row" class="m-0 break-all text-sm">
      <time :datetime="row.ts">{{ formatDateTime(row.ts) }}</time> ·
      {{ formatPointValue(row.value, point.unit) }} ·
      {{ qualityLabel(row.quality) }}
    </p>
    <p v-else class="m-0 text-sm text-text-secondary">
      {{
        point.archive_enabled
          ? '已开启归档，尚无保留的归档记录。'
          : '归档已关闭，未查到保留的归档记录。'
      }}
    </p>
  </section>
</template>
