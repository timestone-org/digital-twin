/**
 * @fileoverview 大屏模块系统的契约：配置字段、绑定槽、模块清单与渲染组件 props。
 * 「新增一个模块 = 1 个目录 + 1 行注册」这条判据见 docs/DASHBOARD_DESIGN.md §5。
 */
// ⚠ 只许 import type：contracts 是 L0 零依赖层，type-only 导入编译后被完全擦除
import type { Component } from 'vue'

import type { ChromeKey } from './chrome'
import type { BindingView } from './dashboard'
import type { InteractionEventName } from './interaction'

/** 属性面板按它选控件。新增一档是非破坏的，删一档会让存量配置渲染不出控件。 */
export const CONFIG_FIELD_TYPES = [
  'string',
  'textarea',
  'number',
  'boolean',
  'enum',
  'color',
  'range',
  'array',
  'object',
  'font',
  'style',
  'image',
  'json',
  'dashboard-ref',
  'report-template',
] as const
export type ConfigFieldType = (typeof CONFIG_FIELD_TYPES)[number]

/**
 * 每一档 `ConfigFieldType` 落库时是什么形状、有哪个坑。
 *
 * 这张表是**给模型读的**：属性面板按 `type` 选控件，模型没有控件可看，只能靠
 * 这一句知道该往配置里写什么。经 `catalog.ts` 序列化进服务端目录，AI 助手展开
 * 一个模块时随配置字段一起下发（DASHBOARD_DESIGN §5.2）。
 *
 * ⚠ 逐档铺满：`CONFIG_FIELD_TYPES` 里加一档而这里漏了，`Record` 的完备性检查
 * 当场红。漏了的后果是模型对那一档只能猜值的形状，而写错形状的值存得下去、
 * 也不报错，画面上表现为「配了没反应」。
 */
export const CONFIG_FIELD_TYPE_DOCS: Readonly<Record<ConfigFieldType, string>> =
  {
    string:
      '单行文本。写 JSON 字符串；`placeholder` 只是输入框提示，不是缺省值。',
    textarea:
      '多行文本。与 string 同为字符串，差别只在控件；换行就是字符串里的换行符。',
    number:
      '数字输入框。写 JSON number（不是数字串）。有 `min`/`max` 时越界的值渲染时会被夹回去——面板上拖不到，写进去也不生效。',
    boolean:
      '开关。只认真正的 `true` / `false`；`"true"` 这种字符串一律按 false 处理，且不报错。',
    enum: '下拉单选。值必须逐字等于 `options[].value` 里的某一个（`label` 只是界面文案，别写它）；名单外的值渲染时静默回落缺省档。',
    color:
      'CSS 颜色。优先写主题变量 `var(--accent-primary)` 这类引用——写死色值的节点换肤时不跟着变。留空多半表示「跟随主题/继承」，看该字段的 `help`。',
    range:
      '滑杆。值与 number 同为 JSON number，受 `min`/`max`/`step` 约束；差别只在控件。',
    array:
      '可增删的行列表。值是对象数组，每个对象按 `item_schema` 的字段构成，缺的字段渲染时按各自的 `default` 兜底。`min_items`/`max_items` 是行数上下限。⚠ 数组配置项与数据槽的行号一一对应：删中间一项，其后每一行的绑定都会改喂前一项。',
    object:
      '子表单。值是对象，键按 `fields` 构成。⚠ `fields` 缺席的 object 由整页子编辑器接管（见 `sub_editor`），它的内部形状不在清单里——不许照猜着往里写，写进去多半渲染不出来。',
    font: '字体组。值是对象，键可缺席，缺席即「跟随主题」：`family` / `size`（设计像素） / `weight` / `letterSpacing` / `color`。',
    style:
      '样式槽。值是对象，键可缺席，缺席即「不写这条样式」：`color` / `background` / `border` / `borderRadius` / `boxShadow` / `padding` / `opacity`。',
    image:
      '图。值是字符串，三种写法各走一条画法：素材引用 `asset:<id>`（推荐，换部署不失效）、图片地址 `https://…`、或一整条 CSS background 值（`linear-gradient(…)` / `url(…)` / `var(…)`）。⚠ 把渐变填成图片地址只会得到一个碎图图标。',
    json: '自由 JSON。值是任意 JSON；模块自己解释它的形状，清单说不出更多。',
    'dashboard-ref':
      '大屏引用。值是目标大屏的句柄字符串，不是大屏标题、也不是节点 id。',
    'report-template':
      '报告模板编码引用。值是报告模板的 code 字符串（如 energy_monthly）；留空字符串表示跨全部模板读取最新成功报告。',
  }

