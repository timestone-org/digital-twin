# 大屏组态与实时 — 设计

> 后端在 `platform-server/apps/dashboard` + `publisher` 角色，前端在 `web/packages/{modules,runtime,three-core,twin-config}` 与编辑器页面。
> 写入面以节点为可寻址资源（[ADR-0012](adr/0012-大屏组态以节点为可寻址资源而非整文档替换.md)）。
> 可用模块以 `@dt/modules` 清单及其导出的服务端目录为准，本设计不复制数量库存。

---

## 1. 通用语言

| 词 | 指什么 |
|---|---|
| **项目**（project） | 一组大屏的容器，持有主题与品牌 |
| **大屏**（dashboard） | 一张画布，有设计坐标系尺寸与一棵节点树 |
| **节点**（node） | 画布上的一个渲染单元。容器也是节点——**万物皆节点，节点可套节点** |
| **模块**（module） | 节点的**类型**，由前端 manifest 定义（`header` / `twin-view` / …） |
| **绑定**（binding） | 把节点的一个数据槽接到一个数据来源上 |
| **绑定槽**（binding slot） | 模块声明的数据入口，`BindingSpec.key` |

⚠ 采集那边的"点位"是 point，画布这边的"节点"是 node。**两个 node 不是一回事**，
参考实现里它们同名，导致 `node_id` 一会儿指 OPC UA NodeId、一会儿指画布节点。本仓不许重名。

---

## 2. 数据模型（schema `platform`）

### 2.1 表

`dashboard_projects`：`id`、`name`、`description`、`theme_json`、`brand_json`、时间戳。

`dashboards`：`id`、`project_id`、`name`、`description`、`design_width`(1920)、`design_height`(1080)、
`theme_json`、`chrome_json`、`row_version`、**`schema_version`**、`is_public`、`public_token`、时间戳。

`dashboard_nodes`：`id`、`dashboard_id`、`parent_id`(自引用)、`client_key`、`module_type`、
`x`、`y`、`w`、`h`、`z_index`、`is_visible`、`config_json`、时间戳。
唯一约束 `uq_dashboard_nodes_dashboard_id_client_key`。

`dashboard_bindings`：`id`、`node_id`、`field_key`、`source_kind`、`node_key`、
`static_value_json`、`compute_json`、`detail_json`、`transform_json`、时间戳。
唯一约束 `uq_dashboard_bindings_node_id_field_key`。

### 2.2 六处与参考实现刻意不同

参考实现的这些行为是**已证实会静默出错**的，逐条改掉：

| # | 参考实现 | 本仓 | 不改会怎样 |
|---|---|---|---|
| 1 | 绑定 id 每次保存重新生成 | id 永不改变，替换按 id 三路比对 | 编辑器和 Agent 无法按原 ID 继续修改绑定。实时点位帧另按 `nodeKey` 合并 |
| 2 | `client_key` 撞键 `setdefault` 先到先得 | 唯一约束，撞了 `409` | 第二个节点被安静地并进第一个 |
| 3 | 关系无 `order_by` | 节点按 `(parent_id, z_index, id)`、绑定按 `(field_key, id)` | 两次导出不一致，Agent 无法 diff |
| 4 | 无乐观锁，最后写入者获胜 | `expected_version` 不符即 `409` | 人与 Agent 同时编辑，一方的改动被静默抹掉 |
| 5 | `(module_id, field_key)` 无唯一约束 | 有 | 同一个槽被绑两次，取哪个看行序 |
| 6 | 格式版本靠"坐标是不是整数"启发式判断 | 显式 `schema_version` 整数列 | Agent 生成的合法文档被误判成旧格式，每个坐标被乘上栅格宽 |

`row_version`（行版本，乐观锁用）与 `schema_version`（文档格式版本）**是两个字段，不许合并**。

### 2.3 校验：写错就响亮失败

以下是[业务校验](../server/services/platform-server/src/platform_server/apps/dashboard/services/validation.py)对应的 HTTP 400 错误，`details[]` 标出具体字段。若同批存在键冲突，冲突优先返回 409。

- `parent_id` 不存在 / 指向自己 / 成环 → `41010`
- `module_type` 未在模块清单里 → `41010`
- `field_key` 不是该模块声明的绑定槽 → `41010`
- `source_kind` 未注册 → `41011`
- 绑定的 `node_key` 查无此点位 → `41011`

成环检查必须做在服务端。参考实现把它写在模型注释里交给前端，那条注释本身就是这个洞的自述。

新增派生绑定及实际变化的派生规格校验输入槽。输入按顺序列出同一模块声明的其它槽，
可以先引用尚未绑定的槽。`ratio` 需要两个输入，其他运算需要至少一个。未改动的旧规格
随常规编辑原样保存。导入保留旧规格并在 `computed_binding_warnings` 中逐项列出模块、
节点键、绑定槽、问题字段和原因。

---

## 3. API 面

错误码领域号 **10**（大屏与绑定）。权限码 `dashboard:view` / `dashboard:edit` / `dashboard:manage`。

