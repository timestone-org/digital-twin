/**
 * @fileoverview 工作流列表上的创建、复制、编辑与删除。
 */
import type { ModelingPipelineSummary } from '@dt/contracts'
import { useToast } from '@dt/ui'
import { onBeforeUnmount, ref } from 'vue'

import * as modeling from '@/api/modeling'
import { createWorkflowFromTemplate } from '@/api/modelingWorkflow'
import { newClientUuid } from '@/api/idempotency'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

import { PIPELINE_TEMPLATES } from './templates'
import { savedTemplateId } from './workflowTemplateChoice'
import { usePipelineRemoval } from './usePipelineRemoval'

/** 表单弹窗当前编辑的工作流草稿；新建时 `id` 为 `null`。 */
export interface PipelineDraft {
  id: string | null
  code: string
  name: string
  description: string
  sourcePipelineId?: string
  folderId?: string
}

const BLANK: PipelineDraft = { id: null, code: '', name: '', description: '' } // 新建工作流默认空草稿

/**
 * 提交工作流新建、复制或编辑请求。
 * @param input 工作流表单草稿
 * @param templateKey 选中的模板标识
 * @param signal 请求取消信号
 */
async function submit(
  input: PipelineDraft,
  templateKey: string,
  signal: AbortSignal,
): Promise<string | null> {
  if (input.sourcePipelineId !== undefined) {
    const source = await modeling.getModelingPipeline(
      input.sourcePipelineId,
      signal,
    )
    if (signal.aborted) return null
    const created = await modeling.createModelingPipeline({
      code: input.code,
      name: input.name.trim(),
      description: input.description || null,
      graph: structuredClone(source.graph),
      ...(input.folderId === undefined ? {} : { folder_id: input.folderId }),
    })
    return created.id
  }
  if (input.id === null) {
    return createFromTemplate(input, templateKey)
  }
  await modeling.updateModelingPipeline(input.id, {
    name: input.name,
    description: input.description || null,
  })
  return null
}

/**
 * 按选中的内置或已保存模板创建工作流。
 * @param input 新建工作流表单草稿
 * @param templateKey 选中的模板标识
 */
async function createFromTemplate(
  input: PipelineDraft,
  templateKey: string,
): Promise<string> {
  const body = {
    code: input.code,
    name: input.name.trim(),
    description: input.description || null,
    ...(input.folderId === undefined ? {} : { folder_id: input.folderId }),
  }
  const templateId = savedTemplateId(templateKey)
  if (templateId !== null) {
    return (await createWorkflowFromTemplate(templateId, body)).id
  }
  const template = PIPELINE_TEMPLATES.find((item) => item.key === templateKey)
  const created = await modeling.createModelingPipeline({
    ...body,
    ...(template ? { graph: template.build() } : {}),
  })
  return created.id
}

/**
 * 将工作流摘要转换为编辑表单草稿。
 * @param row 目标工作流摘要
 */
function draftOf(row: ModelingPipelineSummary): PipelineDraft {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description ?? '',
  }
}

/**
 * 管理工作流表单草稿与保存请求状态。
 * @param onDone 保存成功后的刷新回调
 */
function usePipelineSaving(onDone: () => void) {
  const draft = ref<PipelineDraft | null>(null)
  const isSaving = ref(false)
  const toast = useToast()
  const operation = useRacedFetch()
  onBeforeUnmount(operation.cancel)

  /**
   * 保存工作流新建、复制或编辑变更。
   * @param input 工作流表单草稿
   * @param templateKey 选中的模板标识
   */
  async function save(
    input: PipelineDraft,
    templateKey = '',
  ): Promise<string | null> {
    if (isSaving.value) return null
    isSaving.value = true
    let createdId: string | null = null
    await operation.run((signal) => submit(input, templateKey, signal), {
      ok: (id) => {
        createdId = id
        draft.value = null
        toast.success(
          input.sourcePipelineId !== undefined
            ? '工作流已复制，接下来在副本中修改'
            : input.id === null
              ? '工作流已创建，接下来在流程图中配置'
              : '已保存',
        )
        onDone()
      },
      fail: (caught) => toast.error(describeError(caught)),
      settled: () => {
        isSaving.value = false
      },
    })
    return createdId
  }

  return { draft, isSaving, save }
}

/**
 * 提供工作流列表的创建、复制、编辑与删除操作。
 * @param onDone 操作完成后的刷新回调
 */
export function usePipelineOps(onDone: () => void) {
  const { draft, isSaving, save } = usePipelineSaving(onDone)
  const remove = usePipelineRemoval(isSaving, onDone)
  return {
    draft,
    isSaving,
    save,
    remove,
    openCreate: (folderId?: string) => {
      if (isSaving.value) return
      draft.value = {
        ...BLANK,
        code: `model_${newClientUuid().slice(0, 8)}`,
        ...(folderId === undefined ? {} : { folderId }),
      }
    },
    openEdit: (row: ModelingPipelineSummary) => {
      if (isSaving.value) return
      draft.value = draftOf(row)
    },
    openCopy: (row: ModelingPipelineSummary) => {
      if (isSaving.value) return
      draft.value = {
        ...draftOf(row),
        id: null,
        sourcePipelineId: row.id,
        ...(row.folder_id ? { folderId: row.folder_id } : {}),
        code: `model_${newClientUuid().replaceAll('-', '')}`,
        name: `${Array.from(row.name).slice(0, 125).join('')} 副本`,
      }
    },
    close: () => {
      if (!isSaving.value) draft.value = null
    },
  }
}