/** 字段在两列栅格里占半行还是整行。 */
export const CONFIG_FIELD_SPANS = ['half', 'full'] as const
export type ConfigFieldSpan = (typeof CONFIG_FIELD_SPANS)[number]

/** `type: 'enum'` 的一个可选项。 */
export interface ConfigOption {
  value: unknown
  label: string
}

/** 控制字段取值落在 `in` 中时显示。默认读取同级，root 读取模块顶层。 */
export interface ConfigFieldCondition {
  key: string
  in: unknown[]
  scope?: 'root'
}

/** 一个配置字段。`array` 用 `itemSchema`、`object` 用 `fields` 递归下去。 */
export interface ConfigField {
  key: string
  label: string
  type: ConfigFieldType
  /**
   * 缺省回退：不落库，渲染时兜底。
   * ⚠ 改它会改变**存量**大屏的渲染——没配过这个键的节点全都跟着变。
   */
  default?: unknown
  options?: ConfigOption[]
  placeholder?: string
  /** 属性面板的分段标题，同名的字段折叠在一起。 */
  group?: string
  /** 标签旁问号气泡里的一句话。 */
  help?: string
  span?: ConfigFieldSpan
  when?: ConfigFieldCondition
  min?: number
  max?: number
  step?: number
  /** `type: 'array'` 每一行的子字段。 */
  itemSchema?: ConfigField[]
  /** `type: 'array'` 用哪个子字段的值做行标题。 */
  itemLabelKey?: string
  minItems?: number
  maxItems?: number
  /** `type: 'object'` 的子表单字段。 */
  fields?: ConfigField[]
}

/** `type: 'font'` 字段落库的值形状，键都可缺席——缺席即「跟随主题」。 */
export interface FontValue {
  family?: string
  /** 设计坐标系像素。 */
  size?: number
  weight?: number | string
  letterSpacing?: number
  color?: string
}

/** `type: 'style'` 字段落库的值形状。与 FontValue 同理，缺席键不写样式。 */
export interface StyleSlotValue {
  color?: string
  background?: string
  border?: string
  borderRadius?: number
  boxShadow?: string
  padding?: string
  opacity?: number
}

/**
 * 绑定槽期望的数据类型。
 * ⚠ 它**不过滤可选点位**——任何一档都绑得上任何一个点位。它决定的只有
 * 「静态常量」那一档的输入控件（`BindingSourceEditor.vue`），以及模块该按
 * 什么类型去理解收到的值。逐档的意思见 `BINDING_DATA_TYPE_DOCS`。
 */
export const BINDING_DATA_TYPES = [
  'number',
  'boolean',
  'string',
  'enum',
] as const
export type BindingDataType = (typeof BINDING_DATA_TYPES)[number]

/**
 * 每一档 `BindingDataType` 是什么意思。与 `CONFIG_FIELD_TYPE_DOCS` 同理，
 * 给模型读，随目录一起下发。
 *
 * ⚠ 它**不过滤可选点位**：任何一档都绑得上任何一个点位，它决定的只有
 * 「静态常量」那一档用什么输入控件（`BindingSourceEditor.vue`），以及模型
 * 该按什么类型去理解这个槽收到的值。
 */
export const BINDING_DATA_TYPE_DOCS: Readonly<Record<BindingDataType, string>> =
  {
    number:
      '数值。状态码、档位这类「数字编码的枚举」也走这一档——原样进来由模块自己分档。',
    boolean:
      '真假。⚠ 工控点位的开关量多半是 0/1 数值而不是 JSON 布尔，模块按「非 0 即真」判。',
    string: '文本。后端推来的成品文案、时间文本这类。',
    enum: '数值 → 文案的映射档，必须与 `enum_map` 同时声明；没有 `enum_map` 的槽不要用这一档。',
  }