```
GET    /api/v1/platform/dashboards?project_id=&q=          分页
POST   /api/v1/platform/dashboards                         Idempotency-Key
GET    /api/v1/platform/dashboards/{id}                    加载（运行时与编辑器共用）
PATCH  /api/v1/platform/dashboards/{id}                    元数据
DELETE /api/v1/platform/dashboards/{id}
POST   /api/v1/platform/dashboards/{id}:replace-layout     整树替换，必带 expected_version
POST   /api/v1/platform/dashboards/{id}:validate           自检，返回全部悬空引用

POST   /api/v1/platform/dashboards/{id}/nodes              新增节点
GET    /api/v1/platform/dashboard-nodes?dashboard_id=
PATCH  /api/v1/platform/dashboard-nodes/{id}
DELETE /api/v1/platform/dashboard-nodes/{id}               连子树

POST   /api/v1/platform/dashboard-nodes/{id}/bindings
GET    /api/v1/platform/dashboard-bindings?node_id=
PATCH  /api/v1/platform/dashboard-bindings/{id}
DELETE /api/v1/platform/dashboard-bindings/{id}

GET    /api/v1/platform/module-types                       模块清单（Agent 的地图）
GET    /api/v1/platform/module-types/{type}
```

嵌套不超过两层，所以节点与绑定在第二层之后升为顶层资源按 query 过滤
（[api-contract](agents/api-contract.md) §1）。

⚠ 顶层资源名带 `dashboard-` 前缀，不叫光秃秃的 `nodes` / `bindings`：
platform 这一个服务里同时有采集点位（`collect-points`）与画布节点，
而 `opcua-server` 那边还有第三种 `nodes`（地址空间节点）。
参考实现里这三样都叫 node，读代码时要靠上下文猜是哪一种——**同一个词指三样东西，
是这套代码里最持久的一个理解成本**。

### 3.1 面向 Agent 的四条口径

用户明确要求后续由 AI Agent 设计大屏、连接点位。这不是"将来再说"——
它决定接口现在长什么样。四条：

1. **可发现。** `GET /module-types` 返回每个模块的 `displayName` / `category` /
   `defaultSize` / `configSchema` / `bindings`。没有它，Agent 要生成一张大屏
   就得先去读前端源码。
   ⚠ 光有字段表还不够，**得让它读得懂**：清单里另有三段与一张图例——
   `config_presets`（一次落一整套观感，逐个字段去凑必漏）、
   `default_config`（出厂就落库的键，与字段的 `default` 不落库兜底不是一回事）、
   `sub_editor`（这一段配置由整页子编辑器接管，形状不在清单里，照猜着写不报错也不渲染），
   以及 `field_types` / `binding_data_types`（每一档 `type` 该写什么形状的值）。
   属性面板按 `type` 选控件，Agent 没有控件可看——`type: "enum"` 那一格该写
   `options[].value` 里的哪一个、`type: "image"` 接不接 CSS 渐变，只有图例说得出来。
   图例的真源在 `@dt/contracts` 的 `CONFIG_FIELD_TYPE_DOCS` / `BINDING_DATA_TYPE_DOCS`，
   与模块表同一份产物、由同一道快照测试锁死。
2. **可寻址且稳定。** 每个节点、每个绑定有永不改变的 id。Agent 的工作方式是
   "做一步、看结果、决定下一步"，这要求每一步都有可以指回去的名字。
3. **可校验。** 写错立刻 `400` 且指到字段。Agent 看不见画布，它只有响应；
   一个返回 `200` 却把节点悄悄挪到顶层的接口，会让它带着错误继续往下走。
4. **可重试。** 所有创建带 `Idempotency-Key`，所有整树替换带 `expected_version`。

⚠ 模块清单有一处**必须承认的重复**：manifest 的单一真源在前端包里（渲染组件与它同处一地才不会漂），
服务端这份是前端在构建期导出的产物，进版本库、由契约测试锁死两侧一致。
漏了这道测试，Agent 会按过期清单生成配置，而配置在前端渲染成空白——
这正是本设计想消灭的那类静默故障，只是换了个位置。

---

## 4. 绑定与取数

### 4.1 来源种类

```
opcua      → 实时点位，node_key 指向 collect_points，走 WS 推送
static     → 常量，static_value_json
computed   → 同模块内其它槽的运算，compute_json {op, inputs, precision}
archive    → 历史序列，detail_json {node_key, range}
dataset    → 台账列，detail_json {dataset_key, range, timezone?}；已登录标量读 HTTP latest，序列读 series；公开页仅按当前票据读取本屏绑定列的 latest
```

`source_kind` 是**闭合集合**，未注册的值 `400`。参考实现放开成任意字符串，
于是 `"opuca"` 这种拼写照常入库、永不产数据、无任何告警。

台账绑定的 `range.last_window = "today"` 按显式 `timezone` 的自然日限定读数，
缺省采用业务时区 `Asia/Shanghai`。当日尚无台账桶时标量返回空，不沿用昨日累计；
一般最新值绑定继续保留原口径。序列取数也按同一时区从当日零点开始。

### 4.2 数组绑定

一个 `BindingSpec` 声明 `array: true` + `arrayFields`，落库成 N 行，
`field_key` 形如 `rows[0].value`。服务端校验索引**连续且从 0 起**——
参考实现不校验，`rows[7]` 可以在没有 `rows[0..6]` 的情况下存在。

#### 联动的本屏节点引用

