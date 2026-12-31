/** @fileoverview 孪生场景配置与运行态实时值的数据结构类型定义。 */
import type { TwinAnimationControl } from './animationTypes'
import type {
  ModelVariant,
  ModuleConnectionState,
  ModuleSlotMeta,
} from '@dt/contracts'

/** 世界坐标 / 欧拉角三元组。 */
export type Vec3 = [number, number, number]

/** GLB/GLTF 内置动画的播放配置。 */
export interface TwinModelAnimations {
  controls: TwinAnimationControl[]
  enabled: boolean
  /** 要播的 clip 名；空数组 = 全播。 */
  clips: string[]
  /** 速度倍率。 */
  speed: number
}

/** 背景星空。 */
export interface TwinStarfield {
  enabled: boolean
  /** 星点密度倍率。 */
  density: number
  /** 旋转速度倍率；0 = 不转。 */
  speed: number
  /** 星云辉光背景。 */
  nebula: boolean
}

export const TWIN_PEDESTAL_REFLECTIONS = ['none', 'soft', 'mirror'] as const // 底座反射档位
/** 底座反射档位类型。 */
export type TwinPedestalReflection = (typeof TWIN_PEDESTAL_REFLECTIONS)[number]

/** 底座舞台：模型脚下那一圈。 */
export interface TwinPedestal {
  enabled: boolean
  /** 主题色规格（`#rrggbb` 或 `--token`）。 */
  color: string
  ring: boolean
  grid: boolean
  gradientGround: boolean
  contactShadow: boolean
  reflection: TwinPedestalReflection
  /** 相对模型底面的占地倍数。 */
  radius: number
}

export const TWIN_LIGHT_COLUMN_MODES = ['beam', 'dome'] as const // 光柱外观模式
/** 光柱外观模式类型。 */
export type TwinLightColumnMode = (typeof TWIN_LIGHT_COLUMN_MODES)[number]

export const TWIN_LIGHT_COLUMN_RISES = ['loop', 'once'] as const // 光柱上升扫描模式
/** 光柱上升扫描模式类型。 */
export type TwinLightColumnRise = (typeof TWIN_LIGHT_COLUMN_RISES)[number]

/** 包裹光柱 / 能量罩。 */
export interface TwinLightColumn {
  enabled: boolean
  mode: TwinLightColumnMode
  color: string
  intensity: number
  speed: number
  /** 相对模型高度的倍数。 */
  height: number
  rise: TwinLightColumnRise
}

/** 场景舞台特效配置，三类特效可独立开关与叠加。 */
export interface TwinSceneEffects {
  starfield: TwinStarfield
  pedestal: TwinPedestal
  lightColumn: TwinLightColumn
}

export const TWIN_COORD_FRAMES = ['model', 'center'] as const // 坐标读数显示基准
/** 摆放坐标读数基准类型。 */
export type TwinCoordFrame = (typeof TWIN_COORD_FRAMES)[number]

// 模型特效变量的控制方式
export const TWIN_MODEL_EFFECT_VAR_MODES = [
  'default',
  'static',
  'point',
] as const
/** 模型特效变量控制方式类型。 */
export type TwinModelEffectVarMode =
  (typeof TWIN_MODEL_EFFECT_VAR_MODES)[number]

/** 单个模型特效变量的联动与映射规则。 */
export interface TwinModelEffectVarControl {
  /** 特效文件声明的变量标识。 */
  key: string
  /** 持久化展示名（中文）；空串 = 回退到 `key`。 */
  label: string
  /** 持久化单位；空串 = 无单位。 */
  unit: string
  /** 推荐量程下限；null = 不限。 */
  min: number | null
  /** 推荐量程上限；null = 不限。 */
  max: number | null
  /** 控制方式。 */
  mode: TwinModelEffectVarMode
  /** 固定模式下的数值。 */
  staticValue: number
  /** 点位数值缩放系数，默认 1。 */
  scale: number
  /** 点位数值偏移量，默认 0。 */
  offset: number
  /** 点位掉线或无有效数据时的回退数值。 */
  fallback: number
}