/** 模块声明的一个数据入口。绑点面板读它摆槽位，服务端读它校验 fieldKey。 */
export interface BindingSpec {
  /** 槽键。落库的 `fieldKey` 就是它，数组槽形如 `rows[0].value`。 */
  key: string
  label: string
  dataType: BindingDataType
  /** 必绑：没配来源时模块状态为 `unbound`。 */
  isRequired?: boolean
  /** `dataType: 'enum'` 的取值映射，例 `{ 0: '离线', 1: '运行' }`。 */
  /**
   * 数值 → 文案的映射，例 `{ '0': '离线', '1': '运行' }`。
   * ⚠ 键是**字符串**，与后端 `enum_map: dict[str, str]` 一致——JSON 的键永远是
   * 字符串。标成 `Record<number, string>` 时下标取值照样能work（JS 会把数字下标
   * 转成字符串），但 `Object.entries` 出来的键与数值点位值比较会静默不相等。
   */
  enumMap?: Record<string, string>
  /**
   * 数组槽：一个槽对应 N 行，各行按 `key[索引].子槽键` 落成 N 条绑定。
   * ⚠ 索引必须连续且从 0 起，服务端会校验（DASHBOARD_DESIGN §4.2）；
   * `isEntityPinned` 的槽除外。
   */
  isArray?: boolean
  /**
   * 数组槽的行**钉在实体上**：第 i 行喂配置里文档序第 i 个实体，行数由配置
   * 决定，不由绑定条数决定。仅 `isArray: true` 时有意义。
   *
   * ⚠ 只有这种槽允许索引留空。绑一部分实体是常态——孪生里有几十个锚点却只有
   * 三个接了点位——空出来的行只表示「这个实体没接数据源」，缝合时按下标读，
   * 不会让后面的整体移位。
   * ⚠ 列表式数组槽（行由用户增删、行数就是数组长度）**必须**连续：那里空一格
   * 会实打实渲染出一串空行。两种槽的差别只在这个标记上，服务端据它分流。
   */
  isEntityPinned?: boolean
  /** 数组槽每一行的子槽，仅 `isArray: true` 时有意义。 */
  arrayFields?: BindingSpec[]
  /**
   * 时序槽：除当前标量外还注入该行的历史序列（`HistoryPoint[]`）。
   * 序列落在数组行内的伴生键上——子槽 `series` 的序列写在同一行的 `seriesPoints`。
   * ⚠ 能给出历史序列的只有 `archive`（点位归档）与 `dataset`（数据台账）两支：
   * 它们各自带一份取数说明（`detailJson`）。`opcua` / `static` / `computed`
   * 给不出序列，按取数失败处理，不许拿空序列冒充「这段时间没数据」
   * （DASHBOARD_DESIGN §4.3）。
   */
  isTimeSeries?: boolean
}

/**
 * 数组绑定槽某一行落在哪个实体上，绑点面板拿它当组标题。
 *
 * ⚠ `id` 与 `title` 都要：光有名字时，两个同名实体在绑点面板上长得一模一样，
 * 而实体清单那边（如孪生的信息牌字段列表）显示的是 id——两边对不上号，
 * 用户就只能靠数行号确认自己绑对了没有。
 */
export interface BindingRowLabel {
  /** 给人看的名字，如「1 号机组 · 温度」。 */
  title: string
  /**
   * 与实体清单里显示的那一份逐字相同的标识；没有稳定标识时给空串。
   * ⚠ 它只用于人工核对，不参与取值对齐——对齐永远按行号（`fieldKey`）走。
   */
  id: string
}

/** 渲染根要不要套大屏的默认卡片框。 */
export const MODULE_CHROMES = ['card', 'bare'] as const
export type ModuleChrome = (typeof MODULE_CHROMES)[number]

/** 钉位区域：每张大屏最多一个同区域的节点，横向与纵向位置由编辑器夹取。 */
export const MODULE_REGIONS = ['header', 'footer'] as const
export type ModuleRegion = (typeof MODULE_REGIONS)[number]

/** 拖进画布时的初始尺寸，与节点的 `w` / `h` 同一套设计坐标系（像素）。 */
export interface ModuleDefaultSize {
  width: number
  height: number
  /** 缩放下限，缺省不限。 */
  minWidth?: number
  minHeight?: number
}

/**
 * 模块级配置预设：一次显式写入一整套 config 字段。
 * 与 `ConfigField.default` 的语义刻意不同——default 是不落库的渲染兜底，
 * 预设是用户点了按钮后**浅合并落库**的一笔（一步撤销），未列出的键原样保留。
 * 多数预设只调整观感；场景模板也可有意覆盖 `contentKeys`，界面必须明确提示。
 */
