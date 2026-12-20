/** @fileoverview 孪生工作面所需的页面状态读取与操作句柄契约。 */
import type { BindingPayload } from '@dt/contracts'
import type { TwinConfig } from '@dt/twin-config'

import type { SaveOutcome } from '@/features/ai/saveTool'
import type { ReadPointSample } from '@/runtime/bindingReader'

import type { TwinSelection } from './types'

/** 孪生工作面依赖的页面状态与操作句柄。 */
export interface TwinSurfaceDeps {
  /** 获取归一化后的孪生配置，尚未加载完成时返回 null。 */
  config: () => TwinConfig | null
  /** 提交归一化后的完整配置更新。 */
  patchConfig: (config: TwinConfig) => void
  /** 获取当前全部绑定，包含未保存草稿。 */
  bindings: () => readonly BindingPayload[]
  /** 写入单条绑定。 */
  write: (binding: BindingPayload) => void
  /** 批量写入多条绑定。 */
  writeMany: (list: readonly BindingPayload[]) => void
  /** 移除指定字段键对应的绑定。 */
  drop: (fieldKey: string) => void
  /** 获取当前孪生所属的大屏节点标识。 */
  nodeId: () => string
  /** 获取当前节点在大屏中的显示名称。 */
  nodeLabel: () => string
  /** 获取当前节点的模块类型标识。 */
  moduleType: () => string
  /** 获取用户当前在大纲中的选中项。 */
  selection: () => TwinSelection
  /** 获取三维视口宿主元素，未挂载时返回 null。 */
  stage: () => HTMLElement | null
  /** 读取当前视口使用的点位实时值。 */
  read: ReadPointSample
  /** 保存当前孪生页面的配置与绑定。 */
  save: () => Promise<SaveOutcome>
  /** 获取当前已保存的版本号，尚未加载时返回 null。 */
  savedVersion: () => number | null
}
