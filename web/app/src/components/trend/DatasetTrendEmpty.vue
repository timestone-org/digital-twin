<script setup lang="ts">
/** @fileoverview 台账查询成功但时段无记录时，按需定位末条数据。 */
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { DtEmpty, DtButton } from '@dt/ui'
import { listDatasetRecords } from '@/api/dataset'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { formatDateTime } from '@/utils/datetime'
import {
  rangeEndingAtRecord,
  type TrendRangeValue,
} from '@/features/trend/trendRange'

const props = defineProps<{ tableId: string; preset: string }>()
defineEmits<{ query: [range: TrendRangeValue] }>()
const latest = ref<string | null>(null)
const hint = ref('正在查找本台账的最近记录…')
const raced = useRacedFetch()
onMounted(() => {
  void raced.run(
    (signal) => listDatasetRecords(props.tableId, { limit: 1 }, signal),
    {
      ok: (result) => {
        latest.value = result.items[0]?.ts ?? null
        hint.value = latest.value
          ? '台账最近记录：' + formatDateTime(latest.value)
          : '这张台账还没有录入或采集记录。'
      },
      fail: () => {
        hint.value = '暂时无法读取最近记录，请稍后重试。'
      },
      settled: () => undefined,
    },
  )
})
onBeforeUnmount(raced.cancel)
</script>
<template>
  <DtEmpty
    class="min-h-0 flex-1"
    icon="chart-line"
    title="所选时段没有记录"
    :hint="hint"
  >
    <div class="flex flex-wrap justify-center gap-2">
      <DtButton
        v-if="preset !== '30d'"
        size="sm"
        data-test="trend-30d"
        @click="$emit('query', { preset: '30d', from: '', to: '' })"
        >查看最近 30 天</DtButton
      >
      <DtButton
        v-if="latest"
        size="sm"
        variant="outline"
        data-test="trend-last"
        @click="$emit('query', rangeEndingAtRecord(latest))"
        >查看末条记录前 24 小时</DtButton
      >
    </div>
  </DtEmpty>
</template>
