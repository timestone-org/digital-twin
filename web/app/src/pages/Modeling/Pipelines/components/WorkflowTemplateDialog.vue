<script setup lang="ts">
/** @fileoverview 新建工作流时从内置模板或已保存模板中选择起点。 */
import { DtButton, DtModal, DtSegmented } from '@dt/ui'
import { computed, ref, watch } from 'vue'
import { PIPELINE_TEMPLATES } from '../scripts/templates'
import {
  savedTemplateId,
  type WorkflowTemplateChoice,
} from '../scripts/workflowTemplateChoice'
import SavedTemplatePicker from './SavedTemplatePicker.vue'
import TemplatePicker from './TemplatePicker.vue'

const props = defineProps<{
  selection: WorkflowTemplateChoice | null
  canManage: boolean
}>()
const emit = defineEmits<{
  select: [choice: WorkflowTemplateChoice]
  deleted: [key: string]
  close: []
}>()
const source = ref('builtin')
const builtinKey = ref('regression')
const savedChoice = ref<WorkflowTemplateChoice | null>(null)
const isDeleting = ref(false)
watch(
  () => props.selection,
  (selection) => {
    if (selection === null) return
    const isSaved = savedTemplateId(selection.key) !== null
    source.value = isSaved ? 'saved' : 'builtin'
    builtinKey.value = isSaved ? 'regression' : selection.key
    savedChoice.value = isSaved ? selection : null
  },
  { immediate: true },
)
const choice = computed<WorkflowTemplateChoice | null>(() => {
  if (source.value === 'saved') return savedChoice.value
  const template = PIPELINE_TEMPLATES.find(
    (item) => item.key === builtinKey.value,
  )
  return template ? { key: template.key, label: template.label } : null
})
const sources = [
  { value: 'builtin', label: '内置模板' },
  { value: 'saved', label: '已保存模板' },
]

/**
 * 清理已删除模板的当前选中状态并向上通知。
 * @param key 已删除模板的唯一键
 */
function templateDeleted(key: string): void {
  if (savedChoice.value?.key === key) savedChoice.value = null
  emit('deleted', key)
}

/**
 * 切换模板来源标签页。
 * @param next 目标来源标识
 */
function changeSource(next: string): void {
  if (!isDeleting.value) source.value = next
}

/** 在未执行删除时关闭模板选择弹窗。 */
function close(): void {
  if (!isDeleting.value) emit('close')
}

/** 提交当前选中的工作流模板。 */
function applyChoice(): void {
  if (!isDeleting.value && choice.value !== null) emit('select', choice.value)
}
</script>

<template>
  <DtModal
    :model-value="true"
    title="选择工作流模板"
    description="选择一个起点，创建后可独立调整数据、算子和参数。"
    width="64rem"
    layer="confirm"
    :close-on-backdrop="!isDeleting"
    @update:model-value="close"
  >
    <div class="flex flex-col gap-4">
      <DtSegmented
        :model-value="source"
        :options="sources"
        :inert="isDeleting"
        aria-label="模板来源"
        @update:model-value="changeSource"
      />
      <TemplatePicker
        v-if="source === 'builtin'"
        v-model="builtinKey"
        :disabled="false"
      />
      <SavedTemplatePicker
        v-else
        :selected-key="savedChoice?.key ?? ''"
        :can-manage="canManage"
        @select="savedChoice = $event"
        @deleting="isDeleting = $event"
        @deleted="templateDeleted"
      />
    </div>
    <template #footer>
      <p class="mr-auto text-sm text-text-secondary">
        {{ choice ? `已选择：${choice.label}` : '请选择一个模板' }}
      </p>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="isDeleting"
        @click="close"
        >取消</DtButton
      >
      <DtButton :disabled="isDeleting || choice === null" @click="applyChoice"
        >使用所选模板</DtButton
      >
    </template>
  </DtModal>
</template>
