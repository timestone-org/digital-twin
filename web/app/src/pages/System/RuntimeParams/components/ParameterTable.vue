<script setup lang="ts">
/** @fileoverview 当前参数与环境默认值对照。 */
import { computed } from 'vue'
import { DtTable, DtTag, DtButton } from '@dt/ui'
import type { DtTableColumn, RuntimeParamItem } from '@dt/contracts'
import {
  formatRuntimeParamValue,
  TIER_TEXT,
} from '@/components/runtime/runtimeParamsMeta'

const props = defineProps<{ items: RuntimeParamItem[]; canEdit: boolean }>()
const emit = defineEmits<{ edit: [key: string] }>()

const BASE_COLUMNS: readonly DtTableColumn[] = [
  { key: 'parameter', label: '参数' },
  { key: 'configured', label: '配置值', width: '15%' },
  { key: 'baseline', label: '环境默认值', width: '15%' },
  { key: 'timing', label: '生效时间', width: '8rem' },
]

const ACTION_COLUMNS: readonly DtTableColumn[] = [
  { key: 'actions', label: '操作', width: '5rem' },
]

const columns = computed<readonly DtTableColumn[]>(() =>
  props.canEdit ? [...BASE_COLUMNS, ...ACTION_COLUMNS] : BASE_COLUMNS,
)

const rows = computed(() =>
  props.items.map((item) => ({
    ...item,
    id: item.key,
    configured: formatRuntimeParamValue(item.value),
    baseline: formatRuntimeParamValue(item.defaultValue),
    timing: TIER_TEXT[item.tier]?.label ?? item.tier,
  })),
)
</script>
<template>
  <DtTable :columns="columns" :rows="rows" fill fixed-layout min-width="42rem">
    <template #cell-parameter="{ row }">
      <div class="flex items-center gap-2 font-medium">
        {{ row.label
        }}<DtTag v-if="row.overridden" size="sm" intent="info">自定义</DtTag>
      </div>
      <code
        class="my-1 block break-all whitespace-normal text-xs text-text-secondary"
        >{{ row.envName }}</code
      >
      <div
        class="text-xs leading-relaxed whitespace-normal text-text-secondary"
      >
        {{ row.hint }}
      </div>
    </template>
    <template #cell-configured="{ row }"
      ><span class="break-all whitespace-normal tabular-nums"
        >{{ row.configured }} {{ row.unit }}</span
      ></template
    >
    <template #cell-baseline="{ row }"
      ><span
        class="break-all whitespace-normal text-text-secondary tabular-nums"
        >{{ row.baseline }} {{ row.unit }}</span
      ></template
    >
    <template #cell-timing="{ row }">{{ row.timing }}</template>
    <template #cell-actions="{ row }"
      ><DtButton
        v-if="canEdit"
        variant="ghost"
        size="sm"
        :aria-label="'编辑' + row.label"
        @click="emit('edit', row.key)"
        >编辑</DtButton
      ></template
    >
  </DtTable>
</template>