传输包以 `{"client_key":"包内节点键"}` 表示联动来源、显隐目标、互斥组目标和弹窗节点。
导入或复制时按本次新建的节点 ID 重建这些引用。跨屏跳转的目标仍是大屏句柄。
旧文件若只有原节点 ID，管理员可在文件导入或旧模板实例化请求的
`interaction_node_map` 中将它指向包内节点键。补选只接受包中实际出现且无法唯一定位的旧引用。
新建、覆盖及模板实例化都在写入前校验全部联动。补选不完整时返回受影响的字段，原屏内容保留。
先将能读取节点键的 API 部署到全部副本，再发布补选界面和写出节点键的导出器。
已生成带标记的新包时，回滚到支持节点键的读取版本。

#### 导入、导出与复制的点位绑定选项

`POST /dashboards/{id}:export` 接受可选请求体
`{ "include_point_bindings": false }`；`:duplicate` 与 `/dashboards:import`
也接受同名可选布尔字段。接口缺省为 `true`，兼容既有调用方和导出文件。
界面导入、导出缺省不携带点位绑定，复制缺省携带，提交前均可切换。

选择不携带时，删除实时点位、历史点位绑定及直接或间接依赖它们的派生绑定；
常量、台账绑定和其它派生绑定保留。普通列表仅由绑定定义的空行被移除，剩余行
按原顺序连续编号，派生输入中的槽引用同步更新；实体固定数组保留实体索引。
节点树、位置、样式、配置和主题保留，源大屏与上传文件不被修改。
文件仍沿用现有包格式，不附带采集点位定义、数据源配置或历史采样数据。
导入选择不携带时，即使文件内含有其它部署的点位绑定，也不会保存这些绑定或
为它们产生未解析点位警告；选择携带时沿用逐条回报未解析绑定的行为。

#### 离线点位绑定

大屏编辑器的「离线点位绑定」使用当前已保存的大屏。同一份 Excel 模板可以导出「待绑定」、
当前账号有读权限的「服务器点位」与「服务器台账列」。CSV 使用同一套「待绑定」表头，原有
仅包含点位列的文件仍可导入。CSV 采用 UTF-8，使用表格软件编辑时将编码列设为文本。

每行填写目标数据源编码与目标点位编码，或者填写目标台账编码与目标列标识。空白行保留原绑定。
标量槽可在实时点位与台账最新值之间切换，台账的人工列、点位汇总列和公式列均可使用。序列槽
继续接入已启用归档的采集点位。预览使用服务器当前目录精确验证目标；同一行填写两种来源、
引用缺失、槽位重复、大屏版本过期或绑定槽身份变化时整批停在预览。

确认后以预览版本调用 `:replace-layout` 一次保存。已有采集归档绑定保留取数窗口，新增归档
绑定使用最近 1 小时。替换台账最新值绑定时保留已有范围与时区。台账最新值沿用已登录大屏的
HTTP 刷新路径，采集实时点位沿用 WebSocket 推送。

### 4.3 取不到就说取不到

绑定求值失败一律返回 `state: "error"` 加原因，**绝不推空序列冒充"这段时间没数据"**。

**值有多旧不构成一档状态**：`timestampMs` 照实是采样时刻，界面据它显示「更新于」，
但不许按「比现在旧多久」把值降档——订阅只在值变化时回调，一个一天变一次的点位
按年龄判会每天被误标 23 小时，而它的值一直是对的。真正读不到时快照键会到期，
落进上面的 `error` 一档。

发布方结合数据源运行态判断快照是否仍为当前读数。未能确认数据源在线时，有快照的点位
推 `state: "stale"`，保留原值、采样时刻、质量和原因；没有快照时推 `error`。
浏览器实时通道断开时，最后读数也标为陈旧。大屏对 `bad` 质量显示不可用，对
`uncertain` 质量保留值并标为可能过期（§5.6）。在线且质量正常的稳定值保持正常状态。

### 4.4 `detail_json` 里的时间窗用纪元毫秒——一条显式豁免

历史绑定的时间窗存成 `detail_json.from_ms` / `to_ms`，是**纪元毫秒整数**，
与 [api-contract](agents/api-contract.md) §6「时刻一律 RFC3339、`_ms` 后缀留给时长」
不一致。这是有意的豁免，理由与边界如下：

- `detail_json` 对后端**完全不透明**：platform 不解析它，一期的发布器也不解析
  （归档绑定在浏览器侧由时序读取器 `RuntimeDataSource.readSeries` 求值）。所以这不是一个对外契约字段，
  而是前端自己的文档格式，恰好搭后端的顺风车存着。
- 窗口在浏览器里要做算术（相对窗 `1h` 换算、左右边界比较、去重合并），
  纪元毫秒是这些运算的自然形态；存 RFC3339 就要在每次求值前后各转一次。

**豁免到此为止的条件——命中任意一条就必须改成 RFC3339**：

1. 后端开始解析这个窗口（例如把归档绑定的求值挪到发布器里做）；
2. 这个字段出现在任何**响应体**里，而不只是躺在 `detail_json` 中;
3. 出现第二种时间格式的存法——两种口径并存比任何一种都糟。

⚠ 改的成本随时间涨：库里一旦有了行，改格式就要连带一次数据迁移。
命中上面任一条时**当期就改**，不要往后拖。

