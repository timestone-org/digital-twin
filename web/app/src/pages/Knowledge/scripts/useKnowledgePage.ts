/** @fileoverview 知识库页面状态与业务操作的组合入口。 */
import type { KnowledgeBaseMetadataPatch } from '@dt/contracts'
import * as actions from './knowledgeActions'
import { createState, refreshDocuments, refreshLibrary } from './knowledgeState'

export type { UploadState } from './knowledgeState'

/** 组合并返回知识库页面所需的全部状态与操作方法。 */
export function useKnowledgePage() {
  const state = createState()
  return {
    ...state,
    reload: (baseId?: string) => actions.reload(state, baseId),
    select: (baseId: string) => actions.select(state, baseId),
    setDocumentPage: (page: number) => actions.setDocumentPage(state, page),
    setDocumentSize: (size: number) => actions.setDocumentSize(state, size),
    refreshDocuments: () => refreshLibrary(state),
    pollDocuments: () => refreshDocuments(state, true),
    create: (name: string, description: string) =>
      actions.create(state, name, description),
    editMetadata: (baseId: string, changes: KnowledgeBaseMetadataPatch) =>
      actions.editMetadata(state, baseId, changes),
    drop: (baseId: string) => actions.drop(state, baseId),
    addFiles: (files: readonly File[]) => actions.addFiles(state, files),
    reparse: (documentId: string) => actions.reparse(state, documentId),
    removeDocument: (documentId: string) =>
      actions.removeDocument(state, documentId),
    search: () => actions.search(state),
  }
}