/** 挂在三维模型上的声明式特效包配置。 */
export interface TwinModelEffect {
  /** 是否启用模型特效。 */
  enabled: boolean
  /** 选中的特效包 id（UUID）；空串 = 未选择。 */
  effectId: string
  /** 视觉主题 key；空串 = 跟随特效包默认主题。 */
  theme: string
  /** 是否启用外壳 X-Ray 透视。 */
  xray: boolean
  /** 逐图层的显隐覆盖；未列出的图层跟随特效包默认开关。 */
  layerOverrides: Record<string, boolean>
  /** 运行态在场景控制坞展示轻量特效切换控件。 */
  showControls: boolean
  /** 逐变量的控制与绑定行顺序。 */
  variables: TwinModelEffectVarControl[]
}

/** 模型特效的实时变量值袋，键是变量 key。 */
export type TwinModelEffectValues = Record<string, unknown>

/** 模型引用与在场景中的摆放配置。 */
export interface TwinModelRef {
  asset: string
  /** 优先使用的压缩产物档位。 */
  variant: ModelVariant
  scale: number
  position: Vec3
  /** 欧拉角，度。 */
  rotation: Vec3
  /** 摆放坐标读数的基准，见 `TWIN_COORD_FRAMES`。 */
  coordFrame: TwinCoordFrame
  autoRotate: boolean
  /** 背景色规格；空串 = 透明。 */
  background: string
  /** 地面网格，给摆放当坐标参考用。 */
  showGroundGrid: boolean
  /** true = 保留 GLB 原始 PBR 材质，不做统一提亮。 */
  originalMaterials: boolean
  animations: TwinModelAnimations
  sceneEffects: TwinSceneEffects
  effect: TwinModelEffect
}

export const TWIN_DISTANCE_REFS = ['orbit', 'self', 'part-center'] as const // 距离阈值参考系
/** 距离阈值参考系类型。 */
export type TwinDistanceRef = (typeof TWIN_DISTANCE_REFS)[number]

/** 距离阈值及其参考系配置。 */
export interface TwinDistanceRule {
  ref: TwinDistanceRef
  /** 阈值，世界单位。 */
  value: number
}

export const TWIN_FADE_DIRECTIONS = ['below', 'above'] as const // 距离淡出触发方向
/** 距离淡出方向类型。 */
export type TwinFadeDirection = (typeof TWIN_FADE_DIRECTIONS)[number]

/** 按相机距离调整透明度的淡出规则。 */
export interface TwinVisibilityFade {
  at: TwinDistanceRule
  direction: TwinFadeDirection
  opacity: number
}

/** 元素显隐与距离淡出规则；阈值字段为 null 表示未启用。 */
export interface TwinVisibilityRule {
  visible: boolean
  /** 相机距离小于该阈值时隐藏。 */
  hideBelow: TwinDistanceRule | null
  /** 相机距离大于该阈值时隐藏。 */
  hideAbove: TwinDistanceRule | null
  fade: TwinVisibilityFade | null
}

/** 部件点击的距离门禁规则。 */
export interface TwinClickDistanceRule {
  /** 近于该距离时不响应点击。 */
  min: TwinDistanceRule | null
  /** 远于该距离时不响应点击。 */
  max: TwinDistanceRule | null
  /** 两段式点击的远近分界阈值。 */
  farThreshold: TwinDistanceRule | null
}

/** 部件常态外观配置，不随实时值变化。 */
export interface TwinPartLook {
  /** 不透明度倍率（0 到 1）。 */
  opacity: number
  /** 常态色规格；空串表示保留模型原色。 */
  color: string
  /** 染色混合浓度（0 到 1）。 */
  blend: number
  /** 自发光强度（0 到 3）。 */
  glow: number
}

export const TWIN_TINT_MATCHES = ['range', 'equals'] as const // 染色档位匹配方式
/** 染色档位匹配方式类型。 */
export type TwinTintMatch = (typeof TWIN_TINT_MATCHES)[number]

/** 单条状态染色档位的命中条件与颜色配置。 */
export interface TwinTintStop {
  id: string
  match: TwinTintMatch
  /** 区间匹配下界（含）；null 表示不设下界。 */
  from: number | null
  /** 区间匹配上界（不含）；null 表示不设上界。 */
  to: number | null
  /** 等值匹配的比较文本。 */
  equals: string
  /** 命中时的颜色规格。 */
  color: string
  /** 档位说明文案。 */
  label: string
}

/** 渐变取色的区间与两端颜色配置。 */
export interface TwinTintGradient {
  /** 区间下限。 */
  min: number
  /** 区间上限。 */
  max: number
  from: string
  to: string
}

export const TWIN_TINT_MODES = ['stops', 'gradient'] as const // 部件染色模式
/** 部件染色模式类型。 */
export type TwinTintMode = (typeof TWIN_TINT_MODES)[number]

