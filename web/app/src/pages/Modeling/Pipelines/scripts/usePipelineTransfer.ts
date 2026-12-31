/** @fileoverview 工作流 JSON 文件预检、导入表单与下载状态。 */
import type {
  ModelingImportInspection,
  ModelingPipelineImportInput,
} from '@dt/contracts'
import { useToast } from '@dt/ui'
import { computed, onBeforeUnmount, ref } from 'vue'

import * as transfer from '@/api/modelingTransfer'
import { newIdempotencyKey } from '@/api/idempotency'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { usePipelineExport } from './usePipelineExport'
import {
  describeImportError,
  jsonFingerprint,
  readDocument,
} from './pipelineTransferFile'

/** 管理工作流导入弹窗的表单状态、校验与请求控制。 */
function useImportForm() {
  const isOpen = ref(false)
  const isReading = ref(false)
  const isSaving = ref(false)
  const inspection = ref<ModelingImportInspection | null>(null)
  const error = ref('')
  const code = ref('')
  const name = ref('')
  const description = ref('')
  const fileName = ref('')
  const folderId = ref<string | null>(null)
  const reading = useRacedFetch()
  const saving = useRacedFetch()
  const attempt = ref<{ payload: string; key: string } | null>(null)
  const codeError = computed(() =>
    code.value !== '' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(code.value)
      ? '1–64 个字母、数字、点、下划线或短横线，首位为字母或数字'
      : '',
  )
  const canSubmit = computed(
    () =>
      inspection.value?.can_import === true &&
      code.value.trim() !== '' &&
      codeError.value === '' &&
      name.value.trim() !== '' &&
      name.value.trim().length <= 128 &&
      !isReading.value &&
      !isSaving.value,
  )

  return {
    isOpen,
    isReading,
    isSaving,
    inspection,
    error,
    code,
    name,
    description,
    fileName,
    folderId,
    reading,
    saving,
    attempt,
    codeError,
    canSubmit,
  }
}

/** 工作流导入表单状态对象类型。 */
type ImportForm = ReturnType<typeof useImportForm>

/**
 * 为当前导入请求载荷获取或复用幂等键。
 * @param form 导入表单状态对象
 * @param input 待提交的导入请求体
 */
function submissionKey(
  form: ImportForm,
  input: ModelingPipelineImportInput,
): string {
  const payload = jsonFingerprint(input)
  if (form.attempt.value?.payload !== payload) {
    form.attempt.value = { payload, key: newIdempotencyKey() }
  }
  return form.attempt.value.key
}

/**
 * 关闭工作流导入弹窗并重置临时状态。
 * @param form 导入表单状态对象
 */
function closeImport(form: ImportForm): void {
  if (form.isSaving.value) return
  form.reading.cancel()
  form.isReading.value = false
  form.isOpen.value = false
  form.inspection.value = null
  form.error.value = ''
  form.fileName.value = ''
}

/**
 * 读取所选工作流 JSON 文件并发起导入预检。
 * @param form 导入表单状态对象
 * @param files 用户选择的文件列表
 */
async function selectImport(form: ImportForm, files: File[]): Promise<void> {
  const file = files[0]
  if (!file || form.isSaving.value) return
  form.inspection.value = null
  form.error.value = ''
  form.fileName.value = file.name
  form.isReading.value = true
  await form.reading.run(
    async (signal) => {
      const document = await readDocument(file)
      if (signal.aborted) throw new Error('已取消')
      return await transfer.inspectPipelineImport(document, signal)
    },
    {
      ok: (result) => {
        form.inspection.value = result
        form.code.value = result.document.pipeline.code
        form.name.value = result.document.pipeline.name
        form.description.value = result.document.pipeline.description ?? ''
      },
      fail: (caught) => {
        form.error.value = describeImportError(caught)
      },
      settled: () => {
        form.isReading.value = false
      },
    },
  )
}

/**
 * 提交已通过预检的工作流导入请求。
 * @param form 导入表单状态对象
 * @param onImported 导入成功后的回调
 */
async function submitImport(
  form: ImportForm,
  onImported: (id: string) => void,
): Promise<void> {
  if (!form.canSubmit.value || !form.inspection.value) return
  form.isSaving.value = true
  form.error.value = ''
  const input = {
    document: form.inspection.value.document,
    code: form.code.value.trim(),
    name: form.name.value.trim(),
    description: form.description.value.trim() || null,
    ...(form.folderId.value === null ? {} : { folder_id: form.folderId.value }),
  }
  await form.saving.run(
    (signal) =>
      transfer.importPipeline(input, submissionKey(form, input), signal),
    {
      ok: (created) => {
        form.isSaving.value = false
        closeImport(form)
        useToast().success('工作流已导入，请核对数据源并校验后运行')
        onImported(created.id)
      },
      fail: (caught) => {
        form.error.value = describeError(caught)
      },
      settled: () => {
        form.isSaving.value = false
      },
    },
  )
}

/**
 * 提供工作流 JSON 文件预检导入与导出下载能力。
 * @param onImported 导入成功后的回调
 */
export function usePipelineTransfer(onImported: (id: string) => void) {
  const form = useImportForm()
  onBeforeUnmount(form.reading.cancel)
  onBeforeUnmount(form.saving.cancel)
  return {
    ...form,
    ...usePipelineExport(),
    open: (folderId: string | null) => {
      form.folderId.value = folderId
      form.isOpen.value = true
    },
    close: () => closeImport(form),
    select: (files: File[]) => selectImport(form, files),
    submit: () => submitImport(form, onImported),
    setName: (value: string) => {
      form.name.value = value
    },
    setCode: (value: string) => {
      form.code.value = value
    },
    setDescription: (value: string) => {
      form.description.value = value
    },
  }
}
