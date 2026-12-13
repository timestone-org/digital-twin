/** @fileoverview 模型装载状态与场景回调契约。 */
import type { TwinPart } from '@dt/twin-config'
import type { ModelVariant } from '@dt/contracts'
import type { Object3D } from 'three'
import type { Ref } from 'vue'
import type { TwinModelAsset } from './modelLoader'
import type { NodeIndex } from './nodeIndex'
import type { SceneCore } from './sceneCore'

/** 装载状态；`empty` = 还没挑模型。 */
export type TwinModelStatus = 'empty' | 'loading' | 'ready' | 'error'

export interface TwinModelLoadOptions {
  core: () => SceneCore | null
  /** 素材引用 `asset:<uuid>`；空串 = 还没挑。 */
  asset: () => string
  /** 用哪一档压缩产物。不给按原件。 */
  variant?: () => ModelVariant
  /** 部件清单，用来报「配了但模型里没有」的节点名。 */
  parts: () => readonly TwinPart[]
  /**
   * 当前模型即将被释放：宿主撤掉挂在它上面的一切。清空、失败与换模型都走这里。
   * ⚠ 必须在释放之前：部件层要先把原材质与原几何装回网格，晚了释放的就是克隆件。
   */
  onBeforeClear: () => void
  /** 模型挂好了：宿主据此摆放、建层、取景、装动画。 */
  onReady: (asset: TwinModelAsset) => void
}

export interface TwinModelLoad {
  status: Ref<TwinModelStatus>
  progressPercent: Ref<number>
  errorMessage: Ref<string>
  /** 部件里配了、模型里却没有的节点名。 */
  missingNodes: Ref<readonly string[]>
  /** 当前挂着的模型根；没有时 null。 */
  root: () => Object3D | null
  /** 当前模型的节点索引。 */
  index: () => NodeIndex
  load: () => Promise<void>
  skip: () => void
  /** 把状态打成错误态并清掉模型。 */
  fail: (message: string) => void
  /** 卸载前调用：让在途的那次作废，免得它回来往已释放的场景里挂东西。 */
  abort: () => void
}