---

## 5. 模块系统 —— 扩展能力

这是本次改造的重点要求。判据只有一条：**第三方新增一个模块，要改几个文件？**

目标是 **1 个目录 + 1 行注册**，且**不碰运行时、不碰编辑器、不碰后端**。

### 5.1 一个模块 = 一个目录

```
packages/modules/src/modules/<type>/
├── manifest.ts      清单：type / displayName / category / defaultSize
│                    / configSchema / bindings / component
└── Component.vue    渲染组件，props 固定三件套
```

```ts
// packages/modules/src/registry.ts
export function registerModule(manifest: ModuleManifest): void
export function getModule(type: string): ModuleManifest | undefined
export function listModules(): readonly ModuleManifest[]
// 纯身份函数，只给清单字面量收窄类型；注册永远是显式的一步，
// 免得「import 了某个文件」变成一种隐式注册
export function defineModule(manifest: ModuleManifest): ModuleManifest
```

注册的那一行是 `registerModule`——它是 §5.3 ① 那条公开 API 的名字，
`defineModule` 只管类型不管注册，两个名字不许混用。

渲染组件的 props **固定三件套，不许扩**：

```ts
interface ModuleComponentProps {
  config: Record<string, unknown>   // 用户配置，对应 configSchema
  values: Record<string, unknown>   // 按 bindings[].key 求值后的值
  meta?: ModuleMeta                 // loading/connected/stale/empty/unbound/error
}
```

固定三件套是扩展性的**前提**而不是限制：运行时只需要认识这三样，
就能渲染任何模块——包括它编译时并不知道的模块。一旦某个模块要求第四个 prop，
运行时就得认识那个模块，49 个模块就会有 49 条分支。

#### 模块描述

内建模块的 `ModuleManifest.description` 写 3–4 句、100–180 字符，供助手选择模块并配置绑定。
说明模块的用途和适用场景、容易混淆时该选哪个模块、数据槽的来源与数组行含义，以及实际存在的配置陷阱。
例如，指标行与 `items` 配置项一一对应时，应写明第 i 行对应第 i 个指标。
字段对第三方清单和测试夹具保持可选。

前端目录生成器将描述写入服务端模块清单。助手读取模块详情或关键词匹配的模块名片时，
目录可带回这段描述。契约测试检查内建模块的描述、长度、句数与序列化结果。
[模块描述契约测试](../web/packages/modules/tests/description.contract.spec.ts)

### 5.2 属性面板是 `configSchema` 泛型渲染的

编辑器**没有任何针对具体模块的表单代码**。属性面板读 `configSchema`，
按 `ConfigField.type`（`string`/`number`/`enum`/`color`/`boolean`/`array`/`object`/…）
渲染对应控件。新增模块自动获得完整属性面板。

专属配置按用途分组。长表单初始展开前两组，可从分组标题展开其余字段。对象和数组行使用同一套布局，根据面板实际宽度安排短字段，长文本和复合字段独占一行。折叠与展开保留正在输入的草稿。
字段旁的问号支持鼠标悬停、键盘聚焦和点击固定，错误信息常驻显示。
模块通过 `validateConfig` 声明跨字段约束，通过 `validateBindings` 声明配置与绑定的联合约束；
属性面板即时提示，保存入口对全屏节点统一复核并阻止无效配置落库。

`configPresets` 是显式浅合并的配置预设。多数仅调整观感；场景模板可包含
`contentKeys`，此时按钮提示必须明确说明会覆盖当前内容或数据规则。

同理，绑定选点面板读 `bindings: BindingSpec[]`，自动摆出该模块的槽位。

面板的入参只有「槽声明 + 当前绑定」两样，**不认识"大屏节点"**，所以它同时服务
大屏编辑器的右栏与孪生子编辑器的绑定页；将来任何一个自己持有绑定的编辑面都能直接装上。

**数组槽的行有两种来源**，由清单的 `bindingRowCounts` 自述：

- 不声明时行由用户手工增删（默认口径）。
- 声明了就是**行与实体一一对应**（孪生的口径）：行数跟着配置里的实体走，
  面板上不摆增删键。超出实体数的存量绑定仍会摆出来并标成**孤行**——藏起来的话，
  那几条绑定既看不见也删不掉，而它们永远喂不到任何东西。

⚠ 这是模块的性质而不是"哪个编辑面"的性质，所以声明在清单上：漏声明时面板会摆出
「新增一行」，加出来的那一行没有对应实体、永远喂不到任何东西——绑完看着是配好了，
画面上一点反应都没有。

**行的身份是"名字 + id"两样**（`bindingRowLabels` 返回 `{title, id}`）：
`id` 必须与实体清单里显示的那一份逐字相同（孪生的信息牌字段是 `<牌 id>::<字段 key>`）。
只给名字时，两个同名实体在绑点面板上长得一模一样，用户只能靠数行号确认自己绑对了没有。

### 5.2.1 子编辑器里的绑定与实时预览

带 `subEditor` 的模块（`twin-view`）在子编辑器右栏顶层分成**属性 / 绑定**两页：
属性页跟着当前选中的实体，绑定页是整段配置的全部绑定。分页状态归右栏持有——
换选中不该把用户从绑定页踢回属性页，配一屏点位时选中会一直在动。