/** 部件按实时值取色的规则配置。 */
export interface TwinPartTint {
  mode: TwinTintMode
  stops: TwinTintStop[]
  gradient: TwinTintGradient
  /** 未命中档位或无有效读数时的兜底颜色规格。 */
  fallback: string
}

export const TWIN_PART_FAR_ACTIONS = ['approach', 'view', 'none'] as const // 远距点击动作
/** 远距点击动作类型。 */
export type TwinPartFarAction = (typeof TWIN_PART_FAR_ACTIONS)[number]

export const TWIN_PART_NEAR_ACTIONS = ['detail', 'view', 'none'] as const // 近距点击动作
/** 近距点击动作类型。 */
export type TwinPartNearAction = (typeof TWIN_PART_NEAR_ACTIONS)[number]

/** 部件远近两档点击动作配置。 */
export interface TwinPartClick {
  far: TwinPartFarAction
  near: TwinPartNearAction
  viewSource: 'camera' | 'snapshot'
  /** 两档视角动作共用的取景快照。 */
  view: TwinFocusView | null
  /** 预设视点目标标识；空串表示未配置。 */
  cameraId: string
}

/** 部件详情弹窗配置。 */
export interface TwinPartDetail {
  /** 是否与大屏汇总弹窗共用表格样式。 */
  tableLayout?: boolean
  /** 复用外观的场景信息牌标识。 */
  stylePanelId?: string
  /** 是否按设计尺寸等比缩放弹窗与模型区域。 */
  scaleWithViewport?: boolean
  /** 弹窗标题；空串表示使用部件名。 */
  title: string
  /** 弹窗副标题；空串表示不显示。 */
  subtitle: string
  fields: TwinPanelField[]
  /** 是否显示部件三维模型。 */
  showModel: boolean
  /** 模型是否自动旋转。 */
  autoRotate: boolean
  /** 弹窗模型取景快照；null 表示自动取景。 */
  view: TwinFocusView | null
  /** 模型区域高度（px）。 */
  modelHeight: number
  /** 弹窗宽度（px）。 */
  width: number
  /** 数据卡片风格变体。 */
  variant: TwinPanelVariant
  /** 主题色规格；空串表示跟随主题。 */
  accent: string
  /** 字段列数。 */
  columns: number
}

export const TWIN_PART_EFFECT_MODES = ['point', 'always'] as const // 部件状态效果触发模式
export const TWIN_PART_EFFECT_PATTERNS = ['steady', 'pulse', 'blink'] as const // 部件状态效果闪烁形态

/** 部件临时状态效果，触发条件与单动画控制共用比较口径。 */
export interface TwinPartEffect {
  enabled: boolean
  mode: (typeof TWIN_PART_EFFECT_MODES)[number]
  operator: TwinAnimationControl['operator']
  threshold: number
  pattern: (typeof TWIN_PART_EFFECT_PATTERNS)[number]
  color: string
  blend: number
  glow: number
  periodMs: number
}

/** 部件的模型节点、外观、状态与点击配置。 */
export interface TwinPart {
  id: string
  name: string
  /** 上级部件标识；空串表示顶层部件。 */
  parentId: string
  nodes: string[]
  visibility: TwinVisibilityRule
  look: TwinPartLook
  /** 按实时值染色的规则；null 表示不参与染色。 */
  tint: TwinPartTint | null
  /** 临时状态效果规则。 */
  effect?: TwinPartEffect | null
  clickDistance: TwinClickDistanceRule
  /** 远近两档点击动作。 */
  click: TwinPartClick
  /** 部件详情弹窗配置。 */
  detail: TwinPartDetail
}

/** 部件当前颜色计算结果，支持无色、纯色与双色混合。 */
export type TwinPartColor =
  | { kind: 'none' }
  | { kind: 'solid'; spec: string }
  | { kind: 'mix'; from: string; to: string; t: number }

/** 一个部件这一刻的完整外观，渲染层照着套。 */
export interface TwinPartAppearance {
  opacity: number
  color: TwinPartColor
  blend: number
  glow: number
}

/** 锚点：世界坐标上的一个读数标签。 */
export interface TwinAnchor {
  /** 点击标签时展示详情的部件。 */
  detailPartId?: string
  /** 与原始读数完全相等时突出显示的状态文本。 */
  alertValue?: string
  id: string
  name: string
  position: Vec3
  /** 读数前缀；空串 = 只显示数值。 */
  label: string
  unit: string
  /** 小数位；null = 不定位数，按原值上屏。 */
  decimals: number | null
  visibility: TwinVisibilityRule
}

