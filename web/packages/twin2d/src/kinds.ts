/** @fileoverview 2D 孪生图配置模型中全部闭合枚举取值域及其联合类型定义。 */

// 图元类型取值域
export const TWIN_2D_PRIM_KINDS = ['box', 'vec', 'ico', 'txt'] as const
/** 图元类型联合类型。 */
export type Twin2dPrimKind = (typeof TWIN_2D_PRIM_KINDS)[number]

// 图元摆位模式取值域
export const TWIN_2D_PLACEMENT_KINDS = [
  'flow',
  'fill',
  'abs',
  'anchor',
  'perim',
] as const
/** 图元摆位模式联合类型。 */
export type Twin2dPlacementKind = (typeof TWIN_2D_PLACEMENT_KINDS)[number]

// 九宫格锚点位置取值域
export const TWIN_2D_ANCHORS = [
  't',
  'b',
  'l',
  'r',
  'tl',
  'tr',
  'bl',
  'br',
  'c',
] as const
/** 九宫格锚点联合类型。 */
export type Twin2dAnchor9 = (typeof TWIN_2D_ANCHORS)[number]

// 节点运行状态取值域
export const TWIN_2D_STATUSES = [
  'online',
  'offline',
  'warning',
  'alarm',
] as const
/** 节点运行状态联合类型。 */
export type Twin2dStatus = (typeof TWIN_2D_STATUSES)[number]

// 节点外轮廓形状取值域
export const TWIN_2D_OUTLINE_KINDS = [
  'rect',
  'round',
  'ellipse',
  'capsule',
] as const
/** 节点外轮廓形状联合类型。 */
export type Twin2dOutlineKind = (typeof TWIN_2D_OUTLINE_KINDS)[number]

// 样式缺省状态取值域（含隐藏状态）
export const TWIN_2D_DEFAULT_STATUSES = [...TWIN_2D_STATUSES, 'hidden'] as const
/** 样式缺省状态联合类型。 */
export type Twin2dDefaultStatus = (typeof TWIN_2D_DEFAULT_STATUSES)[number]

// 变体条件可匹配的交互状态取值域
export const TWIN_2D_STATES = [
  'hover',
  'selected',
  'alarm',
  'active',
  'flipped',
] as const
/** 交互状态联合类型。 */
export type Twin2dState = (typeof TWIN_2D_STATES)[number]

// 标注类型取值域
export const TWIN_2D_MARK_KINDS = ['rect', 'line', 'text'] as const
/** 标注类型联合类型。 */
export type Twin2dMarkKind = (typeof TWIN_2D_MARK_KINDS)[number]

// 连线路由模式取值域
export const TWIN_2D_ROUTE_KINDS = [
  'orthogonal',
  'step',
  'bezier',
  'straight',
] as const
/** 连线路由模式联合类型。 */
export type Twin2dRouteKind = (typeof TWIN_2D_ROUTE_KINDS)[number]

// 连线实例可选路由模式取值域（含跟随样式）
export const TWIN_2D_EDGE_ROUTES = ['auto', ...TWIN_2D_ROUTE_KINDS] as const
/** 连线实例路由模式联合类型。 */
export type Twin2dEdgeRoute = (typeof TWIN_2D_EDGE_ROUTES)[number]

// 出线方向取值域
export const TWIN_2D_SIDES = ['top', 'right', 'bottom', 'left'] as const
/** 出线方向联合类型。 */
export type Twin2dSide = (typeof TWIN_2D_SIDES)[number]

// 端口可选出线方向取值域（含自动）
export const TWIN_2D_PORT_SIDES = [...TWIN_2D_SIDES, 'auto'] as const
/** 端口出线方向联合类型。 */
export type Twin2dPortSide = (typeof TWIN_2D_PORT_SIDES)[number]

// 自动出线方向的并列解析优先级
export const TWIN_2D_SIDE_PRIORITY = TWIN_2D_SIDES

// 允许过渡的样式属性取值域
export const TWIN_2D_TRANSITION_PROPS = [
  'transform',
  'opacity',
  'background',
  'border-color',
  'box-shadow',
  'filter',
] as const
/** 过渡属性联合类型。 */
export type Twin2dTransitionProp = (typeof TWIN_2D_TRANSITION_PROPS)[number]

