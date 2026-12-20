<script setup lang="ts">
/** @fileoverview 创建或复制独立工作流，以及修改已有工作流的名称和说明。 */
import {
  DtButton,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtTextarea,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'
import { useFormDirty } from '@/composables/useFormDirty'
import type { PipelineDraft } from '../scripts/usePipelineOps'
import type { WorkflowTemplateChoice } from '../scripts/workflowTemplateChoice'
import WorkflowTemplateDialog from './WorkflowTemplateDialog.vue'

const props = defineProps<{
  draft: PipelineDraft | null
  isSaving: boolean
  canManage?: boolean
}>()
const emit = defineEmits<{
  submit: [draft: PipelineDraft, templateKey: string]
  close: []
}>()
const form = ref<PipelineDraft>({
  id: null,
  code: '',
  name: '',
  description: '',
})
// 新建工作流默认模板选项
const DEFAULT_TEMPLATE = {
  key: 'regression',
  label: '回归预测',
}
const selection = ref<WorkflowTemplateChoice | null>(DEFAULT_TEMPLATE)
const isChoosingTemplate = ref(false)
const isCreate = computed(() => form.value.id === null)
const isCopy = computed(() => form.value.sourcePipelineId !== undefined)
const isTemplateCreate = computed(() => isCreate.value && !isCopy.value)
const title = computed(() =>
  isCopy.value
    ? '复制工作流'
    : isCreate.value
      ? '新建工作流'
      : '编辑工作流信息',
)
const description = computed(() =>
  isCopy.value
    ? '从已保存的工作流创建独立副本，保留原工作流。'
    : isCreate.value
      ? '填写工作流名称，可选择模板作为起点，再进入流程图配置。'
      : '修改名称和说明，保留现有流程图。',
)
const submitText = computed(() =>
  isCopy.value
    ? '复制并进入流程图'
    : isCreate.value
      ? '创建并进入流程图'
      : '保存',
)
const codeError = computed(() => {
  if (!isCreate.value || form.value.code === '') return ''
  return /^[a-z][a-z0-9_]{1,63}$/.test(form.value.code)
    ? ''
    : '小写字母开头，只能用小写字母、数字与下划线，2–64 个字符'
})
const canSubmit = computed(
  () =>
    form.value.name.trim() !== '' &&
    (!isCreate.value || form.value.code !== '') &&
    (!isTemplateCreate.value || selection.value !== null) &&
    codeError.value === '',
)
const dirty = useFormDirty(() => ({
  form: form.value,
  templateKey: selection.value?.key,
}))
watch(
  () => props.draft,
  (next) => {
    if (next === null) return
    form.value = { ...next }
    selection.value = DEFAULT_TEMPLATE
    isChoosingTemplate.value = false
    dirty.markClean()
  },
  { immediate: true, flush: 'post' },
)

/**
 * 应用所选模板并在名称为空时以模板名称预填。
 * @param choice 选中的工作流模板
 */
function selectTemplate(choice: WorkflowTemplateChoice): void {
  selection.value = choice
  if (!form.value.name.trim())
    form.value.name = Array.from(choice.label).slice(0, 128).join('')
  isChoosingTemplate.value = false
}

/**
 * 清理已被删除的当前选中模板。
 * @param key 被删除的模板标识
 */
function templateDeleted(key: string): void {
  if (selection.value?.key === key) selection.value = null
}
</script>

<template>
  <DtModal
    :model-value="props.draft !== null"
    :title="title"
    :description="description"
    width="44rem"
    :dirty="dirty.isDirty.value"
    :close-on-backdrop="!isSaving"
    @update:model-value="!isSaving && emit('close')"
  >
    <div class="flex flex-col gap-6">
      <DtField
        v-if="isTemplateCreate"
        label="工作流模板"
        hint="模板只作为创建起点，新工作流可独立修改。"
      >
        <div class="flex flex-wrap items-center justify-between gap-3">
          <span>{{ selection?.label ?? '请选择模板' }}</span>
          <DtButton
            variant="outline"
            size="sm"
            :disabled="isSaving"
            @click="isChoosingTemplate = true"
            >选择模板</DtButton
          >
        </div>
      </DtField>
      <DtNotice v-if="isCopy" intent="info">
        复制已保存的算子、参数、连线和位置，副本可独立修改。运行记录、模型版本和部署不会复制。
      </DtNotice>
      <form
        id="pipeline-details"
        class="dt-form-grid pipeline-details"
        @submit.prevent="
          canSubmit &&
          !isSaving &&
          !isChoosingTemplate &&
          emit('submit', form, isTemplateCreate ? (selection?.key ?? '') : '')
        "
      >
        <DtInput
          v-model="form.name"
          label="工作流名称"
          placeholder="例如：1 号冷机能耗预测"
          :maxlength="128"
          :disabled="isSaving"
          required
        />
        <DtInput
          v-model="form.code"
          label="编码"
          :hint="
            isCreate
              ? '已自动生成，可修改；创建后保持不变。'
              : '编码创建后保持不变。'
          "
          :error="codeError"
          :disabled="!isCreate || isSaving"
          :maxlength="64"
          required
        />
        <DtTextarea
          v-model="form.description"
          class="dt-form-grid__wide"
          label="说明（选填）"
          placeholder="记录分析目标或数据范围，方便下次继续建模"
          :rows="2"
          :disabled="isSaving"
        />
      </form>
    </div>
    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="isSaving"
        @click="emit('close')"
        >取消</DtButton
      >
      <DtButton
        type="submit"
        form="pipeline-details"
        :disabled="!canSubmit"
        :loading="isSaving"
        :icon="isCreate ? 'arrow-right' : 'save'"
        >{{ submitText }}</DtButton
      >
    </template>
  </DtModal>
  <WorkflowTemplateDialog
    v-if="isChoosingTemplate && props.draft !== null"
    :selection="selection"
    :can-manage="canManage === true"
    @select="selectTemplate"
    @deleted="templateDeleted"
    @close="isChoosingTemplate = false"
  />
</template>

<style scoped lang="scss">
.pipeline-details {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  @media (width < 48rem) {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
