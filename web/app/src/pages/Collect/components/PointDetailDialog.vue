<script setup lang="ts">
/** @fileoverview 点位实时状态、采集配置与历史趋势的只读详情。 */
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { RouterLink } from 'vue-router'
import { pointTrendTo } from '@/features/trend/trendLink'
import type {
  CollectPoint,
  CollectSource,
  PointReadingSample,
  PointSample,
} from '@dt/contracts'
import {
  DtField,
  DtLineChart,
  DtModal,
  DtNotice,
  DtSelect,
  DtIconButton,
} from '@dt/ui'
import { formatDateTime, formatTimestampMs } from '@/utils/datetime'
import { qualityLabel, formatPointValue } from '../scripts/liveFormat'
import PointArchiveEvidence from './PointArchiveEvidence.vue'
import SourceStateTag from './SourceStateTag.vue'
import { HISTORY_WINDOWS, usePointHistory } from '../scripts/usePointHistory'
import { sampleEvidence } from '../scripts/sampleEvidence'
import PointValueCell from './PointValueCell.vue'

const props = defineProps<{
  point: CollectPoint | null
  source: Pick<CollectSource, 'is_enabled' | 'runtime'> &
    Partial<Pick<CollectSource, 'read_mode' | 'poll_interval_ms'>>
  lastGood: PointReadingSample | undefined
  sample: PointSample | undefined
  stale: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const pointRef = computed(() => props.point)
const history = usePointHistory(pointRef)
const compareLink = computed(() => {
  const read = history.requested.value
  return props.point && read?.nodeKeys[0] === props.point.node_key
    ? pointTrendTo(props.point, read)
    : null
})
const numeric = computed(
  () =>
    props.point !== null && ['float', 'int'].includes(props.point.data_type),
)
const sampleTime = computed(() =>
  props.sample !== undefined && props.sample.state !== 'error'
    ? formatTimestampMs(props.sample.timestampMs)
    : '—',
)
const now = ref(Date.now())
const stopClock = watch(
  pointRef,
  (point, _, cleanup) => {
    if (!point) return
    now.value = Date.now()
    const timer = setInterval(() => {
      now.value = Date.now()
    }, 1000)
    cleanup(() => clearInterval(timer))
  },
  { immediate: true },
)
onBeforeUnmount(stopClock)
const evidence = computed(() => sampleEvidence(props, now.value))
const aggregateOptions = [
  { value: 'avg', label: '平均值' },
  { value: 'max', label: '最大值' },
  { value: 'min', label: '最小值' },
]
</script>

<template>
  <DtModal
    :model-value="point !== null"
    :title="point?.name ?? '点位详情'"
    width="60rem"
    @update:model-value="emit('close')"
  >
    <div v-if="point" class="flex flex-col gap-4">
      <div class="grid gap-3 sm:grid-cols-3">
        <DtField label="数据源连接">
          <SourceStateTag
            :runtime="source.runtime"
            :is-enabled="source.is_enabled"
          />
          <span
            v-if="source.runtime.updated_at"
            class="text-xs text-text-secondary"
          >
            连接状态上报于 {{ formatDateTime(source.runtime.updated_at) }}
          </span>
        </DtField>
        <DtField label="当前读数"
          ><PointValueCell
            :sample="sample"
            :unit="point.unit"
            :stale="evidence.stale"
        /></DtField>
        <DtField label="最近有效采样">
          <span v-if="lastGood" class="text-sm">
            {{ formatTimestampMs(lastGood.timestampMs) }} ·
            {{ formatPointValue(lastGood.value, point.unit) }} ·
            {{ qualityLabel(lastGood.quality) }}
          </span>
          <span v-else class="text-sm text-text-secondary">等待有效采样</span>
        </DtField>
      </div>
      <dl class="grid grid-cols-[6rem_minmax(0,1fr)] gap-2 text-sm">
        <dt>最近采样</dt>
        <dd class="m-0">完整采样时间 {{ sampleTime }} · {{ evidence.age }}</dd>
        <dt>判断依据</dt>
        <dd class="m-0" :class="{ 'text-state-warning': evidence.stale }">
          {{ evidence.reason }}
        </dd>
        <dt>归档配置</dt>
        <dd class="m-0">
          {{ point.archive_enabled ? '已开启记录' : '未开启记录' }}
        </dd>
        <dt>编码</dt>
        <dd class="m-0 break-all font-mono">{{ point.code }}</dd>
        <dt>寻址串</dt>
        <dd class="m-0 break-all font-mono">{{ point.address }}</dd>
        <dt>描述</dt>
        <dd class="m-0">{{ point.description || '—' }}</dd>
        <dt>类型／单位</dt>
        <dd class="m-0">{{ point.data_type }} / {{ point.unit ?? '—' }}</dd>
        <dt>采样间隔</dt>
        <dd class="m-0">{{ point.sampling_interval_ms }} ms</dd>
        <dt>归档死区</dt>
        <dd class="m-0">{{ point.deadband }}</dd>
        <dt>归档心跳</dt>
        <dd class="m-0">{{ point.archive_max_interval_ms }} ms</dd>
      </dl>
      <DtNotice v-if="!point.archive_enabled" intent="info">
        当前未开启记录历史，仍可查看此前已保存的历史。
      </DtNotice>
      <PointArchiveEvidence :point="point" />
      <template v-if="numeric">
        <div class="flex flex-wrap items-end gap-3">
          <DtSelect
            v-model="history.windowMinutes.value"
            :options="HISTORY_WINDOWS"
            label="历史范围"
          />
          <DtSelect
            v-model="history.aggregate.value"
            :options="aggregateOptions"
            label="统计方式"
          />
          <RouterLink
            v-if="compareLink"
            :to="compareLink"
            class="inline-flex items-center rounded-md px-2 py-1 text-sm text-accent-on-surface underline"
          >
            在趋势分析中比较
          </RouterLink>
          <DtIconButton
            variant="outline"
            :loading="history.loading.value"
            intent="neutral"
            icon="refresh-cw"
            label="刷新历史"
            @click="history.reload"
          />
        </div>
        <DtNotice v-if="history.error.value" intent="danger">
          {{ history.error.value }}
        </DtNotice>
        <DtNotice v-if="history.result.value?.is_truncated" intent="warning">
          历史结果未完整返回，请缩小时间范围。
        </DtNotice>
        <DtLineChart
          :series="history.series.value"
          :loading="history.loading.value"
          aria-label="点位历史趋势"
        />
        <p class="m-0 text-xs text-text-secondary">
          趋势按
          {{ history.result.value?.interval ?? '时间桶' }}
          聚合。缺少读数的时段显示为断点，不能视为零值。启用历史归档后，请通过查询确认数据是否已写入。
        </p>
      </template>
      <DtNotice v-else intent="info">
        此点位为非数值类型，当前不绘制数值趋势。
      </DtNotice>
    </div>
  </DtModal>
</template>