export interface ConfigPreset {
  /** 稳定 id，用于 key 与测试断言，不展示。 */
  id: string
  /** 按钮文案，2–6 字为宜。 */
  label: string
  /** 一句话说明这套预设把模块变成什么样。 */
  hint?: string
  /** 逐键浅合并进 config 的值，可含 schema 之外的段。 */
  config: Record<string, unknown>
}

/** 设计态预览：拖进画布立刻看得到像样的排版，不落库、不参与保存。 */
export interface ModulePreview {
  /** 用户尚未配置的键注入的演示配置。 */
  config?: Record<string, unknown>
  /** 尚未绑点的槽注入的演示值，键对应 `BindingSpec.key`。 */
  values?: Record<string, unknown>
}

/**
 * 一个模块的清单，也是注册单元。
 * 与渲染无关的那部分由前端在构建期导出给服务端，两侧一致性靠契约测试锁死
 * （ADR-0012 五）。
 */
/**
 * 某个 config 键由一个整页子编辑器接管。
 *
 * ⚠ 这是「按类型分支」的替代品，不是它的补充：属性面板只读这份声明来决定
 * 要不要出入口按钮，绝不写 `if (type === 'twin-view')`。写了那一句，
 * 第三方模块就永远开不出自己的子编辑器，而且既不报错也不失败。
 */
export interface ModuleSubEditor {
  /** 接管这个键；属性面板在这个字段的位置出入口，不再画通用控件。 */
  configKey: string
  /** 跳去哪个路由。⚠ 路由须接 `dashboardId` + `nodeId` 两个参数。 */
  routeName: string
  /** 入口按钮上的字。 */
  label: string
  /** 入口旁的按需说明；讲清楚这段配置为什么不在这里改。 */
  hint?: string
}

/** 子编辑器接管段的只读摘要条目（由属性面板泛型渲染，不按模块类型分支）。 */
export interface ModuleSubEditorSummaryItem {
  label: string
  value: string
  /** 可选 `asset:<uuid>` 引用；宿主可异步解析为人类可读素材名。 */
  assetRef?: string
  /** 可选模型特效引用；宿主可异步解析为特效方案名。 */
  modelEffectRef?: { assetRef: string; effectId: string }
  intent?: 'neutral' | 'info' | 'success' | 'warning'
}

