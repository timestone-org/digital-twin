<script setup lang="ts">
/** @fileoverview 模板列表和定时规则共用的新建模板表单。 */
import { ref } from 'vue'
import { DtButton, DtInput, DtNotice, DtModal } from '@dt/ui'
import type { ReportTemplate } from '@dt/contracts'
import * as api from '@/api/reports'
import { useFormDirty } from '@/composables/useFormDirty'
import { describeError } from '@/composables/useAsyncList'
import { blankReport } from '../../scripts/reportDocument'
const isOpen = defineModel<boolean>({ required: true })
defineProps<{ forSchedule?: boolean }>()
const emit = defineEmits<{ created: [template: ReportTemplate] }>()
const name = ref('')
const code = ref('')
const { isDirty } = useFormDirty([name, code], () => isOpen.value)
const error = ref('')
const codeError = ref('')
const isSaving = ref(false)
/** 模板编码的口径，与后端校验同一条正则。 */
const CODE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
async function create(): Promise<void> {
  // 先在这一格说清：交给后端只会得到一句不指向字段的「参数校验失败」
  codeError.value = CODE_PATTERN.test(code.value)
    ? ''
    : '只能用英文字母、数字和下划线，且不能以数字开头'
  if (codeError.value !== '') return
  isSaving.value = true
  error.value = ''
  try {
    const created = await api.createReport({
      ...blankReport(name.value),
      code: code.value,
    })
    isOpen.value = false
    name.value = ''
    code.value = ''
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
    v-model="isOpen"
    :dirty="isDirty"
    :close-on-backdrop="!isSaving"
    title="新建报告模板"
  >
    <div class="flex flex-col gap-3">
      <DtInput v-model="name" label="报告名称" size="sm" />
      <DtInput
        v-model="code"
        label="模板编码"
        size="sm"
        hint="字母开头，使用英文字母、数字、下划线"
        :error="codeError"
      />
      <DtNotice v-if="error" intent="danger">
        {{ error }}
      </DtNotice>
    </div>
    <template #footer>
      <DtButton
        :loading="isSaving"
        :disabled="!name || !code"
        size="sm"
        icon="plus"
        @click="create"
      >
        {{ forSchedule ? '创建并选用' : '创建并编辑' }}
      </DtButton>
    </template>
  </DtModal>
</template>
