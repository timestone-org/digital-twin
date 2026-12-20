/**
 * @fileoverview 素材串行上传队列，维护上传进度、状态更新、取消与清理操作。
 */
import type { AssetKind } from '@dt/contracts'
import { computed, ref } from 'vue'
import type { ComputedRef, Ref } from 'vue'

import type { Asset } from '@/api/assets'
import { uploadAsset } from '@/api/assets'
import { BizError, TransportError } from '@/api/client'
import { messageOf } from './assetLoading'

/** 单个上传任务的状态。 */
export type UploadStatus =
  'waiting' | 'uploading' | 'confirming' | 'done' | 'failed' | 'cancelled'

/** 上传队列中的单个任务记录。 */
export interface UploadJob {
  /** 队列内的本地任务标识。 */
  id: string
  name: string
  kind: AssetKind
  sizeBytes: number
  /** 已上传字节数。 */
  loaded: number
  status: UploadStatus
  /** 失败原因说明，其余状态为空字符串。 */
  error: string
  /** 是否存在待处理的派生变体。 */
  pendingVariants?: boolean
}

/** 上传队列对外暴露的状态与操作接口。 */
export interface AssetUploads {
  jobs: Ref<readonly UploadJob[]>
  /** 是否仍有未完成的上传任务。 */
  isBusy: ComputedRef<boolean>
  /** 已结束的任务数量。 */
  finishedCount: ComputedRef<number>
  /** 将一批文件加入队列并按序上传，返回上传成功的素材列表。 */
  enqueue: (kind: AssetKind, files: readonly File[]) => Promise<Asset[]>
  /** 中止当前上传任务并清空队列。 */
  abort: () => void
  /** 取消尚未进入确认阶段的上传任务。 */
  cancelUnconfirmed: () => void
  /** 清理已结束的任务记录，保留进行中的任务。 */
  clearFinished: () => void
}

/** 上传队列内部状态容器。 */
interface Queue {
  jobs: Ref<readonly UploadJob[]>
  pending: AbortController | null
  sequence: number
}

/**
 * 判断任务是否仍处于等待、上传或确认阶段。
 * @param job 上传任务记录
 */
export function isRunningUpload(job: UploadJob): boolean {
  return (
    job.status === 'waiting' ||
    job.status === 'uploading' ||
    job.status === 'confirming'
  )
}

/**
 * 局部更新队列中的指定任务。
 * @param queue 队列状态
 * @param id 目标任务标识
 * @param patch 待更新字段
 */
function patch(queue: Queue, id: string, patch: Partial<UploadJob>): void {
  queue.jobs.value = queue.jobs.value.map((job) =>
    job.id === id ? { ...job, ...patch } : job,
  )
}

/**
 * 将一批文件登记到上传队列并返回新增任务列表。
 * @param queue 队列状态
 * @param kind 素材类型
 * @param files 待上传文件列表
 */
function enrol(
  queue: Queue,
  kind: AssetKind,
  files: readonly File[],
): UploadJob[] {
  const queued: UploadJob[] = files.map((file) => {
    queue.sequence += 1
    return {
      id: `upload-${queue.sequence}`,
      name: file.name,
      kind,
      sizeBytes: file.size,
      loaded: 0,
      status: 'waiting',
      error: '',
    }
  })
  queue.jobs.value = [...queue.jobs.value, ...queued]
  return queued
}

/**
 * 判断上传确认失败是否处于结果待确认状态。
 * @param error 捕获的异常对象
 */
function isConfirmationUncertain(error: unknown): boolean {
  if (!(error instanceof BizError) && !(error instanceof TransportError)) {
    return false
  }
  const { status } = error
  if (status >= 500) return true
  return (
    error instanceof TransportError &&
    (status === 0 || (status >= 200 && status < 300))
  )
}

/**
 * 执行单个文件上传并同步任务进度与结果。
 * @param queue 队列状态
 * @param job 对应上传任务
 * @param file 待上传文件
 * @param signal 取消信号
 */
async function runOne(
  queue: Queue,
  job: UploadJob,
  file: File,
  signal: AbortSignal,
): Promise<Asset | null> {
  patch(queue, job.id, { status: 'uploading' })
  let confirming = false
  try {
    const saved = await uploadAsset(job.kind, file, {
      signal,
      onProgress: ({ loaded }) => patch(queue, job.id, { loaded }),
      onConfirming: () => {
        confirming = true
        patch(queue, job.id, { status: 'confirming', loaded: job.sizeBytes })
      },
    })
    if (signal.aborted) return null
    patch(queue, job.id, {
      status: 'done',
      loaded: job.sizeBytes,
      pendingVariants: saved.variants.some((item) => item.status === 'pending'),
    })
    return saved
  } catch (caught) {
    if (signal.aborted) return null
    patch(queue, job.id, {
      status: 'failed',
      error:
        confirming && isConfirmationUncertain(caught)
          ? '入库结果待确认，请先刷新素材列表核对，再决定是否重传'
          : messageOf(caught, '上传失败，请重试'),
    })
    return null
  }
}

/**
 * 按顺序执行一批上传任务并返回成功结果列表。
 * @param queue 队列状态
 * @param queued 新增任务列表
 * @param files 与任务一一对应的文件列表
 * @param signal 取消信号
 */
async function drain(
  queue: Queue,
  queued: readonly UploadJob[],
  files: readonly File[],
  signal: AbortSignal,
): Promise<Asset[]> {
  const saved: Asset[] = []
  for (const [index, job] of queued.entries()) {
    const file = files[index]
    if (file === undefined || signal.aborted) break
    const asset = await runOne(queue, job, file, signal)
    if (asset !== null) saved.unshift(asset)
  }
  return saved
}

/**
 * 取消尚未进入确认阶段的任务并保留队列记录。
 * @param queue 队列状态
 */
function cancelUnconfirmed(queue: Queue): void {
  if (queue.jobs.value.some((job) => job.status === 'confirming')) return
  queue.pending?.abort()
  queue.pending = null
  queue.jobs.value = queue.jobs.value.map((job) =>
    isRunningUpload(job) ? { ...job, status: 'cancelled' } : job,
  )
}

/** 创建素材上传队列实例。 */
export function createUploads(): AssetUploads {
  const queue: Queue = {
    jobs: ref<readonly UploadJob[]>([]),
    pending: null,
    sequence: 0,
  }

  /** 中止在途上传并清空全部任务记录。 */
  function abort(): void {
    queue.pending?.abort()
    queue.pending = null
    queue.jobs.value = []
  }

  /**
   * 将文件加入上传队列并等待本批任务完成。
   * @param kind 素材类型
   * @param files 待上传文件列表
   */
  async function enqueue(
    kind: AssetKind,
    files: readonly File[],
  ): Promise<Asset[]> {
    if (files.length === 0) return []
    const controller = queue.pending ?? new AbortController()
    queue.pending = controller
    const saved = await drain(
      queue,
      enrol(queue, kind, files),
      files,
      controller.signal,
    )
    if (queue.pending === controller && !controller.signal.aborted) {
      queue.pending = null
    }
    return saved
  }

  return {
    jobs: queue.jobs,
    isBusy: computed(() => queue.jobs.value.some(isRunningUpload)),
    finishedCount: computed(
      () => queue.jobs.value.filter((job) => !isRunningUpload(job)).length,
    ),
    enqueue,
    abort,
    cancelUnconfirmed: () => cancelUnconfirmed(queue),
    clearFinished: () => {
      queue.jobs.value = queue.jobs.value.filter(isRunningUpload)
    },
  }
}
