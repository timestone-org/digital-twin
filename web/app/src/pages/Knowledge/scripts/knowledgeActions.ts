/** @fileoverview 知识库页面的业务操作，涵盖库维护、文档管理、上传与检索。 */
import type { KnowledgeBaseMetadataPatch } from '@dt/contracts'
import {
  createBase,
  updateBaseMetadata,
  deleteBase,
  deleteDocument,
  readCapability,
  reparseDocument,
  searchBase,
  uploadDocument,
} from '@/api/knowledge'
import { BizError } from '@/api/client'
import {
  cancelSearch,
  guarded,
  messageOf,
  refreshDocuments,
  refreshLibrary,
  refreshBases,
} from './knowledgeState'
import type { KnowledgeState } from './knowledgeState'

const DEFAULT_STRATEGY = 'hybrid' // 新建知识库默认检索策略

/**
 * 取能力与库清单，恢复仍可见的目标库。
 * @param state 页面状态
 * @param baseId 从配置页返回的知识库标识
 */
export async function reload(
  state: KnowledgeState,
  baseId?: string,
): Promise<void> {
  if (state.isDisposed.value) return
  state.error.value = ''
  state.isLoading.value = true
  let isCurrent = false
  await state.reloadRace.run(
    async (signal) => {
      const capability = await readCapability(signal)
      signal.throwIfAborted()
      await refreshBases(state)
      signal.throwIfAborted()
      return capability
    },
    {
      ok: (capability) => {
        isCurrent = true
        state.capability.value = capability
      },
      fail: (cause) => {
        state.error.value = messageOf(cause)
      },
      settled: () => {
        state.isLoading.value = false
      },
    },
  )
  if (!isCurrent || state.isDisposed.value) return
  const target = state.bases.value.find((base) => base.id === baseId)
  if (target && target.id !== state.selectedId.value) {
    await select(state, target.id)
  } else if (state.selectedId.value === '' && state.bases.value[0]) {
    state.selectedId.value = state.bases.value[0].id
    await refreshDocuments(state)
  }
}

/**
 * 切换当前选中的知识库并清空旧检索结果。
 * @param state 页面状态
 * @param baseId 目标知识库标识
 */
export async function select(
  state: KnowledgeState,
  baseId: string,
): Promise<void> {
  cancelSearch(state)
  if (state.selectedId.value !== baseId) {
    state.documents.value = []
    state.documentTotal.value = 0
    state.documentPage.value = 1
  }
  state.selectedId.value = baseId
  await guarded(state, () => refreshDocuments(state))
}

/**
 * 切换文档列表页码并重新拉取当前页文档。
 * @param state 页面状态
 * @param page 目标页码
 */
export async function setDocumentPage(
  state: KnowledgeState,
  page: number,
): Promise<void> {
  if (!Number.isFinite(page)) return
  const next = Math.max(1, Math.trunc(page))
  if (next === state.documentPage.value) return
  state.documentPage.value = next
  await guarded(state, () => refreshDocuments(state))
}

/**
 * 调整文档列表每页条数并回到第一页重新拉取。
 * @param state 页面状态
 * @param size 新的每页条数
 */
export async function setDocumentSize(
  state: KnowledgeState,
  size: number,
): Promise<void> {
  if (!Number.isFinite(size)) return
  const next = Math.max(1, Math.trunc(size))
  if (next === state.documentSize.value) return
  state.documentSize.value = next
  state.documentPage.value = 1
  await guarded(state, () => refreshDocuments(state))
}

/**
 * 新建知识库并切换为当前选中项。
 * @param state 页面状态
 * @param name 知识库名称
 * @param description 知识库说明
 */
export async function create(
  state: KnowledgeState,
  name: string,
  description: string,
): Promise<boolean> {
  return guarded(state, async () => {
    const made = await createBase(name, description, DEFAULT_STRATEGY)
    state.countsRace.cancel()
    state.bases.value = [made, ...state.bases.value]
    await select(state, made.id)
  })
}

/**
 * 保存知识库元数据修改并更新对应列表项。
 * @param state 页面状态
 * @param baseId 目标知识库标识
 * @param changes 实际修改的字段
 */
export async function editMetadata(
  state: KnowledgeState,
  baseId: string,
  changes: KnowledgeBaseMetadataPatch,
): Promise<void> {
  const saved = await updateBaseMetadata(baseId, changes)
  if (state.isDisposed.value) return
  state.countsRace.cancel()
  state.bases.value = state.bases.value.map((base) =>
    base.id === baseId ? saved : base,
  )
}