export interface ModuleManifest {
  /** 唯一类型 id，例 `header` / `twin-view`；节点的 `moduleType` 存的就是它。 */
  type: string
  displayName: string
  /** 模块库的分类标签，例 `页头` / `孪生`。 */
  category: string
  /**
   * 给**模型**读的一段说明（3–4 句、100–180 字符）：这是什么、什么时候别用它该用哪个兄弟模块、
   * 数据槽怎么喂、这个模块真有的那条坑。经 `catalog.ts` 序列化进服务端目录，
   * AI 助手的模块名片读它。
   *
   * ⚠ 类型上可选只为让测试夹具与第三方清单不必逐个补；内建模块**必须**有，
   * 由 `tests/description.contract.spec.ts` 兜——没有它的模块，模型只能靠名字猜。
   * ⚠ 不是界面文案：写「用于展示实时数值」这种正确的废话等于没写。
   */
  description?: string
  /** 模块库图标的注册名。⚠ 写错不报错也不渲染，只能靠契约测试兜。 */
  icon?: string
  /** 模块库搜索的别名（英文名、拼音、同义词）。 */
  keywords?: string[]
  defaultSize: ModuleDefaultSize
  configSchema: ConfigField[]
  /** 客户端跨字段校验；收有效配置，返回阻止保存的原因。函数不进服务端目录。 */
  validateConfig?: (config: Record<string, unknown>) => readonly string[]
  /** 配置与绑定的联合校验；用于时区等跨两部分才可判断的约束。函数不进服务端目录。 */
  validateBindings?: (
    config: Record<string, unknown>,
    bindings: readonly BindingView[],
  ) => readonly string[]
  /** 子编辑器接管段的只读摘要；函数不进服务端目录。 */
  subEditorSummary?: (
    config: Record<string, unknown>,
    bindings: readonly BindingView[],
  ) => readonly ModuleSubEditorSummaryItem[]
  /** 属性面板顶部的一排配置预设，缺省不显示。 */
  configPresets?: ConfigPreset[]
  /** 在预设选项中缩小展示无数据、无交互的模块外观。 */
  showPresetThumbnails?: boolean
  /**
   * `configSchema` 顶层键里属于**内容**的那几个：标题、行列表、缺值占位、阈值规则。
   * 其余顶层键即 `dashboard.apply_style` 可写的**观感键**。配置预设可有意包含
   * 内容键，属性面板会在提示中明确其覆盖风险。
   *
   * 观感与内容的分界只有模块自己说得清，而分错的两个方向都静默：把内容键当观感
   * 存进一套样式，别人套用时他配好的行整片被抹掉；把观感键漏在名单外，那一项就
   * 存不进样式，换一套样式时它原样残留。
   *
   * ⚠ 不靠 `group` 名判：group 是给人看的中文串，改一个字就把内容键翻成观感键。
   * ⚠ 阈值规则算内容：它是数据判据（这个点位超过 80 报警），跟点位走不跟观感走。
   */
  contentKeys?: readonly string[]
  /**
   * 创建节点时深克隆并保存的配置，可包含模块字段和 `__cardStyle` 等通用外观。
   * 已有节点缺少字段时仍按 `ConfigField.default` 渲染。
   */
  defaultConfig?: Record<string, unknown>
  bindings: BindingSpec[]
  /** 缺省 `card`。 */
  chrome?: ModuleChrome
  /**
   * 允许在属性面板配置统一卡片外观，缺省 true。
   * 个别纯装饰/控件模块显式置 false 退出外观配置。
   */
  chromeConfigurable?: boolean
  /**
   * 模块壳**不消费**的统一卡片外观键：自绘标题条/外壳的模块声明它，编辑器把
   * 对应字段从模块级外观面板里藏掉（大屏级缺省面板不受影响）。
   * 只收「结构上画不出来」的键；被别的开关暂时关掉的键归面板的禁用逻辑。
   */
  unsupportedChromeKeys?: readonly ChromeKey[]
  /**
   * 该模块可能上抛的联动事件集合，**缺省视为 `['click']`**。
   * 编辑器按它过滤「触发事件」选项——列出模块发不出的事件，配出来的规则永远不触发。
   */
  interactionEvents?: readonly InteractionEventName[]
  /** 选择类模块在进场时实际高亮的联动值，空值不触发互斥显隐。 */
  initialSelection?: (
    config: Record<string, unknown>,
    activeValue: string,
  ) => string | undefined
  /**
   * 模块自己 `emit('interaction', InteractionEvent)` 上抛事件（控件类，或按
   * 子项带 value 上抛的展示类：图表点图元、列表点行）。
   * ⚠ 按子项上抛的模块必须同时吞掉冒泡（`@click.stop`）：否则同一次点击会再被
   * `hostClickable` 的整块兜底捕获一次，toggle 类动作当场自我抵消。
   */
  emitsInteractions?: boolean
  /**
   * 整块可点：由渲染宿主统一接管点击与键盘上抛 `{ event: 'click' }`，模块本身
   * 零改动。与 `emitsInteractions` 正交、可同时开；都只在真配了联动规则时生效。
   * ⚠ 内部有拖拽手势的模块（3D 孪生/地图漫游）不要开：拖拽松手也会派发 click。
   */
  hostClickable?: boolean
  /** 容器模块：自己只画壳，子节点由运行时按节点树递归注入。 */
  isContainer?: boolean
  /**
   * 模块自己逐格交代取数状态，运行时因此不给它盖整格状态浮层。
   *
   * ⚠ 一格一个点位的模块**不要开**：那时「取不到」确实没有别的东西可画，
   * 盖住整格并说明原因才是对的。
   * ⚠ 多点位模块**必须开**：不开的话，十个指标里坏掉一个就会让整块被
   * 「取数失败」盖住，另外九个明明有值却一个都看不见。
   * ⚠ 开了就得自己把四档都画出来（没配来源／等首帧／取不到／有值），
   * 逐槽结论由 `ModuleMeta.slots` 下发。少画一档就是静默留白。
   * ⚠ `unbound` 一档仍归浮层：必绑槽一条都没配时模块连布局都摆不出来。
   */
  ownsStatusDisplay?: boolean
  /** 有一段 config 复杂到两列表单表达不了，交给一个整页子编辑器。 */
  subEditor?: ModuleSubEditor
  /**
   * 数组绑定槽每一行对应哪个实体：键是该行第一个子槽的 `fieldKey`。
   * 只有模块自己知道第 3 行对应的是哪个实体（孪生的第 3 个锚点、表格的第 3 列），
   * 绑点面板不认识任何具体模块，故由清单自述。
   * ⚠ 不给就退回「第 N 行」——十几行的配置在绑点时就全靠数数认，
   * 那是这套面板最容易接错对象的地方。
   * @param config 该节点落库的配置（未铺清单缺省）
   */
  bindingRowLabels?: (
    config: Record<string, unknown>,
  ) => Readonly<Record<string, BindingRowLabel>>
  /**
   * 数组绑定槽各应有几行，键是槽键。声明了就表示**行与实体一一对应**：
   * 行数跟着配置里的实体走，绑点面板不摆手工增删键。
   * ⚠ 一个实体都没有的槽也要给 0，别把键漏掉——漏掉的槽会被面板当成
   * 「行数由用户手工增删」，于是摆出一个加了也喂不到任何东西的「新增一行」。
   * 不给这一支就是老口径：行由用户手工增删。
   * @param config 该节点落库的配置（未铺清单缺省）
   */
  bindingRowCounts?: (
    config: Record<string, unknown>,
  ) => Readonly<Record<string, number>>
  region?: ModuleRegion
  /** 清单版本，缺省 1。仅元数据，注册表仍按 `type` 单键索引。 */
  version?: number
  /**
   * 被哪个新 type 取代。设置后模块库隐藏本模块，但注册照常、
   * 已存大屏照常渲染——行为完全不变，只挡新增。
   */
  replacedBy?: string
  /** ⚠ 只在编辑器画布生效，运行时绝不读取。 */
  preview?: ModulePreview
  /** 运行页等待异步渲染组件时的提示；省略时不显示。 */
  loadingTitle?: string
  /**
   * 异步加载真正的渲染组件。
   * ⚠ 必须异步：不打开孪生模块的大屏不该为 three.js 付首屏包体。
   */
  component: () => Promise<{ default: Component }>
}