// 信息牌风格变体
export const TWIN_PANEL_VARIANTS = [
  'card',
  'hud',
  'glass',
  'bracket',
  'tag',
  'precision',
  'forge',
  'matrix',
] as const
/** 信息牌风格变体类型。 */
export type TwinPanelVariant = (typeof TWIN_PANEL_VARIANTS)[number]

export const TWIN_PANEL_DENSITIES = ['compact', 'normal', 'loose'] as const // 信息牌版式密度
/** 信息牌版式密度类型。 */
export type TwinPanelDensity = (typeof TWIN_PANEL_DENSITIES)[number]

// 信息牌相对锚点的偏移方向
export const TWIN_PANEL_ORIENTS = [
  'center',
  'top',
  'bottom',
  'left',
  'right',
] as const
/** 信息牌相对锚点偏移方向类型。 */
export type TwinPanelOrient = (typeof TWIN_PANEL_ORIENTS)[number]

export const TWIN_BILLBOARD_MODES = ['face', 'horizontal', 'fixed'] as const // 信息牌朝向模式
/** 信息牌朝向模式类型。 */
export type TwinBillboardMode = (typeof TWIN_BILLBOARD_MODES)[number]

/** 信息牌外观与布局配置。 */
export interface TwinPanelStyle {
  variant: TwinPanelVariant
  orient: TwinPanelOrient
  /** 主题色规格。 */
  accent: string
  /** 背景色规格；空串表示使用变体默认背景。 */
  background: string
  /** 卡片宽度（px）；0 表示自适应内容。 */
  width: number
  /** 卡片最小高度（px）；0 表示自适应内容。 */
  height: number
  /** 字段列数。 */
  columns: number
  /** 版式密度。 */
  density: TwinPanelDensity
  /** 是否显示横扫光带。 */
  scan: boolean
  /** 是否显示四角括号装饰。 */
  corners: boolean
  /** 是否显示底纹网格。 */
  grid: boolean
  /** 字号缩放倍率。 */
  fontScale: number
  /** 信息牌在三维空间中的整体缩放倍率。 */
  scale: number
  animate: boolean
  /** 是否启用锚点光环脉冲。 */
  pulse: boolean
}

// 信息牌字段画法列表
export const TWIN_PANEL_FIELD_KINDS = [
  'text',
  'hero',
  'bar',
  'gauge',
  'sparkline',
  'bars',
  'dot',
  'delta',
  'status',
  'switch',
] as const
/** 信息牌字段画法类型。 */
export type TwinPanelFieldKind = (typeof TWIN_PANEL_FIELD_KINDS)[number]

// 信息牌阈值色轴
export const TWIN_PANEL_TONES = [
  'accent',
  'success',
  'warning',
  'danger',
] as const
/** 信息牌阈值色轴类型。 */
export type TwinPanelTone = (typeof TWIN_PANEL_TONES)[number]

export const TWIN_PANEL_STATE_TONES = ['neutral', ...TWIN_PANEL_TONES] as const // 信息牌状态色轴
/** 信息牌状态色轴类型。 */
export type TwinPanelStateTone = (typeof TWIN_PANEL_STATE_TONES)[number]

/** 一个状态的精确编码、文案与配色。 */
export interface TwinPanelStateItem {
  id: string
  value: string
  label: string
  tone: TwinPanelStateTone
}

/** 状态列表优先；缺少列表时读取开启／关闭映射。 */
export interface TwinPanelState {
  onValue: string
  offValue: string
  onLabel: string
  offLabel: string
  unknownLabel: string
  onTone: TwinPanelStateTone
  offTone: TwinPanelStateTone
  states?: TwinPanelStateItem[]
}

/** 信息牌阈值色档配置，取满足读数下界的最高阈值档。 */
export interface TwinPanelLevel {
  /** 稳定标识。 */
  id: string
  at: number
  tone: TwinPanelTone
}

/** 信息牌上的单个展示字段配置。 */
export interface TwinPanelField {
  /** 牌内唯一字段键。 */
  key: string
  label: string
  unit: string
  /** 数值前缀。 */
  prefix: string
  /** 小数位数；null 表示按原值展示。 */
  decimals: number | null
  /** 无实时值时显示的静态文本。 */
  staticText: string
  kind: TwinPanelFieldKind
  /** 图形量程下限。 */
  min: number
  /** 图形量程上限。 */
  max: number
  /** 阈值色档列表。 */
  levels: TwinPanelLevel[]
  /** 状态映射配置。 */
  state?: TwinPanelState
}

