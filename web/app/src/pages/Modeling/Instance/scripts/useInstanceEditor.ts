/** @fileoverview 模型实例配置编辑、保存与状态刷新逻辑。 */
import type { ModelingConfigurationDetail } from '@dt/contracts'
import { onBeforeUnmount, watch } from 'vue'
import type { Ref } from 'vue'
import { createState, resetEditorContext } from './instanceState'
import type { EditorState } from './instanceState'
import * as api from '@/api/modelingTemplates'
import { listModelingRuns, listModelingVersions } from '@/api/modeling'
import {
  describeModelingError,
  isTraining,
} from '../../scripts/instancePresentation'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { changeDraft } from './instanceDraft'

const RETRY_MS = 5000 // 训练状态刷新失败后的重试间隔（毫秒）

/** 管理模型实例配置加载、状态刷新及生命周期清理。 */
class InstanceReads {
  private readonly reader = useRacedFetch()
  private readonly statusReader = useRacedFetch()
  private poll: ReturnType<typeof setTimeout> | undefined
  isDisposed = false
  /**
   * 初始化实例数据读取控制器。
   * @param id 模型实例 ID 的响应式引用
   * @param state 实例编辑器状态
   */
  constructor(
    private readonly id: Ref<string>,
    private readonly state: EditorState,
  ) {}

  /**
   * 加载当前实例配置，可选同时载入指定历史训练的配置快照。
   * @param runId 可选的历史训练记录 ID
   */
  async load(runId?: string): Promise<void> {
    const state = this.state
    state.loading.value = true
    state.error.value = ''
    this.statusReader.cancel()
    clearTimeout(this.poll)
    await this.reader.run(
      (signal) =>
        Promise.all([
          api.getInstanceConfiguration(this.id.value, signal),
          runId
            ? api.getInstanceConfiguration(this.id.value, signal, runId)
            : Promise.resolve(null),
        ]),
      {
        ok: ([current, historical]) =>
          this.applyConfiguration(current, historical ?? current, runId ?? ''),
        fail: (caught) => {
          state.error.value = describeModelingError(caught)
        },
        settled: () => {
          state.loading.value = false
        },
      },
    )
  }

  /**
   * 将已加载的配置内容应用到编辑器状态并触发状态刷新。
   * @param current 当前已保存的实例配置详情
   * @param configuration 展示在草稿中的配置详情
   * @param sourceRunId 历史配置来源训练 ID，非历史恢复时为空字符串
   */
  private applyConfiguration(
    current: ModelingConfigurationDetail,
    configuration: ModelingConfigurationDetail,
    sourceRunId: string,
  ): void {
    const state = this.state
    const model = current.instance
    if (!model) {
      state.error.value = '模型配置缺少修订信息，请重新加载'
      return
    }
    state.instance.value = model
    state.detail.value = configuration
    state.draft.value = JSON.stringify(configuration.configuration, null, 2)
    state.name.value = model.name
    state.description.value = model.description ?? ''
    state.fieldErrors.value = {}
    state.baseline.value = JSON.stringify([
      current.configuration,
      state.name.value,
      state.description.value,
    ])
    state.baselineRevision.value = model.revision
    state.sourceRunId.value = sourceRunId
    state.resetKey.value += 1
    void this.refresh()
  }

  /** 刷新实例概要、训练历史及模型版本列表。 */
  async refresh(): Promise<void> {
    if (this.isDisposed) return
    clearTimeout(this.poll)
    const state = this.state
    await this.statusReader.run(
      (signal) =>
        Promise.all([
          api.getInstance(this.id.value, signal),
          listModelingRuns(this.id.value, { size: 20 }, signal),
          listModelingVersions({ pipelineId: this.id.value, size: 20 }, signal),
        ]),
      {
        ok: ([model, history, published]) => {
          state.instance.value = model
          state.runs.value = history.items
          state.versions.value = published.items
          state.totals.value = {
            runs: history.total,
            versions: published.total,
          }
          if (isTraining(model.latest_run?.status) && !this.isDisposed)
            this.poll = setTimeout(() => void this.refresh(), 2000)
        },
        fail: (caught) => {
          state.error.value = describeModelingError(caught)
          if (
            isTraining(state.instance.value?.latest_run?.status) &&
            !this.isDisposed
          )
            this.poll = setTimeout(() => void this.refresh(), RETRY_MS)
        },
        settled: () => {},
      },
    )
  }

  /** 取消进行中的请求并重置编辑器上下文状态。 */
  resetContext(): void {
    this.reader.cancel()
    this.statusReader.cancel()
    clearTimeout(this.poll)
    resetEditorContext(this.state)
  }

  /**
   * 判断异步操作是否仍属于当前未卸载的实例会话。
   * @param id 目标实例 ID
   * @param sessionRevision 发起请求时的会话修订号
   */
  isCurrent(id: string, sessionRevision: number): boolean {
    return (
      !this.isDisposed &&
      this.id.value === id &&
      this.state.sessionRevision.value === sessionRevision
    )
  }

  /** 释放定时器并取消所有未完成的请求。 */
  dispose(): void {
    this.isDisposed = true
    clearTimeout(this.poll)
    this.reader.cancel()
    this.statusReader.cancel()
  }
}

/**
 * 判断指定实例当前是否满足保存配置的条件。
 * @param state 编辑器状态
 * @param id 目标实例 ID
 */
function canSave(state: EditorState, id: string): boolean {
  return (
    state.instance.value?.id === id &&
    !state.busy.value &&
    !state.fieldError.value
  )
}

/**
 * 提交当前草稿配置至服务端并在成功后重新加载。
 * @param state 编辑器状态
 * @param id 目标实例 ID
 * @param reads 实例读取控制器
 */
async function save(
  state: EditorState,
  id: string,
  reads: InstanceReads,
): Promise<void> {
  const configuration = state.parsed.value.value
  if (!configuration || !canSave(state, id)) return
  const sessionRevision = state.sessionRevision.value
  state.busy.value = true
  state.error.value = ''
  try {
    await api.configureInstance(id, {
      expected_revision: state.baselineRevision.value,
      configuration,
      name: state.name.value,
      description: state.description.value.trim() || null,
    })
    if (reads.isCurrent(id, sessionRevision)) await reads.load()
  } catch (caught) {
    if (reads.isCurrent(id, sessionRevision))
      state.error.value = describeModelingError(caught)
  } finally {
    if (reads.isCurrent(id, sessionRevision)) state.busy.value = false
  }
}

/**
 * 创建并绑定指定模型实例的编辑器状态与操作方法。
 * @param id 模型实例 ID 的响应式引用
 */
export function useInstanceEditor(id: Ref<string>) {
  const state = createState()
  const reads = new InstanceReads(id, state)
  watch(id, () => reads.resetContext(), { flush: 'sync' })
  onBeforeUnmount(() => reads.dispose())
  return {
    ...state,
    load: () => reads.load(),
    refresh: () => reads.refresh(),
    restore: (runId: string) => reads.load(runId),
    change: (node: string, key: string, value: unknown) =>
      changeDraft(state, node, key, value),
    save: () => save(state, id.value, reads),
  }
}