子编辑器的视口订**同一个推送主题**、走**同一份缝合**（`twinSceneValues`），
所以在这里核对过的对应关系，到大屏上就是那个结果；各缝各的话两边都不报错，
只是编辑器绿灯而大屏接错对象。

⚠ 只有**已落库**的绑定会有推送：推送方按大屏行版本重读绑定计划，内存里的草稿它看不见。
所以刚绑上的点位在保存之前一直是占位符——绑定页上必须摆明，否则表现成「绑完了但没反应」。

### 5.2.2 3D 手动操作模式分成编辑态与运行态两份

孪生编辑器顶栏提供「环绕视角 / 自由飞行」切换，这一档只属于当前编辑会话，
不写进孪生文档。自由飞行单击视口进入 Pointer Lock，鼠标控制朝向，WASD 按当前
水平视线前后左右平移，空格沿世界竖直轴上升、Shift 下降；转向与六向移动都按帧
做阻尼，松键与退出锁定后平滑停下。

`twin-view.config_json.navigationMode` 另行决定运行态预览与发布后大屏的操作方式，
是模块清单「运行态」组里的 3D 专属配置。缺失或未知值回落 `orbit`，保证存量大屏
继续沿用现有操作；它不跟随孪生编辑器顶栏的临时选择，避免作者为了摆放模型切换
操作方式时，顺手改变观看者的操作习惯。

### 5.2.3 读数字体是整屏缺省 + 节点覆盖

只有明确标记为实时指标读数的文字消费 `--font-digit`；日期、标识、说明文字与
坐标轴刻度不因为内容里含数字就自动改成装饰字体。平台缺省是 HarmonyOS Sans SC。

`chrome_json.card.digitFont` 给整屏定缺省，
`config_json.__cardStyle.digitFont` 给单个节点覆盖。两级沿用卡片外观的浅合并，
运行时把最终 id 解析成 `--card-digit-font`，再由模块宿主局部桥接到
`--font-digit`。因此同一张屏可以默认使用 DS-Digital，同时让某个节点显式改回
鸿蒙；管理页面不会继承到这项设置。

字体 id、面板标签与字体 token 映射同源于
`DASHBOARD_DIGIT_FONT_OPTIONS`，实际字体栈只定义在 `@dt/tokens`。新增字体只
扩目录与 token 并由宿主加载对应的已授权字体资源，不改模块。空值表示继承上级；
未知 id 不抛错、不残留旧字体，回退平台缺省。DS-Digital 以未修改原件随包提供，
缺字逐字回退默认字体；它是 shareware，商业交付前必须完成对应授权。

### 驾驶舱外观与已有屏升级

新建大屏时选择「三列驾驶舱」即可创建 1920 × 1080 的可编辑布局。68px「侧章叠页」页头含标题和时钟，左右列各宽 370px，列间距 16px，中列适合放地图或孪生。三个容器接受拖入的模块。页签栏可配置胶囊形状和渐变激活态，通过既有联动切换本屏内容或跳转到另一张大屏。

在已有大屏的编辑器中点画布空白处，选择「页面 → 大屏主题 → 青紫驾驶舱」，再在「卡片外观缺省 → 外观风格」选择「柔光玻璃」。主题负责配色、图表色板与默认背景。画布背景可单独选纯色、三色渐变或带点阵的渐变。玻璃外观为卡片提供内高光、模糊与悬停反馈，可在「边框」调整内边距，在「交互」调整模糊与上浮。在节点「通用配置」中可覆盖整屏外观或恢复「跟随大屏」。页脚将扫光浓度调至 0 可去掉顶边扫光。

选中页头，在「专属」面板预览并切换轮廓。「悬浮中庭」适合居中标题，两侧可放站点和时钟。「侧章叠页」将视觉重心放在左侧。「弧光天际」适合需要宽阔留白的总览。三款可调主色、次色和表面浓度，标题、导航、时钟各自的位置和文字仍在对应子节点中编辑。

| 展示内容 | 配置方法 |
| --- | --- |
| KPI 和涨跌 | 信息卡片选择磁贴外壳，配置读数与比较基准，打开涨跌显示。缺少基准的指标保留原读数。 |
| 排行 | 信息列表选择「读数排行」，按主读数降序，用进度条呈现占比。 |
| 动态流和告警 | 信息流设置条目和级别，按需启用「级别胶囊」和「危险圆点呼吸」。 |
| 趋势、柱形与环图 | 趋势图选择面积、渐变和平滑边线；柱图设置渐变末色和圆角；构成图可调扇区圆角，仪表卡片的弧形张角可达 360°。 |
| 地图站点 | 地图模块可指定站点颜色，启用涟漪或站点名称胶囊。 |

保存前可用「预览」检查调整效果。需要保留旧版供对照时，先在大屏列表复制现有屏或导出 JSON，再在副本上调整。主题和外观随正常保存、导入和导出流转。节点、绑定、告警与联动仍由各自的编辑入口维护。

### 5.3 五个必须避开的扩展性陷阱

参考实现的模块系统已经相当好，但它有五处**实测存在的扩展性阻塞**。
逐条说明它们是什么、本仓怎么避开——这些不是猜测，是从参考实现的代码里读出来的。

