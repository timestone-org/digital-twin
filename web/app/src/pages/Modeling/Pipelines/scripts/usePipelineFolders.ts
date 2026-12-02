/** @fileoverview 读取工作流文件夹目录并提交文件夹管理操作。 */
import type { ModelingPipelineFolder } from '@dt/contracts'
import { useToast } from '@dt/ui'
import { onScopeDispose, ref, shallowRef } from 'vue'
import { newIdempotencyKey } from '@/api/idempotency'
import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { WorkflowFolderOperation } from './pipelineFolderTree'

const FOLDER_PAGE_SIZE = 100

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

type MoveEffect = { kind: 'move'; changed: number }
type FolderEffect =
  { kind: 'create' | 'remove'; id: string } | { kind: 'rename' }
type Effect = MoveEffect | FolderEffect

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

function useFolderDirectory() {
  const entries = shallowRef<ModelingPipelineFolder[]>([])
  const loading = ref(false)
  const error = ref('')
  const request = useRacedFetch()
  onScopeDispose(request.cancel)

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

  function close(): void {
    if (!saving.value) operation.value = null
  }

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

export function usePipelineFolders() {
  return { ...useFolderDirectory(), dialog: useFolderDialog() }
}
