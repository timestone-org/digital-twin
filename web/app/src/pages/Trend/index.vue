<script setup lang="ts">
/** @fileoverview 趋势分析主页面，按权限切换展示点位历史与数据台账视图并支持深链预选。 */
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { PERMISSION_CODES } from '@dt/contracts'
import type { DtSegmentedOption } from '@dt/contracts'
import { DtEmpty, DtSegmented } from '@dt/ui'

import { AppShell } from '@/components/layout'
import { readTrendDeepLink } from '@/features/trend/trendLink'
import { useAuthStore } from '@/stores/auth'
import DatasetTrendSource from './components/DatasetTrendSource.vue'
import PointTrendSource from './components/PointTrendSource.vue'

const route = useRoute()
const auth = useAuthStore()

const deepLink = computed(() => readTrendDeepLink(route.query))

const canReadPoints = computed(() => auth.can([PERMISSION_CODES.collectView]))
const canReadDatasets = computed(() => auth.can([PERMISSION_CODES.datasetView]))

const options = computed<DtSegmentedOption[]>(() => [
  ...(canReadPoints.value
    ? [{ value: 'point', label: '点位历史', icon: 'activity' }]
    : []),
  ...(canReadDatasets.value
    ? [{ value: 'dataset', label: '数据台账', icon: 'table' }]
    : []),
])

/** 当前选中的数据源标识。 */
const source = ref('')
watch(
  () => route.fullPath,
  () => {
    const link = deepLink.value
    source.value =
      link.source === 'dataset' && canReadDatasets.value
        ? 'dataset'
        : (options.value[0]?.value ?? 'dataset')
  },
  { immediate: true },
)
</script>

<template>
  <AppShell title="趋势分析" subtitle="点位历史 · 数据台账">
    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtSegmented
        v-if="options.length > 1"
        :model-value="source"
        :options="options"
        variant="tabs"
        aria-label="数据源"
        @update:model-value="source = $event"
      />

      <PointTrendSource
        v-if="source === 'point' && canReadPoints"
        :key="route.fullPath"
        :initial="deepLink.point"
        :initial-error="deepLink.pointError"
      />
      <DatasetTrendSource
        v-else-if="source === 'dataset' && canReadDatasets"
        :key="deepLink.tableId ?? ''"
        :initial-table-id="deepLink.tableId"
      />
      <DtEmpty
        v-else
        icon="chart-line"
        title="暂无可访问的数据源"
        hint="请联系管理员开通采集或数据台账的查看权限。"
      />
    </div>
  </AppShell>
</template>
