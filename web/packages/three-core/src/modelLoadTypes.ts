/** @fileoverview 模型装载状态机与场景宿主回调的类型契约。 */
import type { TwinPart } from '@dt/twin-config'
import type { ModelVariant } from '@dt/contracts'
import type { Object3D } from 'three'
import type { Ref } from 'vue'
import type { TwinModelAsset } from './modelLoader'
import type { NodeIndex } from './nodeIndex'
import type { SceneCore } from './sceneCore'

/** 模型装载生命周期状态。 */
export type TwinModelStatus = 'empty' | 'loading' | 'ready' | 'error'

/** 模型装载流程的输入参数与生命周期回调。 */
export interface TwinModelLoadOptions {
  /** 获取当前场景核心实例。 */
  core: () => SceneCore | null
  /** 获取当前选择的素材引用标识。 */
  asset: () => string
  /** 获取模型压缩档位。 */
  variant?: () => ModelVariant
  /** 获取用于校验缺失节点的部件配置清单。 */
  parts: () => readonly TwinPart[]
  /** 当前模型清理或替换前触发的宿主回调。 */
  onBeforeClear: () => void
  /** 模型装载就绪后触发的宿主回调。 */
  onReady: (asset: TwinModelAsset) => void
}

/** 模型装载控制器对外暴露的状态与操作接口。 */
export interface TwinModelLoad {
  /** 当前装载状态。 */
  status: Ref<TwinModelStatus>
  /** 当前下载进度百分比。 */
  progressPercent: Ref<number>
  /** 装载失败时的错误信息。 */
  errorMessage: Ref<string>
  /** 部件配置中引用但模型内不存在的节点名称列表。 */
  missingNodes: Ref<readonly string[]>
  /** 获取当前挂载的模型根对象。 */
  root: () => Object3D | null
  /** 获取当前模型的节点索引。 */
  index: () => NodeIndex
  /** 启动模型装载流程。 */
  load: () => Promise<void>
  /** 跳过当前模型装载并保持空闲状态。 */
  skip: () => void
  /** 标记装载失败并清理当前模型。 */
  fail: (message: string) => void
  /** 中止在途装载任务。 */
  abort: () => void
}