**① 注册只能靠构建期 glob，第三方模块进不来。**
参考实现用 `import.meta.glob('./modules/*/index.ts', { eager: true })` 发现模块。
这意味着模块**必须住在这个包的这个目录下**，没有运行期注册入口、没有清单 URL、没有模块联邦。
第三方要加模块只能 fork 或 vendor 进单仓。

本仓：`registerModule(manifest)` 是**公开 API**，内置模块的 glob 只是它的第一个调用方。
应用壳可以在启动时注册任意来源的清单。glob 是便利，不是机制。

**② 新增模块会让一个"花名册"测试变红。**
参考实现有一份 `interactionSources.test.ts`，要求每个注册的模块类型都必须出现在
四个数组之一里。加一个模块 = 改一个不在你目录里的文件。

本仓：一期不做节点联动，所以没有这份花名册。将来若要加，
**能力声明在 manifest 上**（模块自己说它上不上抛交互），不许再造一份外部名单。

**③ 运行时里散着模块类型的字符串字面量。**
参考实现在 5 处硬编码了具体类型：`'segmented-tabs'`（联动的互斥切换要读它的 config）、
`'page-nav'`（导航上下文的开关）、`'twin-view'|'twin-sim'|'topology-view'`（属性面板的子编辑器按钮）、
`'header'|'footer'`（迁移时的钉位判断）、`'report-view'`。
后果很直接：第三方写的标签页模块**参与不了互斥切换**，第三方模块**没法有子编辑器**。

本仓：**运行时与编辑器里零模块类型字面量**。需要区分能力时在 manifest 上加声明字段
（`region`、`isContainer`、`subEditor`），代码只读声明。这条要有闸门守：
在 `packages/runtime` 与编辑器页面里 grep 具体 type 字符串，命中即失败。

**④ 配置控件类型是闭合联合 + 闭合 switch。**
参考实现的 `ConfigFieldType` 是 14 个成员的闭合联合，`ConfigFieldRenderer` 里是对应的闭合分支。
加一种控件要同时改契约包和编辑器两个包。

本仓：核心控件类型仍是闭合联合（类型安全值得保），但**渲染分发走注册表**
（`Map<ConfigFieldType, Component>`）而不是 switch。加一种控件 = 注册一个组件。

**⑤ 外观键目录是闭合的 39 键，且有一处"选了没反应"。**
参考实现的 `CARD_BORDER_STYLE_OPTIONS` 没登记的样式在面板里选得到、渲染时静默回落成 `solid`——
它的注释自己承认这是"全仓唯一一处『我选了但没反应』的拦截点"。

本仓：一期不做卡片外观的完整目录。真要做时，**面板的选项从目录推导**，
而不是面板一份、渲染一份——两份就一定会漂。

### 5.4 三件不许做的事

| 反模式 | 为什么 |
|---|---|
| 运行时里 `if (type === 'twin-view')` | 见陷阱 ③。有一处就会有第二处，registry 当场失效 |
| 模块之间互相 import | 模块是叶子，共用的东西下沉到 `shared/` |
| 模块直接发 HTTP 请求 | 取数走注入的 provider，否则模块无法在编辑器预览态与测试里运行 |

### 5.5 开放度来自注册表，不来自把类型放开

参考实现有一处值得学：**加一种数据来源只要写一个 provider + 一行 `registerProvider`**，
且模块状态的计算对来源类型无感知（只数"有几个实时绑定"，不认识具体是哪种）。
于是加一种来源不必碰渲染层。这个机制照搬。

但它连**类型**也一起放开了（`BindingSourceKind` 是 `... | (string & {})` 的开放联合），
这一步本仓不跟。理由在 §2.3：`source_kind` 拼错成 `"opuca"` 会照常入库、
被下发计划的 `IN (...)` 过滤掉、永远不产数据、全程零告警。
**开放的是注册表，不是类型。**故 `BindingSourceKind` 是闭合联合，未注册即 `400`（§4.1）。

两者不矛盾：注册表决定"系统认识哪些来源"，闭合类型决定"拼错时当场失败还是三天后才被发现"。
真要新增一种来源，就在联合里加一个成员并注册一个 provider——两行，且改漏一处编译不过。

结论仍是那句：**加一种数据来源本就比加一个模块容易，而这个不对称没有道理。**
本仓把模块侧拉齐到取数侧的开放度，而不是把取数侧的类型安全丢掉。

⚠ 现状已进一步收口，不再保留运行期 provider 注册表：实时订阅由应用壳 `web/app/src/runtime/pointStream.ts`
装配并交给 `usePointSamples` 消费，同步槽（实时快照、常量、派生、台账标量）由
`web/app/src/runtime/bindingReader.ts` 按闭合联合 `BindingSourceKind` 穷尽分发，
时序槽（归档、台账）经 `RuntimeDataSource.readSeries` 走 `web/app/src/runtime/seriesReader.ts`。
新增绑定来源时扩展 `BindingSourceKind` 并同步补齐 `bindingReader` / `seriesReader`，
TypeScript 穷尽检查会在编译期拦住遗漏分支，渲染层依然对来源种类无感知。

### 5.6 状态由谁交代：整格浮层，还是模块自己

