/**
 * @fileoverview 模型装载的一整条链：解析地址、带进度拉取、挂进场景、报缺失节点，
 * 以及快速切模型时的竞态处理。宿主只负责在装好之后摆放与建层。
 */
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

const FULL_PERCENT = 100

/** 装载过程里的可变状态；提出来是为了让下面几支不必挤在一个函数里。 */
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

/** 把模型与索引清干净，状态回到空态。 */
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

/** 把模型挂进场景，建索引并报出配了却找不到的节点名。 */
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
 * 素材引用 → 地址；空引用给 null（还没挑模型），解析不出来给空串。
 * ⚠ 两者要分开：前者是空态，后者是配错了要报出来的错。
 */
function urlOf(asset: string, variant: ModelVariant): string | null {
  return asset === '' ? null : resolveTwinModelUrl(asset, variant)
}

/** 进度只认当前这一次装载的序号，晚到的那次不许改百分比。 */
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

/** 让在途的那次作废；⚠ 先递序号再中止，晚一步回来的那次靠序号才认得出自己已废。 */
function abortLoad(state: LoadState): void {
  state.seq += 1
  state.abort?.abort()
  state.abort = null
  state.root = null
  state.index.value = EMPTY_NODE_INDEX
}

/** 打成错误态并清掉模型。 */
function failWith(
  state: LoadState,
  options: TwinModelLoadOptions,
  message: string,
): void {
  clearModel(state, options)
  state.status.value = 'error'
  state.errorMessage.value = message
}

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
    // ⚠ 慢的那次后返回时要连同它的 GPU 资源一起丢掉：只 return 是一次纯泄漏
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
 * 装上模型装载链。
 * @param options 场景核心、素材引用、部件清单与装好后的回调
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
  const fail = (message: string): void => failWith(state, options, message)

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