/**
 * 删除指定知识库并在需要时清空当前选中项。
 * @param state 页面状态
 * @param baseId 待删除知识库标识
 */
export async function drop(
  state: KnowledgeState,
  baseId: string,
): Promise<boolean> {
  return guarded(state, async () => {
    await deleteBase(baseId)
    state.countsRace.cancel()
    state.bases.value = state.bases.value.filter((one) => one.id !== baseId)
    if (state.selectedId.value === baseId) {
      await select(state, '')
    }
  })
}

const DUPLICATE_DOCUMENT_CODE = 42308 // 重复文档错误码

/** 批量上传结果统计。 */
interface UploadTally {
  uploaded: number
  duplicates: string[]
  failures: string[]
  single: boolean
}

/**
 * 生成包含重复或失败明细的上传汇总文案；全部成功时返回空串。
 * @param tally 批量上传结果统计
 */
function tallyText(tally: UploadTally): string {
  if (tally.duplicates.length === 0 && tally.failures.length === 0) return ''
  const parts = [`已传 ${tally.uploaded} 份`]
  if (tally.duplicates.length > 0) {
    parts.push(
      `跳过 ${tally.duplicates.length} 份重复：${tally.duplicates.join('、')}`,
    )
  }
  if (tally.failures.length > 0) {
    parts.push(`失败 ${tally.failures.length} 份：${tally.failures.join('；')}`)
  }
  return parts.join('；')
}

/**
 * 上传单个文件并记录结果与进度。
 * @param state 页面状态
 * @param baseId 目标知识库标识
 * @param file 待上传文件
 * @param tally 当前批次结果统计
 */
async function uploadOne(
  state: KnowledgeState,
  baseId: string,
  file: File,
  tally: UploadTally,
): Promise<void> {
  state.upload.value = { name: file.name, ratio: 0 }
  try {
    await uploadDocument(baseId, file, {
      onProgress: (progress) => {
        state.upload.value = {
          name: file.name,
          ratio: progress.total > 0 ? progress.loaded / progress.total : 0,
        }
      },
    })
    tally.uploaded += 1
  } catch (cause) {
    if (cause instanceof BizError && cause.code === DUPLICATE_DOCUMENT_CODE) {
      tally.duplicates.push(file.name)
    } else {
      tally.failures.push(`${file.name}（${messageOf(cause)}）`)
    }
    if (tally.single) throw cause
  }
}

/**
 * 逐个上传文件并返回成功数量；单文件失败时保留原始错误。
 * @param state 页面状态
 * @param files 待上传文件列表
 */
export async function addFiles(
  state: KnowledgeState,
  files: readonly File[],
): Promise<number> {
  const baseId = state.selectedId.value
  if (baseId === '') return 0
  const tally: UploadTally = {
    uploaded: 0,
    duplicates: [],
    failures: [],
    single: files.length === 1,
  }
  await guarded(state, async () => {
    try {
      for (const file of files) await uploadOne(state, baseId, file, tally)
    } finally {
      if (tally.uploaded > 0) await refreshLibrary(state, [baseId])
    }
    const summary = tallyText(tally)
    if (summary !== '') throw new Error(summary)
  })
  state.upload.value = null
  return tally.uploaded
}

/**
 * 重新排队解析指定文档并刷新文档列表。
 * @param state 页面状态
 * @param documentId 目标文档标识
 */
export async function reparse(
  state: KnowledgeState,
  documentId: string,
): Promise<boolean> {
  return guarded(state, async () => {
    await reparseDocument(documentId)
    await refreshDocuments(state)
  })
}

/**
 * 删除指定文档并刷新文档列表与库统计。
 * @param state 页面状态
 * @param documentId 目标文档标识
 */
export async function removeDocument(
  state: KnowledgeState,
  documentId: string,
): Promise<boolean> {
  const baseId = state.selectedId.value
  return guarded(state, async () => {
    await deleteDocument(documentId)
    await refreshLibrary(state, [baseId])
  })
}

/**
 * 对当前知识库执行检索并记录已检索语句。
 * @param state 页面状态
 */
export async function search(state: KnowledgeState): Promise<void> {
  const baseId = state.selectedId.value
  const wanted = state.query.value.trim()
  if (baseId === '' || wanted === '') return
  state.error.value = ''
  state.isSearching.value = true
  await state.searchesRace.run(
    (signal) => searchBase(baseId, wanted, '', signal),
    {
      ok: (result) => {
        state.result.value = result
        state.searched.value = wanted
      },
      fail: (cause) => {
        state.error.value = messageOf(cause)
      },
      settled: () => {
        state.isSearching.value = false
      },
    },
  )
}