// 循环动画类型取值域
export const TWIN_2D_ANIM_KINDS = [
  'none',
  'pulse',
  'blink',
  'breathe',
  'dash',
] as const
/** 循环动画类型联合类型。 */
export type Twin2dAnimKind = (typeof TWIN_2D_ANIM_KINDS)[number]

// 盒填充类型取值域
export const TWIN_2D_FILL_KINDS = [
  'solid',
  'linear',
  'radial',
  'repeat',
  'image',
] as const
/** 盒填充类型联合类型。 */
export type Twin2dFillKind = (typeof TWIN_2D_FILL_KINDS)[number]

// 矢量几何形状类型取值域
export const TWIN_2D_SHAPE_KINDS = [
  'path',
  'rect',
  'ellipse',
  'line',
  'poly',
] as const
/** 矢量几何形状类型联合类型。 */
export type Twin2dShapeKind = (typeof TWIN_2D_SHAPE_KINDS)[number]

// 矢量上色模式取值域
export const TWIN_2D_PAINT_KINDS = ['none', 'color', 'gradient'] as const
/** 矢量上色模式联合类型。 */
export type Twin2dPaintKind = (typeof TWIN_2D_PAINT_KINDS)[number]

// 局部渐变类型取值域
export const TWIN_2D_GRADIENT_KINDS = ['linear', 'radial'] as const
/** 局部渐变类型联合类型。 */
export type Twin2dGradientKind = (typeof TWIN_2D_GRADIENT_KINDS)[number]

// 图标来源类型取值域
export const TWIN_2D_ICO_SRC_KINDS = [
  'none',
  'name',
  'sprite',
  'asset',
  'draw',
] as const
/** 图标来源类型联合类型。 */
export type Twin2dIcoSrcKind = (typeof TWIN_2D_ICO_SRC_KINDS)[number]

// 文本来源类型取值域
export const TWIN_2D_TXT_SRC_KINDS = [
  'lit',
  'slot',
  'label',
  'id',
  'badge',
] as const
/** 文本来源类型联合类型。 */
export type Twin2dTxtSrcKind = (typeof TWIN_2D_TXT_SRC_KINDS)[number]

// 槽位读数格式化档位取值域
export const TWIN_2D_VALUE_FORMATS = [
  'auto',
  'kwhShort',
  'grouped',
  'trim2',
] as const
/** 槽位读数格式化档位联合类型。 */
export type Twin2dValueFormat = (typeof TWIN_2D_VALUE_FORMATS)[number]

// 槽位类型取值域
export const TWIN_2D_SLOT_KINDS = ['live', 'derived'] as const
/** 槽位类型联合类型。 */
export type Twin2dSlotKind = (typeof TWIN_2D_SLOT_KINDS)[number]

// 端口信号方向取值域
export const TWIN_2D_PORT_DIRS = ['in', 'out', 'both', 'passive'] as const
/** 端口信号方向联合类型。 */
export type Twin2dPortDir = (typeof TWIN_2D_PORT_DIRS)[number]

// 端口定位坐标模式取值域
export const TWIN_2D_PORT_AT_KINDS = ['perim', 'xy'] as const
/** 端口定位坐标模式联合类型。 */
export type Twin2dPortAtKind = (typeof TWIN_2D_PORT_AT_KINDS)[number]

// 画布底纹样式取值域
export const TWIN_2D_PATTERNS = ['none', 'weave', 'dots', 'lines'] as const
/** 画布底纹样式联合类型。 */
export type Twin2dPattern = (typeof TWIN_2D_PATTERNS)[number]

// 画布底图适配方式取值域
export const TWIN_2D_BACKGROUND_FITS = [
  'cover',
  'contain',
  'stretch',
  'tile',
] as const
/** 画布底图适配方式联合类型。 */
export type Twin2dBackgroundFit = (typeof TWIN_2D_BACKGROUND_FITS)[number]

// 舞台缩放模式取值域
export const TWIN_2D_FIT_MODES = [
  'contain',
  'width',
  'height',
  'stretch',
  'none',
] as const
/** 舞台缩放模式联合类型。 */
export type Twin2dFitMode = (typeof TWIN_2D_FIT_MODES)[number]

