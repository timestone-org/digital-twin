<script setup lang="ts">
/** @fileoverview 报告模板新建弹窗组件。 */
import { ref, watch } from 'vue'
import { DtButton, DtInput, DtModal, DtNotice, DtTextarea } from '@dt/ui'
import type { ReportTemplate } from '@dt/contracts'
import * as api from '@/api/reports'
import { useFormDirty } from '@/composables/useFormDirty'
import { describeError } from '@/composables/useAsyncList'
import { blankReport, REPORT_CODE_PATTERN } from '../../scripts/reportDocument'

const isOpen = defineModel<boolean>({ required: true })
defineProps<{ forSchedule?: boolean }>()
const emit = defineEmits<{ created: [template: ReportTemplate] }>()
const name = ref('')
const code = ref('')
const description = ref('')
const { isDirty } = useFormDirty([name, code, description], () => isOpen.value)
const error = ref('')
const codeError = ref('')
const isSaving = ref(false)

/** 重置新建报告模板表单字段与错误提示。 */
function resetForm(): void {
  name.value = ''
  code.value = ''
  description.value = ''
  error.value = ''
  codeError.value = ''
}

watch(isOpen, () => {
  resetForm()
})

/** 校验表单并提交创建报告模板。 */
async function create(): Promise<void> {
  if (isSaving.value) return
  const trimmedName = name.value.trim()
  const trimmedCode = code.value.trim()
  codeError.value =
    REPORT_CODE_PATTERN.test(trimmedCode) && trimmedCode.length <= 64
      ? ''
      : '只能用英文字母、数字和下划线，且不能以数字开头（最多 64 字符）'
  if (codeError.value !== '' || !trimmedName) return
  isSaving.value = true
  error.value = ''
  try {
    const created = await api.createReport({
      ...blankReport(trimmedName, description.value.trim()),
      code: trimmedCode,
    })
    isOpen.value = false
    resetForm()
    emit('created', created)
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="isOpen"
    width="40rem"
    :dirty="isDirty"
    :close-on-backdrop="!isSaving"
    :prevent-close="isSaving"
    title="新建报告模板"
    @update:model-value="
      (nextOpen) => {
        if (!isSaving) isOpen = nextOpen
      }
    "
  >
    <div class="flex flex-col gap-3">
      <DtInput v-model="name" label="报告名称" size="sm" />
      <DtInput
        v-model="code"
        label="模板编码"
        size="sm"
        hint="英文字母或下划线开头，使用字母、数字、下划线"
        :error="codeError"
      />
      <DtTextarea
        v-model="description"
        label="模板说明（可选）"
        :rows="2"
        placeholder="简述用途、受众或数据口径"
      />
      <DtNotice v-if="error" intent="danger">
        {{ error }}
      </DtNotice>
    </div>
    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="isSaving"
        @click="
          () => {
            if (!isSaving) isOpen = false
          }
        "
      >
        取消
      </DtButton>
      <DtButton
        :loading="isSaving"
        :disabled="!name.trim() || !code.trim()"
        icon="plus"
        @click="create"
      >
        {{ forSchedule ? '创建并选用' : '创建并编辑' }}
      </DtButton>
    </template>
  </DtModal>
</template>