`ModuleStatusOverlay` 的缺省口径是**整格盖住**并说明原因。这对一格一个点位的
模块是对的：那时「取不到」确实没有别的东西可画，留白等于什么都不说。

但对**一块摆 N 个点位**的模块，它是灾难：十个指标里有一个采集器断了，
`tally.error > 0` 就把整块盖成「取数失败」，另外九个明明有值却一个都看不见。

所以清单上有一条自述，运行时只读声明、不认模块类型：

```ts
ownsStatusDisplay?: boolean   // 逐格状态我自己交代，别盖我
```

开了它的模块必须自己把四档都画出来（**没配来源／还没首帧／取不到／有值**），
逐槽结论由 `ModuleMeta.slots` 下发，键是 `fieldKey`：

```ts
ModuleSlotMeta = { state: 'ok' | 'pending' | 'error', message?, timestampMs? }
```

⚠ 这四档在 `values` 里长得一模一样（键都不存在），不下发这份结论的话模块分不出来。
而三种「没有值」的处置办法完全不同：去配绑定、再等一会儿、去查现场。
⚠ `timestampMs` 逐槽各带各的，不是整块那个 `valueTimeMs`（那是最新的**一个**）——
多点位模块里「哪一格不动了」正是要靠各自的时刻才看得出来。
⚠ `unbound` 那一档仍归浮层：必绑槽一条都没配时模块连布局都摆不出来。

**`stale` 这一档由浮层画，但它不盖格**：通道断了是整条链路的事，不是某一格的事，
自报交代状态的模块自己也说不出来，所以两类模块一视同仁——照常显示最后已知值，
另加一层去活化 + 右上角一枚「数据可能过期」的角标（`--state-warning`）。
角标绝对定位、不参与布局、不吃指针事件，否则它会挡住模块自己的内容与点击。

口径与优先级：

- 连接态由 `ModuleMeta.connectionState` 下发，真源是应用壳那条 WS 通道，**只有
  `open` 算通**；设计态与独立渲染**不下发**这一支，于是编辑器画布上永远不冒角标。
- **只有「有值可显示」才叫 `stale`**：折状态时数的是带采样时刻的槽（`tally.sampled`）。
  一个值都没有时该盖整格说加载／空态，只标一句「可能过期」等于把空格说成有数据；
  纯常量的一格也不会因为通道断了就过期。
- `unbound` / `error` / `loading` 这类**硬问题优先**：它们是这一格自己的毛病，
  说它们比说「可能过期」有用。

### 5.7 模块与配置入口