// 节点标签位置取值域
export const TWIN_2D_LABEL_POSITIONS = [
  'bottom',
  'top',
  'left',
  'right',
  'inside',
  'hidden',
] as const
/** 节点标签位置联合类型。 */
export type Twin2dLabelPos = (typeof TWIN_2D_LABEL_POSITIONS)[number]

// 角标形状取值域
export const TWIN_2D_BADGE_SHAPES = ['round', 'square', 'diamond'] as const
/** 角标形状联合类型。 */
export type Twin2dBadgeShape = (typeof TWIN_2D_BADGE_SHAPES)[number]

// 节点离散旋转角度取值域
export const TWIN_2D_NODE_ROTATIONS = [0, 90, 180, 270] as const
/** 节点旋转角度联合类型。 */
export type Twin2dNodeRotation = (typeof TWIN_2D_NODE_ROTATIONS)[number]

// 标注文本位置取值域
export const TWIN_2D_MARK_LABEL_POSITIONS = ['inside', 'top', 'bottom'] as const
/** 标注文本位置联合类型。 */
export type Twin2dMarkLabelPos = (typeof TWIN_2D_MARK_LABEL_POSITIONS)[number]

// 标注文本水平对齐取值域
export const TWIN_2D_MARK_ALIGN_H = ['left', 'center', 'right'] as const
/** 标注文本水平对齐联合类型。 */
export type Twin2dMarkAlignH = (typeof TWIN_2D_MARK_ALIGN_H)[number]

// 标注文本垂直对齐取值域
export const TWIN_2D_MARK_ALIGN_V = ['top', 'middle', 'bottom'] as const
/** 标注文本垂直对齐联合类型。 */
export type Twin2dMarkAlignV = (typeof TWIN_2D_MARK_ALIGN_V)[number]

// 标注相对节点层的层级取值域
export const TWIN_2D_MARK_Z_ORDERS = ['below', 'above'] as const
/** 标注层级联合类型。 */
export type Twin2dMarkZOrder = (typeof TWIN_2D_MARK_Z_ORDERS)[number]

// 盒图元排布方向取值域
export const TWIN_2D_FLOWS = ['row', 'col', 'none'] as const
/** 盒图元排布方向联合类型。 */
export type Twin2dFlow = (typeof TWIN_2D_FLOWS)[number]

// 盒图元交叉轴对齐取值域
export const TWIN_2D_ALIGNS = [
  'start',
  'center',
  'end',
  'baseline',
  'stretch',
] as const
/** 盒图元交叉轴对齐联合类型。 */
export type Twin2dAlign = (typeof TWIN_2D_ALIGNS)[number]

// 盒图元主轴分布取值域
export const TWIN_2D_JUSTIFIES = [
  'start',
  'center',
  'end',
  'between',
  'around',
] as const
/** 盒图元主轴分布联合类型。 */
export type Twin2dJustify = (typeof TWIN_2D_JUSTIFIES)[number]

// 图元指针事件响应模式取值域
export const TWIN_2D_POINTER_EVENTS = ['auto', 'none'] as const
/** 图元指针事件响应模式联合类型。 */
export type Twin2dPointerEvents = (typeof TWIN_2D_POINTER_EVENTS)[number]

// 盒图元光标样式取值域
export const TWIN_2D_CURSORS = ['default', 'help', 'pointer'] as const
/** 盒图元光标样式联合类型。 */
export type Twin2dCursor = (typeof TWIN_2D_CURSORS)[number]

// 文本横向对齐取值域
export const TWIN_2D_TEXT_ALIGNS = ['start', 'center', 'end'] as const
/** 文本横向对齐联合类型。 */
export type Twin2dTextAlign = (typeof TWIN_2D_TEXT_ALIGNS)[number]

// 文本基线对齐取值域
export const TWIN_2D_TEXT_BASELINES = ['auto', 'baseline', 'center'] as const
/** 文本基线对齐联合类型。 */
export type Twin2dTextBaseline = (typeof TWIN_2D_TEXT_BASELINES)[number]

// 边框线型取值域
export const TWIN_2D_BORDER_STYLES = [
  'solid',
  'dashed',
  'dotted',
  'none',
] as const
/** 边框线型联合类型。 */
export type Twin2dBorderStyle = (typeof TWIN_2D_BORDER_STYLES)[number]

// 描边线帽样式取值域
export const TWIN_2D_STROKE_CAPS = ['butt', 'round', 'square'] as const
/** 描边线帽样式联合类型。 */
export type Twin2dStrokeCap = (typeof TWIN_2D_STROKE_CAPS)[number]

