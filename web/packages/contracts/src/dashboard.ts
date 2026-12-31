/** @fileoverview 大屏项目、大屏文档、画布节点与数据绑定的对外类型定义。 */
import type {
  BindingDetail,
  BindingSourceKind,
  BindingTransform,
  ComputeSpec,
} from './binding'

/** 大屏项目容器信息，包含主题与品牌覆盖配置。 */
export interface ProjectPayload {
  id: string
  name: string
  description: string | null
  /** 项目级主题覆盖配置。 */
  themeJson: Record<string, unknown>
  /** 项目级品牌展示配置。 */
  brandJson: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

/** 大屏文档详情，包含设计坐标系与扁平节点列表。 */
export interface DashboardPayload {
  id: string
  projectId: string
  name: string
  description: string | null
  /** 设计坐标系宽度（px）。 */
  designWidth: number
  /** 设计坐标系高度（px）。 */
  designHeight: number
  /** 单屏主题覆盖配置。 */
  themeJson: Record<string, unknown>
  /** 屏级卡片外观与模块默认样式配置。 */
  chromeJson: Record<string, unknown>
  /** 并发更新校验使用的行版本号。 */
  rowVersion: number
  /** 文档格式版本号。 */
  schemaVersion: number
  isPublic: boolean
  createdAt: string
  updatedAt: string
  /** 扁平节点数组，层级关系由 parentId 表示。 */
  nodes: DashboardNodePayload[]
}

/** 大屏节点渲染视图字段（管理面与公开面共用子集）。 */
export interface DashboardNodeView {
  /** 节点唯一标识。 */
  id: string
  /** 父节点 ID；顶层节点为 null。 */
  parentId: string | null
  /** 编辑器内唯一稳定键。 */
  clientKey: string | null
  /** 模块类型标识。 */
  moduleType: string
  /** 左上角横坐标（px）。 */
  x: number
  /** 左上角纵坐标（px）。 */
  y: number
  /** 节点宽度（px）。 */
  w: number
  /** 节点高度（px）。 */
  h: number
  zIndex: number
  /** 节点初始持久化显隐状态。 */
  isVisible: boolean
  /** 模块实例配置对象。 */
  configJson: Record<string, unknown>
  /** 节点的数据绑定列表。 */
  bindings: BindingView[]
}

/** 管理面返回的大屏画布节点详情。 */
export interface DashboardNodePayload extends DashboardNodeView {
  dashboardId: string
  createdAt: string
  updatedAt: string
  bindings: BindingPayload[]
}

/** 数据绑定求值与渲染视图字段（管理面与公开面共用子集）。 */
export interface BindingView {
  /** 绑定唯一标识。 */
  id: string
  /** 目标绑定槽键名。 */
  fieldKey: string
  sourceKind: BindingSourceKind
  /** 实时点位身份标识 `{sourceId}:{pointCode}`；非实时点位来源为 null。 */
  nodeKey: string | null
  /** 静态来源的常量值。 */
  staticValueJson: unknown
  /** 计算来源的派生规格。 */
  computeJson: ComputeSpec | null
  /** 序列来源的取数明细；其余来源为 null。 */
  detailJson: BindingDetail | null
  /** 取值后的线性缩放与舍入变换配置。 */
  transformJson: BindingTransform | null
}

/** 管理面返回的数据绑定详情。 */
export interface BindingPayload extends BindingView {
  /** 所属画布节点 ID。 */
  nodeId: string
  createdAt: string
  updatedAt: string
}
