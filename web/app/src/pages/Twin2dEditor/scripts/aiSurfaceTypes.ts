/** @fileoverview 2D 孪生助手工作面共享的依赖句柄契约定义。 */
import type { BindingPayload } from '@dt/contracts'
import type { Twin2dConfig } from '@dt/twin2d'

import type { SaveOutcome } from '@/features/ai/saveTool'
import type { ReadPointSample } from '@/runtime/bindingReader'

import type { Twin2dEditorSelection } from './editorSelection'

/** 2D 孪生助手工作面依赖句柄接口。 */
export interface Twin2dSurfaceDeps {
  /** 获取当前 2D 孪生配置，未就绪时返回 null。 */
  config: () => Twin2dConfig | null
  /** 应用新的 2D 孪生配置并纳入撤销历史。 */
  patchConfig: (next: Twin2dConfig) => void
  /** 获取当前全部绑定（含未保存草稿）。 */
  bindings: () => readonly BindingPayload[]
  /** 写入或原地替换单条绑定。 */
  write: (binding: BindingPayload) => void
  /** 批量写入多条绑定并合并为单次撤销。 */
  writeMany: (list: readonly BindingPayload[]) => void
  /** 移除指定槽键的绑定。 */
  drop: (fieldKey: string) => void
  /** 获取当前图所在大屏节点标识。 */
  nodeId: () => string
  /** 获取当前节点在大屏画布上的显示名称。 */
  nodeLabel: () => string
  /** 获取当前节点模块类型标识。 */
  moduleType: () => string
  /** 画布实体选中控制器。 */
  selection: Twin2dEditorSelection
  /** 实时点位读数读取函数。 */
  read: ReadPointSample
  /** 保存当前文档到服务端。 */
  save: () => Promise<SaveOutcome>
  /** 获取当前已保存版本，未加载时返回 null。 */
  savedVersion: () => number | null
}