/** 锚定在锚点或世界坐标上的浮层信息牌配置。 */
export interface TwinPanel {
  /** 按三维位置投影，牌面可读性优先于模型遮挡。 */
  ignoreModelOcclusion?: boolean
  /** 在世界坐标中连接定位点与偏移后的牌面。 */
  leaderToOrigin?: boolean
  /** 仅在选中的视点显示；空或未配置表示所有视点。 */
  cameraIds?: string[]
  id: string
  /** 卡片标题；空串 = 不画标题行。 */
  name: string
  /** 标题上方那行小字标识；空串 = 不画。 */
  subtitle: string
  /** 卡片底栏文案；空串 = 不画底栏。 */
  footnote: string
  /** 锚定的锚点 id；空串 = 用 `position`。 */
  anchorId: string
  position: Vec3
  /** 相对锚点或位置的偏移。 */
  offset: Vec3
  /** 欧拉角，度。只在 `billboard: 'fixed'` 档生效——另两档朝向每帧被相机接管。 */
  rotation: Vec3
  fields: TwinPanelField[]
  billboard: TwinBillboardMode
  style: TwinPanelStyle
  visibility: TwinVisibilityRule
}

/** 立体方向箭头：指示走向，并把实时值拼进标签。 */
export interface TwinArrow {
  id: string
  name: string
  position: Vec3
  /** 朝向向量；渲染前会 normalize，零向量当没配。 */
  direction: Vec3
  length: number
  width: number
  /** 标签固定文本；与实时值拼在一起。 */
  labelText: string
  /** 值的前缀、单位与小数位。 */
  prefix: string
  unit: string
  decimals: number | null
  /** 箭头与标签的主题色规格。 */
  color: string
  visibility: TwinVisibilityRule
}

/** 沿锚点路径流动的能量流配置。 */
export interface TwinFlowLink {
  id: string
  name: string
  /** 能源种类标识；空串表示使用默认配色。 */
  kind: string
  /** 路径经过的锚点标识列表。 */
  pathAnchors: string[]
  /** 线宽倍率。 */
  width: number
  /** 是否允许负值反向流动。 */
  reversible: boolean
  visibility: TwinVisibilityRule
}

/** 预设世界坐标相机视点配置。 */
export interface TwinCamera {
  id: string
  name: string
  position: Vec3
  /** 注视点世界坐标。 */
  target: Vec3
  /** 透视视野角度（度）。 */
  fov: number
  /** 是否为初始默认视点。 */
  isDefault: boolean
}

export const TWIN_NAVIGATION_MODES = ['orbit', 'game'] as const // 三维视口操作模式
/** 三维视口手动操作模式类型。 */
export type TwinNavigationMode = (typeof TWIN_NAVIGATION_MODES)[number]

export const TWIN_VIEWPOINT_MODES = ['buttons', 'dropdown'] as const // 视点切换控件形态
/** 视点切换控件形态类型。 */
export type TwinViewpointMode = (typeof TWIN_VIEWPOINT_MODES)[number]

/** 运行态视点切换控件配置。 */
export interface TwinViewpointSwitcher {
  enabled: boolean
  mode: TwinViewpointMode
  /** 是否启用键盘快捷键切换视点。 */
  keyboard: boolean
  /** 下拉选择框触发器宽度（px）；null 表示使用默认宽度。 */
  dropdownWidth: number | null
  /** 下拉菜单浮层宽度（px）；null 表示按内容自适应。 */
  menuWidth: number | null
  /** 展示的视点标识与顺序；空数组表示全部展示。 */
  items: string[]
}

/** 部件专用取景快照。 */
export interface TwinFocusView {
  position: Vec3
  /** 注视点世界坐标。 */
  target: Vec3
  /** 透视视野角度（度）。 */
  fov: number
}

/** 单段漫游的时长覆盖配置；null 表示使用全局时长。 */
export interface TwinRoamTourSegment {
  /** 本段飞行时长（毫秒）。 */
  segmentMs: number | null
  /** 本段到站停留时长（毫秒）。 */
  pauseMs: number | null
}

