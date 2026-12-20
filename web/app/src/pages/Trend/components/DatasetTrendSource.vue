<script setup lang="ts">
/** @fileoverview 趋势分析页的数据台账源组件，支持选择台账并展示其趋势曲线。 */
import { onMounted, onUnmounted } from 'vue'

import { DtEmpty, DtNotice, DtSelect } from '@dt/ui'

import DatasetTrendChart from '@/components/trend/DatasetTrendChart.vue'
import PageWarning from '@/components/layout/PageWarning.vue'
import { useDatasetPicker } from '../scripts/useDatasetPicker'

const props = defineProps<{
  /** 预选台账 ID；未指定时为 null。 */
  initialTableId: string | null
}>()

const picker = useDatasetPicker()

onMounted(() => {
  void picker.load(props.initialTableId)
})

onUnmounted(picker.dispose)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <PageWarning
      v-if="picker.missingLink.value && !picker.tableId.value"
      title="未找到指定台账"
      :message="picker.missingLink.value"
    />

    <DtNotice v-if="picker.error.value" intent="danger" icon="alert-circle">
      {{ picker.error.value }}
    </DtNotice>
    <template v-if="picker.options.value.length === 0">
      <DtEmpty
        v-if="!picker.error.value"
        icon="table"
        title="暂无台账"
        hint="请在「数据台账」中创建台账并配置数据列。"
      />
    </template>
    <DatasetTrendChart
      v-else-if="picker.tableId.value !== '' && !picker.error.value"
      :key="picker.tableId.value"
      :table-id="picker.tableId.value"
      :columns="picker.columns.value"
    >
      <template #filters>
        <DtSelect
          :model-value="picker.tableId.value"
          :options="picker.options.value"
          label="数据台账"
          size="sm"
          @update:model-value="picker.select($event)"
        />
      </template>
    </DatasetTrendChart>
    <template v-else>
      <div class="w-72">
        <DtSelect
          :model-value="picker.tableId.value"
          :options="picker.options.value"
          label="数据台账"
          size="sm"
          @update:model-value="picker.select($event)"
        />
      </div>
      <DtEmpty
        v-if="picker.tableId.value === ''"
        icon="chart-line"
        title="请选择台账"
        hint="选择台账后可查看数据变化趋势。"
      />
    </template>
  </div>
</template>
