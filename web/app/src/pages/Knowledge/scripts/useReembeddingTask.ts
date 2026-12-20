/** @fileoverview 跟踪当前库最新的整库重嵌任务与已发布索引状态。 */
import type { KnowledgeReembeddingJob } from '@dt/contracts'
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { latestReembedding, readReembedding } from '@/api/knowledgeReembedding'
import { describeError } from '@/composables/useAsyncList'
import { useBusyPolling } from '@/composables/useBusyPolling'
import { useRacedFetch } from '@/composables/useRacedFetch'

/**
 * 判断重嵌任务是否仍处于进行中状态。
 * @param job 待检查的重嵌任务
 */
export function isReembeddingActive(
  job: KnowledgeReembeddingJob | null,
): boolean {
  return job?.status === 'pending' || job?.status === 'running'
}

/**
 * 判断任务状态是否从旧记录切换为新近发布的成功结果。
 * @param previous 上一次记录的任务
 * @param next 最新的任务
 */
function newlyPublished(
  previous: KnowledgeReembeddingJob | null,
  next: KnowledgeReembeddingJob | null,
): boolean {
  return (
    next?.status === 'succeeded' &&
    (previous?.id !== next.id || previous.status !== 'succeeded')
  )
}

/**
 * 跟踪指定知识库的整库重嵌任务状态并在索引发布时触发回调。
 * @param baseId 知识库标识
 * @param onPublished 新索引发布后的回调
 */
export function useReembeddingTask(baseId: string, onPublished: () => void) {
  const job = shallowRef<KnowledgeReembeddingJob | null>(null)
  const isLoading = ref(true)
  const error = ref('')
  const reads = useRacedFetch()
  const polling = useBusyPolling(refresh, 3000)
  let hasHydrated = false

  /**
   * 更新当前展示的任务状态并同步后续刷新策略。
   * @param next 最新的任务记录
   */
  function display(next: KnowledgeReembeddingJob | null): void {
    const previous = job.value
    const shouldNotify = hasHydrated && newlyPublished(previous, next)
    hasHydrated = true
    job.value = next
    error.value = ''
    polling.sync(isReembeddingActive(next))
    if (shouldNotify) onPublished()
  }

  /** 刷新当前知识库的最新重嵌任务状态。 */
  async function refresh(): Promise<void> {
    const active = job.value
    isLoading.value = true
    await reads.run(
      (signal) =>
        active && isReembeddingActive(active)
          ? readReembedding(baseId, active.id, signal)
          : latestReembedding(baseId, signal),
      {
        ok: display,
        fail: (caught) => {
          error.value = describeError(caught)
        },
        settled: () => {
          isLoading.value = false
        },
      },
    )
  }

  /**
   * 接收写入操作返回的新任务状态并立即生效。
   * @param next 新提交或更新的重嵌任务
   */
  function acceptWrite(next: KnowledgeReembeddingJob): void {
    reads.cancel()
    isLoading.value = false
    display(next)
  }

  onMounted(() => void refresh())
  onBeforeUnmount(reads.cancel)
  return {
    job,
    error,
    isLoading,
    refresh,
    acceptWrite,
    isDisposed: polling.isDisposed,
  }
}
