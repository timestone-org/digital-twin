/** @fileoverview 知识库整库重嵌的预检、启动与取消操作管理。 */
import type {
  KnowledgeReembeddingJob,
  KnowledgeReembeddingPreview,
  KnowledgeReembeddingStart,
} from '@dt/contracts'
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { BizError, TransportError } from '@/api/client'
import { newIdempotencyKey } from '@/api/idempotency'
import {
  cancelReembedding,
  previewReembedding,
  startReembedding,
} from '@/api/knowledgeReembedding'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { isReembeddingActive, useReembeddingTask } from './useReembeddingTask'

/** 重嵌任务状态句柄类型。 */
type Task = ReturnType<typeof useReembeddingTask>
/** 附带幂等键的重嵌启动请求记录。 */
type Attempt = KnowledgeReembeddingStart & { key: string }
const PREVIEW_EXPIRED = 42330 // 预检结果已过期错误码
const ACTIVE_JOB_EXISTS = 42331 // 已存在进行中任务错误码
const START_UNAVAILABLE = 42332 // 当前不可启动重嵌错误码
const KEY_CONFLICT = 42334 // 幂等键冲突错误码

/** 封装单个知识库重嵌预检、启动与取消交互的控制器。 */
class ReembeddingActions {
  readonly dialog = ref<'preview' | 'cancel' | null>(null)
  readonly preview = shallowRef<KnowledgeReembeddingPreview | null>(null)
  readonly isReading = ref(false)
  readonly isWriting = ref(false)
  readonly error = ref('')
  readonly notice = ref('')
  private readonly read = useRacedFetch()
  private attempt: Attempt | null = null
  private cancelId: string | null = null

  /**
   * 绑定目标知识库及其重嵌任务状态句柄。
   * @param baseId 目标知识库标识
   * @param task 重嵌任务状态句柄
   */
  constructor(
    private readonly baseId: string,
    readonly task: Task,
  ) {
    onBeforeUnmount(this.read.cancel)
  }

  /** 关闭当前对话框并重置预检与提示状态，写入进行中时忽略。 */
  close(): void {
    if (this.isWriting.value) return
    this.read.cancel()
    this.dialog.value = null
    this.isReading.value = false
    this.preview.value = null
    this.cancelId = null
    this.error.value = ''
    this.notice.value = ''
  }

  /**
   * 打开重嵌预检弹窗并加载最新预检结果。
   * @param message 可选的提示信息
   */
  async openPreview(message = ''): Promise<void> {
    if (this.task.isDisposed() || isReembeddingActive(this.task.job.value))
      return
    this.dialog.value = 'preview'
    this.preview.value = null
    this.isReading.value = true
    this.error.value = ''
    this.notice.value = message
    await this.read.run((signal) => previewReembedding(this.baseId, signal), {
      ok: (preview) => {
        this.preview.value = preview
      },
      fail: (caught) => {
        this.error.value = describeError(caught)
      },
      settled: () => {
        this.isReading.value = false
      },
    })
  }

  /** 按当前预检结果提交整库重嵌任务。 */
  async start(): Promise<void> {
    const preview = this.preview.value
    if (
      this.dialog.value !== 'preview' ||
      !preview?.can_start ||
      !preview.target_space_id
    )
      return
    const request = {
      target_space_id: preview.target_space_id,
      expected_revision: preview.content_revision,
    }
    const key = this.keyFor(request)
    await this.write(
      () => startReembedding(this.baseId, request, key),
      (caught) => this.startFailed(caught),
    )
  }

  /** 打开取消重嵌确认弹窗。 */
  openCancel(): void {
    const active = this.task.job.value
    if (!active || !isReembeddingActive(active) || this.isWriting.value) return
    this.dialog.value = 'cancel'
    this.cancelId = active.id
    this.error.value = ''
    this.notice.value = ''
  }

  /** 提交取消当前进行中的重嵌任务。 */
  async cancel(): Promise<void> {
    const active = this.task.job.value
    if (
      this.dialog.value !== 'cancel' ||
      !active ||
      active.id !== this.cancelId ||
      !isReembeddingActive(active)
    )
      return
    await this.write(
      () => cancelReembedding(this.baseId, active.id),
      (caught) => {
        this.error.value = describeError(caught)
      },
    )
  }

  /**
   * 获取或生成与启动参数绑定的幂等键。
   * @param request 重嵌启动请求参数
   */
  private keyFor(request: KnowledgeReembeddingStart): string {
    if (
      !this.attempt ||
      this.attempt.target_space_id !== request.target_space_id ||
      this.attempt.expected_revision !== request.expected_revision
    )
      this.attempt = { ...request, key: newIdempotencyKey() }
    return this.attempt.key
  }

  /**
   * 执行重嵌写操作并同步任务状态与错误反馈。
   * @param call 写操作请求函数
   * @param fail 失败处理回调
   */
  private async write(
    call: () => Promise<KnowledgeReembeddingJob>,
    fail: (error: unknown) => void | Promise<void>,
  ): Promise<void> {
    if (this.task.isDisposed() || this.isWriting.value) return
    this.isWriting.value = true
    this.error.value = ''
    try {
      const result = await call()
      if (this.task.isDisposed()) return
      this.attempt = null
      this.task.acceptWrite(result)
      this.dialog.value = null
    } catch (caught) {
      if (!this.task.isDisposed()) await fail(caught)
    } finally {
      if (!this.task.isDisposed()) this.isWriting.value = false
    }
  }

  /**
   * 处理启动重嵌失败并按错误语义刷新预检或已有任务状态。
   * @param caught 捕获到的异常
   */
  private async startFailed(caught: unknown): Promise<void> {
    const code = caught instanceof BizError ? caught.code : null
    if (code === PREVIEW_EXPIRED || code === START_UNAVAILABLE) {
      this.attempt = null
      await this.openPreview(
        code === PREVIEW_EXPIRED
          ? '库内容或目标模型已变化，请核对新的预检结果。'
          : describeError(caught),
      )
    } else if (code === ACTIVE_JOB_EXISTS) {
      await this.showExistingTask()
    } else {
      if (code === KEY_CONFLICT) {
        this.attempt = null
        this.preview.value = null
      }
      this.error.value = startFailureText(caught)
    }
  }

  /** 刷新并展示当前知识库已存在的重嵌任务。 */
  private async showExistingTask(): Promise<void> {
    this.attempt = null
    await this.task.refresh()
    if (this.task.isDisposed()) return
    if (this.task.job.value) {
      this.dialog.value = null
      return
    }
    this.preview.value = null
    this.error.value = '该库已有任务，当前未能取得进度，请刷新任务状态。'
  }
}

/**
 * 格式化启动重嵌失败时的用户提示文案。
 * @param caught 捕获到的异常
 */
function startFailureText(caught: unknown): string {
  const message = describeError(caught)
  return caught instanceof TransportError ||
    (caught instanceof BizError && caught.status >= 500)
    ? `启动结果尚未确认。${message}`
    : message
}

/**
 * 创建指定知识库的整库重嵌操作控制器。
 * @param getBaseId 获取目标知识库标识的函数
 * @param onPublished 重嵌任务发布完成后的回调
 */
export function useReembeddingActions(
  getBaseId: () => string,
  onPublished: () => void,
) {
  const baseId = getBaseId()
  return new ReembeddingActions(baseId, useReembeddingTask(baseId, onPublished))
}
