<script setup lang="ts">
/** @fileoverview 报告编辑页的模板基础设置与页面版式摘要卡片。 */
import { computed } from 'vue'
import {
  DtButton,
  DtCard,
  DtCheckbox,
  DtInput,
  DtSelect,
  DtTextarea,
} from '@dt/ui'
import type { ReportPage, ReportTemplate } from '@dt/contracts'
import { GRANULARITIES } from '../../scripts/reportDocument'

const props = withDefaults(
  defineProps<{
    name: string
    description?: string | null | undefined
    granularity: ReportTemplate['granularity']
    enabled: boolean
    disabled: boolean
    canEdit: boolean
    page?: ReportPage | undefined
  }>(),
  { description: '', page: () => ({}) },
)

const emit = defineEmits<{
  'update:name': [value: string]
  'update:description': [value: string]
  'update:granularity': [value: ReportTemplate['granularity']]
  'update:enabled': [value: boolean]
  openPage: []
}>()

const pageSummary = computed(() => {
  const size = props.page.size ?? 'A4'
  const orientation = props.page.orientation === 'landscape' ? '横向' : '纵向'
  const font = props.page.font_family ?? '宋体'
  const pt = props.page.font_size_pt ?? 12
  return `${size} ${orientation} · ${font} ${pt}pt${props.page.is_toc_enabled ? ' · 自动目录' : ''}`
})

/**
 * 校验并派发报告周期变更。
 * @param value 选中的周期值
 */
function updateGranularity(value: string): void {
  if (
    value === 'day' ||
    value === 'month' ||
    value === 'quarter' ||
    value === 'year'
  ) {
    emit('update:granularity', value)
  }
}
</script>

<template>
  <DtCard title="模板与版式设置" icon="settings" padding="sm">
    <div class="flex flex-col gap-3">
      <DtInput
        :model-value="name"
        label="报告名称"
        size="sm"
        :disabled="disabled"
        @update:model-value="emit('update:name', $event)"
      />
      <DtTextarea
        :model-value="description ?? ''"
        label="模板说明（可选）"
        :rows="2"
        :disabled="disabled"
        placeholder="例如 供生产例会与大屏展示的能耗月报"
        @update:model-value="emit('update:description', $event)"
      />
      <DtSelect
        :model-value="granularity"
        label="报告周期"
        size="sm"
        :options="GRANULARITIES"
        :disabled="disabled"
        @update:model-value="updateGranularity"
      />
      <DtCheckbox
        :model-value="enabled"
        label="启用模板（启用后才可用于定时生成）"
        :disabled="disabled"
        @update:model-value="emit('update:enabled', $event)"
      />
      <div
        class="rounded border border-border-subtle p-2 text-xs text-text-secondary"
      >
        当前纸面：{{ pageSummary }}
      </div>
      <DtButton
        v-if="canEdit"
        size="sm"
        variant="outline"
        icon="settings"
        @click="emit('openPage')"
      >
        配置纸张、页眉页脚与水印
      </DtButton>
    </div>
  </DtCard>
</template>