模块目录由[各模块清单](../web/packages/modules/src/modules/)生成并同步到[平台目录](../server/services/platform-server/src/platform_server/apps/dashboard/module_types.json)。查字段、默认值和绑定槽时以对应版本的清单为准。下文选取几个模块说明交互方式，按任务选型见[大屏模块索引](README.md#大屏模块)。

`twin-view` 的 three.js 依赖收在 `@dt/three-core` 并**异步加载**：
不打开孪生模块的大屏不该为它付首屏包体。

其后补的 `info-card`（实时数值）是数据模块之一：一块摆 1..N 个点位读数，
行与配置里的指标一一对应，绑点面板因此与孪生同一套口径。设计见
[信息卡片设计](MODULE_INFO_CARD_DESIGN.md)。

`action-button`（按钮）是第一个**控件**类模块：它不取任何数，只把点击上抛成
联动事件，显隐 / 弹窗 / 跨屏跳转由规则决定。它也是 `chromeConfigurable: false`
（退出平台卡片外观）的第一个使用者，设计见
[MODULE_ACTION_BUTTON_DESIGN](MODULE_ACTION_BUTTON_DESIGN.md)。

`nav-tabs`（页签栏）是第二个控件类模块：一排互斥的页签，点一格上抛一次带值的
「选项点击」，跨屏切换配「按值跳转大屏」、页内分区配「按值互斥切换」。
⚠ 目标大屏存在**规则**里而不是节点配置里——节点配置逐字透传给公开载荷，
把大屏 id 配进页签既泄露内部标识（ADR-0014）、在公开态也跳不动。设计见
[MODULE_NAV_TABS_DESIGN](MODULE_NAV_TABS_DESIGN.md)。

`twin-2d-view`（2D 孪生）是第二个**文档型**模块，也是 §5.1 那条判据在
「一整张图」上的兑现：一块画布上摆 N 个节点、N 条连线，而**节点与连线长什么样
本身也是文档**——一组可配置的图元描述（几何 / 槽位 / 变体 / 端口）。内置的那批
节点样式因此只是预置数据，渲染组件里没有一处按样式 id 分支；用户能从零画出一个
新形状、新配色、新字段布局，画电路符号走的是同一条路。它是
[ADR-0012](adr/0012-大屏组态以节点为可寻址资源而非整文档替换.md) 中子编辑器机制的使用者，
设计见 [MODULE_TWIN_2D_DESIGN](MODULE_TWIN_2D_DESIGN.md)。两条结构性判断各有一份 ADR：
样式从形状枚举下沉成图元文档见
[ADR-0027](adr/0027-2D孪生的节点与连线样式是可配置图元文档.md)，
编辑画布自绘、不引入图编辑框架见
[ADR-0028](adr/0028-2D编辑画布自绘而不引入图编辑框架.md)。

`info-card` / `info-list` / `gauge-card` / `info-feed` 是信息卡片模块族：
把「一格读数」「一行列表」「一只仪表」「一条推送流」四种排布各归一个模块，
观感由一组正交档位拼出来，成套的观感做成一键预设。切成四个而不是一个，是因为
属性面板不折叠——一个模块吃下四种排布会有一半字段在任一档下都配了不生效。
设计见 [MODULE_INFO_CARD_DESIGN](MODULE_INFO_CARD_DESIGN.md)。

---

## 6. 实时链路

```
collector ──写──> Redis 快照 collect:snapshot:{source_id}
                        │
                        │ 读（只取本屏绑定的字段，不 HGETALL）
                        ▼
        platform-server ROLE=publisher（单活，Redis 租约）
                        │ HTTP POST /internal/v1/realtime/publish
                        │ X-Service-Key + traceparent
                        ▼
                   realtime-hub  ── WS ──> 浏览器
```

- **主题** `dashboard:{dashboard_id}`，形状照 api-contract §10 的 `<域>:<标识>`。
  由 publisher 周期对账登记、注销并声明所需权限码 `dashboard:view`
  （[ADR-0005](adr/0005-实时通道与边缘网关的职责分界.md)）。
- **`seq` 归 hub**，跨重启单调。客户端据它发现丢帧，不许自己推断。
- **节流归推送方**：合并窗口、条目上限、分片都在 publisher 做。
  hub 一旦知道"哪些载荷可以合并"，就又长出业务知识了。
- **合并窗口出厂 2s**（`PLATFORM_PUBLISH_WINDOW_MS`），可在 系统 → 运行参数 里在线改。
  它是全平台实时数据的时间分辨率上限——各数据源只会比它慢，不会比它快。
  调小会按观看者数量成倍放大服务端与 Redis 的压力。
- 推送信封：`{type:"data", topic, ts, seq, payload:{items:[...]}, trace_id, traceparent}`。
  hub 从不解释 `items` 的内容。
- **hub 不可达时降级为"没有实时通道"，绝不降级为"大屏打不开"。**

### 6.1 实时点位零 HTTP

本节的架构取舍见 [ADR-0049](adr/0049-大屏运行态取数统一走WS.md)。

大屏的实时点位值**全部走 WS**，包括首帧初值——publisher 发现新观看者时推一次
全量。参考实现让首屏走 HTTP 拉快照、后续走 WS，于是同一份实时数据有两条口径，
两条口径的字段名、时间戳精度、质量位在演进中各漂各的。归档窗口、台账与其它按需
数据不属于点位快照，仍按需走 HTTP（时序槽经 `RuntimeDataSource.readSeries`）。

同一浏览器连接上，多个画布视图按主题共享已收到的点位快照；打开视图时先读一次
当前快照，再接收后续变化。快照按点位合并全量分片与增量，不能只留最后一帧。
后打开的视图若缺少所需点位，通过现有 WS 退订、重订更新服务端订阅身份，让
publisher 在下一拍补发全量；本地已有视图的监听保持。首个视图仍由正常订阅取得
全量，同一轮缺值请求合并一次，不做轮询，也不增加现场设备读取。
最后一个视图离开、连接断开、凭据切换或权限撤回时清除共享快照；已有视图在断线时
仍按连接态标注最后值可能过期，新视图不能把断线前的快照当作初值。

---

## 7. 前端包分层

包间允许的依赖见[前端分层](agents/project-structure-typescript.md#2-包的分层与依赖方向)。`@dt/twin-config` 与 `@dt/three-core` 负责 3D 配置和渲染，`@dt/twin2d` 提供 2D 文档与渲染能力，`@dt/modules` 提供模块清单和渲染组件，`@dt/runtime` 负责运行态装配。

⚠ **`@dt/runtime` 不直接依赖应用壳或具体传输层**：运行态通过 `provideRuntimeData` 接收
`RuntimeDataSource` 注入，读数与批量序列契约类型定义在 `@dt/contracts`（L0）。
这不是绕路——它让 `@dt/runtime` 能在单测里直接注入假数据源，
也让取数方式演进不必侵入渲染层。

WS 客户端与各类来源适配器留在应用壳 `web/app/src/runtime/`
（`pointStream` 封装实时点位订阅与快照合并、`bindingReader` 统一同步槽与派生求值、
`seriesReader` 统一批量时序读取），由页面或引导层注入 `@dt/runtime`。

---

## 8. 相关功能

- [序列图表](DASHBOARD_CHART_MODULES_DESIGN.md)与[数据表格](MODULE_DATA_TABLE_DESIGN.md)各自声明所需的槽与取数方式。
- 模板与导入导出沿用大屏文档契约。[素材与派生版本](adr/0015-素材字节走对象存储且浏览器直传直取.md)由对象存储承载。
- 节点联动和[跨屏跳转](DASHBOARD_NAV_DESIGN.md)在运行态处理。公开访问只提供发布范围内的数据，见[公开大屏](adr/0014-公开大屏是平台唯一的匿名可达面.md)。
- [2D 孪生](MODULE_TWIN_2D_DESIGN.md)编辑可配置图元与连线。[层级图](HIERARCHY_DESIGN.md)是独立工具，使用自己的项目和版本。
