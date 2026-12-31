/** @fileoverview 建模批次的确认所有权、可取消准备读取及不可重试写入。 */
import { useConfirm } from '@dt/ui'
import type { DtConfirmRequest } from '@dt/ui'
import { ref, shallowRef } from 'vue'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  executeModelingBatch,
  ModelingBatchRejected,
  ModelingBatchStopped,
} from './modelingBatch'
import type {
  ModelingBatchAction,
  ModelingBatchContext,
  ModelingBatchOutcome,
  ModelingBatchReport,
  ModelingBatchRow,
  ModelingBatchState,
} from './modelingBatch'

/** 创建初始空闲状态的批次进度对象。 */
function emptyState(): ModelingBatchState {
  return { label: '', isBusy: false, completed: 0, total: 0, outcomes: [] }
}
/** 批次写入前准备读取的结果联合类型。 */
type Preparation<TResult> =
  { status: 'succeeded'; value: TResult } | { status: 'failed'; error: unknown }

/** 管理建模批量操作的选中集合、确认交互、取消与执行状态。 */
export class ModelingBatchRuntime<TRow extends ModelingBatchRow> {
  readonly selectedIds = ref<string[]>([])
  readonly state = shallowRef<ModelingBatchState>(emptyState())
  private readonly reader = useRacedFetch()
  private readonly confirm = useConfirm()
  private isDisposed = false
  private isStopped = false
  private isCurrent = true
  private confirmationId: number | null = null
  private readonly context: ModelingBatchContext = {
    confirm: (request) => this.ask(request),
    read: (load) => this.prepare(load),
    isActive: () => this.isActive(),
    ensureActive: () => this.ensureActive(),
  }
  /**
   * 初始化批量操作运行时实例。
   * @param rowLabel 生成记录展示名称的函数
   */
  constructor(private readonly rowLabel: (row: TRow) => string) {}
  /** 判断当前批次是否仍处于有效可执行状态。 */
  private isActive(): boolean {
    return !this.isDisposed && !this.isStopped && this.isCurrent
  }
  /** 确保当前批次仍处于有效状态，否则抛出停止异常。 */
  private ensureActive(): void {
    if (!this.isActive())
      throw new ModelingBatchStopped('批次已停止，此项未提交')
  }
  /**
   * 在写入前执行可取消的准备读取请求。
   * @param load 接收中止信号的异步读取函数
   */
  private async prepare<TResult>(
    load: (signal: AbortSignal) => Promise<TResult>,
  ): Promise<TResult> {
    this.ensureActive()
    const result: { response?: Preparation<TResult> } = {}
    await this.reader.run(load, {
      ok: (value) => {
        result.response = { status: 'succeeded', value }
      },
      fail: (error) => {
        result.response = { status: 'failed', error }
      },
      settled: () => {},
    })
    this.ensureActive()
    const response = result.response
    if (!response) throw new ModelingBatchStopped('读取已停止，此项未提交')
    if (response.status === 'failed')
      throw new ModelingBatchRejected(describeError(response.error))
    return response.value
  }
  /** 停止后续操作并取消当前准备读取与待处理确认。 */
  stop(): void {
    this.isStopped = true
    this.reader.cancel()
    if (
      this.confirmationId !== null &&
      this.confirm.pending.value?.id === this.confirmationId
    )
      this.confirm.resolve(false)
    this.confirmationId = null
  }
  /** 在非执行状态下清空当前选择与结果记录。 */
  clear(): void {
    if (this.state.value.isBusy) return
    this.selectedIds.value = []
    this.state.value = emptyState()
  }
  /** 作废当前作用域批次并清理非待核查的结果与选择。 */
  invalidate(): void {
    this.isCurrent = false
    this.stop()
    this.selectedIds.value = []
    const previous = this.state.value
    const outcomes =
      previous.isBusy ||
      previous.outcomes.some((row) => row.status === 'unknown')
        ? previous.outcomes.filter((row) => row.status === 'unknown')
        : previous.outcomes
    this.state.value = {
      label: previous.label,
      isBusy: previous.isBusy,
      completed: outcomes.length,
      total: outcomes.length,
      outcomes,
    }
  }
  /** 销毁运行时并停止进行中的准备读取与确认交互。 */
  dispose(): void {
    this.isDisposed = true
    this.stop()
  }
  /**
   * 按操作配置执行准备步骤并向用户发起确认。
   * @param operation 批量操作定义
   * @param rows 当前批次的目标记录列表
   */
  private async confirmOperation(
    operation: ModelingBatchAction<TRow>,
    rows: readonly TRow[],
  ): Promise<boolean> {
    if (operation.isConfirmed) return true
    const prepared = operation.prepare
      ? await operation.prepare(rows, this.context)
      : null
    if (!this.isActive()) return false
    if (prepared?.needsConfirmation === false) return true
    return this.ask({
      title: `${operation.label} ${rows.length} 项？`,
      message: prepared?.message ?? operation.message,
      confirmText: operation.label,
      ...(operation.danger ? { danger: true } : {}),
    })
  }
  /**
   * 发起确认对话框并在结束后释放确认所有权。
   * @param request 确认对话框请求配置
   */
  private async ask(request: DtConfirmRequest): Promise<boolean> {
    if (!this.isActive()) return false
    const answer = this.confirm.ask(request)
    this.confirmationId = this.confirm.pending.value?.id ?? null
    try {
      return await answer
    } finally {
      this.confirmationId = null
    }
  }
  /**
   * 记录单条操作结果并从选中集合中移除已成功项。
   * @param outcome 单项执行结果
   */
  private record(outcome: ModelingBatchOutcome): void {
    if (this.isDisposed || (!this.isCurrent && outcome.status !== 'unknown'))
      return
    const outcomes = [...this.state.value.outcomes, outcome]
    this.state.value = {
      ...this.state.value,
      outcomes,
      completed: outcomes.length,
      total: Math.max(this.state.value.total, outcomes.length),
    }
    if (outcome.status === 'succeeded')
      this.selectedIds.value = this.selectedIds.value.filter(
        (id) => id !== outcome.id,
      )
  }
  /**
   * 判断当前是否允许启动新的批量操作。
   * @param rows 待处理的目标记录列表
   */
  private canStart(rows: readonly TRow[]): boolean {
    return (
      rows.length > 0 &&
      !this.isDisposed &&
      !this.state.value.isBusy &&
      !this.state.value.outcomes.some((row) => row.status === 'unknown')
    )
  }

  /**
   * 经确认后串行执行指定批量操作。
   * @param rows 待处理的目标记录列表
   * @param operation 批量操作定义
   */
  async run(
    rows: readonly TRow[],
    operation: ModelingBatchAction<TRow>,
  ): Promise<ModelingBatchReport | null> {
    if (!this.canStart(rows)) return null
    const snapshot = [...rows]
    this.isStopped = false
    this.isCurrent = true
    this.state.value = {
      ...emptyState(),
      label: operation.label,
      isBusy: true,
      total: snapshot.length,
    }
    try {
      const accepted = await this.confirmOperation(operation, snapshot)
      if (!accepted || !this.isActive()) {
        if (!this.isDisposed && this.isCurrent) this.state.value = emptyState()
        return null
      }
      const report = await executeModelingBatch({
        rows: snapshot,
        operation,
        rowLabel: this.rowLabel,
        context: this.context,
        onOutcome: (outcome) => this.record(outcome),
      })
      return this.isDisposed || !this.isCurrent ? null : report
    } finally {
      if (!this.isDisposed)
        this.state.value = { ...this.state.value, isBusy: false }
    }
  }
}