/** 自动漫游轨迹配置。 */
export interface TwinRoamTour {
  enabled: boolean
  /** 进入运行态时是否自动播放。 */
  autoplay: boolean
  /** 用户闲置后是否自动播放。 */
  idleAutoplay: boolean
  /** 闲置自动播放触发延迟（毫秒）。 */
  idleAutoplayDelayMs: number
  /** 是否循环播放。 */
  loop: boolean
  /** 运行态是否显示播放控件。 */
  showControls: boolean
  /** 轨迹经过的视点标识顺序。 */
  items: string[]
  /** 全局每段飞行时长（毫秒）。 */
  segmentMs: number
  /** 全局每站停留时长（毫秒）。 */
  pauseMs: number
  /** 按起始视点标识索引的逐段时长覆盖表。 */
  segmentSettings: Record<string, TwinRoamTourSegment>
}

// 大纲文件夹支持归类的实体集合名
export const TWIN_FOLDER_KINDS = [
  'parts',
  'anchors',
  'cameras',
  'panels',
  'arrows',
  'flows',
] as const
/** 大纲文件夹所属实体集合类型。 */
export type TwinFolderKind = (typeof TWIN_FOLDER_KINDS)[number]

/** 编辑器大纲展示分组文件夹配置。 */
export interface TwinOutlineFolder {
  id: string
  kind: TwinFolderKind
  name: string
  /** 成员实体标识列表。 */
  itemIds: string[]
}

/** 一份孪生场景配置。 */
export interface TwinConfig {
  version: number
  model: TwinModelRef
  parts: TwinPart[]
  anchors: TwinAnchor[]
  cameras: TwinCamera[]
  viewpoints: TwinViewpointSwitcher
  roamTour: TwinRoamTour
  panels: TwinPanel[]
  arrows: TwinArrow[]
  flows: TwinFlowLink[]
  folders: TwinOutlineFolder[]
}

/** 孪生绑定槽的运行态取数结论。 */
export type TwinValueState = ModuleSlotMeta['state']

/** 实时值附带的绑定运行态元数据；未绑定时整体缺席。 */
export interface TwinValueMeta {
  /** 槽位取数结论；存在即表示该元素已绑定数据源。 */
  state?: TwinValueState
  /** 读数过期或实时通道断连时的最后已知值标记。 */
  isStale?: boolean
}

/** 缝合运行时状态所需的元数据子集，与 `ModuleMeta` 结构兼容。 */
export interface TwinSceneValueMeta {
  readonly slots?: Readonly<Record<string, ModuleSlotMeta>> | undefined
  readonly connectionState?: ModuleConnectionState | undefined
}

/** 一个部件的实时值，状态染色按它取色。 */
export interface TwinPartValue extends TwinValueMeta {
  value: unknown
}

/** 部件实时值，按部件 id 索引。 */
export type TwinPartValues = Readonly<Record<string, TwinPartValue>>

/** 状态效果的独立实时值，按部件 id 索引。 */
export type TwinPartEffectValues = TwinPartValues

/** 一个锚点的实时值。 */
export interface TwinAnchorValue extends TwinValueMeta {
  value: unknown
}

/** 锚点实时值，按锚点 id 索引。 */
export type TwinAnchorValues = Readonly<Record<string, TwinAnchorValue>>

/** 一个信息牌字段的实时值。 */
export interface TwinPanelValue extends TwinValueMeta {
  value: unknown
}

/** 信息牌字段实时值字典，按 `<牌 id>::<字段 key>` 索引。 */
export type TwinPanelValues = Readonly<Record<string, TwinPanelValue>>

/** 一个箭头的实时值。 */
export interface TwinArrowValue extends TwinValueMeta {
  value: unknown
}

/** 箭头实时值，按箭头 id 索引。 */
export type TwinArrowValues = Readonly<Record<string, TwinArrowValue>>

/** 一条能量流的实时值。 */
export interface TwinFlowValue extends TwinValueMeta {
  /** 强度，驱动粒子速度与方向。 */
  intensity: unknown
  /** 激活；假值时静止灰显。 */
  active: unknown
}

/** 能量流实时值，按流 id 索引。 */
export type TwinFlowValues = Readonly<Record<string, TwinFlowValue>>

/** 一个部件详情字段的实时值。 */
export interface TwinPartFieldValue extends TwinValueMeta {
  value: unknown
}

/** 部件详情字段实时值字典，按 `<部件 id>::<字段 key>` 索引。 */
export type TwinPartFieldValues = Readonly<Record<string, TwinPartFieldValue>>
