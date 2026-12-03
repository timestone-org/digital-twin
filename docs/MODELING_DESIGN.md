# 分析建模（modeling）—— 设计与接口契约

## 工作流建模与发布

日常流程为「创建工作流（空白、模板、复制或 JSON 导入）→ 配置并保存 → 训练 → 查看记录与模型」。
成功训练自动封存可服务模型版本；可以只训练，也可以选择「训练并发布」，在本次成功后更新工作流
唯一的发布入口。无需先创建模板或模型实例，也无需重复填写模型版本和部署编码。
工作流的 API 资源名继续使用 `modeling-pipelines`，兼容已有调用。

工作流、训练记录、模型版本和已发布模型使用独立页面与侧栏入口。模板只在新建工作流时选择，
不设置独立模板菜单；第三方调用说明从已发布模型打开。训练和模型列表支持按工作流过滤。
训练记录提供明确的“查看结果”入口，在详情中按该次 run_id 读取冻结图、节点记录与结果摘要，
复用既有结果渲染面，切换步骤查看指标、报告和数据。不得从当前工作流或最新训练替代历史内容；
明细缺失时明确提示没有可读取的节点结果，不根据空列表推断清理原因。
每个工作流保留多次训练和模型版本；每个工作流只发布一个当前可调用版本，旧版本可供核对和显式回滚。
发布更换保留入口身份、URL、启停设置和配额；训练失败、无可服务模型或发布失败不替换已有模型。
自动发布发现任务或输入输出签名改变时拒绝换版，人工操作须明确确认。模型绑定公式的能力和固定版本语义保持不变。

### 算子卡片与观察节点

画布由计算节点与观察节点组成，计算边只连接算子。观察节点通过源节点 ID 和具名输出口读取运行摘要，可用图型由平台按端口与任务来源声明。工作流图 1.1 保存 `observations`，新版画布在管理请求中发送 `X-Modeling-Canvas: 1.1`，整图保存同时提交 `expected_graph_revision`。未声明能力的客户端读写旧图时继续使用旧响应。预测、异常检测与规则计算沿用原接口及输出。统计范围、八种图的挂载条件与卡片内容见[画布节点方案](MODELING_CANVAS_NODE_PLAN.md)，存储与执行边界见[平台 ADR-0017](../server/services/platform-server/docs/adr/0017-观察节点从训练步骤结果读取.md)。

左侧节点库可切换「算子」和「可视化（8）」。从可视化列表点击图型可选择兼容的来源步骤及输出口；拖到空白处会保留落点，拖到具名输出口会优先选中该来源。时序走势还需选择数值列。通过来源校验并确认后，图卡随工作流保存。

### 训练、定时训练与清理

`POST /modeling-pipelines/{id}:run` 接受 `auto_publish`（缺省 false），提交前同时检查
训练权限及所请求的发布权限，支持持久 `Idempotency-Key`。成功训练保存模型后，
运行详情通过 `published_version_id`、`publication_status`、`publication_error` 区分训练和发布结果；
发布失败不会把已经成功的训练伪装为训练失败。非服务型分析结果保留记录并明确标注不适用。
`POST /modeling-runs/{id}:deploy` 可在训练完成后发布该次模型，返回稳定部署，支持幂等键；
`is_signature_change_confirmed` 只用于人工明确确认签名变化。

每个工作流通过 `GET/PUT /modeling-pipelines/{id}/schedule` 管理一条持久规则。
规则以 UTC 保存下一次时间，以分钟配置固定周期（最少 5 分钟），支持暂停以及可选的首次时间；
更新带 `expected_revision` 防止覆盖。`auto_publish` 明确选择训练后自动发布或仅保存模型。
规则管理需要 `modeling:run`，启用带自动发布的规则额外需要 `modeling:publish`；
关闭规则时允许保留原有自动发布设置，不因此额外要求发布权限。服务端保存配置者用于审计。
调度只在 platform worker 角色运行，每次用数据库锁认领并原子创建训练、推进下一期；
已有在途训练时跳过该次，停机错过的周期不密集补跑。提交后投队列并持久补偿丢失的投递，
消费端依赖 pending → running 条件更新去重，不能因重投递重复训练。

`DELETE /modeling-runs/{id}` 仅删除终态训练及其没有引用的模型版本和节点记录；
正在执行或其模型被部署、公式、换版历史引用时返回 409，说明保护原因。
工作流、训练记录和模型版本可通过 `GET /{id}/deletion-impact` 预览永久删除的范围，
再向该资源的 `POST /{id}:delete` 提交 `{"confirmation_token":"…"}`。成功返回 204，
支持持久 `Idempotency-Key`。预览包含训练、模型和换版历史数量、受影响的部署、定时规则及阻塞原因。
确认时重新核对范围，变化后返回 409，须重新预览。已部署的模型随其当前部署一起删除；
仅在历史中引用该模型的部署继续服务，相关历史及依赖它的回滚记录一并清理。
删除模型版本保留原训练记录。台账公式绑定须先手动解除。在途训练及受影响的自动发布须先结束。
数据库提交后，worker 通过持久队列清理训练文件和模型产物。
旧 DELETE 继续适用原引用守卫。部署仍可单独删除，其模型和训练记录继续保留。

### 列表批量管理

工作流、训练记录、模型版本、公式绑定、已发布模型与历史实例支持当前页多选，表格与卡片共用选择。
翻页、修改每页数量或应用新的搜索/筛选条件时清空选择；刷新仅移除已消失的项。
工作流列表的“选择本页”只包含后端当前页实际返回的工作流，不包含其他页记录。

批量操作沿用单项 API 和权限，不新增绕过引用检查的批量写入口。每项独立提交并显示成功、失败、
未执行或结果待核查；批次不承诺整批原子性。删除和停用统一说明影响并确认，范围变化的删除项须单独重新确认；成功项移出选择，
失败项保留具体原因。停止操作或离开页面只终止尚未提交的项，不撤销已经提交的请求。
准备读取失败时该项不写入；写请求结果无法确认时停止后续项，不自动重试，核查后才能开始新批次。

批量开启定时训练缺省保留已有规则的周期和自动发布设置，未配置项使用表单中明确选择的值；
只有选择“统一使用下方设置”才统一覆盖。开启配置一致的规则不重置下次时间，关闭规则保留各项配置。
逐项读取并使用各自 `expected_revision`，发生冲突时报告失败，不重新读取后强行覆盖。
批量提交训练仅表示训练请求受理，不表示训练已完成，也不隐式启用自动发布。

工作流删除与提交训练共用工作流行锁；存在在途训练或待发布结果时返回 409。
训练记录与模型版本清理、公式绑定及部署写操作要求 `modeling:publish`；工作流删除要求
`modeling:manage`，涉及模型版本时还要求 `modeling:publish`。预览使用 `modeling:view`。
训练和定时管理要求 `modeling:run`。历史实例列表仅支持训练、归档和恢复，
不把归档表述为删除。每个工作流只有一个发布入口，批量管理不提供会相互覆盖的批量发布。

### 列表分页与检索

工作流、模型版本、公式绑定、部署和历史实例管理页以 `page/size` 获取一页，初始每页 20 条、
上限 200；训练记录使用 `pagination=cursor&limit`，原样续传 `after`，不使用页码偏移读取训练历史。
界面的页序不表示游标集合存在总页数。已有 API 的页码和游标兼容模式继续保留。

资源检索统一把 `q` 传给后端，由数据库先过滤、再计数和分页。检索忽略大小写，去除两端空白，
空白表示不检索；管理页面输入最多 128 字符，已有及新增管理查询模型同样限制 128，
历史未声明长度上限的流水线/模板接口继续保留原接受范围。`%`、`_` 和反斜杠按普通文字处理。工作流搜索名称/编码，
训练记录搜索工作流名称/编码、创建者与运行 UUID，模型版本搜索名称/算法/说明与工作流字段，
绑定搜索公式编码和固定模型/工作流字段，部署搜索服务及固定模型/工作流字段。
名称只用于检索，不替代资源 UUID 的身份。查询与已有状态、归档、工作流等精确条件组合生效。

绑定和部署列表显式传入 `page` 或 `size` 时返回 `{items,page,size,total}`；两者都不传时
继续返回原有数组，单独 `q` 可以过滤这个兼容数组。绑定旧数组保留原有排序，新页码模式使用
稳定的创建时间及 UUID 排序，计数和本页共用相同过滤条件。
绑定列表附带可空的固定模型名称/版本，训练列表附带可空的工作流名称/编码，避免靠当前另一页
列表拼接标签或逐行追加查询。原有读写响应可缺省这些可选展示字段。

检索与筛选改变后回到首屏/第一页，改变每页数量重置分页，并清空原选择；普通刷新保留当前页。
删除导致末页失效时，有界重读实际最后一页；已完成批次的结果保留到显式清除或开始新批次，
避免自动纠正页码时丢失已成功的数量和失败原因。
工作流筛选及部署版本选择按需后端搜索和翻页，不自动扫描全库，不把前 200 项当成完整目录。
翻页或筛选后，当前页没有某条部署不能推断它被删除；查询上下文切换时关闭旧详情并取消读取。

内置代码模板同样通过 `GET /modeling-builtin-templates?page=1&size=20&q=...&category=all`
检索和分页；分类可为 `all/prediction/detection/analysis/rule`。元数据返回
`key/label/hint/category`，查询由后端执行，分类和关键词先过滤再计数；空白模板仅在 `all` 中出现。
这份目录属于程序定义，不写入用户模板表。模板元数据的唯一真源仍为前端内置定义，经确定性导出
生成服务端不可变索引并以契约校验一致；不执行图构造函数。实际图预览和创建继续按返回的 key
查找本地定义，不接受来自目录接口的可执行代码或任意图。前端不再对接口结果做关键词二次过滤。

### 工作流模板

工作流模板保存不可变结构快照；`POST /modeling-templates/{id}:create-workflow`
以独立编码、名称和说明创建普通可编辑工作流，不要求再创建实例。
模板再次发布不会影响已经创建的工作流，停用模板只阻止后续创建。
普通工作流和历史模型实例均可发布模板，快照保留已保存的全部节点、参数、连线与位置。
来源工作流删除后，模板的 `pipeline_id` 为 `null`，模板自身的编码、版本与图不变；
读取配置及创建独立工作流只依赖模板 ID，不要求来源工作流存在。
已保存工作流通过更多操作或画布中的“保存为模板”命名后保存；新建弹窗中的“选择模板”
集中提供内置与已命名模板，选择后创建独立工作流。旧模板页面地址重定向到工作流列表。
具有建模管理权限的用户可在“已保存模板”中确认删除指定版本。来源工作流和已创建的副本
保留；模板仍被历史模型实例引用时返回 409，并保留该模板。删除与配置审计在同一事务提交。
既有模型实例接口继续兼容，其结构锁定和独立配置语义不变，参见 [ADR-0061](adr/0061-建模模板冻结结构而实例独立配置和训练.md)。

在建模工作台可通过「复制流水线」以已有设计为起点继续开发。复制表单默认填写
「原名称 副本」、独立的新编码与原说明，允许调整名称、编码和说明；确认后读取
原流水线已保存的完整图，通过现有 `POST /modeling-pipelines` 创建独立流水线，
并进入副本流程图。算子、参数、连线、节点标识与位置原样保留，标识仍只在各自图内
寻址；后续编辑副本不修改原流水线。复制不包含运行记录、模型版本、已发布模板或部署，
需要 `modeling:manage` 权限，沿用创建接口的幂等键与编码冲突校验。

### 流水线 JSON 迁移

建模工作台可导出一条**已保存**的流水线，并在另一部署中导入为独立流水线。
导出件只携带定义，不包含运行、模型版本、训练产物、模板、部署或连接凭据。
编辑画布后须先保存，再从工作台导出。

便携文档的外层版本与图的版本分别校验：

```json
{
  "format_version": "1.0",
  "pipeline": {
    "code": "energy_analysis",
    "name": "能耗分析",
    "description": null,
    "graph": { "format_version": "1.0", "nodes": [], "edges": [] }
  },
  "operators": []
}
```

`operators` 必须恰好覆盖图中的算子类型，每种一条，版本来自导出环境的注册表。
图中的节点标识、别名、参数、端口、连线和位置均保留。未知格式、未知算子、
缺失或重复的版本条目、参数值结构类型错误、非法端口、重复节点、悬空引用、重复接线与环路阻断导入；
算子版本差异给出警告。未完成的配置及目标环境需要重新绑定的数据源明确列为
待配置事项，导入后仍须校验并完成配置才能运行。
空节点、空连线的空白草稿允许迁移，并提示先添加取数算子。

| 接口（平台前缀省略） | 用途 | 权限 |
| ----------------------------------------- | -------------------------------------------- | ----------------- |
| `POST /modeling-pipelines/{id}:export` | 读取已保存定义和算子版本，返回 JSON 文档 | `modeling:manage` |
| `POST /modeling-pipelines:inspect-import` | 预检文档、兼容性及待配置事项，不写入流水线 | `modeling:manage` |
| `POST /modeling-pipelines:import` | 携带文档及新编码、名称、说明，创建独立流水线 | `modeling:manage` |

导入不按编码覆盖原流水线；编码冲突返回 409，由使用者修改新编码后再提交。
导入支持 `Idempotency-Key`，沿用建模写命令的持久恢复语义。台账编码和能管
业务标识属于来源引用，不代表目标环境已有同一数据；目标部署必须自行配置
授权连接并核对这些引用，地址、API Key 等部署配置不进入 JSON。

### 通用数据分析与算子配置

算子目录支持按分类及名称、编码、说明和算法选项组合搜索。以下通用表格算子
与原有取数、清洗、特征、模型及评估算子使用同一套特征帧端口：

| 环节 | 算子 | 主要配置与执行口径 |
| -------- | ----------------------------------------- | ------------------------------------------------------------------ |
| 整理 | `deduplicate`、`sort_rows`、`sample_rows` | 去重保留策略、多列排序与空值位置、比例或数量抽样及固定种子 |
| 汇总 | `group_aggregate` | 分组列、数值列、汇总方式与分组数上限；全空度量保持空值 |
| 合并 | `key_join`、`concat_rows` | 同类型业务键多对一关联；纵向合并按列名对齐并检查类型、角色和单位 |
| 清理 | `text_transform`、`replace_values` | 文本清理、大小写及固定文本替换；数值精确替换与显式缺失填充 |
| 计算 | `numeric_transform`、`column_math` | 固定数学变换、列或常数四则运算、输出列名及无效结果策略 |
| 时序 | `difference`、`cumulative_stats` | 差分、增长率、累计统计及缺失策略；按输入顺序计算，使用前先确认排序 |
| 统计 | `describe_stats`、`correlation` | 有效/缺失数量、分位数、样本或总体标准差；相关系数及有效配对数 |
| 分析特征 | `binning`、`rank_rows` | 显式分箱边界、左右闭合方式；分组排名及并列排名口径 |

执行引擎采用有界内存计算；数据源单次最多 200,000 行，通用表格算子输入和输出
最多 200,000 行、256 列。关联要求右键唯一，拒绝笛卡尔放大；分组超限明确失败，
不静默丢组。统计与顺序相关的变换不作为单行推理步骤，发布模型仍须满足现有
可服务性检查。该边界不承诺分布式执行或无限规模的数据处理。

每个算子使用其代码提供的 JSON Schema 生成配置 Modal；数值上下界、必填、
枚举、列引用、列表和默认值由同一份 Schema 驱动。可选显示元数据
`x-dt-visible-when: {"method": ["random"]}` 表示只在控制字段取给定值时展示该项：
多个控制字段取 AND，同一字段多个值取 OR；控制值缺省时读取 Schema 默认值。
隐藏字段保留原值；后端仍校验参数类型，上游列存在性只检查当前激活的列引用。
`x-dt-ordered: true` 表示列选择顺序影响计算，配置界面显示已选列的优先级并支持
上下移动；普通列多选仍保持上游列序。

### 常用模型家族

保留 `linear_regression`、`logistic_regression`、`tree_regressor` 与
`anomaly_distance` 的编码、默认值及冻结推理语义。新增算法按任务归入四个算子，
通过 `algorithm` 选择类型，仅显示当前算法相关参数；算法候选同样参与目录搜索。
画布和模型实例配置使用同一份 Schema 解析及通用字段控件。
内置设计模板提供通用回归、通用分类、聚类分组和正常工况异常四个入口；台账和
监督目标保留待配置状态，不填入虚构业务引用。通用分类默认采用宏平均评估；
聚类和异常模板先明确剔除缺失行，再执行相应分析或无监督样本切分。

| 算子 | 算法 | 结果及服务能力 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `regression_model` | Ridge、Lasso、ElasticNet、BayesianRidge、Huber、SGD、决策树、随机森林、ExtraTrees、GBDT、HistGBDT、AdaBoost、KNN、SVR、MLP、XGBoost、LightGBM、CatBoost | 18 种回归选项；训练模型、测试预测，经二进制产物校验后可发布 |
| `classification_model` | 多分类逻辑回归、SGD、决策树、随机森林、ExtraTrees、GBDT、HistGBDT、AdaBoost、KNN、SVC、LinearSVC、GaussianNB、BernoulliNB、LDA、QDA、MLP、XGBoost、LightGBM、CatBoost | 19 种分类选项；保留原始数值类别，有真实概率时才提供概率，不以决策分数冒充概率 |
| `clustering_analysis` | KMeans、MiniBatchKMeans、GaussianMixture、DBSCAN、层次聚类、Birch、MeanShift、谱聚类 | 批量分组帧、簇数量/噪声/适用的聚类指标；不伪装为分类模型，不发布单行服务 |
| `anomaly_model` | IsolationForest、novelty LOF、OneClassSVM、EllipticEnvelope | 使用正常训练样本与内部留出校准，冻结阈值后通过既有 `:detect` 返回异常判定 |

每个算法均执行真实拟合。迭代、训练行列及高复杂度算法的样本规模有显式上限，
并行度固定为单工作进程内一份计算；超限拒绝，不静默抽样训练或伪造结果。
未收敛等训练警告进入结果说明，算法建议的标准化由使用者在流水线中明确配置，
标准化是明确的配置项，统计量只来自训练部分并随产物冻结。

四类入口合计 49 个算法选项，不把切分、预处理或规则计算算成学习算法。
品牌提升模型使用原生库，统一 CPU 单线程、关闭额外训练文件；平台镜像提供
OpenMP 运行库。Linux/Windows 使用官方 `xgboost-cpu` 分发，其他平台使用
`xgboost`，避免将无用的 NCCL 依赖带入 CPU 部署。实际版本以 `uv.lock` 为准。
产物仅记录其实际使用的品牌库；这三类库按完整版本拒绝加载漂移，旧科学计算
产物仍遵守既有兼容规则，不被无关品牌库绑定。受限加载只额外放行三库模块根和
原生状态所需的 `collections.defaultdict` / `OrderedDict`，不开放整个 collections。

树数量、有效叶子数和类别数的组合在拟合前受预算限制，超限要求明确降低模型
复杂度；产物封存和加载共享 32 MB 上限。全常量异常训练样本拒绝建模，部分
常量列在结果中明确说明不参与这些新异常算法的评分；原距离模型的尺度下限语义不变。

