<script setup lang="ts">
/**
 * @fileoverview 报告模板编辑器顶栏动作条：常驻保存与生成，报告期选择与试算按宽收纳。
 */
import type { DtToolbarItem, ReportTemplate } from '@dt/contracts'
import { DtButton, DtToolbar } from '@dt/ui'
import { computed } from 'vue'
import PeriodInput from './PeriodInput.vue'

const props = defineProps<{
  period: string
  granularity: ReportTemplate['granularity']
  hasTemplate: boolean
  isDirty: boolean
  isSaving: boolean
  isTrialing: boolean
  canEdit: boolean
  canGenerate: boolean
  maxWidth?: number | undefined
}>()

const emit = defineEmits<{
  'update:period': [value: string]
  trial: []
  save: []
  generate: []
}>()

const isTrialDisabled = computed(
  () => !props.hasTemplate || !props.period.trim() || props.isSaving,
)
const isSaveDisabled = computed(() => !props.hasTemplate || props.isTrialing)
const isGenerateDisabled = computed(
  () =>
    !props.hasTemplate ||
    !props.period.trim() ||
    props.isTrialing ||
    (!props.canEdit && props.isDirty),
)

const toolbarItems = computed<DtToolbarItem[]>(() => [
  {
    id: 'period',
    label: '报告期',
    priority: 1,
    group: '报告期',
    keepOpen: true,
    minWidth: 204,
  },
  ...(props.canEdit
    ? [
        {
          id: 'trial',
          label: props.isTrialing ? '试算中…' : '试算',
          icon: 'activity',
          priority: 2,
          group: '预览',
          disabled: isTrialDisabled.value || props.isTrialing,
          minWidth: 72,
        } satisfies DtToolbarItem,
      ]
    : []),
])

/**
 * 响应溢出菜单选择并派发对应动作。
 * @param item 选中的工具条操作项
 */
function onOverflowSelect(item: DtToolbarItem): void {
  if (item.id === 'trial') emit('trial')
}
</script>

<template>
  <DtToolbar
    label="报告编辑器工具条"
    more-label="更多报告操作"
    :items="toolbarItems"
    :max-width="maxWidth"
    @select="onOverflowSelect"
  >
    <template #item-period>
      <PeriodInput
        :model-value="period"
        :granularity="granularity"
        :disabled="isSaving"
        @update:model-value="emit('update:period', $event)"
      />
    </template>
    <template #overflow-period>
      <div class="flex flex-col gap-1.5 text-xs">
        <span class="text-text-secondary">报告期</span>
        <PeriodInput
          :model-value="period"
          :granularity="granularity"
          :disabled="isSaving"
          @update:model-value="emit('update:period', $event)"
        />
      </div>
    </template>

    <template #item-trial>
      <DtButton
        :loading="isTrialing"
        :disabled="isTrialDisabled"
        variant="ghost"
        size="sm"
        icon="activity"
        @click="emit('trial')"
      >
        试算
      </DtButton>
    </template>

    <template v-if="canEdit || canGenerate" #end>
      <DtButton
        v-if="canEdit"
        :loading="isSaving"
        :disabled="isSaveDisabled"
        :variant="canGenerate ? 'outline' : 'solid'"
        size="sm"
        icon="save"
        @click="emit('save')"
      >
        保存模板
      </DtButton>
      <DtButton
        v-if="canGenerate"
        :loading="isSaving"
        size="sm"
        icon="play"
        :disabled="isGenerateDisabled"
        @click="emit('generate')"
      >
        {{ isDirty ? '保存并生成' : '生成 Word' }}
      </DtButton>
    </template>
  </DtToolbar>
</template>
