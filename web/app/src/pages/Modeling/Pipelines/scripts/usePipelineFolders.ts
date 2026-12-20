/** @fileoverview 读取工作流文件夹目录并提交文件夹管理操作。 */
import type { ModelingPipelineFolder } from '@dt/contracts'
import { useToast } from '@dt/ui'
import { onScopeDispose, ref, shallowRef } from 'vue'
import { newIdempotencyKey } from '@/api/idempotency'
import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { WorkflowFolderOperation } from './pipelineFolderTree'

const FOLDER_PAGE_SIZE = 100 // 文件夹分页拉取条数

/**
 * 分页读取全部工作流文件夹列表。
 * @param signal 请求取消信号
 */
async function readFolders(
  signal: AbortSignal,
): Promise<ModelingPipelineFolder[]> {
  const folders: ModelingPipelineFolder[] = []
  for (let page = 1; !signal.aborted; page += 1) {
    const result = await modeling.listModelingPipelineFolders(
      { page, size: FOLDER_PAGE_SIZE },
      signal,
    )
    folders.push(...result.items)
    if (result.items.length === 0 || page * result.size >= result.total) break
  }
  return folders
}

/** 移动工作流操作的执行结果。 */
type MoveEffect = { kind: 'move'; changed: number }
/** 文件夹增删改操作的执行结果。 */
type FolderEffect =
  { kind: 'create' | 'remove'; id: string } | { kind: 'rename' }
/** 文件夹管理弹窗提交后的结果联合类型。 */
type Effect = MoveEffect | FolderEffect

/**
 * 生成文件夹管理操作成功的提示文案。
 * @param effect 操作执行结果
 */
function successMessage(effect: Effect): string {
  if (effect.kind === 'move') {
    return effect.changed === 0
      ? '所选工作流已在目标位置'
      : `已移动 ${effect.changed} 条工作流`
  }
  return {
    create: '文件夹已创建',
    rename: '文件夹已重命名',
    remove: '文件夹已删除',
  }[effect.kind]
}

/**
 * 提交工作流文件夹增删改或移动操作。
 * @param operation 当前文件夹操作描述
 * @param value 文件夹名称或目标文件夹标识
 * @param pipelineIds 待移动的工作流标识列表
 * @param key 请求幂等键
 */
async function commit(
  operation: WorkflowFolderOperation,
  value: string | null,
  pipelineIds: readonly string[],
  key: string,
): Promise<Effect> {
  if (operation.kind === 'create' && value !== null) {
    const folder = await modeling.createModelingPipelineFolder(
      value,
      operation.parentId,
      key,
    )
    return { kind: 'create', id: folder.id }
  }
  if (operation.kind === 'rename' && value !== null) {
    await modeling.renameModelingPipelineFolder(operation.folder.id, value, key)
    return { kind: 'rename' }
  }
  if (operation.kind === 'remove') {
    await modeling.deleteModelingPipelineFolder(operation.folder.id, key)
    return { kind: 'remove', id: operation.folder.id }
  }
  if (operation.kind === 'move') {
    const result = await modeling.moveModelingPipelines(pipelineIds, value, key)
    return { kind: 'move', changed: result.moved_count }
  }
  throw new Error('缺少文件夹名称')
}

/** 管理工作流文件夹目录的加载状态与数据。 */
function useFolderDirectory() {
  const entries = shallowRef<ModelingPipelineFolder[]>([])
  const loading = ref(false)
  const error = ref('')
  const request = useRacedFetch()
  onScopeDispose(request.cancel)

  /** 重新加载全部工作流文件夹。 */
  async function load(): Promise<void> {
    loading.value = true
    error.value = ''
    await request.run(readFolders, {
      ok: (folders) => {
        entries.value = folders
      },
      fail: (caught) => {
        error.value = '文件夹加载失败。' + describeError(caught)
      },
      settled: () => {
        loading.value = false
      },
    })
  }
  return { entries, loading, error, load }
}

/** 管理工作流文件夹操作弹窗的打开、关闭与提交状态。 */
function useFolderDialog() {
  const operation = shallowRef<WorkflowFolderOperation | null>(null)
  const saving = ref(false)
  const error = ref('')
  const toast = useToast()
  let pipelineIds: readonly string[] = []
  let attempt: { input: string | null; key: string } | null = null
  let active = true
  onScopeDispose(() => {
    active = false
  })

  /**
   * 打开文件夹操作弹窗。
   * @param next 待执行的文件夹操作
   * @param ids 待移动的工作流标识列表
   */
  function open(
    next: WorkflowFolderOperation,
    ids: readonly string[] = [],
  ): void {
    if (saving.value) return
    operation.value = next
    pipelineIds = [...ids]
    attempt = null
    error.value = ''
  }

  /** 关闭文件夹操作弹窗。 */
  function close(): void {
    if (!saving.value) operation.value = null
  }

  /**
   * 提交当前文件夹操作弹窗的变更。
   * @param value 输入的文件夹名称或目标文件夹标识
   */
  async function save(value: string | null = null): Promise<Effect | null> {
    if (operation.value === null || saving.value) return null
    saving.value = true
    error.value = ''
    if (attempt?.input !== value)
      attempt = { input: value, key: newIdempotencyKey() }
    try {
      const effect = await commit(
        operation.value,
        value,
        pipelineIds,
        attempt.key,
      )
      if (!active) return null
      operation.value = null
      toast.success(successMessage(effect))
      return effect
    } catch (caught) {
      if (active) error.value = describeError(caught)
      return null
    } finally {
      if (active) saving.value = false
    }
  }
  return { operation, saving, error, open, close, save }
}

/** 提供工作流文件夹目录读取与管理弹窗状态。 */
export function usePipelineFolders() {
  return { ...useFolderDirectory(), dialog: useFolderDialog() }
}