算法与参数定义核对自 [scikit-learn](https://scikit-learn.org/stable/supervised_learning.html)、
[XGBoost](https://xgboost.readthedocs.io/en/stable/python/python_api.html)、
[LightGBM](https://lightgbm.readthedocs.io/en/stable/Python-API.html) 与
[CatBoost](https://catboost.ai/docs/en/concepts/python-reference_catboostclassifier) 官方文档。

分类支持指定类的一对其余、宏平均及按真实样本数加权评估；旧配置继续按指定
正类计算。未定义项保持为空，宏平均和加权平均明确排除未定义项，不以零冒充。
二进制模型接置换重要性时，上游封存字节经独立运行上下文传入计算子进程，先做
摘要、版本和受限加载校验，再恢复已训练估计器；模型预览与公共端口不携带字节。

能源规则按八种业务类型提供列映射、阈值、分类计量和流向的可视表单；列表行可
新增、删除，精确小数保持字符串。逐列聚合仅展示已配置的覆盖项，其余列沿用
默认汇总方式，通过可搜索的列选择器添加覆盖。配置页支持恢复默认、未知列提示
与只读状态；长表单只滚正文，底部保留配置状态及完成按钮。字段修改进入画布
草稿，保存流水线后持久化；无效或未应用的结构化草稿继续阻止保存和运行。

第三方可以直接管理工作流并训练发布，也可继续使用兼容流程「模板 → 模型实例 → 配置 → 训练 → 部署」。
日常界面通过工作流模板创建可编辑工作流，历史实例接口保留；模板、实例及权限边界见
[ADR-0061](adr/0061-建模模板冻结结构而实例独立配置和训练.md)。

模板的每个版本不可变，停用只阻止新建实例。实例参数彼此独立，模板再次发布不修改
既有实例。输入数据源、列、目标、预处理和算法参数统一在节点参数中配置；训练后的
实际输入输出签名由既有模型版本接口给出，不从未执行的图虚构签名。

同一设计流水线可以发布多个模板快照，每个模板快照可以创建多个独立实例；
同一流水线或实例可多次运行，并将不同成功运行发布为多个模型版本。
运行提交时冻结整图与实际生效参数，发布时冻结该次运行的拟合参数、输入输出签名和计算本体。
修改源工作流、重新发布模板或重新训练，不改写旧快照、已有实例与不可变模型内容；
部署始终绑定明确的 `model_version_id`，换版来自人工操作或已明确启用的训练后自动发布。
删除工作流在同一事务内清理确认范围、解除模板的来源引用、删除历史实例的自身身份和执行工作流，
同时记录配置审计。模板快照及其已有副本继续保留。

模板、模型实例、模型版本和部署的列表与详情均返回必填的字符串 `task`。
模板类型来自其冻结图，实例类型来自自身独立图，训练前即可读取；模型版本与部署类型
来自已经发布的计算版本，部署不根据源流水线或最新训练结果推断。模板与实例的
`task` 只表示任务种类，不代表已经完成训练、发布或部署。

| `task` | 模型类型 | 第三方调用接口 |
| ------------------- | -------- | ------------------------------------ |
| `regression` | 回归 | `POST /open-models/{code}:predict` |
| `classification` | 分类 | `POST /open-models/{code}:predict` |
| `anomaly_detection` | 异常检测 | `POST /open-models/{code}:detect` |
| `rule_calculation` | 规则计算 | `POST /open-models/{code}:calculate` |

第三方先从部署列表读取类型和稳定编码，再读取该部署的实际签名确定输入字段；
不能用模板或实例的 ID 替代部署编码调用服务。
部署列表与详情同时返回 `signature_url`（GET）及 `invoke_url`（POST），路径均含
`/api/v1/platform` 前缀。签名接口保持 `GET /open-models/{code}`，通过 OpenAPI
声明 `inputs` 的字段名、显示名、类型、单位、必填性、默认值和缺值策略；顶层
`task`、`invoke_url` 指明模型用途与推荐调用地址。需要时间的模型额外返回
`timestamp_key="__ts__"`，不需要时为 null。历史签名缺省的策略不补造，训练统计不公开。

所有下列路径以 `/api/v1/platform` 为前缀，使用账号凭据（含账号 API 密钥），
读面要求 `modeling:view`。资源列表按 `page/size/q` 分页。

| 方法与资源 | 行为 | 写权限 |
| --------------------------------------------------------- | ---------------------------------------------------------------- | ------------------ |
| `POST /modeling-templates` | 将 `pipeline_id` 的已保存图发布为一个模板版本 | `modeling:manage` |
| `GET /modeling-templates`、`GET /modeling-templates/{id}` | 读取可选模板及版本 | — |
| `GET /modeling-templates/{id}/configuration` | 全部节点 Schema、端口、默认参数与组合 JSON Schema | — |
| `PATCH /modeling-templates/{id}` | 显式启停模板 | `modeling:manage` |
| `DELETE /modeling-templates/{id}` | 删除已保存的模板版本，删除成功或已不存在均返回 204 | `modeling:manage` |
| `POST /modeling-instances` | 按 `template_id` 创建独立实例，可同时给完整参数 | `modeling:run` |
| `GET /modeling-instances`、`GET /modeling-instances/{id}` | 模型列表、模板来源、修订号和最近训练状态 | — |
| `GET /modeling-instances/{id}/configuration` | 当前全部配置与对应 Schema | — |
| `PUT /modeling-instances/{id}/configuration` | `expected_revision` + `configuration.nodes` 原子替换所有节点参数 | `modeling:run` |
| `POST /modeling-instances/{id}:train` | 冻结当前参数、提交训练，返回 202 与运行记录 | `modeling:run` |
| `POST /modeling-instances/{id}:deploy` | 将本实例的可服务 `model_version_id` 部署为稳定服务地址 | `modeling:publish` |

训练状态、取消与中间结果沿用 `/modeling-runs`；发布成功运行沿用
`POST /modeling-model-versions`；启停与配置部署沿用 `/modeling-deployments`。
创建模板、实例、训练和部署支持 `Idempotency-Key`，调用方对同一逻辑请求复用键。
增加 `task` 字段后，已持久化的旧成功命令按原资源身份补充类型并继续回放，
模板普通缓存也兼容缺少该字段的成功回执，不重新执行创建。
实例和部署的旧版 Redis 成功结果仍返回 409 供人工核查，不自动迁移或重新执行；
部署回执的类型按当时的 `model_version_id` 解析，不采用后来切换的版本。
旧回执需要的原资源已退役或不存在时返回 404，不重新创建资源。
配置校验失败为 400、版本冲突及训练中修改为 409、权限不足为 403。
部署必须指定属于本实例且可服务的版本，不根据“最新”静默换版。

第三方专用账号授予 `modeling:view`、`modeling:run`，需要上线时再授予
`modeling:publish`；不要授予模板设计权限。模型资源沿用平台共享权限域。
完整调用示例与页面验收方式见 [模板建模接入指南](MODELING_TEMPLATE_GUIDE.md)。

> 权威设计文档，开发前必读。涉及 **platform-server**（新增 `apps/modeling`：5 张表 +
> 算子体系 + 执行引擎 + 一个台账求值扩展点的实现 + REST）、**web**（建模页）与
> **auth-server**（权限码与闸 1 规则）三处。任何跨层契约变更**先改本文档、再改代码**。
>
> 上游是[数据台账](./DATASET_DESIGN.md)（唯一数据源），下游还是数据台账（模型经公式库
> 条目回到台账列）。这两条缝的机制在台账文档里，本文只写**接缝**，不重复。
>
> 功能参考旧系统的建模实现。**只参考功能，
> 不照抄代码**——那仓是单体、进程内后台协程、表名前缀不同，与本仓的微服务分层、
> 运行角色、结构闸门全都对不上。哪些判断值得继承、哪些必须反着做，见 §12。

---

### 空调观测工作流

空调开机观测读取房间的有效开机事件，训练目标是 `duration_minutes`。
空调停机观测读取最近 1–14 天的全停观测，训练目标是 `hold_minutes`。
停机同一行特征取全停前的实际读数，时间为首次证实全停的时刻。
缺帧、复开、越界和达标范围切换截断持温观测，标签表示可证实的下界。
两种算子都可指定机组序号，只使用该机组单独运行的真实样本。

每种来源均输出统一的时序特征帧。用切分数据集选择对应目标列，保留时间顺序，
再接通用回归和回归评估。自动下发拿不到的特征不进训练帧。
发布模型版本会冻结唯一 HVAC 来源的类型、房间、机组、特征版本与达标配置指纹。
手动训练、节点观测结果与全量下载还需空调查看权限。定时任务不带当前用户授权，
因此不执行带空调观测源的工作流。

## 1. 目标与非目标

### 1.1 用户诉求与它翻译成的工程语言

| 用户说 | 工程语言 |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| 用流水线搭分析模型 | 有向无环图 + 算子 + 执行引擎；五类环节：数据源 / 预处理 / 特征工程 / 建模 / 评估 |
| 数据源是数据台账 | 唯一取数入口是 `apps/dataset` 的公开面，且必须走台账既有的取值口径（§3.3） |
| 每个环节都能看到中间结果 | 节点级执行记录 + 每个输出端口一份**有硬上限**的结果摘要，刷新后可重建视图 |
| 建好的模型当公式配到台账里 | 台账公式引擎加一个 `MODEL(...)` 取数相位；模型版本编译成**纯计算的可调用对象**进求值上下文（§7） |
| 分析环节要能扩展 | 算子是**代码**，一个类一个算子，登记进注册表；加算子不改引擎、不改前端、不动数据库（§5） |
| 结果要能看 | 结果摘要按 `kind` 显式派发到不同视图：帧表格 + 列统计、指标卡、真实-预测散点、残差直方图（§8.4） |

### 1.2 本轮范围（一条最小闭环，五类环节各一个算子）

- 新 app `apps/modeling`，5 张表，REST + 算子注册表 + 图校验 + 执行引擎；
- 执行跑在 `ROLE=worker`，经 Redis Stream 领活，节点在进程池子进程里算；
- P0 算子六个，覆盖五类：`ledger_source`（源）/ `fill_missing`（预处理）/
  `standardize`（特征）/ `split_dataset` + `linear_regression`（建模）/
  `regression_metrics`（评估）；
- 节点级中间结果（摘要进库、按节点懒加载）；
- 模型版本发布 + **台账公式接缝打通**：台账列写 `@能耗预测({温度}, {负荷})` 真出数；
- 前端建模页：画布搭图、schema 驱动参数表单、逐节点看结果、运行历史只读回看。

### 1.3 明确不做

| 不做 | 为什么 |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **任意用户代码算子**（自定义 Python / LLM 生成代码直接执行） | 这是一个任意代码执行面。参考仓有三个这类算子 + 一个 `/generate-code` 端点。配了 AST 沙箱也只是把 RCE 变成「需要绕过一道名单」。这条**永久**不做，不是"以后再说"（§9.3） |
| **导入外部模型二进制**（joblib / pickle） | `joblib.load` 等价于任意代码执行。便携性用「流水线可迁移可复现」满足（D10）。⚠ 与「本服务自己训练、自己写入的二进制产物」区分——那是允许的（本仓 `ac_model_artifacts` 已有先例），判据是**这份字节是谁写的** |
| **时序外推模型**（ARIMA / Prophet / LSTM） | 它们的推理语义是「给窗口，外推 N 步」，与台账列「一行一格」的求值契约根本不同。参考仓把它们训出来了却服务不了，推理时 warning 一句就跳过——训完看着成功、上线永远空 |
| **断点续跑 / 从某节点重跑** | 需要每个节点的输出落成可寻址产物 + 一套失效判定。本轮失败即停、重跑整条（D18） |
| **深度学习 / GPU** | 没有需求，且会把镜像与部署复杂度提升一个量级 |
| **自动重训 / 漂移闭环** | 参考仓的 monitoring 是个无状态 PSI 计算器，闭环没接上。不做半截 |
| **一键重算全部受影响台账** | 重算是 `dataset:backfill` 档位的权限，不该被 `modeling:publish` 顺带授予。换绑回执带**影响面**，重算由用户在台账页显式发起（§7.7） |
| **模型 A/B、灰度、影子流量** | 一个公式条目一个版本，切换是显式动作（D8） |
| **调参搜索**（网格 / 随机 / 贝叶斯） | 之后再看。参考仓的贝叶斯搜索在缺 optuna 时**静默降级**成随机搜索，用户看不出来——要做就得把降级说出来 |

---

## 2. 领域词表

> 与 `platform-server/CONTEXT.md` 同风格。术语定案后抄进那份词表，本节是定案处。
> 标「不叫」的同义词一律不用——它们各自暗示一种与本仓决策相反的语义。

| 词 | 指什么 | 不叫什么 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **流水线** `pipeline` | 一张**有向无环图**：节点是算子实例，边是数据流。它是**定义**，不含任何一次运行的结果 | 不叫工作流（那个词暗示有人审批、有状态流转；这里从头到尾是数据变换，没有人参与其中任何一步） |
| **算子** `operator` | 图上的一类计算单元，代码里是一个类，用装饰器登记进注册表。算子是**代码**不是数据——用户不能新增算子，只能实例化已有算子并配参数 | 不叫模块（`module` 已被大屏组件系统占死，两套「模块注册表」并存会让这个词失去指向） |
| **节点** `node` | 图上的一个算子实例 `{id, operator, alias, config, position}`。**`id` 是服务端语义上的稳定键** | 不叫步骤 |
| **别名** `alias` | 节点上的展示名。**只做展示**——不进任何 map 的 key、不参与寻址（D5） | —— |
| **端口** `port` | 算子的具名输入 / 输出口。边**必须**同时指明两端的端口名（D4） | —— |
| **契约** `contract` | 端口上负载的类型标识，形如 `frame@v1`。两端契约不相等即不许连线。**这是唯一的类型判据**（D11） | 不叫数据类型 |
| **特征帧** `frame` | 流水线里流动的唯一表格载体：列定义（含**角色**）+ 行矩阵 + 时间索引。契约 `frame@v1` | 不叫数据集（「数据集」在本仓已指台账那一层，混用会让「数据集从数据集取数」这种句子无法解析） |
| **列角色** `role` | 帧上每一列的用途：`feature` / `target` / `ignored`。**目标列在切分算子上一次性指定**，下游从角色读（D13） | —— |
| **运行** `run` | 流水线的一次执行。有自己的图快照（D6）、状态机、节点级记录与结果摘要。运行是**过程记录**，有保留期 | 不叫任务 |
| **结果摘要** `preview` | 一个输出端口的**有上限**的可视表示：形状 + 列统计 + 前 N 行 / 指标全量。进数据库 | 不叫中间结果一个词打天下——界面文案可以那么说，代码与接口里必须区分 preview（摘要，进库，有上限）与全量产物 |
| **模型版本** `model version` | 一次成功运行产出的、**不可变**的可服务表示：算法 + 特征契约 + 拟合参数 + 指标 + 指纹。计算内容发布后只读，名称与说明可修改（D8） | —— |
| **可服务** `servable` | 一个模型版本能否被台账公式调用。判据是**拟合参数能否用纯 JSON 完整表达**（D9）以及**流水线里有没有推理期算不出来的算子**（§7.6） | —— |
| **绑定** `binding` | 一条公式库条目与一个模型版本的对应关系，外加**形参 → 特征列**的有序映射 | 不叫部署（那暗示起了一个服务进程；这里既没有独立进程也没有 endpoint，推理就发生在台账重算的那个协程里） |

---

## 3. 架构分层

### D1 · 落在 `platform-server/apps/modeling`，不新建服务、不扩展 `apps/dataset`

**为什么不新建代码单元**：模型当公式用时，求值发生在台账重算的那个协程里，必须是
**进程内**调用；跨服务意味着每一批分析值一次网络往返。而训练取数是台账整表扫描，
跨服务要么 HTTP 搬几十万行、要么两个服务连同一个库——后者直接违反
[ADR-0003](./adr/0003-一库多schema且写独占读放行.md) 的写独占。

**为什么不塞进 `apps/dataset`**：台账 app 已经有四个子域（表定义 / 数据行 / 公式引擎 /
采集与回填），`services/` 下 20 个模块。塞进去会让「改台账」与「改建模」在同一棵依赖树上
互相拖累。做成 `apps/dataset/modeling/` 子包也挡不住依赖倒挂——台账的求值层会很自然地开始
import 建模的东西，而结构闸只拦 **app 之间**的环，包内的环它看不见。分成两个 app，这条环在
第一次出现时就红。

**训练的 CPU 不进 API 进程**：执行跑在 `ROLE=worker`（D16），与 `ac_model` 训练消费者
同款范式。代码单元仍是一个（platform-server），部署单元照旧是 api / worker / publisher 三种
进程——这正是 [ADR-0002](./adr/0002-重任务用运行角色而非独立服务.md) 的适用面。

### 3.1 目录与依赖方向

```
apps/modeling/
├── __init__.py
├── api/                     # 每个文件一组端点，静态段必须排在 /{id} 之前
│   ├── __init__.py          # ROUTERS 聚合，供 app.py 装配
│   ├── modeling_operators.py    # 算子目录
│   ├── modeling_pipelines.py    # 流水线 CRUD / 校验 / 导出导入
│   ├── modeling_runs.py         # 发起 / 取消 / 进度 / 节点级结果
│   ├── modeling_models.py       # 模型版本
│   └── modeling_bindings.py     # 公式绑定
├── services/                # 事务边界在这一层
│   ├── __init__.py          # 公开面：跨 app 只许 import 这里
│   ├── frame_source.py      # 台账 → 特征帧（唯一跨 app 取数处）
│   ├── graph_check.py       # 图校验（环 / 端口 / 契约 / 必填 / 孤立 / 列存在）
│   ├── run_service.py       # 发起、取消、状态迁移
│   ├── run_executor.py      # 拓扑执行编排（worker 侧）
│   ├── run_worker.py        # Redis Stream 消费循环 + 进程池
│   ├── node_task.py         # 子进程侧入口：跑单个算子
│   ├── preview.py           # 结果摘要生成与截断
│   ├── publish_service.py   # 运行 → 模型版本
│   ├── binding_service.py   # 绑定与形参映射
│   ├── model_provider.py    # 台账求值扩展点的实现（AnalysisProvider）
│   ├── serving.py           # serving_json → 纯计算的 predict
│   └── retention.py         # 运行记录与节点明细清理
├── operators/
│   ├── __init__.py          # 显式登记清单（不自动扫包）
│   ├── base.py              # OperatorBase / PortSpec / OperatorSpec / 契约常量
│   ├── registry.py          # 进程内单例注册表
│   ├── frame.py             # 特征帧的构造与投影助手（含唯一一份切法）
│   ├── source.py  preprocess.py  feature.py  model.py  evaluate.py
├── crud/                    # 只 flush，不 commit；不跨 app
├── models/                  # ORM，不跨 app
├── schemas/                 # pydantic 出入参
├── deps.py                  # 路由依赖：权限 + 取会话 + load_xxx 404 助手
├── permissions.py           # 权限码常量
└── errors.py                # 领域号 14 的异常
```

依赖方向恒为 `api → services → crud → models`，由结构闸静态锁死。三条本模块特有的边界：

1. **`apps/modeling` 只许 import `apps/dataset/services/__init__.py` 的公开面**，
   不许深链到 `apps.dataset.crud` / `apps.dataset.models`
   （`project-structure-python.md` §7 铁律 4）。
2. **`apps/dataset` 永远不许 import `apps/modeling`。** 运行期台账求值确实会调到建模的代码，
   但那是经**抽象基类 + 注册表**做的依赖反转（§7.2），台账编译期不知道有个叫 modeling 的 app。
3. **跨 app 取数只能住 `services/`**，`crud/` 不许 import 别的 app，**含函数内惰性 import**
   ——惰性只是把编译期的环藏到运行期，不算解开。

### 3.2 装配点

| 角色 | 装什么 | 在哪 |
| ----------- | ------------------------------------------------------------------ | ----------- |
| `api` | `MODELING_ROUTERS` 进 `create_app(routers=...)`；**注册 provider** | `app.py` |
| `worker` | 运行消费循环 + 进程池；保留期清理循环；**注册 provider** | `worker.py` |
| `publisher` | 什么都不装 | —— |

⚠ **provider 必须在 api 与 worker 两个角色都注册。** 注册表是**进程内**全局 dict，
而台账重算可能由任意 API 副本上的单行写触发、也可能由 worker 上的回填触发。漏一处的现象是
「有时候出数、有时候是空」，且与副本编号相关，极难复现。参考仓的同一条缝没接通的原因正是
`register_provider` 在生产代码里一次都没被调用（只有测试调）。装配点由契约测试的名单锁死。

### 3.3 台账取数：只走台账自己的口径

台账取数路径（`services/frame_source.py`；外部历史接口见文末能管取数）：

```
dataset.table_service.resolve_table_code(session, code)      → 台账 id
dataset.column_service.list_column_specs(session, table_id=) → 当前列清单（纯数据）
dataset.record_read.scan_effective(session, window=, limit=)  → 生效值，ts 正序
```

⚠ **台账侧为此新增了四样东西，都是纯加法**：`RecordWindow.sources`（按行来源过滤，
下推进 SQL）、`record_read.scan_effective` + `EffectiveWindow` / `EffectiveRow` /
`EffectiveScan`（整段取生效值，**ORM 实例不出台账模块**）、
`table_service.resolve_table_code`（按编码取 id，同样不回整行）、
`column_service.list_column_specs`（列清单的最小纯数据形态）。
四样都进了 `apps/dataset/services/__init__.py` 的公开面——跨模块只许走那里。

**为什么不自己写 SQL**：取值口径「人工修正优先、公式结果覆盖同名键」在本仓只有一份实现
（`effective_merged`）。自己拼一份的现象是**模型训练用的是原值、界面上看的是修正值**，
两边各自自洽，排查时几乎不会怀疑到取值口径上。

**为什么不用 `read_series`**：它按列各返回一条 `[{t,v}]` 序列且丢空值，各列长度不同，
按位置对齐会静默错位。建模要的是**等宽矩阵，缺失必须保留为缺失**——台账 D3 明写空值一路
保持到展示层，绝不 coalesce 成 0。

**为什么不用 `list_records`**：它返回的是面向界面的游标分页对象，且带 `RecordOut` 序列化开销。

`scan.is_truncated` 必须如实传到运行记录与界面，不许吞掉。

#### 取数时必须处理的四件事

| 事实 | 处理 |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **同一 `ts` 合法地有多行**：只有 `source='collect'` 的行走 uuid5 桶身份，manual / import 用 uuid4 | 取数算子给一个 `row_source` 参数（`collect` / `manual` / `import` / `all`，默认 `collect`）；选 `all` 时按 `(ts, row_id)` 建索引并在摘要里如实标注「同一时刻有 N 组重复」 |
| **已删列的残值刻意留在 `values_json` 里**（一次编辑不承担清理历史数据的职责） | 先取当前列定义清单，再按它投影；绝不把 `dict` 直接展开成矩阵——会长出幽灵列，且不同年份的行列集合不同 |
| **`values_json` 里的类型不可信**：写入路径的类型收敛只在 API 那一条上生效，采集器与回填走另一条构造式 | 按列定义的 `data_type` 显式转换，转不动的成缺失并计入列统计的 `coerce_failed` |
| **同一列在不同时期可能是两种聚合口径**，且行上没有字段记录「当初按什么口径算的」 | 取数算子把训练窗口写进模型版本指纹；窗口跨度过大时界面给一条明确提示。**这是数据本身发现不了的分布漂移**，只能靠说清楚 |

⚠ 台账 `ts` 存 UTC 但业务日历是配置里的聚合时区。做「按天 / 按小时」这类时间特征时按 UTC
截断会整体偏 8 小时，且不报任何错。时区偏移由引擎在 `bind_runtime` 里注入，算子不自己读配置。

---

## 4. 数据模型

5 张表，全部 `modeling_` 前缀，落 `platform` schema，普通表（不上 TimescaleDB——它们是元数据
与执行记录，不是时序）。命名与约束显式化，主键 UUIDv7，时刻一律 `timestamptz` 存 UTC，
**禁原生 ENUM**（取值集合用 CHECK 约束的字面量表达，与 `dataset_*` 同款）。

落地时定下的三处，记在这里免得后人当成遗漏：

- **只有流水线与绑定挂 `TimestampMixin`。** 运行、节点记录、模型版本只有 `created_at`——
  模型版本按 D8 是不可变的，给它挂一个 `updated_at` 是句假话。为此 `models/base.py` 另出两个
  混入：`CreatedAtMixin` 与 `EagerDefaultsMixin`。⚠ **`eager_defaults` 不能省**：这三张表都有
  服务端默认值（`attempt` / `cancel_requested` / `preview_truncated` / `created_at`），少了它，
  写过这行之后同步访问那些属性会在 asyncio 会话里抛 `MissingGreenlet`。
- **`trigger` 的取值集合现在只有 `manual` / `api`，不含 `schedule`。** 往一个闭合集合里塞一个
  当前没有任何代码产得出的取值，等于把一个永远为假的分支钉进 CHECK；真要定时触发时走一次
  放宽 CHECK 的扩展迁移（本仓已有先例）。
- **`error_text` 没有长度 CHECK。** 8 KiB 截断是写入方的责任（常量在 `models/run.py`）。让它
  因为超长而整个失败，等于把一次可解释的失败变成一次无声的失败——而这一列存在的意义正是
  记录失败。

### 4.1 `modeling_pipelines` · 流水线

| 列 | 类型 | 说明 |
| -------------------------------- | ----------------------------- | -------------------------------------------------------------------------------- |
| `id` | uuid PK | |
| `code` | text UNIQUE NOT NULL | 便携标识：导出 / 导入按它对齐，建后不可改 |
| `name` | text NOT NULL | |
| `description` | text NULL | |
| `graph_json` | JSONB NOT NULL | 图本体，形状见 §4.6 |
| `source_table_codes` | JSONB NOT NULL default `'[]'` | 冗余：该图用到哪些台账。**由保存路径唯一写入**，用于「改这张台账会影响谁」的反查 |
| `created_by` / `created_by_name` | text | 与 `dataset_records` 同款 |
| `created_at` / `updated_at` | timestamptz NOT NULL | |

不建额外索引：量级是几十到几百条，主键 + 唯一约束够用。

### D4 · 图存一列 JSONB，但**边必须带端口**

**为什么不选 node / edge 双表**：编辑器是「草稿 → 整体保存」模型（与大屏编辑器同源），
本来就是整体提交；双表的增量更新好处一口吃不到，却要付三表事务的代价。
「哪些流水线用了这张台账」靠 `source_table_codes` 冗余列拿到，够用。

**但有一条必须与参考仓相反：边要带端口。** 参考仓的边只有 `source_node_id` / `target_node_id`，
连线语义靠「下游每个输入端口名去所有上游的上下文里找同名 key」隐式推导。后果是**上游有两个
节点都产出 `frame` 端口时，用户在画布上根本无从表达"我要连哪一路"**。这是抄那套模型时
**唯一必须改的结构性决定**，也是最贵的一处返工——改它要同时动表、保存路径、执行引擎的输入
拼装和前端画布。所以从第一天就带。

### 4.2 `modeling_runs` · 运行

| 列 | 类型 | 说明 |
| ----------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------- |
| `id` | uuid PK | |
| `pipeline_id` | uuid FK → pipelines ON DELETE CASCADE | |
| `status` | text NOT NULL | `pending` / `running` / `cancelling` / `succeeded` / `failed` / `cancelled` |
| `graph_snapshot` | JSONB NOT NULL | **运行时冻结的整份图**（D6） |
| `trigger` | text NOT NULL | `manual` / `api`；预留 `schedule` |
| `cancel_requested` | bool NOT NULL default false | 取消旗标（D24） |
| `heartbeat_at` | timestamptz NULL | 执行者每跑完一个节点写一次，用来判「跑飞了」 |
| `attempt` | int NOT NULL default 0 | 队列重投递次数；超过上限即判毒丸落 `failed` |
| `started_at` / `finished_at` | timestamptz NULL | |
| `duration_ms` | int NULL | 冗余，列表页排序用 |
| `row_count` | int NULL | 取数行数，第一手规模指标 |
| `source_truncated` | bool NOT NULL default false | 取数是否触顶 |
| `error_text` | text NULL | 终态失败原因（截断 8 KiB） |
| `created_by` / `created_by_name` / `created_at` | | |

索引：`(pipeline_id, created_at DESC)`。

### D17 · 单飞由数据库的部分唯一索引保证，不用 Redis 锁

```sql
CREATE UNIQUE INDEX modeling_runs_one_active_per_pipeline
  ON platform.modeling_runs (pipeline_id)
  WHERE status IN ('pending', 'running', 'cancelling');
```

一条流水线同时只能有一次在途运行，这是**数据库不变量**，不是一把有 TTL 的锁。

**为什么不用 Redis 单飞锁**（参考仓与本仓回填的做法）：锁与 run 行的生死是两件事，
锁提前过期就会并发跑两次、锁没释放就会 30 分钟发不起来。而这条约束天然与 run 行的状态同生死，
且并发插入时由 Postgres 直接拒绝——第二个请求收到的是 409 而不是"看起来成功了但没跑"。

**跑飞的怎么解锁**：worker 每跑完一个节点写一次 `heartbeat_at`；队列侧靠
`claim_idle_ms` 把没确认的消息重投给别的消费者（D25）。心跳陈旧超过阈值且消息已无人认领时，
保留期清理循环把它落 `failed`（原因写「执行中断」），索引随之放开。

### D5 · 上下文键一律用 `node.id`，`alias` 只做展示

参考仓的执行上下文 key 是 `alias or str(node.id)`，而 `alias` 只是普通可空列、没有唯一约束。
两个节点起同名 alias → 后执行的**静默覆盖**前者的输出，下游拿错数据且无任何报错。
我们只用 `node.id`。别名冲突因此从「静默算错」降级成「界面上两个节点重名，不好看而已」。

### D6 · 运行时冻结整份图快照

`graph_snapshot` 在建 run 那一刻写死。之后流水线被改被删，历史运行依然能复现当时的拓扑与参数。
节点配置按该次注册表校验后的有效值冻结，包含工厂默认值和规范化后的数值；
流水线定义仍保留用户编辑的原始配置。旧运行不回填当前默认值。

⚠ 结果读回、只读回看、重跑「同一份图」全部读 `graph_snapshot`，**不读 pipeline 的
`graph_json`**。这条一破，历史运行的界面就会显示当前的参数、配着当时的结果。

### 4.3 `modeling_node_runs` · 节点级执行记录

| 列 | 类型 | 说明 |
| -------------------------------------------- | -------------------------------- | ------------------------------------- |
| `id` | uuid PK | |
| `run_id` | uuid FK → runs ON DELETE CASCADE | |
| `node_id` | text NOT NULL | 图里的节点 id |
| `operator` | text NOT NULL | 算子 code（冗余，列表页不必回查图） |
| `alias` | text NULL | 冗余展示名 |
| `ordinal` | int NOT NULL | 拓扑序，界面按它排 |
| `status` | text NOT NULL | 与 run 同一套取值，外加 `skipped` |
| `started_at` / `finished_at` / `duration_ms` | | |
| `error_text` | text NULL | **含 traceback**（截断 8 KiB） |
| `preview_json` | JSONB NULL | `{端口名: 结果摘要}`，有硬上限（D19） |
| `preview_truncated` | bool NOT NULL default false | |

唯一约束 `(run_id, node_id)`；索引 `(run_id, ordinal)`。

### D7 · 必须有节点级执行表

参考仓**没有**这张表：节点粒度的开始 / 结束 / 耗时 / 状态只存在于 SSE 事件流里，**断线即失**。
刷新页面后拿不到耗时、拿不到失败节点的 traceback。「每个环节都能看到中间结果」这条诉求
**必然**要求刷新后能重建视图，所以这张表是硬需求，不是优化。它同时也是进度的唯一真源（D23）。

### 4.4 `modeling_model_versions` · 模型版本

| 列 | 类型 | 说明 |
| ----------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| `id` | uuid PK | |
| `pipeline_id` | uuid FK → pipelines **ON DELETE RESTRICT** | 删流水线前必须先退役它的模型 |
| `run_id` | uuid FK → runs **ON DELETE RESTRICT** UNIQUE | 一次运行至多一个版本 |
| `version` | int NOT NULL | 按流水线自增；唯一约束 `(pipeline_id, version)` |
| `name` | text NOT NULL | |
| `algo` | text NOT NULL | 建模算子 code |
| `task` | text NOT NULL | `regression` / `classification` |
| `servable` | bool NOT NULL | 能否被台账公式调用（D9） |
| `serving_channel` | text NOT NULL | `json`（本轮唯一） / `binary`（留给树模型） |
| `unservable_reason` | text NULL | 不可服务时的人话原因 |
| `serving_json` | JSONB NOT NULL | **纯数据的可服务表示**，形状见 §7.3 |
| `feature_keys` | JSONB NOT NULL | 有序特征列 key = 对外输入契约 |
| `target_key` | text NOT NULL | |
| `metrics_json` | JSONB NOT NULL | 发布时冻结的评估指标 |
| `fingerprint_json` | JSONB NOT NULL | `{format_version, python, numpy, sklearn, rows, since, until, table_codes}` |
| `description` | text NULL | |
| `created_by` / `created_by_name` / `created_at` | | |

⚠ 二进制产物列（`artifact` / `artifact_digest` / `sklearn_version`）本轮**不建**。要建的时候
照 `ac_model_artifacts` 那张表的形状**另起一张子表**，不给本表加 bytea 列——版本表要被列表页
全量读，加一列几十 MB 的 bytea 会让每次列表都拖着产物走。

### D8 · 模型版本不可变；绑定显式钉版本，不做「跟随最新」

发布之后 `serving_json` / `feature_keys` / `metrics_json` 只读。要改就发新版本。
名称与说明允许通过模型版本元数据接口修改，版本号、输入签名及现有绑定保持不变。

**为什么不做「跟随最新」**：公式库条目的语义是「就地改、引用方自动跟随」，那是用户拍板的，
且代价已知——公式的口径改动至少还是**人写的一段文本、能 diff**；模型换一版，台账里所有数字
都会变，而变化的原因是几千个浮点参数，没有任何地方能 diff 出「为什么这个月的预测值都低了
8%」。所以版本钉死，切换是显式动作，回执带影响面（§7.7）。

这也顺带让**不可变**成立，从而 provider 侧的版本缓存不需要任何失效机制。

### D9 · 可服务性由算法决定：拟合参数能纯 JSON 表达才可上线

`serving_json` 里只有数值与字符串——线性族的系数与截距、标准化的均值方差、填充值。
**推理时不读任何文件、不反序列化任何二进制**，因此天然跨副本可用（DB 是共享的），
也天然没有反序列化风险。

树模型（随机森林 / GBDT）的拟合参数表达不成纯 JSON，本轮**不可服务**——可以训练、可以看
指标、可以做对比，只是发布按钮禁用并给出原因。要让它可服务，走的是
「本服务自己训练、自己写入、带摘要校验与版本锁」的二进制通道，本仓 `ac_model_artifacts`
已有完整先例可抄，那是下一轮的事。

⚠ **不可服务必须显式、可测、界面可见**。参考仓的同类问题（ARIMA / Prophet 训得出来服务
不了）表现为推理时 warning 一句就 `continue`，用户完全不知道自己上线了一个永远返回空的模型。

### 4.5 `modeling_bindings` · 公式绑定

| 列 | 类型 | 说明 |
| -------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------- |
| `id` | uuid PK | |
| `fx_code` | text UNIQUE NOT NULL | `dataset_formulas.code` 的**逻辑引用**，不建外键 |
| `model_version_id` | uuid FK → model_versions ON DELETE RESTRICT | |
| `param_map_json` | JSONB NOT NULL | 有序 `[{param, feature}]`，形参名 → 特征列 key |
| `param_names_snapshot` | JSONB NOT NULL | 绑定时的形参名集合，provider 每次加载时比对（§7.5） |
| `is_enabled` | bool NOT NULL default true | |
| `created_by` / `created_by_name` / `created_at` / `updated_at` | | |

**为什么 `fx_code` 不建外键**：跨 app 的表间外键会让 `apps/modeling/models` 依赖
`apps/dataset/models`，而结构闸明令 models 层不跨 app。本仓已有同款先例：
`dataset_columns` 的点位身份逻辑引用采集侧的表也不建外键。代价是「公式条目被删、绑定成孤儿」
要靠应用层守卫——见 §7.7。

**为什么绑定表在 modeling 而不是给 `dataset_formulas` 加列**：后者会让台账的表承载建模的
概念，等于把依赖方向掰弯。而且这张表要存的东西（形参映射、快照、版本指针）只有建模侧看得懂。

### 4.6 `graph_json` 的形状（也是导出件的形状）

```jsonc
{
  "format_version": "1.0",
  "nodes": [
    {
      "id": "9f2c…",               // uuid4 字符串，前端生成，全图唯一
      "operator": "ledger_source",  // 注册表的 key
      "alias": "小时级能耗",          // 展示名，可空
      "config": { "table_code": "energy_h", "columns": ["温度", "负荷"] },
      "position": { "left": 120, "top": 80 },
    },
  ],
  "edges": [
    {
      "id": "e1",
      "from_node": "9f2c…",
      "from_port": "frame",
      "to_node": "a71b…",
      "to_port": "frame",
    },
  ],
}
```

⚠ **纯 HTTP 部署禁 `crypto.randomUUID`**（只在 secure context 存在）——节点 id 由前端用
`getRandomValues` 拼，与本仓其它内网部署面同一条约束。

### D10 · 便携 = 流水线可迁移可复现，**不是**模型二进制可迁移

导出件 = `graph_json` + 流水线 code / name / description + 一份**算子版本清单**
`[{operator, spec_version}]`。纯 JSON，无二进制，可读可 diff 可进 git。

导入时：schema 校验 → 算子 code 逐个查注册表（不认识就 400，列出缺哪些）→
`spec_version` 不匹配给警告而非拒绝 → 走**与手工保存完全相同**的图校验 → 落库。
台账 code 不存在时不拒绝导入，但标记该流水线为「待接线」，运行时才报错——目标环境的
台账 code 通常要人工对一遍。

**为什么不做模型二进制的导入**：唯一可行的载体是 pickle / joblib，而加载它等价于在服务器上
执行别人的代码。参考仓的产物路径白名单里甚至把**用户可写的数据集目录**也放了进去。

---

## 5. 算子体系

这是「分析环节可扩展」这条诉求的落点：**加一个算子 = 加一个类 + 在清单里加一行**。
不改引擎、不改前端、不动数据库、不改 API 形状。

### 5.1 算子基类契约

```
类变量（全部 ClassVar，登记即元数据）
  CODE                 全局唯一，注册表主键；不可改（图里存的就是它）
  NAME                 中文显示名
  DESCRIPTION          一句话；同时喂给前端与将来的 LLM 目录
  CATEGORY             source | preprocess | feature | model | evaluate
  SPEC_VERSION         算子契约版本，导入时比对（"1.1"）
  ICON                 DtIcon 注册表里**已登记**的名字
  CONFIG_MODEL         pydantic v2 模型，参数 schema 的唯一来源
  INPUTS / OUTPUTS     tuple[PortSpec, ...]
  REQUIRES_FIT         训练学参数、推理套参数
  ENABLED_IN_SERVING   推理时跑不跑（取数、丢缺失行 = False）
  CHANGES_ROW_COUNT    会不会改变行数（丢缺失行 = True），图校验用
  SERVING_NEEDS_WINDOW 推理时需要历史窗口（lag / rolling = True）
  SERVING_CHANNEL      产 model@v1 的算子走哪条通道（json | binary）；空串 = 不产模型
  RUNTIME_ATTRS        引擎按名注入的运行期上下文名单

运行期注入项（基类给默认值，唯一入口是 bind_runtime）
  tz_offset_minutes    业务时区相对 UTC 的分钟偏移
  split_plan           下游切分的计划；带拟合的算子据此只用训练行算统计量

子类实现
  run(inputs) -> outputs          唯一必须实现的方法
  dump_fitted() -> dict | None    REQUIRES_FIT=True 必须实现，返回值必须是纯 JSON
  load_fitted(params) -> None
  validate_fitted(params) -> None 与 dump 侧严格度对齐

类方法
  spec() -> OperatorSpec          出 API 的完整描述
```

⚠ 上面每一项都在**注册期**被校验：`SERVING_CHANNEL` 漏设或取值不在白名单、
`RUNTIME_ATTRS` 与 `bind_runtime` 的参数对不上、端口名重复，都在登记那一刻拒绝。
理由是这几项打错名字在运行期是**静默**的：时间特征按 UTC 算差 8 小时、拟合统计量按整帧算
（测试集泄漏），两者都不报错。

`PortSpec`：`name` / `contract` / `label` / `is_required` / `description`。

⚠ 出 API 的字段名受**命名闸**约束：布尔要 `is_` / `has_` / `should_` / `can_` /
`allow_` / `use_` / `require_` 前缀，或 `_enabled` / `_required` / `_available` 后缀，
且不许出现单字母。所以类变量叫 `REQUIRES_FIT`（大写常量豁免），而它出 API 时叫
`fit_required`；节点位置是 `{left, top}` 而不是 `{x, y}`。
`label` 是画在画布上的短标签——端口名是英文标识，用户看不懂 `train` 是"训练"还是"训练好的模型"。

### D11 · 端口类型只保留 contract 字符串，不要枚举

参考仓有两层皮：类型枚举实际只有 `ANY` / `TABULAR` 两个值，真正的判别力全在 contract
字符串上。两套并存的结果是枚举形同虚设，还得在每个端口上重复声明一次。

我们只有 contract，四个值：`frame@v1` / `model@v1` / `metrics@v1` / `fitted@v1`。
加一种新数据形态不用改枚举、不用迁移；数据结构演进时把后缀改成 `@v2`，旧连线**立刻**在保存
时报错而不是运行时炸。契约常量**集中定义在 `operators/base.py` 一处**——参考仓在三个基类
文件里各复制了一份同名常量表。

### D12 · 步间只有一种表格载体：特征帧

参考仓的端口名约定是两套硬编码模式：加载器 / 预处理用 `(schema, data)`，特征工程 / 训练器用
`(X_schema, X, y_schema, y)`，中间靠一个适配器猜哪一套。于是「X 和 y 的行数怎么保证对齐」
这件事分散在每个算子里，没有一处能一眼看清。

**特征帧（`frame@v1`）**把这些收成一个：

```jsonc
{
  "columns": [
    { "key": "温度", "name": "环境温度", "dtype": "number",
      "role": "feature", "unit": "℃" }
  ],
  "index": [1754380800000, …],       // 毫秒时间戳，与 data 等长；可为 null
  "index_name": "ts",
  "data": [[23.1, 480.0], …],         // 行矩阵，列序与 columns 一致
  "row_count": 8760,
  "provenance": { "table_codes": ["energy_h"], "since": …, "until": …,
                  "truncated": false }
}
```

X / y 的对齐因此是**结构上不可能出错**的：它们本来就是同一个矩阵的不同列。
`provenance` 一路透传到模型版本指纹，回答「这个模型是拿哪段数据训的」。

⚠ 帧是**纯 dict / list**，因此天然可 pickle、可跨进程、可直接进 JSONB。估计器对象
**不跨进程回传**——子进程只回传 `dump_fitted()` 的纯 JSON 与 preview，估计器在子进程里
用完即弃（发布时由 `serving.py` 从 `serving_json` 重建）。这条同时消掉了参考仓
「估计器要能 pickle 回来」的一整类失败。

### D13 · 目标列在切分算子上一次性指定

`split_dataset` 的参数里指定 `target_column`，它在输出帧上把那一列的 `role` 打成 `target`、
其余数值列打成 `feature`。下游训练 / 评估算子**从角色读**，自己没有 `target` 参数。

**为什么不选「每个训练器自己配目标列」**：参考仓的训练器除了目标列还各带三个清洗开关，
于是「哪些列进了模型」这个问题的答案散在三个地方，同一条流水线里两个训练器可以配成不同的
特征集而毫无提示——做模型对比时这是致命的。

### D14 · 一份图两种执行语义：`REQUIRES_FIT` / `ENABLED_IN_SERVING`

同一个算子类承担训练与推理两种模式：`ENABLED_IN_SERVING=False` 的（取数、丢缺失行）推理时
整个跳过；`REQUIRES_FIT=True` 的（标准化、填充）训练时把统计量存下来，推理时回灌。
**这套做法解决的是训练 / 线上特征不一致**——用一份代码同时承担两种模式，杜绝了逻辑漂移。
这是参考仓最有价值的一条设计，原样继承。

⚠ 但**不抄它的搬运方式**：参考仓把拟合参数塞进节点的用户配置里（一个下划线开头的私有键），
推理时还要把这个键剔出来才能构造 config。我们用**独立字段**：拟合参数进
`serving_json.steps[i].fitted`，与用户配置 `config` **并列**。

### 5.2 拟合参数必须按**列 key** 建键，绝不按列索引

参考仓最严重的一处静默错误：标准化算子把统计量存成 `{列索引: {mean, std}}`。训练期若该节点
在切分**上游**，它看到的是含标签列的完整表，索引基于完整表；推理期先把请求投影成特征列、
再跳过切分步骤——**列索引完全对不上**，而找不到的索引只 debug 一行就 continue，对错位的
索引照样施加变换。**结果是无异常、无告警的错误预测。**

硬约束（契约测试锁死）：

1. 所有 `dump_fitted()` 的返回值**一律按列 key 建键**，出现整数键即测试红；
2. 每个 `REQUIRES_FIT` 算子的 `serving_json.steps[i]` 里额外存一份 `expected_input_columns`
   （该步骤训练时看到的列 key 与顺序），推理时先断言再执行，把「静默错位」变成
   「显式失败 + 一句原因」。

### 5.3 防泄漏：带拟合的算子只在训练行上算统计量

标准化 / 填充如果在**整帧**上算均值方差，测试集的信息就进了训练——指标虚高而上线崩。

预处理与特征工程位于切分上游时，引擎从图里的
`split_dataset` 节点提取 `{target_column, method, test_ratio, random_state}`，
经 `bind_runtime` 注入到带拟合算子的 `split_plan`；这些算子用**与切分算子同一份切法**
（`operators/frame.py` 里唯一一份 `split_row_indices`）只在未来的训练行上拟合。

切分后的测试分支从同一次切分的训练分支复用拟合参数。运行时按数据路径、端口及生效配置
匹配唯一训练步骤，先执行该训练步骤。找不到唯一来源时，记录失败的测试步骤并停止本次训练。
图仍可保存和校验，执行过程不会改写图。

配套图校验两条：带拟合算子下游**至多一个**切分；带拟合算子与切分之间**禁止**
`CHANGES_ROW_COUNT` 的算子（行数一变，同一份切法算出的训练行就错位了）。

### 5.4 参数 schema 的声明规范

`CONFIG_MODEL` 是 pydantic v2 模型，`model_json_schema()` 的结果直接驱动前端表单：

- `Field(default=…, title="中文标签", description="中文说明", ge=…, le=…)`；
- 枚举用 `Literal[...]`，前端渲染下拉。⚠ **取值集合写在 description 里而字段是裸 `str`**
  的，schema 上没有 enum，前端会渲染成自由文本框，用户能敲出合法值之外的东西、要等后端
  422 才知道。这一类由契约测试扫描拦下；
- **列引用是一等类型**：字段带 `x-dt-widget: column`，前端据此渲染列选择器；
  **保存期**的图校验据此检查该列在上游帧里真的存在——参考仓没有这一步，列名打错要等运行时；
- 台账引用带 `x-dt-widget: table`，时间点带 `x-dt-widget: moment`（相对档如 `-90d` 与
  绝对时刻**两种写法都要保留**：相对时间让流水线导出到别的环境仍然有意义）；
- properties 按字段定义顺序输出。

⚠ schema **只在出 API 时现取，不落库**。参考仓存 DB 一份、出 API 一份，两份字段顺序不一致。

### 5.5 首期算子清单

**P0 = 本轮必须有**（五类各一个，能跑通一条线性回归全链路）。

| 类别 | code | 名称 | 关键参数 | fit? | serving? |
| ---------- | -------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------- | -------- |
| source | `ledger_source` | 台账取数 | `table_code` / `columns[]` / `since` `until`（绝对或相对）/ `row_source` / `row_limit` / `should_drop_empty_columns` | 否 | **否** |
| preprocess | `fill_missing` | 填缺失 | `strategy`（mean/median/constant）/ `columns[]` / `value` / `on_all_null`（error/skip） | **是** | 是 |
| feature | `standardize` | 标准化 | `method`（zscore/minmax）/ `columns[]` / `on_constant_column`（error/skip） | **是** | 是 |
| model | `split_dataset` | 训练 / 测试切分 | `target_column` / `method`（time_order/random）/ `test_ratio` / `random_state` / `min_test_rows` | 否 | **否** |
| model | `linear_regression` | 线性回归 | `use_intercept` / `regularization`（none/ridge）/ `ridge_alpha` | 否（拟合结果即模型） | 是 |
| evaluate | `regression_metrics` | 回归评估 | `residual_bins` / `max_scatter_points` | 否 | **否** |

`split_dataset` **默认 `time_order`**——台账数据是时序的，随机切分会让未来数据泄漏进训练集，
指标虚高而线上崩，这是工业时序场景最常见的一类错。界面上选 `random` 时给一条明确警告。
它输出的 `feature_keys` 同时是**模型对外的输入契约**。

`regression_metrics` 输出 R² / RMSE / MAE / MAPE / 最大误差，外加**真实值-预测值对**
（有上限，供散点图）与**残差直方图**（分桶计数，供可视化）。

岭回归是 `linear_regression` 的一个参数而不是另一个算子：算法与最小二乘同一份闭式解，
差别只在 `(XᵀX + αI)` 这一项，**截距不参与惩罚**；拆成两个算子会让拟合参数、可服务表示与
打分路径各多出一份同源实现。

#### 下一轮的扩容位（结构上已经留好，加类即可）

| 类别 | 候选 |
| ---------- | ----------------------------------------------------------------------------------------- |
| source | `ledger_join`（多台账按时间对齐） |
| preprocess | `cast_type` / `drop_missing` / `clip_outlier` / `resample` / `filter_rows` |
| feature | `time_feature` / `one_hot` / `lag_feature` / `rolling_feature` / `select_feature` / `pca` |
| model | `lasso` / `logistic_regression` / `random_forest_regressor`（通道 B） / `kmeans` |
| evaluate | `classification_metrics` / `residual_analysis` / `feature_importance` / `cross_validate` |

⚠ `SERVING_NEEDS_WINDOW=True` 的算子（滞后 / 滚动）会让整条流水线**不可服务**（§7.6）。
参考仓完全没拦这一类：它的滞后特征推理时会用请求内的数据重算滞后，行数不足时结果是错的
且不报任何错。

### 5.6 注册机制

`@register_operator` 装饰器登记进进程内单例注册表；`operators/__init__.py` 用**显式 import
清单**触发登记，按类别分段。**不自动扫包**——自动扫包会让「装了一个包就多出几个算子」，
而算子清单是要被契约测试逐条断言的。

**重名不许静默覆盖**：`register` 遇到重复 CODE **抛错**。参考仓是 warning 后覆盖，
加算子时打错 id 会悄悄顶掉别的算子且 CI 全绿。

### D15 · 算子元信息不落库；`GET /operators` 现取，**必须吐完整 spec**

**为什么不建算子表**：图存 JSONB，节点里存的是 code 字符串，不需要外键。而落库的代价是
schema 有两份（DB 一份、代码一份），只要有一处不同步就出现「界面上的表单和实际参数对不上」。

**`spec()` 必须完整出 API。** 参考仓的目录只吐参数 schema，端口一个都没暴露，
**前端画布拿不到任何端口信息，只能自己硬编码一份端口拓扑**。这是那仓最影响建模页落地的一条
缺口。而且这份目录还是将来喂给大模型的同一份——一份目录两个消费者。

```jsonc
GET /api/v1/platform/modeling-operators
[{
  "code": "standardize", "name": "标准化", "description": "…",
  "category": "feature", "spec_version": "1.1", "icon": "workflow",
  "inputs":  [{ "name": "frame", "contract": "frame@v1", "label": "输入", "is_required": true }],
  "outputs": [{ "name": "frame", "contract": "frame@v1", "label": "输出" }],
  "config_schema": { /* CONFIG_MODEL 的 JSON Schema，字段按定义顺序 */ },
  "fit_required": true, "serving_enabled": true, "serving_window_required": false
}]
```

### 5.7 第三方依赖

`numpy` 与 `scikit-learn` **已在 platform-server 的依赖里**（`ac_model` 在用），本轮
**不新增任何 Python 依赖**。特别地**不引 pandas**：六个 P0 算子的取数 / 清洗 / 特征全用 numpy
就够，引进来是一个没有调用点的依赖 + 40 MB 镜像。等第一个真正需要它的算子（重采样 / 分组）
落地时再评估。

⚠ 规矩：**所有依赖显式声明；缺依赖时启动即失败，不做静默降级。** 参考仓有两条依赖靠
`try/except` 静默降级（缺 optuna 时贝叶斯搜索悄悄变成随机搜索）。

---

### 5.8 预测后处理

`postprocess` 大类修整模型算出的预测值，例如「小于 0 时等于 0」。决策见
[平台 ADR-0011](../server/services/platform-server/docs/adr/0011-预测后处理作为推理链上模型之后的步骤.md)。

| code | 名称 | 参数 | 默认行为 |
| -------------------- | ------------ | ------------------------------ | ------------------- |
| `clamp_prediction` | 预测限幅 | `lower` / `upper`（可留空一端） | 小于 0 时取 0 |
| `replace_prediction` | 预测条件替换 | `op` / `threshold` / `value` | 小于 0 时取 0 |
| `round_prediction` | 预测取整 | `decimals` / `mode` | 四舍五入到整数 |

- 接法：回归模型的「测试打分」→ 后处理 → 回归评估。多个后处理首尾串联，按连线顺序执行。
- 训练时改写打分帧的 `y_pred`，推理时改写模型算出的数，两边走同一个 `adjust_rows`。
  评估接在后处理之后，指标才是处理后的预测值。
- 发布时后处理步冻结进 `serving_json.steps`，排在模型步之后，单行预测、整批重算、
  公式 `PREDICT`、开放接口全部生效；模型签名的 `postprocess` 只做展示。
- 改规则要重新训练并发布新版本：模型版本计算行为不可变，存量版本不受影响。
- 空值与 NaN 原样放过，不把「算不出来」改成一个看着正常的数。
- 保存期图校验拒绝两种接法：源头不是回归模型的打分口（分类、异常检测、规则计算、普通帧）、
  同一个打分口分叉出两条后处理。

## 6. 执行引擎

### 6.1 全景

```
POST /api/v1/platform/modeling-pipelines/{id}:run          （api 角色）
  ├─ 图校验（与保存同一份实现）
  ├─ 建 modeling_runs 行（status=pending，冻结 graph_snapshot）
  │    └─ 部分唯一索引挡住并发第二次发起 → 409（D17）
  ├─ 同一事务提交后投队列 modeling:runs
  └─ 202 返回 {run_id}

worker 角色的消费循环（照 ac_model_worker 同构）
  ├─ 认领滞留的 → 取新的 → 逐条处理，确认只在处理走完之后
  ├─ status → running，写 started_at
  ├─ 拓扑排序（Kahn）
  └─ 逐节点：
       ├─ 从上下文按 (from_node, from_port) 取输入
       ├─ 提交给进程池 → 子进程跑算子并生成单份预算内的端口摘要
       ├─ 收结果 → 核对本次运行的摘要总预算 → 写 modeling_node_runs（每节点一次提交）
       ├─ 写 run.heartbeat_at
       └─ 读 run.cancel_requested，置位则收摊
  └─ 终态：succeeded / failed / cancelled

GET  /modeling-runs/{id}            ← 前端 1 秒轮询：run 行 + 节点状态列表（不含 preview）
GET  /modeling-runs/{id}/nodes/{nid} ← 单节点，含 preview（懒加载）
POST /modeling-runs/{id}:cancel      ← 置 cancel_requested + status=cancelling
```

### D16 · 执行跑在 `ROLE=worker`，经 Redis Stream 领活

**为什么不在 API 进程里起后台协程**（参考仓的做法）：客户端断连或副本重启 = 运行中断且无人
知道；sklearn 的内存与 BLAS 线程会在 API worker 里累积并与事件循环抢核；而本仓已经有一条
跑通的同款链路（`ac_model` 的训练消费者 + `TrainerPool`），照它做零新范式。

**为什么不挂单活租约**：租约门控的是**全局单例循环**（采集器、发布器、归档器）。一次训练是
用户触发的一次性任务，跑在哪个 worker 上都对；同一条流水线的并发由 D17 的数据库不变量保证。

**为什么不新开 WS 主题**：主题协议当前是「大屏 / 采集」两族，加一族要动边缘网关的订阅路由
与鉴权。建模页是**单用户、单页面、短时任务**，1 秒轮询足够，且轮询天然跨副本正确
（状态在库里，不在发起副本的内存里）。这与「大屏取数统一走 WS」不矛盾——那条约束的是大屏
**运行态**的数据面。

### D23 · 进度的唯一真源是 `modeling_node_runs`，不另设 Redis 进度键

worker 每跑完一个节点提交一次，前端轮询读库即可拼出完整进度。

**为什么不写 Redis 进度**：那会有两份真相——键过期后要回落读库拼出「同一形状」，而两条拼装
路径迟早漂移。节点表本来就必须存在（D7），再多一份缓存是纯负债。代价是每秒一次轻查询，
按运行数量级（个位数并发）可以忽略。

### D17 的补充 · 跑飞的运行怎么解锁

| 情形 | 谁发现 | 怎么落 |
| ----------------------------- | -------------------------------------------------- | ----------------------------- |
| worker 处理中崩溃 / 被强杀 | 队列的 `claim_stale` 把消息重投给别的消费者 | 见 D25 |
| worker 关停宽限期到点还没跑完 | 同上（drain 超时不确认） | 见 D25 |
| 编排抛异常（产物写不进存储等） | `execute_run` 当场捕获 | 落 `failed`，给出可读原因 |
| 终态本身写不进库（数据库不可用） | 消息不确认，`claim_stale` 重投；心跳新鲜期内判 busy | 心跳陈旧后落 `failed`，原因「执行中断」，最坏约 `stale_after_s` |
| 消息整个丢了（Redis 被清） | 保留期清理循环扫 `heartbeat_at` 陈旧且非终态的 run | 落 `failed`，原因「执行中断」 |

### D25 · 原子认领，重复投递不重复训练

消费者以数据库行锁原子完成 pending → running 认领，状态、尝试次数和开始时间在同一事务保存。
同一训练的重复消息如果对应终态或仍在健康执行，则直接确认并跳过，不把另一 worker 的正常执行
标为失败，不再执行节点。长期失联的运行由既有心跳过期清理收敛为失败；结果不明时不自动重放训练。

定时训练的 pending 消息补偿可能与原投递同时到达，Redis 的 consumer group 不能替代训练身份的
数据库执行栅栏。每次训练仍保留独立快照和模型，重新训练必须新建一次运行。
worker 崩溃后可能需要用户查看失败原因再重新训练；不能以重试掩盖未知执行结果。

### D18 · 失败即停，不做断点续跑

任一节点抛错 → 该节点落 `failed` + traceback，其余未执行节点显式落 `skipped`，run 落 `failed`。
不重试、不跳过、不续跑。

节点级的 `skipped` 必须**显式落库**而不是留空——留空的话界面分不清「没跑」与「记录丢了」。

**例外：编排失败**（取数阶段意外异常、产物或节点行写不进去）。此时 run 落 `failed`，原因在
运行级 `error_text`；已落库的节点保持原样，出错节点及其后续节点**没有节点行**。这一层失败时
数据库或存储本身往往不可用，补写同样落不上，而运行级原因已经足够区分「记录丢了」。

**为什么不做续跑**：续跑要求每个节点的输出落成可寻址产物 + 一套失效判定（上游参数变了产物
就得作废）。这是一个独立的、不小的子系统。参考仓号称有产物文件，但**没有任何代码把它读回来
当输入**——它的"续跑"是不存在的。我们不假装有。

### 6.2 状态机

```
   POST :run ─▶ pending ─(worker 领走)─▶ running ─┬─ 全部节点成功 ─▶ succeeded
                                                  ├─ 任一节点抛错 ─▶ failed
                                                  └─ 取消旗标置位 ─▶ cancelling ─▶ cancelled
```

⚠ **`pending` 不是死枚举。** 今天它的窗口是「投队列到 worker 领走」这一小段，但它是状态机
里唯一承认「已受理、尚未开跑」的格子。参考仓把它做成死枚举（run 一创建就是 RUNNING），
于是「队列积压」与「正在跑」在界面上分不开。

⚠ **取消要有 `cancelling` 中间态。** 参考仓的取消把 DB 状态**立刻**写成终态并把这个终态兼作
取消旗标，于是存在一段「状态显示已取消、节点其实还在子进程里跑」的窗口。我们多一格，
代价是状态机多一个值，收益是状态不撒谎。取消在**下一个节点边界**生效。

**超时**：每节点的超时可配（运行参数，默认 300 秒），**不硬编码**，从拿到执行槽起算，排队时间不计入。参考仓硬编码 300 秒且
不可配置。⚠ 超时掐断的只是等待，拟合还在子进程里烧——必须**杀进程换池**
（`TrainerPool.recycle()` 的同款做法），否则单工池被僵尸拟合占着，下一次运行永远排不上。

### D17b · 节点跑在进程池子进程里 —— 资源隔离，**不是**沙箱

收益两条：(a) sklearn / numpy 的内存不在 worker 的事件循环进程里累积；(b) BLAS 线程不与
消费循环抢核（**线程池救不了 GIL**，这是本仓 `code-style-python.md` 的硬规矩）。

⚠ **必须写清楚：子进程不是沙箱。** 用它是为了资源隔离，不是为了跑不可信代码——不可信代码
根本不进来（§9.3）。不写清楚的话，将来一定有人以「反正有子进程」为由加一个自定义代码算子。

⚠ 子进程的隐性约束：算子输入输出必须可 pickle。帧是纯 dict / list，天然可以；**估计器对象
不跨进程回传**（D12 的 ⚠）。

### 6.3 中间结果：产生

每个节点执行完，子进程对它的**每一个输出端口**生成并压缩一份 preview（`services/preview.py`），
按契约分派：

| 契约 | preview 形状 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frame@v1` | `{kind:"frame", shape:{rows,cols}, columns:[{key,name,dtype,role,null_ratio,n_unique,min,max,mean,p50,coerce_failed}], head:[[…]], index_head:[…], rows_truncated, cols_truncated}` |
| `model@v1` | `{kind:"model", algo, task, hyper_params:{…}, feature_keys:[…], target_key, servable, unservable_reason}` |
| `metrics@v1` | `{kind:"metrics", task, metrics:{…}, curves:{y_true_y_pred:{head,truncated}, residual_hist:{bins,counts}}}` |

⚠ **行截断与列截断各有各的标志位。** 参考仓（与本设计的参考实现第一版）对列截断如实置位、
对行却不置：几万行的帧只留 200 行而界面无从区分「本来就这么少」与「被切了」。

### D19 · 摘要进库必须有硬上限

常量集中在 `services/preview.py` 一处，界面如实标注被截断：

- `PREVIEW_ROWS = 200`、`PREVIEW_COLS = 60`；
- 序列化后 `PREVIEW_MAX_BYTES = 256 KiB`，超了逐级降到 50 行、20 行；
- 仍超则只保留形状 + 列统计，`preview_truncated=true`；
- 单次运行全部 preview 合计 `RUN_PREVIEW_MAX_BYTES = 8 MiB`，超了之后的节点只留统计。

**为什么必须有上限**：参考仓把**完整行矩阵**写进一个累积的 JSON 文件，且**每个节点后重写
一次整个文件**。N 个节点 = O(N²) 字节写入；10 万行 × 20 列 × 8 个节点 = 单次运行几个 GB。
更糟的是详情接口把整个文件读进内存——建模页一打开详情就把服务端内存打爆。

**全量帧落盘本轮不做**：200 行 + 每列统计已经完整满足「看到中间结果，便于分析」这条诉求；
而全量落盘会立刻带来格式（parquet → 新依赖）、保留期、多副本共享三个问题。

### 6.4 中间结果：读回

按 node 懒加载，不一次返回整包。⚠ 读不到就 404 + 明确 message，**绝不静默返回空**——
参考仓读失败时一律返回 None（吞掉异常），中间结果丢了用户看到的是「没有详情」而不是错误。

### 6.5 清理

| 对象 | 策略 | 触发 |
| ---------------------------------- | ------------------------------------------------------------------------- | ---------------------------------- |
| `modeling_node_runs`（含 preview） | 每条流水线保留最近 `N=20` 次运行的节点级明细，更老的删节点行、保留 run 行 | 每次运行结束时对该流水线做一次收敛 |
| `modeling_runs` | 保留 `M=90` 天 | worker 的保留期清理循环 |
| **模型版本** | **不受运行保留期约束** | 只能显式删除，且有绑定时 409 |

⚠ 模型版本的 `run_id` 是 `ON DELETE RESTRICT`——被发布过的运行**删不掉**，所以运行清理必须
先跳过它们。这条要显式写、显式测。

**为什么保留期从第一天就设计**：参考仓**零清理**——删工作流只做数据库级联，产物目录永久残留。
本仓已有成熟的保留期口径（点位归档、台账清理），建模产物纳入同一套。

### 6.6 运行参数

新增一组 `modeling` 进运行参数登记表：

| 键 | 默认 | 档位 | 说明 |
| ----------------------- | ------ | ---- | ---------------------------------------------------- |
| `NODE_TIMEOUT_S` | 300 | 即时 | 单节点超时 |
| `MAX_SOURCE_ROWS` | 200000 | 即时 | 单次取数行上限（与台账 `MAX_RECOMPUTE_ROWS` 同量级） |
| `RUN_KEEP_PER_PIPELINE` | 20 | 即时 | 每条流水线保留几次运行的节点明细 |
| `RUN_RETENTION_DAYS` | 90 | 即时 | 运行记录保留天数 |
| `STALE_RUN_MINUTES` | 30 | 即时 | 心跳陈旧多久判「执行中断」 |

⚠ **运行参数每次现取，绝不赋给模块级变量或 `self.xxx`**——本仓已有一条闸门盯着，
且运行期无症状（覆盖值一换就静默用过期配置）。

---

## 7. 与台账公式对接：模型当公式用

这是「后期把建好的模型当公式配到台账中」这条诉求的落点，也是本模块存在的理由。

### 7.1 全景

```
建模侧                                     台账侧（apps/dataset）
──────────────────────────────────────────────────────────────────────────
成功运行 ──发布──▶ modeling_model_versions
                        │
                   modeling_bindings（fx_code ⇄ 版本 + 形参映射）
                        │
   ModelingAnalysisProvider（实现台账的 AnalysisProvider ABC）
                        ▲
                        │ register_provider("modeling", …)   ← app.py / worker.py 装配
                        │
        apps/dataset/services/analysis_provider.py  的 _PROVIDERS
                        │
        record_history.load_models(plan.model_refs)   ← 一次重算一次加载
                        │  {code: 已编译的可调用对象 | 失败原因}
                        ▼
        build_externals →  externals[("model", code)]
                        ▼
        evaluator._call → PREDICT('能耗预测', {温度}, {负荷}) → 同步纯计算
                        ▼
        台账公式列  @能耗预测({温度}, {负荷})   （公式库条目，体是上面那句）
```

### D26 · 模型以「已编译的可调用对象」进求值上下文，**不是**逐行请求批处理

参考仓的做法是：求值前把 `|模型数| × |行数|` 个「预测请求」全部物化成对象，整批扔给 provider，
套一个 15 秒总超时，超时整批降级。20 万行 × 3 个模型 = 60 万个对象同时驻留内存，且没有分片。

本仓的公式引擎本来就有一套**取数相位**机制（`build_externals`）：`PREV` / 时间窗 / 整列聚合 /
跨表引用都是「求值前预先取好放进 `externals`，求值器本身纯同步无 IO」。模型是同一类东西——
只不过预取的不是"值"，而是**一份模型定义**：

```python
externals[("model", "能耗预测")] = <一个 predict(args) -> float | None 的纯计算对象>
```

一次重算只加载一次（模型版本不可变，进程内 LRU 命中后零 IO），每行求值就是一次点乘。
由此得到三条参考仓拿不到的性质：

1. **没有整批超时这个概念**，因此也没有「整批降级」这种全有全无的失败模式；
2. **`PREDICT` 的实参可以是任意表达式，含公式列**。参考仓必须禁止「AI 列的实参是公式列」
   （它的分析取数发生在公式求值**之前**，放行会拿到上一轮的陈值且不报错）。我们的实参在
   **行内**求值，依赖图天然把被引用的公式列排在前面——这条限制在本设计里不存在；
3. 求值器仍然是**纯同步、零 fixture 可单测**的，这是台账公式子系统最值钱的性质，不能破。

⚠ 硬约束写进算子契约：**可服务算子的推理路径不许有任何 I/O**（无 HTTP、无文件、无逐行
DB 查询）。加载阶段允许查库，求值阶段一次都不许。由契约测试扫描锁死。

### 7.2 台账侧要加的东西（**这是本轮唯一改动台账的地方**）

| 位置 | 加什么 | 为什么是这里 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `formula/refs.py` | 第六类引用 `ModelRef(code)`，进 `FormulaDeps.model` 与 `to_json` | 五类引用的连边规则各不相同，模型引用**不连边**（它不读别的行） |
| `formula/analysis.py`（新） | `AnalysisModel` 协议（**同步** `predict(args) -> float \| None`）与 `AnalysisUnavailable(reason)` | 求值器只认这个协议，不认识建模的任何概念 |
| `formula/tokens.py` / `parser.py` | `PREDICT` 进函数白名单；**第一个实参必须是字符串字面量**（与 `PREV` 的期数、时间窗字面量同一类"该位置必须是字面量"的既有能力） | 模型标识要在**解析期**就能拿到，才能建预取键 |
| `formula/context.py` | `HistoryCache.models`；`build_externals` 按 `deps.model` 建 `("model", code)` 键 | 取数相位的唯一装配处 |
| `formula/evaluator.py` | `_call` 加一条 `PREDICT` 分支：取出模型对象、逐个求值实参、同步调用 | 与 `_history_key` 三族并列 |
| `services/analysis_provider.py`（新） | `AnalysisProvider` ABC + 进程内注册表 + `register_provider` | ABC 反转的落点。**台账编译期不认识 modeling** |
| `services/record_history.py` | `load_models(codes)`：按 provider 分组、一次批量加载 | 与 `load_history` / `load_whole_stats` 并列，是同一层的第四个加载器 |
| `services/record_compute.py` | 把 `load_models` 接进相位装配，**两条路径都要接** | 见下方的 ⚠ |

⚠ **`ComputePlan` 上必须同步加一个 `model_refs` 派生属性。** 取数层是照着
`prev_refs` / `window_refs` / `whole_refs` / `external_refs` / `needs_history` 这组派生属性
决定装哪些相位的；不加的话新引用在两条路径上都**静默读不到东西**——而
`ExternalsNotPrefetched` 那道守卫只在「键建了但没填」时才响，**键压根没建是不响的**。

⚠ **相位装配有两条路径，形状不同，漏一条的症状是「单行试算对、全表重算全空」。**
单行走 `compute_row`（`load_history` 一把取齐）；批量走 `_run_passes`（批级预取一次）+
`_one_pass`（每趟一次）+ `_cache_of`（靠内存里滚动的 `series` 供 `PREV` 与窗口用）。
模型定义是整批共用的一份，两条路径各接一处即可，但**必须各接一处**。

⚠ **失败要落到 `compute_error` 那一列**（`dataset_records.compute_error`，JSONB
`{列key: 原因}`，整行无错时是 `null` 而不是空字典）。同一个 key 会**同时**出现在
`computed[key] = null` 与 `compute_error[key] = 原因` 两处——光看 `computed` 分不出
「这一格本来就是空」与「这一格算挂了」。

⚠ **`FormulaLibrary` 是快照不是活查询**，同一条纪律适用于模型：**一批算完之前不许换版本**，
否则同一批数据按两套口径算出来，且没有任何症状。模型版本不可变（D8）让这条天然成立。

⚠ **`dataset_formulas` 表一列不加、一条 CHECK 不改。** 模型调用是一个**函数**，不是一种新的
库条目类型。用户在公式库里建的仍然是一条普通条目：

```
标识：能耗预测      形参：温度(column)、负荷(column)
公式体：PREDICT('能耗预测', {温度}, {负荷})
```

台账列里写 `@能耗预测({环境温度}, {瞬时负荷})` 即可。**这是本设计相对参考仓最省的一处**：
零迁移、零表结构变更，且「模型」在公式库里与其它公式长得一模一样，不需要用户理解两套概念。

### 7.3 `serving_json` 的形状

```jsonc
{
  "format_version": "1.0",
  "task": "regression",
  "input_columns": ["温度", "负荷"],        // = feature_keys，对外输入契约
  "steps": [
    {
      "node_id": "…",
      "operator": "fill_missing",
      "config": { "strategy": "mean" },
      "fitted": { "温度": 22.4 },                      // ← 按列 key 建键（§5.2）
      "expected_input_columns": ["温度", "负荷"],
    }, // ← 推理前先断言
    {
      "node_id": "…",
      "operator": "standardize",
      "config": { "method": "zscore" },
      "fitted": {
        "温度": { "mean": 22.4, "std": 3.1 },
        "负荷": { "mean": 480.0, "std": 55.2 },
      },
      "expected_input_columns": ["温度", "负荷"],
    },
    {
      "node_id": "…",
      "operator": "linear_regression",
      "config": { "fit_intercept": true },
      "fitted": { "coef": { "温度": -1.83, "负荷": 0.94 }, "intercept": 12.5 },
      "expected_input_columns": ["温度", "负荷"],
    },
  ],
}
```

`steps` 按训练时的拓扑序保存可执行的预测步骤。发布沿用训练图顺序中的首个建模节点，
取它的祖先、模型本身以及从该模型打分口串接的后处理，并保留其中
`ENABLED_IN_SERVING=True` 的节点。已有版本继续执行各自冻结的步骤；要让现有部署
采用收窄后的预测路径，需要重新训练发布并显式切换版本。监督模型的发布沿训练输入端口取
上游步骤，测试输入用于评估。
`fitted` 与用户配置 `config` **并列而不是混在一起**。

⚠ **常量列会让发布失败，这是好事，但错误必须在发布时报，不能在推理时报。** 参考仓的标准化
算子训练期对常量列算出 `std=0` 并存下（训练成功），推理期的校验器遇到 `std <= 0` 直接抛
——**校验器比生成器严格**，于是模型训出来了、上线才炸。规矩：`dump_fitted()` 与
`validate_fitted()` 的严格度必须对齐，且发布时对 `serving_json` 跑一遍完整的校验链。

### 7.4 形参 → 特征列的映射

`PREDICT` 在求值时只看得见**位置**（第 2 个实参、第 3 个实参……），看不见形参名。
所以绑定必须显式记下「第 i 个实参供给哪个特征」：

```jsonc
"param_map_json": [ {"param": "温度", "feature": "温度"},
                    {"param": "负荷", "feature": "负荷"} ]
```

**绑定流程**（`POST /modeling-bindings`，入参 `{fx_code, model_version_id}`）：

1. 读公式库条目，要求存在且启用；
2. 要求它的形参**全部是 `kind='column'`**（value 形参进不了特征矩阵）；
3. 要求形参个数 == `len(feature_keys)`；
4. **按位置**生成 `param_map_json`，并把形参名集合快照进 `param_names_snapshot`；
5. 回执把映射逐条列出来给人确认（`形参「温度」→ 特征「温度」`），界面上允许调整顺序后再确认。

**为什么按位置而不是按名字**：调用点写的是台账列名、形参名是公式条目上的标签、特征名是训练时
的列 key ——三者可以完全不同（同一个模型可能被两张台账用，两张表的列名不一样）。位置是唯一
在三者之间稳定的东西。名字只用于展示与二次确认。

**建公式条目的动作不属于本模块**：它在公式库页做（`dataset:manage`），本模块只做绑定
（`modeling:publish`）。两个码分属两个页面，各管各的一半。

### 7.5 对不上时怎么降级 —— 一格一个原因，不静默算空

| 情形 | 求值结果 | 用户看到 |
| -------------------------- | ------------------------------------------------ | -------------------------------------- |
| 该 code 没有绑定 | `AnalysisUnavailable` | 该格空 + `compute_error`「模型未绑定」 |
| 绑定被停用 | 同上 | 「模型绑定已停用」 |
| 模型版本不可服务 | 同上 | 「该模型版本不可上线：<原因>」 |
| 实参个数与特征数不符 | 同上 | 「模型需要 N 个实参，这里给了 M 个」 |
| 某个实参是空 | 走 `fill_missing` 的拟合值；没有填充步骤则该格空 | 「输入缺失且模型未配置填充」 |
| 公式条目被删（绑定成孤儿） | 同上 | 绑定列表页标 `orphaned` |

⚠ **绝不返回 0，也绝不静默返回空**。这一条是台账「降级要降得让人看得见」那条立论的延续：
用户看到一个毫无解释的空白格时，无从判断是数据没有、模型没接、还是算错了。

**孤儿绑定不做后台对账任务**：绑定列表每次拉取时校验一遍公式条目是否还在，不在就标
`orphaned=true`。这与台账那边「绝不要写任何发现对不上就从上游重拉的对账逻辑」同一口径。

### 7.6 哪些模型不可服务

| 原因 | 判定时机 | 界面提示 |
| ---------------------------------------------------------- | -------------- | ------------------------------------------------------------------------ |
| 模型上游含 `SERVING_NEEDS_WINDOW=True` 的算子（滞后 / 滚动） | 发布时扫图 | 「滞后/滚动特征在单行预测时拿不到历史窗口，本流水线暂不可上线」 |
| 建模算子的 `SERVING_CHANNEL` 是 `binary`（树模型） | 发布时扫图 | 「树模型的拟合参数无法用纯 JSON 表达，暂不可上线」（下一轮开二进制通道） |
| `serving_json` 的校验链没走通 | 发布时实跑一遍 | 具体到哪一步、哪一列 |

不可服务的版本仍然可以看指标、做对比——只是发布按钮禁用并给出原因。

### 7.7 换绑版本要带影响面

`PATCH /modeling-bindings/{id}` 的回执必须带**影响面**：调台账的 `formula_usage` 反查
（真解析，含间接引用）拿到「哪些台账的哪些列引用了这条公式条目」，逐条列出，并给一句
「这些台账需要重算才会按新版本出数」。

**重算本身不在这里做**：用户拿着影响面去台账页发起重算。批量重算是 `dataset:backfill` 档位的
权限——大批量改写历史行且吃数据库，不该被 `modeling:publish` 顺带授予。

### 7.8 provider 的加载注意事项

⚠ **一次 `load` 里会混着不同模型的 code**，provider 必须自己按 code 分派。
⚠ **`deps.model` 是 `set`**，跨进程迭代顺序随 `PYTHONHASHSEED` 变化；按下标做缓存 / 日志 /
分片会踩坑。结果按 code 建键，与顺序无关。
⚠ **单行写 = 一次加载**：人工修正、逐行录入、撤销修正各触发一次重算，批量大小恒为 1。
所以 provider 的**每次固定开销**（查绑定的那次 SELECT）必须小，且版本内容必须走进程内缓存
（版本不可变，缓存无需失效机制）。

---

## 8. 前端

### 8.1 页面结构

| 路由 | 名称 | 版式 | 权限 |
| ------------------------------------------ | ---------------------------- | ----------------------------- | --------------- |
| `/modeling/pipelines`                      | 工作流（默认入口）           | 铺满可用宽度，表格 / 卡片双档 | `modeling:view` |
| `/modeling/pipelines/:pipelineId` | 建模画布 | 满屏 | `modeling:view` |
| `/modeling/pipelines/:pipelineId?run_id=…` | 运行回看（同一组件，只读态） | 同上 | `modeling:view` |
| `/modeling/models`                         | 训练模型与公式               | 满屏表格                      | `modeling:view` |
| `/modeling/runs`                           | 训练记录                     | 跨工作流的训练状态与发布入口  | `modeling:view` |
| `/modeling/services`                       | 已发布模型                   | 当前版本、账号配额与调用统计  | `modeling:view` |
| `/modeling/integration` | 兼容接入说明地址 | 不设侧栏菜单，调用说明从已发布模型打开 | `modeling:view` |
| `/modeling/templates`                      | 工作流模板                   | 快捷创建独立可编辑工作流      | `modeling:view` |
| `/modeling/instances` | 接入实例 | 快捷创建的独立模型列表 | `modeling:view` |
| `/modeling/instances/:instanceId` | 实例配置 | 集中配置、训练和部署验证 | `modeling:view` |

工作台通过用途筛选和说明预览选择设计模板，默认生成可修改的编码；创建成功后直接打开
返回的流水线画布。画布首次挂载时适应整张图，保存、运行保持为主操作；
流程图工作栏提供显式“自动整理”，按数据流分层排布并适应整图，仅提交位置变化且支持一步撤销。
历史回看、空图禁用整理。撤销、重做、
选中节点配置、历史回看和模板发布放在辅助工作栏。运行记录、模型版本与部署服务返回
工作流列表；历史实例路由保留兼容入口。

各主要工作面使用独立路由和侧栏入口，不设置建模页内标签导航；模板选择放在新建弹窗，第三方接入不占菜单。
工作流表格和卡片共用主操作与更多操作，卡片将名称、说明、数据来源与更新时间分区，操作置于底部。
带标签的搜索或筛选字段通过控件的 actions 插槽对齐按钮；按钮、卡片、列表与状态提示复用 `@dt/ui`。
模板选择、列表列宽和画布工具栏需在 1280×720 与 1440×900 下保持可用，支持深浅主题。

⚠ 落地时列表路径带上了资源段（`/modeling/pipelines` 而不是 `/modeling`）：模型库
与流水线是**平级**的两种资源，让前者去当后者的子路径会读成「模型属于某条流水线」，
而一个版本一旦发布就脱离了产它的那条流水线。

工作流页的文件夹树由用户维护，支持新建子文件夹、重命名、展开收起及删除空文件夹。
工作流可以单条或批量移动到文件夹，也可以移回未归类。当前文件夹只浏览直属工作流，
名称和编码按当前范围在服务端检索和分页。文件夹只记录归类，移动沿用工作流身份，
训练记录、模型版本、发布入口和空调预测绑定随原身份解析。读取使用 `modeling:view`，
写入使用 `modeling:manage`。新建和导入工作流时可指定目标文件夹。

模型版本页支持新建、重命名文件夹和移动模型版本。文件夹用于整理训练版本和规则版本，
按文件夹及未归类筛选先于分页，存量版本默认未归类。移动版本只修改分类元数据，
发布端点和公式仍按原版本身份解析。读取使用 `modeling:view`，写入使用 `modeling:publish`。

目录形态按本仓约定：一个路由一个目录，主组件固定 `index.vue`，私有组件只放 `components/`
（只 `.vue`），脚本只放 `scripts/`（只 `.ts`，组合式函数与纯逻辑同一个文件夹），
页面根目录不许平铺 `.ts`。

```
web/app/src/pages/Modeling/
├── Pipelines/{index.vue, components/, scripts/}
├── Canvas/{index.vue, components/, scripts/}
└── Models/{index.vue, components/, scripts/}
```

左栏导航加一项，插在「数据台账」之后——读作「采 → 建模 → 定口径 → 加工 → 看」。
⚠ 导航项与 router 必须 **import 同一个常量对象**，重抄一份长得一样的字面量会让既有的
导航契约测试红（它用同一性断言，不是深比较）。

⚠ 图标：`DtIcon` 注册表当前 94 个名字里**没有** `workflow` / `flow` / `git-branch`。
要么新增一枚（改 `packages/ui/src/components/DtIcon/registry.ts`，图标契约测试会跟着盯），
要么复用 `network` / `route` / `layers`。**未登记的名字 `DtIcon` 静默不渲染**，
typecheck 与 lint 双双放行——这是本仓已经吃过的亏，只有契约测试拦得住。

### 8.2 画布：自绘，不引入图编辑框架

**沿用 [ADR-0028「2D 编辑画布自绘，不引入图编辑框架」](./adr/0028-2D编辑画布自绘而不引入图编辑框架.md)
的结论**，本模块另出一条 ADR 把它扩到流水线画布上（§11 第 0 期）。判据不是"要不要偷懒"，而是三条：

1. **`as unknown as` 在本仓是红灯**（`web/eslint.config.js` 的 `no-restricted-syntax`：
   「as unknown as 一律打回：它把两次类型检查一起关掉了」）。而 vue-flow 的自定义节点 /
   边组件拿到的是它自己的 `NodeProps` / `EdgeProps`，与自己声明的 props 对不齐，
   社区通行解法正是这个断言。绕开它只剩三条路：给每个自定义组件手写运行时适配层、
   换个说法继续绕过检查、或为一个可以不引入的依赖开一条 eslint 例外——三条都比自绘贵；
2. **本仓已经自绘过一块更难的画布**：2D 孪生编辑器的视口 / 选中 / 吸附 / 指针手势共 916 行，
   还带节点与连线。流水线画布比它简单——没有旋转手柄、没有图元树、没有周长参数端口、
   没有标注双层、没有图元级选中；
3. **不欠框架的版本账**：没有第二套坐标系、没有第二套选中模型，也不会因为框架升级而重新校
   一遍手势。

**自绘的量级**（拆成组合式函数，各自压在 200 行以内）：

| 文件 | 管什么 |
| ------------------------------- | --------------------------------------- |
| `scripts/useCanvasViewport.ts` | 平移、缩放、屏幕↔画布坐标换算、适应视图 |
| `scripts/useCanvasPointer.ts` | 指针手势状态机：拖节点、框选、拖连线 |
| `scripts/useCanvasSelection.ts` | 选中集（单选 / 加选 / 框选） |
| `scripts/useCanvasWiring.ts` | 端口命中、连线预览、连接前置校验 |

节点用绝对定位的 HTML 卡片（要 `text-overflow`、渐变、阴影这些 HTML 能力），
连线用一层 SVG 画贝塞尔，两层按 z 序叠。

**节点卡片**：

- 左侧**每个输入端口一个具名接点**（`data-port` = 端口名），右侧每个输出端口一个。
  ⚠ 参考仓只有一对接点，多输入算子在 UI 上无法区分主表 / 副表，语义只能靠后端按边的
  落库顺序猜。我们的边带端口（D4），画布必须把这件事表达出来；
- 四态染色：待运行 / 运行中 / 成功 / 失败（卡片内嵌一行错误摘要）；
- 右上角**结果按钮只在该节点有结果时出现**，参数按钮常驻。
  左抽屉 = 输入（参数），右抽屉 = 输出（结果），空间隐喻与数据流方向一致——
  用户心智是「想看哪一步就点哪个方块」，零导航成本。

⚠ **运行态染色走 `provide/inject`，不进节点数据**：运行状态每秒换新，混进节点数组会让
拖拽中的位置被每秒重建的数组盖回去。

⚠ **节点 id 用 `getRandomValues` 拼，不用 `crypto.randomUUID`**——后者只在 secure context
存在，本项目是纯 HTTP 内网部署。

⚠ 自绘画布的四条自负责任（2D 孪生那块已经踩过，逐条照抄它的用例）：
一次手势只在 `pointerup` 提交一步撤销（逐帧提交的话撤销键再也按不回上一步）；
拖拽中卸载要补提交一次；把手与选中框按当前倍率反着缩回屏幕上的固定尺寸；
手势期间挂在 `window` 上的 `pointermove` / `pointerup` 与视口的 `ResizeObserver`
**卸载时必须摘掉**。

**连线校验在画布上就做**（连接前置判定）：契约不等 → 拒绝并给一句原因；成环 → 拒绝。
参考仓零前置校验，所有错误都要等运行时才知道，长流水线里一个笔误要跑到那一步才炸。

**保存前整图校验**：调 `POST /modeling-pipelines/{id}:validate`（与保存同一份实现），
问题逐条列出。**运行前自动静默保存，保存失败即中止运行**——杜绝「我改了参数但跑的是旧图」。

⚠ 二期这条**写了但全仓零调用**（端点在、`issues` 状态在、提示条也在，就是没人调），
于是列引用、空台账这类问题只有按下「运行」才由后端拦下，而那条 400 只带一句
「流水线还有问题，先改好再运行」——逐条定位信息在信封的 `details` 里，
而前端的 `describeError` 只取 `message`，用户看到的就是四个字。三条一起才算接上：
**图一改就防抖校验**（400ms，卸载时清定时器 + 作废在飞的那次）、
**问题逐条列出且点得进对应那张卡片**、**运行前再校一次，不通过就不发起**。
⚠ 校验的必须是**请求体里那张图**：端点原本不收请求体、只校验库里那份，而前端一直在
传 `{graph}`——线形对不上，但因为没人调用，两边都没红过。

### 8.2.1 编辑手感：一期跑通之后补的那一轮

一期把画布跑通了，但真上手用会撞上三件事，第二轮逐条补掉。**根因值得记下来**，
因为它们各自都在单元测试里全绿。

**① 「模块连不上线」不是连线代码坏了。** 单测里拉线一直是通的，真实版面上不通，
因为两条几何账：

- 新卡片按 32px 级联落点，而卡片是 224×68——下一张正好盖住上一张的**输出接点**
  （只差 `h/2 = 34 > 32` 这一点点）。除了最后落的那张，其余节点的出口根本点不到，
  而最后那张只连得到自己，于是恒定收到「不能接到自己身上」；
- 接点的命中区只有 10px，比光标热点大不了多少。

对应三条改动：落点由用户决定（拖拽落件）、级联步长放到 40px 且叠放的卡片按
**选中 / 拖动 / 常态**分三层压序、接点用一层 `::after` 把命中区放到 24px 而视觉圆点不变。

**② 松手落在卡片任意位置都算连上。** `dropEndOf` 先认接点，认不出就退到整张卡片，
替用户挑一个**契约相符且还空着**的口（`autoEndOf`）。只认那个圆点的话，十次里落空七次，
而那个表象与「连线根本用不了」无从区分。

**③ 两个方向都能起手。** 从入口反着往回拉也认，`orderEnds` 把两端归一成「出口 → 入口」。
只支持一个方向的话，接第二个输入时得先绕到上游那张卡片上去起手，而两张卡片往往不在同一屏里。

**拉线期间给判定结果染色**：`openPortsOf` 对全图每个口真判一次（不只是比契约，
入口被占与会成环也算），接得住的口放大变绿、接不住的变淡。不这么做的话用户要一路拖过去、
松手才被拒，而那时他已经忘了自己是从哪个口起的手。

**摆放辅助**（几何全在 `scripts/nodeLayout.ts`，纯函数）：

| 能力 | 口径 |
| -------- | -------------------------------------------------------------------------- |
| 吸附 | 拖动中与其余卡片的**前缘 / 中线 / 后缘**比，6px 容差内吸上去并画一条参考线 |
| 对齐 | 六向（左 / 水平居中 / 右 / 上 / 垂直居中 / 下），选中 ≥2 张才有 |
| 等距分布 | 两头不动、**匀间隙不匀中心距**，选中 ≥3 张才亮 |
| 一键整理 | 按拓扑分层重排，层号取**最长路径**；每列在整块版面里居中 |

⚠ 吸附只按选中集里**头一张**卡片算，算出的修正量整批共用：逐张各吸各的会把选中集拆散，
用户拖的是一组、松手却发现它们之间的相对位置变了。

⚠ 层号取最长路径而不是最短：按最短算的话，一个直接连到末端的旁路会把末端拽到很靠前的一层，
边要往回画，读起来像是图接反了。⚠ 分层的轮数必须封顶——连线时挡过成环，但一份从别处导入
或被旧版本存坏的图仍可能带环，不封顶就是整页卡死。

**右键菜单**与**快捷键**共用同一份动作（`useCanvasActions`）。两套实现迟早各自漂移，
而漂移的表现是「菜单能用、快捷键不能用」这种只在某一条路径上出现的怪事。
对齐那一组**只在选中 ≥2 张时才摆出来**：常摆着的话，一张卡片上右键会弹出一列点了没反应的
灰条，而右键菜单正是用户找功能的地方。

**快捷键**：`Delete` 删、`⌘Z`/`⌘⇧Z` 撤销重做、`⌘A` 全选、`⌘C`/`⌘V`/`⌘D` 复制粘贴再制、
方向键微调（`Shift` 走大格）、`F2` 改名、`Enter` 看参数、`Esc` 取消选中。
只读时**只放行不改图的那几个**（取消选中 / 全选 / 复制 / 看参数 / 适应视图）。

**剪贴板走 `localStorage`** 而不是页面内的一个 ref：复制一段子图去另一条流水线里复用，
正是这颗按钮最主要的用处，而换页面就意味着组件已经卸载了。读回来的东西一律**逐项验形**
——存进去的可能是上一个版本写的。⚠ 只搬两端都在选中集里的边：一端在外的边跟过来会凭空多出
一个入口占用，而那个入口上原本的线还在。

**别的补齐**：重做（一期只有撤销）、节点改名（`alias` 字段一期就有、界面上没有入口）、
「适应视图」（一期 `fit` 暴露了但没有任何按钮调用）、缩放工具条、边上的箭头与中点删除键、
空画布时的一句上手提示。

⚠ 滚轮方向一期是反的（`-$event.deltaY` 传进去之后，往前推滚轮反而缩小）。这类错
typecheck 与 lint 都不管，只有一条断言「往前推之后 zoom 变大」拦得住。

### D27 · 摆放几何自己写一份，不复用大屏那套

大屏编辑器的 `features/dashboard/canvasAlign.ts` / `canvasSnap.ts` 是纯函数，看着能直接拿来用。
**没有拿**，理由是数据形状不同而不是懒：

- 那两个模块吃的是 `{x, y, w, h}` —— 大屏节点的宽高**存在文档里**；建模节点只存 `position`，
  尺寸是卡片自己撑出来的、只能**实测**。硬接的话得在每个调用点先造一份假的 w/h；
- 它们还带着大屏的层级语义（`clampRect` 要一个 `design` 边界、对齐只在同父层内成立），
  而建模画布是无边界的单层平面；
- 建模这份只要六向对齐 + 两轴分布 + 边线吸附，`nodeLayout.ts` 187 行装得下，
  比适配层还短。

⚠ 这意味着仓里现在有**三份**同类几何（大屏、2D 孪生、建模）——2D 孪生那份也是各写各的。
这是一处**明知故犯的重复**，记在这里而不是等它自己漂：真要合并，该合的是「一批带 id 的矩形
怎么对齐 / 分布 / 吸附」这一层抽象，落在 `packages/` 而不是任何一个 `features/<某个页面>/` 下。

⚠ 有一条**必须照抄**的教训：吸附容差是**屏幕像素**，用之前要除以当前缩放
（大屏那份的 `SMART_SNAP_SCREEN_PX` 注释写着这一条）。当画布像素用的话，缩到 25% 时它只相当于
1.5 个屏幕像素——吸附等于没了；放到 250% 又变成 15 个，卡片离得老远就被吸走。

### 8.3 参数表单：schema 驱动

用 `config_schema`（pydantic 生成的标准 JSON Schema）→ 控件映射：
`title` → 标签、`description` → `DtHelpTip`、`enum` → `DtSelect`、
`type:number` + `ge/le` → `DtNumberInput`、`type:boolean` → `DtSwitch`、
`items.enum` 数组 → 复选组、`x-dt-widget:"column"` → 列选择器（选项来自上游帧的列）、
`x-dt-widget:"table"` → 台账下拉、`x-dt-widget:"moment"` → 相对档 + 绝对时刻组合控件。

⚠ 参考仓的「schema 驱动」是**废设计**：后端有这个字段、一路透传到前端，但真实做法是 46 个
手写配置组件按 code 硬 switch（那行 import 被注释掉了，注释写着「保留在接口中以便未来扩展，
但当前未使用」）。加一个算子要改四个地方、两个 300+ 行的 switch。别照抄那 46 个文件。

⚠ **给算子参数补 `default` 会改变存量流水线的运行结果**（本仓在大屏模块 schema 上已经吃过
同一个亏）。所以：**保存时把 schema 的 default 物化进 `graph_json` 的 `config`**，
运行期不依赖 default 回填；算子参数的 default 变更等同于算子行为变更，必须升 `SPEC_VERSION`。

⚠ 不要与大屏组件那套 `configSchema` 复用同一个渲染器——两套 schema 的方言不同
（pydantic 的 `Optional[T]` 生成 `anyOf:[{T},{null}]`、`Literal` 生成 `enum`），
混用会在两边各埋一半的特例。

**候选值从哪来**（一期这两处是空的，参数面板因此根本配不动）：

- `x-dt-widget:"table"` 的候选是 `GET /dataset-tables` 的真实清单，按页翻全。下拉**总带
  搜索框**（名称与编码都能搜，不看选项多少）；图里存着却不在清单里的编码仍列为一项并标注，
  免得空着显示「请选择」。
  ⚠ 那条接口归 `dataset:view` 管，而建模是另一套权限码：只有 `modeling:*` 的人会吃 403。
  那时**不能只显示一个空下拉**——空下拉读起来是「一张台账都没建」，而真相是「你看不到」，
  两者的处置完全不同。没有那个码就不发请求、退回手填编码并把原因原话说出来。
  **拉取失败是另一种状态**：给「重试」而不是手填，也不把它说成权限问题。
  ⚠ 这句提示必须**总是**看得见：挂在 `hint` 上会被必填错误顶掉（DtField 只显示其中一条），
  要单独一行。
- `x-dt-widget:"column"` 的候选是**上游那条支路**上的取数节点选的台账的列，
  **再按那些取数节点自己挑的列收窄一次**。
  ⚠ 不是「图里所有取数节点」：一条流水线接两张台账时，另一支的列名会被列进来，
  用户勾了要等运行时才报「这一列不存在」。一期的做法更远——它读的是上游节点
  `config['columns']` 里已经勾中的值，而那个字段留空的语义正是「取全部列」，于是恒为空。
  ⚠ 收窄口径与后端 `graph_walk.known_keys_by_node` **一一对应**：取数挑过列时只剩那几列，
  留空（= 取全部列）时不收窄，两支里有一支留空则整体不收窄。二期漏了这一步，
  现场的表现是「取数必须把列选全，否则显示配置错误」——真相是取数一改窄，下游那个节点
  还留着窄之前勾的列，而报错落在下游、只说「上游没有列 F1」。因此三条一起才算修好：
  候选收窄、**已勾但上游没有的列单列出来并能一键清掉**（直接不画等于把惹祸的东西藏起来）、
  报错点名是哪个参数并列出上游现有哪些列。
  ⚠ 正在配的那个取数节点**自己不算**收窄来源：拿它自己的选择去收窄自己的候选，
  等于一取消勾选就再也勾不回来。
  ⚠ 这个标记同时挂在**单值**字段（切分的「目标列」是一个 `string`）与**数组**字段上，
  一律当多选渲染的话，单值字段会被存成数组——typecheck 与 lint 双双放行，要到后端才报
  「要填一段文字」。按 schema 的 `type` 分派：`string` → 下拉，`array` → 多选。
- `x-dt-widget:"moment"` 是「相对 / 绝对 / 不限」三选一的组合控件；相对写法给常用档下拉
  外加自由输入，写歪了当场标红。

**每一项都能一键回到默认值**：schema 里给了默认的字段，改坏之后用户没有别的路能确认
「原来是多少」，而参数写歪的表现往往是模型指标莫名其妙地差。⚠ 只对**必填且没有默认值**的
字段报「必须填」：有默认值的字段留空是合法的，运行时按默认走。

### 8.4 中间结果与可视化

**落地形态是弹窗不是右抽屉**：`@dt/ui` 里没有 `DtDrawer`，为一个页面单造一个抽屉件
不划算，而这两处要的都是「盖上来看一眼再关掉」。按后端给的 **`kind` 显式派发**：

```
kind = "frame"   → 形状卡 + 列统计 + 分页表
kind = "model"   → 算法 / 超参 kv + 特征列表 + 可服务性徽标（不可服务时带原因）
kind = "metrics" → 指标网格（按阈值染色）+ 真实-预测散点 + 残差直方图 + 明细表
其它 / 未知       → 格式化 JSON（兜底，永不白屏）
```

### D21 · 结果视图按显式 `kind` 派发，不做结构嗅探

参考仓的派发是 duck typing：只要某个字段不是字符串就静默掉进 JSON 视图；后端改一个拼写、
或指标里那几个白名单键一个都没有，视图就悄悄降级，**且没有任何告警**。我们让后端在 preview
里直接给 `kind`，前端做 `Map<kind, Component>` 注册表 + 兜底。加算子只改注册表一项。

**每种结果都是三段式**：统计摘要卡（指标按阈值染色）→ 图 → 分页明细表。
第一屏永远是数字摘要而不是原始表格。

⚠ **`fitted` 是一份拟合参数字典，不是布尔**。一期前端按 `raw['fitted'] === true` 读，
于是每一个训练成功的模型都在界面上喊「这一步还没有训练出模型，下游用不了」，而单测里
那份夹具写的正是 `fitted: false`——一个后端从来不会发出的形状。这类错只有把夹具对齐到
**后端真实产出**才拦得住。

⚠ **「摘要被截断」与「没训练出来」是两回事**：摘要撑爆字节预算时 `preview.py::_stripped`
会把 `fitted` 整个键摘掉，混作一处会让一个跑成功的模型被说成没训出来。判据是**键在不在**，
不是值是不是空。

⚠ **无定义的指标写「无定义」，不写 0**：R² 在整列取值相同时、MAPE 在真值有 0 时都是算不出来的，
一期的读法是把 null 的那几项**整个丢掉**，于是「算不出来」在界面上长得像「没有这个指标」。

**指标染色逐指标定方向**（`scripts/metricBands.ts`）：R² 越大越好、MAPE 越小越好，
用同一套阈值去套的话一个 8% 的 MAPE 会被染成「差」。⚠ MAPE 后端**已经乘过 100**，
阈值按百分数写。⚠ 没有分档口径的指标（MAE / RMSE / 最大误差）一律不染色：
一个 3 是好是坏只有知道那一列的量纲才答得上来，替用户拍一个颜色等于给一个没根据的结论。

**后端一期就算好、前端一期一个都没读**的三样，第二轮补齐：

| 字段 | 补成什么 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `residual_bins` | 残差直方图（自绘 SVG）。看它是为了分辨两种「误差大」：整体偏在一边（有系统性偏差）与两边对称散开（噪声大） |
| `provenance` | 取数溯源：台账编码 + 时间范围 + **触顶告警**。⚠ 取数触顶是「数据根本没进来」，与「摘要只带回前几行」不是一回事——前者意味着模型是在半截数据上训的 |
| `serving_channel` | 可服务性徽标：这一版能不能配到台账公式里去 |

另加**特征权重条**（按 |权重| 排序，零线在正中，正负分色）与**列角色徽标**（目标列 / 特征列）。
⚠ 权重条用 HTML 而不是 SVG：名字与数值要跟着条子对齐、还要能 `text-overflow`，
用 SVG 就得自己算基线与截断。

**卡片上直接印一行结果**（`scripts/nodeHeadline.ts`）：帧给「1,200 行 × 8 列」、
模型给特征个数、评估给前两个指标。都藏在弹窗里的话，用户想比较两步之间行数掉了多少，
得把两个弹窗轮流开关四次——而这正是看中间结果最常见的用法。为此在运行的节点转成成功时
**顺手预取摘要**，预取有硬上限（24 份），因为每份最大 256KB。

**图怎么画**：散点与直方图**手写 SVG**，不引 echarts。理由是本仓已有先例
（空调建模页的散点 / 误差直方图 / 按折条全部手写 SVG），且 echarts 只注册了折线，
首屏包体闸挡着；这两种图的画法都简单到不值得为它引一个图表库。折线若真需要，
用既有的 `DtLineChart`。⚠ 颜色一律走主题 token，**不写十六进制字面量**——参考仓的图表颜色
写死十六进制，与它自己的主题体系脱节，换主题不跟随。

**分页是服务端的**：preview 只有 200 行，超出部分明确显示「已截断」。参考仓把整个结果对象
塞进节点 data 再客户端切片，十万行直接把浏览器拖死。

### 8.5 运行历史与只读回看

运行历史做成画布页的一个弹窗（不单开页面，理由同 §8.4）。点某次运行 → `?run_id=…`，
同一组件进入只读态：
节点不可拖、不可连、参数只读，节点上挂那次运行的结果。**编辑与只读回看用同一个组件**——
这避免了维护第二个「运行详情页」。

进度至少给「第 3/8 个节点 · 已用 2m14s」。⚠ 参考仓**没有进度、没有日志、没有 ETA**：
一个 30 分钟的训练和一个卡死的节点在 UI 上完全一样。

⚠ **轮询必须防竞态**：切换 run / 快速点开另一条流水线时，先发的请求可能后到。
本仓已有一条硬规矩「可被快速切换触发的加载必须防竞态」，这里逐字适用。
⚠ **卸载必须清理定时器**，轮询用的 interval 与页面同生死。

### 8.6 组件与拆分纪律

- **写入口逐个包权限守卫**。⚠ 守卫组件的 prop 名写错会被当 fallthrough attribute 吞掉、
  门禁静默失效，而 `vue-tsc` 与 ESLint 都放行——本仓已有两条契约测试盯这一类，
  新页面要纳进去；
- 外壳槽名（顶栏动作）写错的现象是**顶栏内容整块消失**，打了桩的测试会照抄这个错还全绿。
  必须另写一个用真件的 shell 契约测试；
- **SFC ≤ 500 裸行、组合式函数 ≤ 200 行、props ≤ 10 个、模板嵌套 ≤ 6 层**（闸门数字）。
  画布页拆成一个薄页面壳 + 一批组合式函数与纯模块。有反应式状态的（`use*`，各自 ≤200 行）：
  `useModelingGraph`（图 + 撤销/重做栈 + 脏标记，撤销与图状态没有分家——分开的话「删一下」
  会变成两步撤销）、`useCanvasViewport`（平移缩放与坐标换算）、`useCanvasPointer`（四种手势
  的状态机）、`useCanvasSelection`、`useNodeAnchors`（接点坐标，按卡片实测尺寸算）、
  `useRunPolling`（轮询状态机）、`useCanvasShortcuts`（键盘）、`useCanvasActions`（右键菜单
  与快捷键**共用**的那一份动作）、`useCanvasMenu`（菜单开合与派发）、`useConfigPanel`（参数
  面板那一摊）、`useLedgerOptions`（台账与列的候选）、`usePipelineDoc`（读存校验）、
  `useCanvasPage`（把它们接起来）。
  纯模块（不带 `use` 前缀，因而不受 200 行那条闸约束，但同样各自单测）：`graphOps`（图草稿上
  的纯操作）、`portHits`（DOM 命中）、`useCanvasWiring`（连线四条判据 + 方向归一 + 自动选口）、
  `openPorts`（拉线时的端口染色表）、`edgeCurve`（边的几何）、`nodeLayout`（对齐/分布/吸附）、
  `autoLayout`（拓扑分层）、`clipboard`、`menuItems` + `menuPosition`、`schemaForm`、`moment`、
  `upstream`、`preview`、`nodeHeadline`、`metricBands`、`numbers`、`nodeState`、`dragMime`。
  ⚠ `useCanvasWiring` 名字带 `use` 但没有反应式状态——它是一期就这么命名的，改名会牵动一批
  用例，留着但知道它其实是纯模块。
  ⚠ 参考仓的画布页是一个 **1925 行的上帝组件**，且因为把回调挂在节点 data 上，
  同一段「剥回调 → 重绑回调」的闭包在文件里出现 5 次；
- **组件内禁 `new Date(` / `toLocale*`**，时间格式化集中在既有的 datetime 工具里；
- 后端数据的类型来自 openapi 生成，**禁 `as` 断言**。

**整套界面留在 `app/` 而不抽进 `packages/`**：判据是「有没有第二个宿主」——模型预测经公式
落到台账列，大屏绑那一列即可，大屏侧零改动，因此建模界面没有第二消费方。
schema 表单看着通用但方言与大屏配置不兼容，抽出去只会招来误用。

---

## 9. 权限与安全

### 工作流助手

在建模工作流画布的工具栏打开「工作流助手」。可以从分析目标生成一张完整的候选图，也可以附上当前工作流已结束的训练记录，针对实际算子结果提出调整。确认前，右侧显示算子、参数和连线差异与平台校验结果。采纳后修改作为一笔画布草稿，可撤销，再由用户决定保存或训练。

管理员在「系统管理 → 模型管理 → AI 助手 → 工作流助手」为用途 `assistant.workflow` 分配对话模型。使用者需要 `modeling:view` 和 `modeling:manage`。 [工作流提案决策](adr/0067-工作流助手生成可校验的画布提案.md)

在对话框选择「运行并分析」可用当前配置开始一轮训练，需要 `modeling:run` 权限。运行期间可以查看各算子的状态，结束后工作流助手读取逐步结果并提出下一版。采纳建议后可复跑，使用固定的基准和目标指标核对变化，效果较差时可恢复基准草稿。只有评估样本与口径可核验为一致时，指标变化才判为提升或下降。

### 9.1 权限码

新增权限组 `modeling: "分析建模"`，四个码：

| 码 | kind | 覆盖 |
| ------------------ | ------- | ----------------------------------------------------------------- |
| `modeling:view` | view | 流水线 / 运行 / 节点结果 / 模型版本 / 绑定 的全部读面，含算子目录 |
| `modeling:manage` | manage | 建 / 改 / 删流水线，校验、导出、导入 |
| `modeling:run` | operate | 发起 / 取消运行 |
| `modeling:publish` | manage | 发布模型版本、建 / 改 / 删绑定、换绑版本 |

按「有没有人会只给其中一半」逐对检查：

- view / manage：会——只读分析师看得见图与结果，但不能改；
- manage / run：会——生产环境上允许配图、但不允许在业务高峰跑一个吃满 CPU 的训练；
- run / publish：**必须分**——能跑实验 ≠ 能把模型接进生产台账。`publish` 的爆炸半径是
  「所有引用该公式条目的台账列的数值全变」，与 `formula:manage` 同一量级。

内置角色从目录**机械推导**（admin = 全量、viewer = 全部 `kind=='view'`），新增码自动被跟上。

### 9.2 闸 1 路由规则

在 `auth-server` 的 `catalog/` 里新增 `rules_modeling.py`（`rules_platform.py` 已 400 行，
再塞进去会顶模块行数上限），照 `_FORMULA_RULES` 的阶梯形状，优先级取 **981 / 983 / 985 / 987**
（当前未被占用；必须压过 900 那几条按方法兜底的规则——`{_PLATFORM}/*` 的 `*` **跨斜杠**，
不压过去就成了拿别的码来删流水线）：

```
981  {_PLATFORM}/modeling-*            *                 modeling:manage   写兜底
983  {_PLATFORM}/modeling-*            GET               modeling:view     读（必须压过写兜底）
985  {_PLATFORM}/modeling-pipelines*:run   POST          modeling:run      发起运行
985  {_PLATFORM}/modeling-runs*:cancel     POST          modeling:run      取消运行
987  {_PLATFORM}/modeling-model-versions*  POST|DELETE   modeling:publish  发布 / 退役
987  {_PLATFORM}/modeling-bindings*        *             modeling:publish  绑定写
```

⚠ 更具体的路径要更高优先级，否则被通配规则先命中。既有的两条契约测试会验证
「每条受闸 2 保护的路由都有闸 1 规则」且「闸 1 码 ⊆ 闸 2 码」。
⚠ **改完权限目录必须重跑一次 auth 种子**，否则前端看得到码、后端不认——本仓已有明确记录的坑。

### 9.3 算子参数不得允许任意代码执行 —— 九道防线

这是本设计的**头号安全命题**，因为参考仓在这里是全开的：它有两个「跑用户 Python」的算子，
外加一个让大模型写代码、用户粘进算子的闭环。即便配了 AST 沙箱，那也只是把任意代码执行变成
「需要绕过一道名单」。

**① 不提供任意代码算子。** 写进非目标，且是**永久**不做。配套一条测试：注册表里不许出现
code 含 `custom` / `code` / `script` / `eval` / `exec` 的算子。这条看着像形式主义，
它的作用是让「加一个自定义代码算子」在 CI 上撞一次墙，逼人来读这一节。

**② 算子参数的类型闭合。** `CONFIG_MODEL` 的字段类型只允许
`bool` / `int` / `float` / `str`（语义是标签或列 key）/ `Literal[...]` / `list[上述之一]` /
`dict[str, 上述之一]`。契约测试**逐算子扫描字段类型**，出现自由文本且语义是
「表达式 / 代码 / 模块名 / 文件路径 / URL」的一律红。将来的 `filter_rows` 条件因此是
**闭合的三元组**（`column` + `op ∈ Literal[...]` + `value`），不是一段表达式串。

**③ 算子按 code 从注册表取，永不从请求取类名。** 注册表是代码里的显式登记清单。
请求里给一个不认识的 code → 400。**全模块不出现 `importlib` / `__import__` /
`getattr(module, 用户输入)`**（源码扫描锁死）。

**④ 不复用、不新建任何表达式求值器。** 将来若要「用表达式造派生列」，走的是台账公式引擎的
白名单 AST，而不是在算子里另开一个。现在就写死，避免以后有人图省事塞个 `eval`。

**⑤ 列 key 不进 SQL、不进任何字符串拼接。** 取数走参数化查询，列投影在 Python 侧按当前列
定义拿到的白名单做集合判定。请求里的列 key 只用于「在不在这个集合里」。

**⑥ 不接受任何二进制上传。** 没有模型导入、没有数据集上传。导入件只收纯 JSON 的流水线导出件，
走 schema 校验 + 算子 code 白名单 + 完整图校验，与手工搭图**同一条闸**。
发布 / 导入端点**没有任何 `UploadFile` 形参**（源码扫描锁死）。

**⑦ 产物路径不取用户输入**（本轮不落产物文件，这条为下一轮预先写死）。

**⑧ 子进程不是沙箱。** 它防的是资源与崩溃，不防恶意代码。

**⑨ 将来的 AI 生成图与手搭图走同一条校验闸。**

### 9.4 其它

- **取数的权限口径**：流水线读台账数据，最低要 `dataset:view`。本轮只要 `modeling:run`
  ——因为数据不出系统（preview 有上限、无原始数据下载）。**将来加了「导出全量帧」那个端点，
  必须同时要求 `dataset:record:export`**。这条现在写下来，免得到时候忘了；
- 结果 preview 里含台账原始数据（前 200 行），所以 `modeling:view` 实质上包含了对该台账部分
  数据的读权限。**这是有意的**（不然中间结果没法看），要在权限描述文案里写明白；
- 运行是 CPU 密集操作，`modeling:run` 天然是一道限流闸；同一流水线不并发由 D17 保证。

---

## 10. 测试策略

按本仓的四层分层与覆盖率门槛（整体行 ≥ 80% / 分支 ≥ 75%，增量行 ≥ 85%，零容忍 flaky，
CI 不重试）。

### 10.1 分层测什么

| 层 | 测什么 | 怎么测 |
| --------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 单元 · 算子 | 每个算子给固定帧，断言输出帧 / 指标；`REQUIRES_FIT` 的另测训练与推理两种模式 | 零 DB、零 fixture。这是刻意的红利——与台账求值器纯同步是同一个理由 |
| 单元 · 图校验 | 环 / 端口不存在 / 契约不匹配 / 必填参数缺失 / 孤立节点 / 列不在上游帧 / 目标列缺失 / 带拟合算子下游多个切分 | 逐条一个用例，每条断言**错误消息里有中文人话** |
| 单元 · 取数 | `ts` 非唯一、已删列残值、脏类型、`truncated` 如实上报、空表 | 假件返回构造好的行 |
| 单元 · 执行引擎 | 状态机全部迁移、取消在节点边界生效、超时换池、失败即停 + 下游 `skipped`、节点记录逐条落库 | 假算子（sleep / raise）+ 假进程池 |
| 单元 · preview | 大帧被截断、行/列两个截断位各自为真、字节上限逐级降档、运行级总上限 | 构造 10 万行 × 200 列 |
| 单元 · 发布 | `servable` 判定各条、`serving_json` 往返 | |
| 单元 · provider | 未绑定 → 原因；实参个数不符 → 原因；一次加载混多模型能正确分派；**推理路径零 IO** | 无 DB fixture |
| 集成 | 端点行为、权限、事务边界、保留期 | 真 Postgres（本仓已有 `requires_postgres` 标记与起真库的配方） |
| 契约 | 见 10.2 | |
| E2E | 一条最小流水线跑到底并出模型版本 | 夜间闸 |

### 10.2 契约测试锁死什么

**既有的自动覆盖**（新代码进来就生效）：路由权限契约、分层契约、权限码存在性、
闸 1 ⊆ 闸 2、导航与 router 的同一性、图标名登记、`openapi.json` 与代码一致、
运行参数不许赋给模块级变量。

**本模块新增的**（每一条都对应上文一个被点名的翻车点）：

| 用例 | 锁什么 |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| `算子清单与显式名单一致` | 注册表 key 集合 == 一份写死的清单（防重名静默覆盖、防漏登记） |
| `重复算子码抛错而非覆盖` | 参考仓是 warning 后覆盖，打错 id 会悄悄顶掉别的算子且 CI 全绿 |
| `算子目录必须吐端口` | 每个算子 `spec()` 的 `inputs`/`outputs` 端口名唯一，`config_schema` 非空 |
| `枚举字段必须是 Literal` | 扫描「description 里列了取值集合却是裸 `str`」的字段 |
| `算子参数类型在白名单内` | §9.3 ② |
| `算子码不含代码执行意味的词` | §9.3 ① |
| `全模块无 eval/exec/importlib/UploadFile` | §9.3 ③⑥ |
| `拟合参数按列 key 建键` | 每个 `REQUIRES_FIT` 算子的 `dump_fitted()` 无整数键（参考仓最严重的静默错误） |
| `拟合参数往返` | `load_fitted(dump_fitted())` 必须成功；含常量列的场景（参考仓校验器比生成器严格） |
| `preview 有硬上限` | 超大帧的 `preview_json` 序列化后 ≤ 上限 |
| `边必须带端口` | `graph_json` 里缺端口的边 → 400 |
| `上下文键不使用 alias` | 源码扫描：执行引擎里不出现 `alias` 做键 |
| `历史运行读快照而非当前图` | 改图后回看旧运行，参数仍是旧的 |
| `不可服务的版本不能绑定` | 各条判定一个用例 |
| `provider 按 code 分派` | 一次加载混两个模型，各自结果正确 |
| `provider 推理路径零 IO` | 求值路径不出现 httpx / open / session |
| `导入件不含二进制` | 导入端点拒绝非 JSON |
| `provider 在 api 与 worker 两个角色都注册` | 装配点名单（参考仓这条缝从没接通） |
| `一条流水线只能有一次在途运行` | 真库并发插入 → 第二次 409 |

前端另加：外壳槽名的真件契约、结果视图 `kind` 派发表逐条断言、满屏版式契约。

### 10.3 不测什么

- 不测 sklearn 本身的数值正确性（那是上游的事），只测「我们传给它的东西对不对」与
  「它的输出被正确搬进 `serving_json`」；
- 不做「训一个真模型再预测」跑在 CI 上（慢且不稳），改成**用固定随机种子 + 20 行数据造
  `y = 2×温度 + 3×负荷 + 5`，断言学出来的系数与手算一致**——「跑完没报错」不等于「算对了」；
- 不测画布的像素级布局（happy-dom 不做布局计算，测不出来）。

---

## 11. 分期实施计划

每期可独立交付、独立验收，每期一个 PR（≤400 行、只碰一个服务；锁文件单独成 PR）。

### 第 0 期 · 铺路（两个独立小 PR）

1. 一条 ADR：**流水线画布沿用 ADR-0028 的自绘结论**，把判据与本模块的差异写清楚
   （编号取当前未占用的下一个，⚠ 另有会话正在占号，开写前先看一眼 `docs/adr/`）；
2. `DtIcon` 注册表补一枚 `workflow` 图标（或确定复用 `network` / `route` / `layers`）。

**本轮不新增任何前后端依赖**：numpy 与 scikit-learn 已在 platform-server 里，
前端画布自绘。

### 第 1 期 · 地基与最小闭环（后端，同步执行）

**范围**：app 骨架六件套 → 5 张表 + 迁移（新建表，索引随建表一起下，无回填）→
`permissions.py` + auth 权限码与闸 1 规则 → 算子基类 / 注册表 / `spec()` → 图校验 →
**同步执行**（先不接队列、不接进程池，行数上限调低）→ 运行 + 节点记录落库 + preview →
六个 P0 算子。

**验收**：建图 → 跑通线性回归 → 每个节点都能看到 preview；端到端用例用
`能耗 = 2×温度 + 3×负荷 + 5` 造数并**逐个系数手算核对**；四组既有契约测试全绿。

### 第 2 期 · 执行引擎硬化

**范围**：Redis Stream 队列 + worker 消费循环 + 进程池（照 `ac_model_worker`）→
`cancelling` 中间态与取消旗标 → 可配超时 + 超时换池 → 失败即停 + 下游 `skipped` →
运行参数组 `modeling` → 保留期清理循环 → 心跳与「执行中断」判定。

**验收**：`POST …:run` 立刻 202；取消在两秒内落终态；worker 重启后在途运行落 `failed`
且索引放开；同一流水线并发发起第二次得 409。

### 第 3 期 · 与台账公式对接（**这一期是本轮的重点**）

**范围**：台账侧七处改动（§7.2）→ 模型版本发布 + `servable` 判定 → `serving.py`
（serving_json → 纯计算 predict）→ `ModelingAnalysisProvider` + 两个角色的装配 →
绑定表与绑定流程 → 换绑回执带影响面。

**验收**：

- 公式库建一条 `PREDICT('能耗预测', {温度}, {负荷})`，台账列写 `@能耗预测(...)`，重算后出数；
- 拔掉绑定 → 该列变空 + `compute_error` 是「模型未绑定」而不是空白；
- 实参个数不符 → 该列变空 + 一句人话；
- 不可服务的版本发布按钮禁用且给出原因；
- 求值路径零 IO 的契约测试绿。

### 第 4 期 · 前端建模页

**范围**：路由 + 导航 + 权限 → 列表页 → 自绘画布（四个组合式函数、具名接点、连线前置校验）→
算子面板 → schema 驱动参数表单 → 节点四态 → 结果右抽屉（`kind` 派发 + 三段式）→
运行历史抽屉 + `?run_id=` 只读回看 → 1 秒轮询进度 → 模型版本与绑定页。

**验收**：完整流程可视化搭建并跑通，每个节点点得开中间结果；前端三件套全绿
（typecheck 0 错 / lint `--max-warnings=0` / 测试）+ `pnpm build` 通过。

**已落地**（151 条用例，建模侧行覆盖 93.8% / 支覆盖 87.2%）。四处与计划不同，理由
写在对应小节里：路由带资源段（§8.1）、结果与运行历史用弹窗而不是右抽屉（§8.4）、
组合式拆成十个而不是四个（§8.6）、评估视图只做「指标网格 + 真值/预测散点」，
残差直方图与明细表留给下一轮。

**三处只有真跑或真闸门才逮得到的**：

- `ref` 会把整张图深包成响应式 Proxy，而 `structuredClone` 对 Proxy 一律抛
  `DataCloneError`。图状态是整份替换的写法，**落第一个节点就炸**，浏览器里同样。
  改 `shallowRef`——整份替换本来也用不上深响应式。
- 删一份选中若分成「删节点」「删边」两次 commit，撤销键要按两次才退得回来，而第一次
  按下去画面纹丝不动，读起来就是撤销坏了。删除必须是**一次** commit，且空选中不入栈。
- 台账依赖的手写线形漏了第 3 期新加的 `model` 键。手写类型比真接口**宽松**时
  typecheck / lint / 单测全绿，只有 `dataset-shapes` 那条契约测试拦得住。

### 第 5 期（下一轮）· 扩容

算子扩容（§5.5 的候选表）、树模型的二进制通道（照 `ac_model_artifacts` 的四条护栏）、
流水线导出 / 导入、全量帧落盘与下载、AI 自动建模草稿端点。

---

## 12. 从参考仓继承什么、反着做什么

> 上文各节已就地标注，这里汇总成一张表便于评审时逐条对照。
>
> ⚠ **先说一条边界**：参考仓的 `apps/modeling` 只落地了流水线 CRUD、图校验、执行引擎、
> 算子体系与保留期。**模型版本发布、公式绑定、`AnalysisProvider`、导出导入这四块它一行代码
> 都没有**——5 张表建了 5 张，代码只用了 3 张；`register_provider` 在它的生产代码里一次都
> 没被调用过（恰好与它自己列为翻车点的第 26 条同款状态）。所以本文档 §6（模型版本）与
> §7（台账接缝）**不是迁移，是原创设计**，参考仓在那两处只有文字口径可参考、没有可抄的实现。

**原样继承（那仓少有的干净设计）**：

| 项 | 为什么值得抄 |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 一个算子类承担训练 / 推理两种语义（`REQUIRES_FIT` / `ENABLED_IN_SERVING`） | 用一份代码同时承担两种模式，杜绝训练 / 线上特征漂移。这是那仓最有价值的一条 |
| 运行时冻结整份图快照 | 成本极低（一次 JSONB 写），收益是整个复盘与可审计性 |
| 切分算子产出的 `feature_keys` 就是模型对外输入契约 | 用户只需提供原始特征，派生特征由管线自己造 |
| 编辑与只读回看用同一个组件 | 避免维护第二个「运行详情页」 |
| 结果三段式（摘要卡 → 图 → 明细表） | 对工业用户很对味，第一屏永远是数字摘要 |

**必须反着做**：

| # | 参考仓的做法 | 后果 | 我们怎么做 |
| --- | ------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------- |
| 1 | 边**没有端口列**，连线靠端口名字符串巧合 | 两个上游产出同名端口时用户无法表达意图 | D4：边必须带端口（最贵的一处返工，从第一天就带） |
| 2 | `alias` 无唯一约束却当上下文主键 | 同名 alias 静默覆盖上游输出，下游拿错数据且无报错 | D5：只用 `node.id` |
| 3 | 结果文件每节点整份重写、存完整行矩阵 | O(N²) 写入，单次运行几个 GB；详情接口整包进内存 | D19：preview 有硬上限 + 按节点懒加载 |
| 4 | 标准化的拟合参数**按列索引建键** | 训练期与推理期列序不同 → **无异常、无告警的错误预测** | §5.2：一律按列 key + `expected_input_columns` 断言 |
| 5 | `validate_fitted` 比 `dump_fitted` 严格 | 模型训出来了，上线才炸 | §7.3：两侧严格度对齐 + 往返契约测试 |
| 6 | 端口类型两层皮（枚举 + contract 字符串） | 枚举形同虚设还要重复声明 | D11：只保留 contract |
| 7 | 连线校验函数写了但**全仓零调用** | 端口约束从未生效 | 图校验在**保存期**跑，且与导入、前端同一份实现 |
| 8 | `spec()` 的端口**从不出 API** | 前端画布拿不到端口，只能自己硬编码一份 | D15：目录吐完整 spec |
| 9 | `spec()` 传复数 kwarg 而模型声明单数，pydantic 静默吞 | 连线约束永远是空列表 | 出入参模型一律 `extra="forbid"` |
| 10 | 整条流水线跑在 HTTP 协程里 | 客户端断连 = 运行中断；DB 会话跨整个运行期持有 | D16：worker + 队列 |
| 11 | 声称 SSE 实则裸 NDJSON（无 `data:` 前缀） | 浏览器原生 `EventSource` 收不到 | 不做流，做轮询（D23） |
| 12 | 取消把 DB 状态**立刻**写成终态并兼作旗标 | 「显示已取消、其实还在跑」的窗口 | §6.2 加 `cancelling` 中间态 |
| 13 | 超时硬编码 300 秒且不可配 | 长训练必然踩线 | 运行参数（§6.6） |
| 14 | **没有节点级状态表**，进度只活在事件流里 | 刷新页面即失，拿不到 traceback | D7 |
| 15 | 产物**永不清理** | 磁盘无限增长 | §6.5 保留期 |
| 16 | 模型产物里**没有** `format_version`、依赖版本、数据指纹 | 升级 sklearn 后老部署能不能加载全靠运气 | `fingerprint_json` |
| 17 | 模型版本号是秒级时间戳 | 同秒两次运行唯一键冲突 | 按流水线自增 |
| 18 | 训得出来服务不了的模型，推理时 warning 一句就跳过 | 上线一个永远返回空的模型 | D9：`servable` 显式、可测、界面可见 |
| 19 | 滞后特征推理时用请求内数据重算 | 行数不足结果就错且不报错 | §7.6：窗口算子让整条流水线不可服务 |
| 20 | 三个自定义代码算子 + 生成代码闭环 | 任意代码执行面 | §9.3 九道防线，**永久**不做 |
| 21 | 缺 optuna 时贝叶斯搜索**静默降级**成随机搜索 | 用户看不出来 | 依赖显式声明，缺依赖启动即失败 |
| 22 | 参数 schema 是废设计，实为 46 个手写表单 | 加算子要改四个地方 | §8.3：真的 schema 驱动 |
| 23 | 结果视图靠结构嗅探派发 | 后端改拼写就静默降级，无告警 | D21：后端给 `kind`，前端注册表派发 |
| 24 | 全量结果进内存 + 纯客户端分页 | 十万行拖死浏览器 | §8.4：preview 200 行 |
| 25 | 画布页是 1925 行上帝组件 | 无法维护 | §8.6：四个组合式函数 + 薄壳 |
| 26 | provider 注册在生产代码里**一次都没被调用** | 整条通道端到端可跑、有测试，但从没接过真模型 | §3.2：装配点由契约测试的名单锁死 |
| 27 | 注释里大量「新增：…」变更史 | 与本仓注释规范冲突 | 抄逻辑不抄注释 |

**我们自己踩的（二期上线后现场逮到的三条，处置写在 §8.2 / §8.3）**：

| # | 我们的做法 | 后果 | 现在怎么做 |
| --- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A | 保存前整图校验**写了但全仓零调用**（与参考仓第 7 条同款） | 问题只有按下「运行」才由后端拦下，而 `describeError` 只取 `message`，逐条定位信息全丢——用户看到的是「配置错误」四个字 | 图一改就防抖校验、问题逐条列出并点得进卡片、运行前再校一次 |
| B | 下游列候选只按台账列，不按上游取数挑的列收窄 | 能勾到一列上游根本不产出的列，报错落在下游节点上；用户读成「取数必须把列选全」 | 候选按 `known_keys_by_node` 同一口径收窄；已勾但上游没有的列单列出来并能一键清掉 |
| C | 必填的 `table_code` 没有长度下限 | 空串是合法 `str`，一个还没选台账的取数节点整份图校验全绿，跑到那一步才报「台账不存在」，整次运行失败、下游全 skipped | `table_field` 带 `min_length=1`，并由算子目录契约测试守住 |

**参考仓有、我们不抄的一整块**：它的数据源是 CSV / HTTP，没有台账那套「修正优先 / 空值不
填 0 / `ts` 非唯一 / 已删列残值」。照抄取数逻辑会拿到原值而非修正值、会长出幽灵列、
会静默丢行（§3.3）。

---

## 13. 不确定项（诚实标注，不编）

**13.1 台账真实数据量级未实测。** `MAX_SOURCE_ROWS = 200000` 是照台账
`MAX_RECOMPUTE_ROWS` 拍的，第 2 期要用真实表压一次并回填这个默认值。

**13.2 `PREDICT` 的求值开销没量过。** 纯 Python 的逐行点乘在几十万行上**应该**够快，
但没有实测数。第 3 期要用 20 万行 × 3 个模型压一次；不够就把 provider 的 `predict` 换成
「整批向量化」——那需要给求值器加一条批量相位，是一次不小的改动，要走 ADR。

**13.3 自绘画布的真实行数没量。** 按 2D 孪生那块（视口 / 选中 / 吸附 / 指针手势 916 行）
折算，流水线画布应当更少（没有旋转、图元树、周长参数端口、标注双层、图元级选中），
但没有实测。第 4 期开工前先把 `useCanvasViewport` + `useCanvasPointer` 两个先写出来量一次；
若单文件顶到 200 行的组合式上限，就再拆一层，**不要**把它变成一个 500 行的大文件。

**13.4 时间特征与业务时区的边界情形没穷举。** 台账的桶对齐在业务时区做，建模侧的时间特征
也必须用同一个时区，但夏令时、跨年边界这些没有逐个验证（本轮 P0 算子里没有时间特征，
这条在扩容期才生效）。

**13.5 建模页的首屏包体增量没量。** 页面走路由级懒加载，理论上不进首屏 chunk，
但没有实测。第 4 期跑一次 `pnpm build` + 包体闸确认。

**13.6 「可扩展性」的验收标准**：本文认为「加一个算子 = 加一个类 + 清单里加一行」。
第 5 期加第一个新算子时，如果实际还要改引擎 / 前端 / 数据库任何一处，说明本设计漏了一个
抽象，要回来改这份文档。

---

## 附录 A · REST 面

前缀 `/api/v1/platform`。信封、分页、时间、错误码口径全部照
[`agents/api-contract.md`](./agents/api-contract.md)，本附录只列形状。
错误码领域号 **14**（`41401` 起客户端错、`51401` 起服务端错）。

| 方法 | 路径 | 权限 | 说明 |
| ------ | ------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------- |
| GET | `/modeling-operators` | `modeling:view` | 算子目录，**完整 spec**（含端口与 config_schema）。现取不落库 |
| GET | `/modeling-pipelines` | `modeling:view` | 流水线列表。**页码分页**（有限管理集合） |
| POST | `/modeling-pipelines` | `modeling:manage` | 建流水线 |
| GET | `/modeling-pipelines/{id}` | `modeling:view` | 详情，含 `graph_json` |
| PATCH | `/modeling-pipelines/{id}` | `modeling:manage` | 整体保存图（`code` 不可改） |
| DELETE | `/modeling-pipelines/{id}` | `modeling:manage` | 删。有模型版本时 409 |
| POST | `/modeling-pipelines/{id}:validate` | `modeling:manage` | 图校验，返回问题清单（**与保存同一份实现**） |
| POST   | `/modeling-pipelines/{id}:run`        | `modeling:run`     | 发起训练，202 返回运行详情；`auto_publish=true` 另需发布权限，在途训练/发布 409              |
| POST   | `/modeling-pipelines/{id}:export`     | `modeling:manage`  | 导出件（纯 JSON）                                                                            |
| POST | `/modeling-pipelines:import` | `modeling:manage` | 导入（只收 JSON 体，**无文件形参**） |
| GET | `/modeling-runs` | `modeling:view` | 运行列表，`?pipeline_id=`。**游标分页**（追加型、量大） |
| GET | `/modeling-runs/{id}` | `modeling:view` | 运行详情 + 节点状态列表（**不含 preview**）。前端 1 秒轮询它 |
| GET | `/modeling-runs/{id}/nodes/{node_id}` | `modeling:view` | 单节点，**含 preview**。读不到 404 + 明确 message |
| POST | `/modeling-runs/{id}:cancel` | `modeling:run` | 置取消旗标，状态转 `cancelling` |
| GET | `/modeling-model-versions` | `modeling:view` | 版本列表，`?pipeline_id=`。页码分页 |
| POST   | `/modeling-model-versions`            | `modeling:publish` | 封存成功运行模型；已有自动保存版本则复用并更新展示元数据，入参 `{run_id, name, description}` |
| GET | `/modeling-model-versions/{id}` | `modeling:view` | 详情（含指标、指纹、可服务性与原因） |
| DELETE | `/modeling-model-versions/{id}` | `modeling:publish` | 退役。有绑定时 409 |
| GET | `/modeling-bindings` | `modeling:view` | 绑定列表，逐条带 `orphaned` / `stale` 标志 |
| POST | `/modeling-bindings` | `modeling:publish` | 建绑定，入参 `{fx_code, model_version_id}`，回执列出形参映射 |
| PATCH | `/modeling-bindings/{id}` | `modeling:publish` | 换版本 / 调映射 / 启停。**回执带影响面** |
| DELETE | `/modeling-bindings/{id}` | `modeling:publish` | 删绑定 |

⚠ 静态段必须排在 `/{id}` 之前，否则 `import` 会被当成一个 id。
⚠ `openapi.json` 提交进仓、CI 校验一致，前端类型由它生成——加端点必须重新导出。

---

## 附录 B · 新增一个算子的完整清单

这是「可扩展性」这条诉求的可验收形式。加一个算子要动的地方**只有这些**：

1. 在 `operators/<类别>.py` 里写一个类：类变量 + `CONFIG_MODEL` + `run()`
   （带拟合的再加 `dump_fitted` / `load_fitted` / `validate_fitted`）；
2. 在 `operators/__init__.py` 的显式清单里加一行 import；
3. 在算子清单契约测试的写死名单里加一行；
4. 给它写单元测试（固定帧进、断言输出帧出；带拟合的另测两种模式）；
5. 在前端 `formulaCatalog` 登记公式说明，缺少运行参数时仍有符号式与明确提示，
   并通过 `modeling-formulas.contract.spec.ts` 的算子覆盖校验。

**不需要**动：执行引擎、图校验、preview 生成、REST 端点、数据库、前端表单渲染器、前端画布。
如果实际动了其中任何一处，说明本设计漏了一个抽象——回到 §13.6。

## 每日能耗预测

使用现有台账取数、训练、模型版本与公式/对外预测链。外部生产系统尚未接入时，
不预设接口地址或凭据；接入方需提供可转换为特征帧的列定义、行值和 UTC 时间索引。
每次取数还须记录查询窗口与截断标志。业务日期按运行时的业务时区对齐。

两份起步模板分别适用于生产与能耗在同一张表、分属两张表。模板使用示例字段
`计划产量`、`工单数`、`能耗`，创建后在画布中选择实际台账、列和历史窗口。
生产特征必须在预测时已知：历史计划产量和未来计划产量应使用同一口径，不能用
完工后才知道的实际产量训练，却把计划产量直接当作同一种输入。停产日保留真实零值。

- `select_columns` 明确保留哪些列及列序，其余剔除。必须至少选一列，列名不能重复。
  训练准备阶段使用，发布后入口直接接收准备好的每日特征，跳过此步骤。
- `resample.column_aggregations` 是列 key 到既有八种聚合方式的有界映射；未覆盖的
  数值列沿用 `agg`，非数值列沿用末个非空值。显式文本聚合只允许首值、末值、
  非空计数；计数结果为无单位数值。计数不去重，同一工单多行时须上游先去重。
  参数 schema 使用 `column-aggregations` 控件，界面逐列选择，图校验检查映射键。
- `resample.missing_policy` 默认 `ignore`，保持存量口径；`propagate` 使桶内存在
  缺失的列保持空值，避免把部分能耗误当全天能耗。它无法发现源系统完全没有返回的行，
  接入方仍需保证数据完整性。
- `resample.should_keep_complete_buckets` 默认关闭。开启后只保留查询窗口完整覆盖的时间桶，
  排除首尾半天及当天未结束的桶；窗口缺失或取数截断则明确失败。边界按左闭右开处理。
  取数同时记录本轮固定的 `observed_until`，完整桶右界取它与查询截止的较早值；
  原始取数仍保留窗口内已知的未来计划。观测截止随时间平移同步移动，关联后取两路较早值，
  并保留在结果摘要中；缺少该字段的存量帧仍以原查询截止为准，算子不重新读取系统时钟。
- 两份能耗模板开启上述完整桶与缺失传播，先按日汇总，再丢弃缺失目标的日期，
  随后填充特征、标准化、按时间先后切分、线性回归和回归评估。分表模板在分别汇总后
  按同一天精确对齐，容差为零，不把相邻日期拼成一行。能耗列只作为目标，绝不填充标签。

模板的 `能耗` 必须是每行对应期间的消耗量（如 kWh），不能直接对累计电表读数求和。
已按日汇总的来源应保证每日一行；工单明细应先给出每张工单的计划产量、非重复计数等。
需要温度等附加特征时，在选列中加入并为其配置平均等相应口径；未显式选中的数值 ID、
同期能耗派生量不会自动进入模型。

运行成功后查看测试段的 MAE、RMSE、R² 等，核对自动保存的模型，再按需发布调用入口。未来每天提供模型签名
列出的计划产量、工单数等每日特征，通过现有公式注册/绑定或部署预测接口得到当日能耗。
预测多天时逐日提供对应计划，不能在没有未来输入的情况下宣称已完成多步预测。
验收用固定数据跑完取数后的图执行、发布判定与真实预测，并核对输入签名不含能耗目标。

公式编辑器的样例试算只加载已绑定且可服务的 JSON 模型；提供者须显式支持轻量预览，
默认返回明确的不可用原因。二进制模型在读取对象存储或反序列化前即拒绝试算，提示通过
台账重算查看结果。这条限制只约束公式预览，不改变既有台账重算和模型部署的加载路径。

## 短期负荷预测

`short_term_load` 模板预测未来 6 小时，每半小时一个点，共 12 点。目标是每个
左闭右开半小时桶的平均功率 `负荷`（kW），不是期间能耗 kWh 或累计电表读数。
来源须是已按半小时汇总的一行，或等间隔且完整的功率采样；不等间隔样本应先在
来源侧按持续时间加权。模板的 `avg` 不做时间加权，也不能识别完全未返回的采样。

准备至少 42 天历史：`计划产量`、`工单数`、`预报温度`、`负荷`，各字段按每个
半小时区间定义。气温必须使用预测发起时可取得的预报，不能用事后实测气温替代。
计划同样使用当时可知的版本；重复工单明细应先去重。停产时真实的零值保留。

- `time_shift`（历史时间平移）只移动 UTC 时间索引，数值与列序保持不变。
  `offset_minutes` 为 1–43200 的正整数；1440 把昨天某时刻的观测搬到今天相同时刻。
  要求时间索引唯一递增；来源查询窗口同步平移，截断标志与来源身份保留。
  与 `ledger_join` 的零容差左关联组合：缺少精确历史时刻就留空，不能拿相邻行顶替。
- `cyclic_time`（周期时间特征）将目标时刻编码为 `ts_day_sin/cos`、`ts_week_sin/cos`。
  日周期保留分钟与秒，周周期从周一开始；参数 `timezone_offset_minutes` 明确固定
  UTC 偏移（中国 480），随图及模型版本保存，训练和单行/批量推理同一实现。
  它不处理夏令时切换地区的动态时区；调用方须给每行预测时刻，不能拿当前时刻代替。
- 模板先保留完整半小时桶，按列聚合；把同一份历史负荷分别平移 360、1440、10080
  分钟并精确关联。缺失目标、计划或任一历史输入的行剔除，不填充目标或历史负荷。
  周期编码后只在训练段拟合标准化，按时间留出最近 20%（至少 336 点）评估岭回归。

预测发起时刻 `T` 必须在半小时边界且输入历史已覆盖至 `T`。目标为
`T, T+30min, …, T+330min`，历史特征分别对应目标时刻减 6 小时、24 小时、168 小时。
每个历史桶的结束时刻都不晚于 `T`，因此完整 12 点预测不会使用未来实际负荷。
评估是按时间留出的滚动预测，后续测试时段可以使用当时已经观测到的历史，不代表
在测试段起点一次预测整个测试段。延长预测范围时必须相应增加最短历史平移量。

平移和关联属于数据准备，发布时跳过；模型入口明确包含三个历史负荷特征、计划
产量、工单数、预报温度与独立的预测时刻。调用方或台账提供准备好的历史特征，
模型求值本身仍无 IO。原有 `lag_feature` / `rolling_feature` 的不可服务限制保持。
外部系统尚未接入时，示例台账保存一次历史输入快照；编辑未来计划后公式自动重算，
不会自动获取新预报或刷新历史快照。每次新预测须按新的 `T` 更新 12 行输入。

## 设备异常检测与第三方实时调用

设备异常检测使用正常工况的电流、频率、温度等数值列，无需故障标签。
`split_samples` 按时间顺序拆分训练和测试帧，全部列保持特征角色；
相关性特征筛选要求监督目标列，无目标的样本须选方差筛选，否则明确拒绝运行。
`anomaly_distance` 在训练帧的前 75% 学习均值、标准差与收缩协方差，后 25%
用于校准马氏距离阈值，独立测试帧只用于展示异常比例和分数分布。
校准分位数不是准确率，也不保证现场误报率；未提供故障标签时不生成准确率指标。

统计实现使用标准化后的协方差与可配置的收缩系数，固定数值尺度下限处理常量列，
模型保存列名到参数的映射和精度矩阵。异常分数为平方马氏距离除以校准阈值，
因此 `score > 1` 判异常，等于阈值判正常；分数不是概率。最多 16 个特征，
推理为有界纯算术，不读设备、不重新拟合。训练需具有代表性的正常工况；
多个差异很大的启停/运行模式宜分别训练。方法背景见
[scikit-learn 异常检测说明](https://scikit-learn.org/stable/modules/outlier_detection.html#fitting-an-elliptic-envelope)。

模型任务为 `anomaly_detection`，目标列为 `null`；签名输出明确标识
`anomaly_score`，不让调用方提交虚构的目标列。语义与兼容发布要求见 platform
[ADR-0003](../server/services/platform-server/docs/adr/0003-无监督异常检测保留空目标并提供显式判定.md)。
现有回归、分类模型仍要求非空目标列。已有 `:predict` 对异常模型返回分数；
第三方应使用 `POST /api/v1/platform/open-models/{code}:detect` 获得明确判定。
鉴权统一使用 `Authorization: Bearer <用户 APIKey>`（ADR-0062），每次至多 256 行且受部署行数和每分钟配额共同约束。

检测接口接收 `rows`，按模型输入签名取数，与请求对象的键顺序无关。未知字段、
缺失、空值、布尔值、非数值、非有限数拒绝为客户端错误，不将错误行当正常。
接口返回模型版本、逐行 `row/is_anomaly/score/threshold` 和训练区间外告警。
正常、异常均为成功响应；参数错误、密钥失效、限流保持真实 HTTP 错误状态。
第三方决定何时调用，并根据 `is_anomaly` 做连续异常计数、恢复判定与警告通知；
本接口不保存实时输入流水或主动向外部系统推送报警。

## 规则计算模型与能源模型目录

`energy_rules` 从 `frame` 输入按明确规则产生 `model`，任务为
`rule_calculation`，目标列为空。规则参数与计量拓扑跟随模型版本冻结，
不创建虚构标签，不借用回归误差衡量核算正确性。版本与混合部署的存储边界见
platform [ADR-0004](../server/services/platform-server/docs/adr/0004-规则计算模型与训练模型共用发布和独立计算接口.md)。

| 业务模型 | `kind` | 计算依据与结果 |
| -------------------- | ------------------------ | ---------------------------------------------------------------------- |
| 空调机组达标检测模型 | `hvac_compliance` | 温湿度上下限，返回是否达标及越界项；开机达标时长仍走专用空调管线 |
| 能效波动分析模型 | `efficiency_fluctuation` | 当前与基准能效的相对偏差及波动阈值；基准按相同工况、同一时间口径提供 |
| 能耗分类归集模型 | `energy_aggregation` | 按配置表计归集能源与用途类别，返回分类用量及折标量 |
| 能源流向追溯模型 | `energy_trace` | 显式有向无环计量拓扑、转换效率，返回来源到终端的路径与中间节点收支差额 |
| 单位能耗核算模型 | `unit_consumption` | 期间能耗除以同期间合格产量，返回单位能耗；零产量明确拒绝核算 |
| 能效对标分析模型 | `efficiency_benchmark` | 同口径实际单位能耗与基准比值、偏差和阈值等级 |
| 设备能效评估模型 | `equipment_efficiency` | 有效输出与输入功率之比及效率阈值，制冷设备默认表述为 COP |
| 能源供应异常诊断模型 | `supply_diagnosis` | 电压、频率、压力与流量范围，返回越界诊断代码与命中规则 |

上述八类与设备异常检测、短期负荷预测、能耗预测共计十一类。
当前值规则计算是逐行的；调用方须按同一时段对齐计量值，不能把累计表读数直接作为
期间用量。分类的折标系数、温湿度范围及效率阈值是可修改的示例业务配置，
不宣称适用于现场设备或某一行业标准。合成数据的来源在台账与模型说明中保留，
业务名称不带环境标记。

第三方使用 `POST /api/v1/platform/open-models/{code}:calculate`，
使用用户 APIKey，保留行数与频率配额，按模型签名提供 `rows`，读取逐行结构化
`results`。精确核算值以十进制字符串输出；缺失、布尔值、非有限数、
不允许的负值、无效分母与无效拓扑显式报错，不补零、不返回虚构正常结果。
数值预测和工况偏离检测分别保留 `:predict`、`:detect` 的既有契约。

规则运行的结果面显示计算值和可核对依据，部署调用返回分类明细与路径。
计量差额只说明输入不平衡；供应越界项只说明触发的诊断条件，两者均不推断
未观测的泄漏位置或设备故障根因。阈值或拓扑变化须重新运行发布新版本，
改名与修改说明则不改变版本号、计算参数或已有绑定。

## 能管取数

`bdm_source` 是只读外部数据源，输出 `frame@v1`，支持采集点历史（`point`）、
产供用属性历史（`raw`）和 EMS 公式结果（`formula`）。它不调用第三方模型预测。
边界见平台 ADR-0005；台账取数仍使用第 3.3 节的生效值口径。

在画布的数据源分组添加“能管取数”，选择类别，在分页目录勾选标识，
或填写目录返回的 pointId、propertyId、公式 code。三类目录都按名称片段搜索，
名称最多 100 个字符，由上游筛选后返回一页；属性按属性名称、公式按公式名称匹配。
同名候选分别显示编码或标识，选择以真实标识保存，不能仅凭名称替换已有选择。
点位默认只列可查询历史的配置；候选同时展示系统、采集表类型或属性单位。
切换类别会清空原选择。后续算子接到“数据”输出；
列 key 为外部标识，运行结果的显示名来自接口。三类数据的配置均无固定标识数量上限。

目录契约采用 2026-10-27 版接口：`name` 在三类目录上均可用，点位还保留
`keyword` 与精确 `code` 的接口兼容。名称与系统条件取交集，翻页沿用已提交的
筛选条件；切换类型或关闭面板会取消在途请求。一次搜索只读取所需页，不扫描或
缓存完整目录。上游省略零值 `total` 时仅允许空 `items`，非空结果缺少总数仍报错。

点位系统选项来自 `/points/systems`，`systemFilterAvailable=false` 时明确提示
当前数据源不支持系统筛选，不能把它当成无系统点位。属性目录支持手填系统名称
精确匹配；公式目录没有系统条件。已选标识跨页保留，目录刷新不替换选择。

部署配置在 `server/services/platform-server/.env` 与 Docker 的 `docker/.env`：

| 配置 | 语义 |
| ----------------------------- | -------------------------------------------------- |
| `PLATFORM_BDM_ENABLED` | 默认 false；启用时地址与密钥必须通过启动校验 |
| `PLATFORM_BDM_BASE_URL` | 授权的 HTTP(S) origin，只含协议、主机、端口 |
| `PLATFORM_BDM_API_KEY` | 外部接口分配的 Key，由后端通过 `X-API-Key` 发送 |
| `PLATFORM_BDM_TIMEZONE` | 无时区时间和公式业务周期的时区，默认 Asia/Shanghai |
| `PLATFORM_BDM_TIMEOUT_S` | 单次请求总预算，默认 10 秒 |
| `PLATFORM_BDM_LOAD_TIMEOUT_S` | 源节点取数总预算，默认 120 秒，须小于建模节点预算 |

Compose 共用环境段将配置传给 platform 各角色。密钥只写入被 Git 忽略的实际环境
文件，模板只列配置名。使用新算子前先更新所有 platform worker，再更新 API 和
前端；旧 worker 不认识新算子。环境变量修改后需重建对应容器或重启实际进程。

目录 API 为 `GET /api/v1/platform/modeling-bdm-catalogs`，使用 `modeling:view`
权限，参数为 `kind/page/size/name/keyword/system/code/include_unqueryable`；
`include_unqueryable` 仅用于点位配置核查，默认 false。系统目录 API 为
`GET /api/v1/platform/modeling-bdm-systems`，同样使用 `modeling:view`。
不支持的过滤明确拒绝。
平台返回自己的信封和生成类型，外部凭据不进入浏览器、流水线图或导出件。

窗口左闭右开，支持 UTC 绝对时刻和相对写法，不限制总查询跨度；起止必须有效且
起点早于终点。点位/属性仍按最多七天分段并逐标识翻页；日/月公式按最多 31 天或
12 个月分段。逐标识读取兼容既有上游的多标识查询限制，标识身份和输出列 key 不变。

公式支持 `day/month/hour/minute`。日/月请求使用包含结束日/月的日期参数，帧仍只保留
周期起点落在窗口内的结果；当前日/月可能尚未结束，不能据此声称周期完整。
小时固定 60 分钟；分钟间隔允许 1、2、3、4、5、6、10、12、15、20、30、60。
`interval_minutes` 仅在分钟粒度下配置，传给上游时使用 `intervalMinutes`；小时传 60，
日/月请求不携带该字段。分时请求保持时分秒，按 `[startDate,endDate)` 返回。

小时/分钟缺省采用 `time_alignment=complete`：起点向上、终点向下对齐到能管时区的
完整周期；对齐后没有完整周期则明确拒绝。`strict` 模式要求用户给出的边界已经对齐，
不自动调整。每个分时请求最多 500 个周期，从新到旧分段，返回的 `intervalMinutes`
和 `endExclusive` 必须与请求一致，避免旧版上游把分时请求当作日数据返回。

配置界面按数据选择、时间与粒度、输出设置分区，非公式类别不展示公式参数。点位
支持名称、关键词或精确编码筛选；已选清单显示目录名称和稳定标识，跨页保留选择，
手填标识作为折叠的高级入口。只记录已选项和当前页，不在浏览器扫描全量目录。
`GET /api/v1/platform/modeling-bdm-capabilities` 返回配置启用状态、业务时区与支持的
取数限制，不包含连接地址或凭据，也不将“已配置”声称为“连通”。能力中的标识数上限
是按单次运行请求预算推导的理论值。一个标识可能消耗多次请求。
`GET /api/v1/platform/modeling-bdm-indicators` 按指标编码读取来源绑定，支持分页；
只有 `unitProperty` 的真实 `sourceId` 可以导入属性选择。其他来源仅展示绑定信息，`externalModelCode`
不作为取数标识，不执行 KPI 公式或第三方预测。两条读面沿用 `modeling:view` 权限。

帧的排序、转换与组装交给 worker 的共享计算池，HTTP 读取、计算排队和组装
共用取数总预算。执行中取消会回收计算池，排队取消不影响另一条在途计算。
所有时间转换为 UTC，按时间戳精确外连接，不按各序列位置对齐。缺失和 null
保留为空，数值转换失败计入列统计；文本模式保留文字。接受上游省略零 offset
和空 nextOffset；重复时刻同值去重，冲突值拒绝用于训练。上游 offset 查询
没有快照承诺，一次成功读取不代表并发更新下的全库一致快照。

对齐后保留 `row_limit` 指定的最新行（默认 50,000，最大 200,000），截断写入
溯源和运行记录并展示告警。输出帧最多 200 万个单元格（保留行数乘以选中标识数）。
超过时明确报错，可降低行数上限或缩短时间范围。最多 1,000 次请求，单页响应最多 2 MB。
超时、无效认证、非 JSON、业务码失败或分页不推进都使源节点失败、下游跳过，不用空帧
掩盖失败。客户端无自动重试，不跟随重定向或使用环境代理，HTTPS 校验证书。

BDM 预取在台账读取事务释放后执行，连接与密钥不进入计算子进程。BDM 不加入
平台健康/就绪依赖，不可用只影响相关源节点。