/**
 * 一个模块的**观感键**：顶层配置键去掉 `contentKeys` 里那几个。
 * 一整套观感（内置预设）写的就是这一批，一个不多一个不少。
 *
 * ⚠ 顺序照 `configSchema` 的书写序，不排序：这一批要逐字进快照产物，
 * 排序换一种写法就是一份假 diff。
 * @param manifest 模块清单
 */
export function styleKeysOf(manifest: {
  configSchema: readonly ConfigField[]
  contentKeys?: readonly string[]
}): string[] {
  const content = new Set(manifest.contentKeys ?? [])
  return manifest.configSchema
    .map((field) => field.key)
    .filter((key) => !content.has(key))
}

/**
 * 模块的运行状态。六档各自对应一种「现在看到的东西为什么长这样」：
 * `loading` 尚无首帧、`connected` 正常、`stale` 通道断了屏上挂的是最后已知值、
 * `empty` 已绑且取到了、但值全是空（null/undefined）、`unbound` 必绑槽没配来源、
 * `error` 取数或渲染失败。
 * ⚠ `stale` 判的是**连接态**，不是时间戳，两件事别混：通道一断，屏上一切都是
 * 最后已知值，与点位变化快慢无关；值有多旧仍由 `valueTimeMs` 照实说、由模块自己
 * 决定要不要显示——一个一天变一次的点位不该因为时刻旧就被降档
 * （DASHBOARD_DESIGN §4.3、runtime-resilience §9「返回陈旧数据必须标注为陈旧」）。
 */
export const MODULE_STATUSES = [
  'loading',
  'connected',
  'stale',
  'empty',
  'unbound',
  'error',
] as const
export type ModuleStatus = (typeof MODULE_STATUSES)[number]

/** 实时通道的连接态，connection-status 这类指示型模块据此画在线/离线。 */
export const MODULE_CONNECTION_STATES = [
  'connecting',
  'open',
  'reconnecting',
  'closed',
  'error',
] as const
export type ModuleConnectionState = (typeof MODULE_CONNECTION_STATES)[number]

/**
 * 一条绑定槽此刻的取数结论。
 *
 * ⚠ 三档缺一不可。模块光看 `values` 分不出这三种情况——它们在注入袋里长得
 * 一模一样（键都不存在）：这一行**没配来源**、配了但**还没首帧**、配了但
 * **取不到**。整块状态那一档说不出是哪一格坏了，所以逐格交代的模块必须拿到
 * 这份逐槽结论（DASHBOARD_DESIGN §4.3）。
 */
