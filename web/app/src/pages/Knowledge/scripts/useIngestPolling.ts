/** @fileoverview 知识库文档摄取状态轮询，存在处理中文档时定期刷新并在全部完成后停止。 */
import { onScopeDispose, watch } from 'vue'
import type { Ref } from 'vue'
import type { KnowledgeDocumentStatus } from '@dt/contracts'

import type { KnowledgeDocument } from '@/api/knowledge'

export const INGEST_POLL_MS = 5000 // 摄取状态轮询间隔（毫秒）

const SETTLED: readonly KnowledgeDocumentStatus[] = ['ready', 'failed'] // 文档摄取终态集合

/**
 * 判断文档是否仍处于处理中。
 * @param row 文档记录
 */
export function isIngesting(row: KnowledgeDocument): boolean {
  return !SETTLED.includes(row.status)
}

/**
 * 监听文档列表，存在处理中文档时按固定周期触发刷新，并在作用域销毁时停止。
 * @param documents 当前知识库的文档列表
 * @param refresh 刷新文档列表的异步函数
 */
export function useIngestPolling(
  documents: Ref<readonly KnowledgeDocument[]>,
  refresh: () => Promise<void>,
): { stop: () => void } {
  let timer: ReturnType<typeof setInterval> | null = null

  /** 停止当前的摄取状态轮询。 */
  function stop(): void {
    if (timer !== null) clearInterval(timer)
    timer = null
  }

  /**
   * 按文档列表是否含处理中记录启停轮询。
   * @param rows 最新文档列表
   */
  function sync(rows: readonly KnowledgeDocument[]): void {
    if (!rows.some(isIngesting)) {
      stop()
      return
    }
    if (timer === null) {
      timer = setInterval(() => void refresh(), INGEST_POLL_MS)
    }
  }

  watch(documents, sync, { immediate: true })
  onScopeDispose(stop)

  return { stop }
}
