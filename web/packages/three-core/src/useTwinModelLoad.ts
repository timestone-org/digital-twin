/** @fileoverview 三维模型装载流程管理，涵盖地址解析、进度上报、场景挂载与请求取消。 */
import type { Object3D } from 'three'
import { ref, shallowRef, type Ref, type ShallowRef } from 'vue'

import type { ModelVariant } from '@dt/contracts'

import { watchDeadline } from './modelDeadline'
import { resolveTwinModelUrl } from './host'
import { loadTwinModel, type TwinModelAsset } from './modelLoader'
import {
  EMPTY_NODE_INDEX,
  buildNodeIndex,
  unmatchedNodeNames,
  type NodeIndex,
} from './nodeIndex'
import { disposeSceneGraph } from './sceneCore'

import type {
  TwinModelStatus,
  TwinModelLoad,
  TwinModelLoadOptions,
} from './modelLoadTypes'
export type {
  TwinModelStatus,
  TwinModelLoad,
  TwinModelLoadOptions,
} from './modelLoadTypes'

const FULL_PERCENT = 100 // 完成加载时的百分比

/** 模型装载过程内部状态集合。 */
interface LoadState {
  status: Ref<TwinModelStatus>
  progressPercent: Ref<number>
  errorMessage: Ref<string>
  missingNodes: Ref<readonly string[]>
  root: Object3D | null
  index: ShallowRef<NodeIndex>
  seq: number
  abort: AbortController | null
}

/**
 * 清理当前模型及索引并恢复为空态。
 * @param state 装载内部状态
 * @param options 装载回调依赖
 */
function clearModel(state: LoadState, options: TwinModelLoadOptions): void {
  if (state.root !== null) options.onBeforeClear()
  const core = options.core()
  if (core !== null) {
    core.releaseAutoFrame()
    disposeSceneGraph(core.modelRoot)
  }
  state.root = null
  state.index.value = EMPTY_NODE_INDEX
  state.missingNodes.value = []
  state.errorMessage.value = ''
  state.status.value = 'empty'
}

/**
 * 将已加载模型挂载到场景并构建节点索引与缺失报告。
 * @param state 装载内部状态
 * @param options 装载回调依赖
 * @param asset 已加载模型资产
 */
function mountModel(
  state: LoadState,
  options: TwinModelLoadOptions,
  asset: TwinModelAsset,
): void {
  const core = options.core()
  if (core === null) return
  clearModel(state, options)
  state.root = asset.root
  core.modelRoot.add(asset.root)
  state.index.value = buildNodeIndex(asset.root)
  state.missingNodes.value = unmatchedNodeNames(
    state.index.value,
    options.parts(),
  )
  state.status.value = 'ready'
  options.onReady(asset)
}

/**
 * 将素材引用解析为模型访问地址，未配置时返回空。
 * @param asset 模型素材引用
 * @param variant 模型规格变体
 */
function urlOf(asset: string, variant: ModelVariant): string | null {
  return asset === '' ? null : resolveTwinModelUrl(asset, variant)
}

/**
 * 按当前装载序号更新下载进度百分比。
 * @param state 装载内部状态
 * @param seq 当前请求序号
 * @param loaded 已加载字节数
 * @param total 总字节数
 */
function reportProgress(
  state: LoadState,
  seq: number,
  loaded: number,
  total: number,
): void {
  if (seq !== state.seq || total <= 0) return
  state.progressPercent.value =
    loaded >= total
      ? FULL_PERCENT
      : Math.min(99, Math.round((loaded / total) * FULL_PERCENT))
}

/**
 * 取消在途装载请求并清空模型引用。
 * @param state 装载内部状态
 */
function abortLoad(state: LoadState): void {
  state.seq += 1
  state.abort?.abort()
  state.abort = null
  state.root = null
  state.index.value = EMPTY_NODE_INDEX
}

/**
 * 清空模型并将装载状态置为错误。
 * @param state 装载内部状态
 * @param options 装载回调依赖
 * @param message 错误说明文案
 */
function failWith(
  state: LoadState,
  options: TwinModelLoadOptions,
  message: string,
): void {
  clearModel(state, options)
  state.status.value = 'error'
  state.errorMessage.value = message
}

/**
 * 发起一次模型加载任务并处理超时、取消与挂载。
 * @param state 装载内部状态
 * @param options 装载回调依赖
 * @param fail 错误状态更新函数
 */
async function load(
  state: LoadState,
  options: TwinModelLoadOptions,
  fail: (message: string) => void,
): Promise<void> {
  const mine = ++state.seq
  state.abort?.abort()
  const controller = new AbortController()
  state.abort = controller
  const url = urlOf(options.asset(), options.variant?.() ?? 'original')
  if (url === null) return clearModel(state, options)
  if (url === '') return fail('模型地址解析失败：素材引用无效或宿主未注入')
  state.status.value = 'loading'
  state.progressPercent.value = 0
  state.errorMessage.value = ''
  const finish = watchDeadline(controller, () => {
    if (mine !== state.seq) return
    state.seq++
    controller.abort()
    fail('模型加载超时，可单独重试或只看数据。')
  })
  try {
    const asset = await loadTwinModel(url, {
      signal: controller.signal,
      onProgress: (loaded, total) => reportProgress(state, mine, loaded, total),
    })
    if (mine !== state.seq) return disposeSceneGraph(asset.root)
    mountModel(state, options, asset)
  } catch (error) {
    if (mine !== state.seq) return
    fail(error instanceof Error ? error.message : '模型加载失败')
  } finally {
    finish()
  }
}

/**
 * 创建模型装载状态机与控制接口。
 * @param options 场景核心、素材引用、部件列表与回调配置
 */
export function useTwinModelLoad(options: TwinModelLoadOptions): TwinModelLoad {
  const state: LoadState = {
    status: ref<TwinModelStatus>('empty'),
    progressPercent: ref(0),
    errorMessage: ref(''),
    missingNodes: ref<readonly string[]>([]),
    root: null,
    index: shallowRef(EMPTY_NODE_INDEX),
    seq: 0,
    abort: null,
  }
  /**
   * 标记当前装载失败并记录错误信息。
   * @param message 错误说明文案
   */
  const fail = (message: string): void => failWith(state, options, message)

  /** 跳过并取消当前模型加载，清理已有模型。 */
  function skip(): void {
    clearModel(state, options)
    abortLoad(state)
  }
  return {
    status: state.status,
    progressPercent: state.progressPercent,
    errorMessage: state.errorMessage,
    missingNodes: state.missingNodes,
    root: () => state.root,
    index: () => state.index.value,
    load: () => load(state, options, fail),
    skip,
    fail,
    abort: () => abortLoad(state),
  }
}