export interface ModuleSlotMeta {
  state: 'ok' | 'pending' | 'error'
  /** `state: 'error'` 时的原因。 */
  message?: string
  /**
   * 采样或台账桶起点，UTC 毫秒；只有 ok 档有。
   * 历史序列的时刻在序列点中，HTTP 标量用 dependsOnRealtime=false 标明边界。
   */
  timestampMs?: number
  /** 该采样是否依赖实时通道；HTTP 台账标量明确为 false。 */
  dependsOnRealtime?: boolean
  /**
   * 序列触顶：窗内还有更多点，只取回了上限那一批。
   * ⚠ 文案必须说清砍的是哪一头——两个历史端点砍的方向是相反的，
   * 一句通用的「数据被截断」会让人把「前半段缺」读成「后半段缺」。
   */
  isTruncated?: boolean
  /**
   * 触顶砍掉的是哪一头，模块的文案据此写；缺席 = 取数侧说不出方向。
   * ⚠ 与 `isTruncated` 分成两个字段：光有「截断了」这一位，模块只写得出
   * 一句通用的话，而两个读侧砍的方向恰好相反（点位逐条读砍晚的那一头，
   * 台账序列砍早的那一头）——写错方向的曲线完全合法，没有任何报错。
   */
  truncatedSide?: 'early' | 'late'
  /** 值来自降级路径。陈旧必须标注为陈旧，不许当成新鲜值照画。 */
  isStale?: boolean
}

/** 运行时透传给渲染组件的状态。 */
export interface ModuleMeta {
  status?: ModuleStatus
  /** 节点 id，对应 `DashboardNodePayload.id`。 */
  nodeId?: string
  /**
   * 逐槽的取数结论，键是绑定的 `fieldKey`（数组槽形如 `itemValues[0].value`）。
   * ⚠ 只在模块自报 `ownsStatusDisplay` 时下发：其余模块的状态由整格浮层交代，
   * 逐槽细节读了也没有地方画，白算一遍还多一份响应式依赖。
   */
  slots?: Readonly<Record<string, ModuleSlotMeta>>
  /**
   * 这批值的采样时刻，UTC 毫秒。
   * ⚠ 是**采样**的时刻而不是收到帧的时刻，照实显示，不许用当前墙钟顶替：
   * 它是界面上唯一能看出「现场还动不动」的东西。
   */
  valueTimeMs?: number
  /** `status: 'error'` 时的原因。取不到就说取不到，不许静默留白。 */
  errorMessage?: string
  /**
   * 实时通道连接态；设计态与独立渲染时缺席。
   * ⚠ `status: 'stale'` 就是由它推的：缺席即「这里没有实时通道」，于是模块
   * 永远不会被标成陈旧。
   */
  connectionState?: ModuleConnectionState
  /**
   * 本节点是否真配了以它为 source 的联动规则（由运行时按规则表推导）。
   * `emitsInteractions` 的展示型模块据此决定要不要摆出可点击外观——配了规则才像
   * 能点。之所以不另给模块加「可点击」配置开关：两个开关只开其一必然是
   * 「点了没反应」。无联动运行时缺席。
   */
  interactive?: boolean
  /**
   * 由联动规则推出的「此刻该选中哪个值」：本节点的按值跳转规则里，目标正是
   * 当前这张屏的那一条路由的值。选择类控件据此高亮「现在在哪一格」。
   * ⚠ 它是唯一能让一条页签栏认出自己所在那张屏的东西——没有它，当前格只能
   * 每张屏各配一次静态下标，配漏一张就表现成「点了不换屏」（点的正是自己那格）。
   * 推不出（没有按值跳转规则 / 没有一条指向本屏）时缺席。
   */
  activeValue?: string
  /** 文档正在切换时，以已展示文档的选中值为准。 */
  holdActiveValue?: boolean
}

/**
 * 渲染组件的全部 props，固定三件套。
 * ⚠ 不许扩第四个：运行时只认识这三样才能渲染它编译期并不知道的模块，
 * 多一个 prop 就意味着运行时要认识某个具体模块（DASHBOARD_DESIGN §5.1）。
 */
export interface ModuleComponentProps {
  /** 用户配置，键对应 `configSchema` 里的 `ConfigField.key`。 */
  config: Record<string, unknown>
  /** 求值后的绑定值，键对应 `bindings` 里的 `BindingSpec.key`。 */
  values: Record<string, unknown>
  meta?: ModuleMeta
}