// 描边拐角样式取值域
export const TWIN_2D_STROKE_JOINS = ['miter', 'round', 'bevel'] as const
/** 描边拐角样式联合类型。 */
export type Twin2dStrokeJoin = (typeof TWIN_2D_STROKE_JOINS)[number]

// 矢量坐标基准取值域
export const TWIN_2D_VEC_COORDS = ['unit', 'px'] as const
/** 矢量坐标基准联合类型。 */
export type Twin2dVecCoord = (typeof TWIN_2D_VEC_COORDS)[number]

// 连线端点标记类型取值域
export const TWIN_2D_EDGE_MARKER_KINDS = ['none', 'arrow'] as const
/** 连线端点标记类型联合类型。 */
export type Twin2dEdgeMarkerKind = (typeof TWIN_2D_EDGE_MARKER_KINDS)[number]

// 变体触发条件类型取值域
export const TWIN_2D_CONDITION_KINDS = [
  'state',
  'status',
  'tag',
  'slot',
  'has',
  'field',
  'not',
] as const
/** 变体触发条件类型联合类型。 */
export type Twin2dConditionKind = (typeof TWIN_2D_CONDITION_KINDS)[number]

// 条件表达式可读的节点字段白名单
export const TWIN_2D_NODE_FIELDS = ['labelPos', 'badge', 'badgeShape'] as const
/** 条件表达式可读节点字段联合类型。 */
export type Twin2dNodeField = (typeof TWIN_2D_NODE_FIELDS)[number]

// 节点字段条件的判定方式取值域
export const TWIN_2D_FIELD_TESTS = ['in', 'present'] as const
/** 节点字段条件判定方式联合类型。 */
export type Twin2dFieldTest = (typeof TWIN_2D_FIELD_TESTS)[number]

// 槽位存在性条件的组合模式取值域
export const TWIN_2D_HAS_MODES = ['any', 'all'] as const
/** 槽位存在性条件组合模式联合类型。 */
export type Twin2dHasMode = (typeof TWIN_2D_HAS_MODES)[number]

// 派生槽表达式算子取值域
export const TWIN_2D_EXPR_KINDS = [
  'slot',
  'lit',
  'first',
  'ratio',
  'sum',
  'scale',
  'join',
] as const
/** 派生槽表达式算子联合类型。 */
export type Twin2dExprKind = (typeof TWIN_2D_EXPR_KINDS)[number]

// 阈值比较算子取值域
export const TWIN_2D_THRESHOLD_OPS = [
  'lt',
  'lte',
  'gt',
  'gte',
  'between',
  'outside',
  'eq',
  'neq',
] as const
/** 阈值比较算子联合类型。 */
export type Twin2dThresholdOp = (typeof TWIN_2D_THRESHOLD_OPS)[number]

// 内置图标集符号标识集合
export const TWIN_2D_SPRITE_IDS = [
  'ico-src-waste-heat',
  'ico-src-steam',
  'ico-src-air-source',
  'ico-src-solar',
  'ico-vsl-tank',
  'ico-vsl-manifold',
  'ico-hx',
  'ico-term-shower',
  'ico-term-radiator',
  'ico-term-ac',
  'ico-tap',
] as const
/** 内置图标集符号标识联合类型。 */
export type Twin2dSpriteId = (typeof TWIN_2D_SPRITE_IDS)[number]

// 固定配色且不支持染色的内置图标标识集合
export const TWIN_2D_FIXED_COLOR_SPRITES = [
  'ico-src-waste-heat',
  'ico-src-steam',
  'ico-src-air-source',
  'ico-src-solar',
] as const
/** 固定配色内置图标标识联合类型。 */
export type Twin2dFixedColorSprite =
  (typeof TWIN_2D_FIXED_COLOR_SPRITES)[number]

// 内置图标集预占的全局渐变标识集合
export const TWIN_2D_SPRITE_GRADIENT_IDS = [
  'recoveryFill',
  'hxFill',
  'pumpFill',
  'solarFill',
] as const
/** 内置图标集全局渐变标识联合类型。 */
export type Twin2dSpriteGradientId =
  (typeof TWIN_2D_SPRITE_GRADIENT_IDS)[number]
