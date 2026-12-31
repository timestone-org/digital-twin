# DigitalTwin 工作流第三方接口对接文档

文档版本 1.8　接口版本 v1　更新日期 2026 年 12 月 12 日

新集成直接使用工作流创建、配置和训练。训练完成后可将本次结果发布到该工作流的稳定部署地址。
只需调用现有模型时，从[查询已部署模型](#获取全部已部署模型)开始。
既有 `/modeling-instances` 集成可查阅[兼容接入流程](#历史模型实例兼容接入)。

本文按当前主干实现编写。部署方提供网关地址、账号 API 密钥及可用数据源或模板，接口可用性以目标环境版本为准。
示例中的 UUID、列名和数值需要按实际资源替换。
[Platform OpenAPI](../server/services/platform-server/openapi.json) · [工作流页面操作指南](MODELING_TEMPLATE_GUIDE.md) · [建模管理与命令恢复](MODELING_MANAGEMENT_API.md)

## 接入前准备

API 根地址为 `{BASE_URL}/api/v1/platform`。例如 BASE_URL 为 `https://platform.example.com`。浏览器页面前缀 `/ai` 不加入 API 地址。下文接口均使用相对路径。

```http
Authorization: Bearer <用户 APIKey>
Content-Type: application/json
```

同一把用户 APIKey 用于建模、训练、部署和模型调用，无需再签发部署密钥，也不使用旧的 `X-Api-Key` 部署凭据。密钥不放入 URL 或业务日志。

| 权限 | 本流程中的用途 |
| --------------------- | ------------------------------------------------------------ |
| modeling:view | 读取工作流、模板、算子、训练结果、模型版本和部署，调用已发布模型 |
| modeling:manage | 创建、编辑、校验和导入工作流，创建模板或从模板复制工作流 |
| modeling:run | 提交和取消训练、保存定时规则、创建及配置兼容模型实例 |
| modeling:publish | 发布或换版、管理部署、清理训练记录和模型版本；请求自动发布时也需要此权限 |
| dataset:view | 使用平台台账取数时读取真实台账、字段、记录与序列 |
| dataset:record:export | 与 modeling:view 同时具备时，下载已保留的运行端口 CSV |
| ac:view | 使用空调观测算子发起训练、读取这些运行的逐算子结果或下载端口 CSV 时附加 |

创建并发布工作流需要上述四项 `modeling:*` 权限。对已有工作流只读和训练使用 `modeling:view`、`modeling:run`。
仅调用已发布模型使用 `modeling:view`。账号停用、密钥过期或吊销后，后续请求被拒绝。
模型资源按账号权限共享，同一权限下的可见范围不按创建者划分。

成功响应格式如下，各接口的结果放在 `data` 中：

```json
{
  "code": 0,
  "message": "ok",
  "data": {},
  "trace_id": "f14ea9b77b154691aa947da963cd8e12"
}
```

先检查 HTTP 状态，再检查业务 `code`。出现错误时保留 `trace_id`；字段错误可能附带 `details`。网关错误可能返回 HTML 或空体，不能假定所有错误都是 JSON。

`trace_id` 是请求排障标识，不是实例、运行或命令 ID。成功创建使用 HTTP 201，训练提交使用 202，删除成功使用 204 且无响应体，不能把所有成功都按 200 解析。

## 工作流接入流程

### 1. 创建或定位工作流

| 操作 | 方法与路径 | 输入及返回 | 权限 |
| --- | --- | --- | --- |
| 查找已有工作流 | `GET /modeling-pipelines?page=1&size=20&include_instances=false` | 可用 `q` 搜名称或编码。200，`data.items` 中的 `id` 为工作流 UUID。省略 `include_instances` 时也包含历史实例 | `modeling:view` |
| 查看工作流及完整图 | `GET /modeling-pipelines/{pipeline_id}` | 200，返回 `graph`；声明画布 1.1 时还返回 `graph_revision` 和 `computation_key` | `modeling:view` |
| 创建空白工作流或自带图 | `POST /modeling-pipelines` | 必填 `code`、`name`，可传 `description`、`folder_id`、`graph`。201，返回工作流对象 | `modeling:manage` |
| 查询已保存模板 | `GET /modeling-templates?page=1&size=20` | 可用 `q` 搜索。200，从 `data.items` 选 `is_enabled=true` 的模板，保存其 `id` | `modeling:view` |
| 从模板创建工作流 | `POST /modeling-templates/{template_id}:create-workflow` | 必填新工作流的 `code`、`name`，可传 `description`、`folder_id`。201，保存返回的 `data.id` 作为 `pipeline_id` | `modeling:manage` |

用模板 ID 创建的副本拥有独立的图和训练历史，来源模板后续更新时副本保持创建时的结构及参数。
下例假定部署方已提供一份可用的已保存模板。执行示例前设置 `BASE_URL`、`DT_API_KEY` 和 `TEMPLATE_ID`。为创建、训练、发布分别生成不同的幂等键（`CREATE_KEY`、`TRAIN_KEY`、`DEPLOY_KEY`），保留原键以便核查。

```bash
API="$BASE_URL/api/v1/platform"
AUTH="Authorization: Bearer $DT_API_KEY"
CANVAS="X-Modeling-Canvas: 1.1"

curl --fail-with-body --silent --show-error \
  "$API/modeling-templates/${TEMPLATE_ID}:create-workflow" \
  -H "$AUTH" -H "$CANVAS" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $CREATE_KEY" \
  --data '{"code":"chiller-energy-workflow","name":"冷机能耗工作流"}'
```

`TEMPLATE_ID` 是已保存模板版本的 UUID，内置模板目录返回的 `key` 另见[内置设计模板目录](#内置设计模板目录)。
已有工作流 JSON 可先 `POST /modeling-pipelines:inspect-import` 预检，再 `POST /modeling-pipelines:import` 创建。
预检直接发送导出文档并检查 `data.can_import` 与 `data.issues`。导入请求在 `document` 中携带该文档并提供新 `code`、`name`，可选填 `description`、`folder_id`。
导出使用 `POST /modeling-pipelines/{pipeline_id}:export`，便携文档包含图和算子契约版本。
三个操作均需要 `modeling:manage`。
[导入导出字段与响应](../server/services/platform-server/openapi.json)

### 2. 配置并校验工作流

1. `GET /modeling-operators` 获取算子目录和参数 Schema，需要 `modeling:view`。
   按实际数据源和算子配置 `graph.nodes`，用 `graph.edges` 的 `from_node/from_port/to_node/to_port` 指定连线。
   节点用稳定的 `id` 寻址，别名用于显示。台账与能管数据源可用[数据选项接口](#选择真实训练数据)核对。
2. `POST /modeling-pipelines/{pipeline_id}:validate` 提交 `{"graph":{...}}` 校验草稿，省略 `graph` 时校验已保存图。
   需要 `modeling:manage`。HTTP 200 时仍须检查 `data.is_valid`，并读取 `issues` 和 `known_columns`。声明画布 1.1 时还可读取 `observation_issues`。
3. `PATCH /modeling-pipelines/{pipeline_id}` 保存完整 `graph`，可同时更新 `name`、`description`。
   需要 `modeling:manage`，成功返回 HTTP 200 和保存后的工作流。创建时确定的 `code` 保持固定。

新客户端在工作流、模板和运行的画布相关请求上发送 `X-Modeling-Canvas: 1.1`。
图的 `format_version` 可为 `"1.0"` 或 `"1.1"`。1.0 图省略 `observations`，1.1 图必须包含该数组，允许为空。已保存的 1.1 图不能降回 1.0。
保存涉及 1.1 的整图时提交 `expected_graph_revision`，值取自此前读取的 `data.graph_revision`；
收到 HTTP 409、业务码 `41469` 时，核对画布版本或重新读取并合并配置后再保存。
观察节点用于读取计算节点的输出，不参与训练。此请求头用于画布协商，线上推理请求可省略。
[工作流图格式](MODELING_DESIGN.md#图格式与修订保护)

### 3. 提交训练并读取结果

将 `PIPELINE_ID` 设置为工作流 UUID。需要 `modeling:run`；当 `auto_publish=true` 时同时需要 `modeling:publish`。
`auto_publish` 和 `is_keeping_frames` 均默认 `false`。

```bash
curl --fail-with-body --silent --show-error \
  "$API/modeling-pipelines/${PIPELINE_ID}:run" \
  -H "$AUTH" -H "$CANVAS" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $TRAIN_KEY" \
  --dump-header train-response.headers \
  --data '{"trigger":"api","auto_publish":false,"is_keeping_frames":false}'
```

1. HTTP 202 表示已受理。保存 `data.id` 为 `run_id`，并记录响应头 `Modeling-Command-Id`。训练使用提交时的已保存图快照。
2. `GET /modeling-runs/{run_id}` 需要 `modeling:view`。轮询 `data.status`，终态为
   `succeeded`、`failed`、`cancelled`。失败读取 `error_text`。在途训练和上次待保存或待发布的结果可能阻止下一次训练（409）。
3. 成功后继续看 `publication_status`，为 `pending` 时继续查询。字段的其他取值为
   `not_requested`、`published`、`failed`、`skipped`。查看可空的 `publication_error` 获取原因。
   `published_version_id` 指向已封存的模型版本，线上实际版本以部署的 `model_version_id` 为准。
   聚类等纯分析结果可成功完成训练而没有可发布版本。
4. 查询历史运行用 `GET /modeling-runs?pipeline_id={pipeline_id}&pagination=cursor&limit=50`，
   续页原样传回 `data.next` 到 `after`。模型版本列表用 `GET /modeling-model-versions?pipeline_id={pipeline_id}`；
   单版本详情包含 `signature`、`metrics`、`is_servable`。

```bash
curl --fail-with-body --silent --show-error \
  "$API/modeling-runs/$RUN_ID" -H "$AUTH" -H "$CANVAS"
```

取消用 `POST /modeling-runs/{run_id}:cancel`，需要 `modeling:run`，继续查询至终态。
逐算子概览用 `GET /modeling-runs/{run_id}/operator-results`，返回 `data.steps`，含状态、用时及有界指标。
空调观测工作流的节点详情、逐算子概览和 CSV 下载还需要 `ac:view`。
单节点明细和训练时保留的 CSV 见[节点结果](#读取真实评估和节点结果)与[端口下载](#下载已保留的端口-csv)。

### 4. 发布本次训练并调用

将 `RUN_ID` 设置为通过检查的训练 UUID。用 `modeling:publish` 权限提交，HTTP 200 返回部署对象。

```bash
curl --fail-with-body --silent --show-error \
  "$API/modeling-runs/${RUN_ID}:deploy" \
  -H "$AUTH" -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $DEPLOY_KEY" \
  --data '{"is_signature_change_confirmed":false}'
```

首次发布创建部署，后续发布更新同一部署的固定模型版本，沿用部署编码、URL、启停状态和配额。
已有多个历史部署的工作流需要先处理至一个入口，发布返回 409/`41438` 时检查部署列表。
返回 409/`41435` 表示签名发生变化，调用方完成适配后才以新幂等键提交
`is_signature_change_confirmed=true`。公式绑定继续使用原先明确绑定的版本。

保存 `data.code`、`data.signature_url`、`data.invoke_url` 和 `data.model_version_id`。
部署可用后，将返回的 URL 直接拼到 `BASE_URL`，先 GET 签名，再按实际输入字段 POST 对应任务。
调用侧只需 `modeling:view`。示例和返回结构见[调用服务](#调用已发布模型)。

### 定时训练与自动发布

`GET /modeling-pipelines/{pipeline_id}/schedule` 需要 `modeling:view`。读取 `revision`、
`next_run_at`、`last_run_at`、`last_run_id` 和 `last_error`。尚无规则时返回默认状态，`revision=0`。

`PUT /modeling-pipelines/{pipeline_id}/schedule` 需要 `modeling:run`。
启用规则且 `auto_publish=true` 时额外需要 `modeling:publish`。用读取的 `revision` 作为 `expected_revision`。

```json
{"is_enabled":true,"interval_minutes":1440,"auto_publish":false,"expected_revision":0}
```

周期范围为 5–525600 分钟，默认 1440。可通过 `first_run_at` 指定未来的带时区时间。
修订冲突（409/`41441`）时先重新读取规则。写入通过修订号防止并发覆盖，超时后先读取当前规则核对。
规则由 worker 执行，上一轮仍在执行时跳过本轮，停机期间错过的周期不会集中补跑。

普通训练默认只保存模型。提交时选择自动发布，服务端在训练成功后检查发布条件。
已有部署的通用定时回归或分类自动换版需要同源、按时间切分的评估样本，至少 5 条晚于现用版本的数据边界；
两版按同一批样本比较 MAE 或分类错误率，误差下降超过 `1e-9` 且满足签名检查才换版。
已有部署的规则模型按发布条件校验，异常检测因缺少可比较的监督目标而跳过定时自动换版。
跳过或发布失败时旧部署继续服务，原因从训练记录读取。
[定时训练说明](MODELING_TEMPLATE_GUIDE.md#定时重新训练)

### 空调房间预测工作流

包含空调观测算子的通用工作流训练额外需要 `ac:view`，通用 `/schedule` 不支持为这类工作流启用规则。
房间试算和 OPC UA 发布使用空调预测配置中的固定模型版本，按用途和房间、单机或精确运行组合绑定。

| 操作 | 方法与路径 | 权限与行为 |
| --- | --- | --- |
| 读取当前绑定 | `GET /ac-models/{model_id}/workflow-bindings` | `ac:view`，具备 `modeling:view` 时可见模型评估说明中的建模元数据 |
| 读取可绑定版本 | `GET /ac-models/{model_id}/workflow-candidates` | 同时需要 `ac:view` 和 `modeling:view` |
| 保存绑定 | `PUT /ac-models/{model_id}/workflow-bindings` | 同时需要 `ac:manage` 和 `modeling:publish`，`bindings` 为整组替换 |
| 空调业务试算 | `POST /ac-models/{model_id}:predict` 或 `:predict-shutdown-loss` | `ac:view`，按相应空调业务输入契约调用 |

这里的 `model_id` 是空调预测配置 UUID。绑定项使用 `kind`、`model_version_id`，可用 `serial`
选择单台机组，或用 `running_set` 指定 2–32 个不重复的机组序号。二者互斥，均省略表示房间范围。
保存前先读取当前绑定，保留仍需使用的项，去掉只读的 `assessment`，再将整组放入 `bindings` 提交。
[空调预测配置与发布](AC_MODEL_DESIGN.md) · [绑定字段与试算输入](../server/services/platform-server/openapi.json)

## 内置设计模板目录

内置设计模板目录另有只读 `GET /modeling-builtin-templates`，需要 `modeling:view`，
按 `page/size/q/category` 在服务端检索，返回 `Page`。每项为 `{key,label,hint,category}`，
不包含用户模板 UUID 或图；它是创建普通工作流时的程序内置选项，不替代已保存模板接口。

## 获取全部已部署模型

`GET /modeling-deployments`

权限：`modeling:view`。成功：HTTP 200。使用同一把用户 APIKey，无请求体。可选 `code`、`model_version_id`、`instance_id`、`is_enabled` 做精确组合过滤，不传时查询全部部署。

未传分页参数时，返回的 `data` 是全部部署服务组成的数组，不是 `data.items`。按创建时间由新到旧返回，没有部署时为 `[]`。列表可能保留历史多入口记录；新建部署遵守每工作流唯一入口，同工作流第二次创建返回 409。

管理端可以显式传 `page` 或 `size` 请求后端分页，此时 `data` 改为
`{items,page,size,total}`；只传一个时另一项缺省为 `page=1`、`size=20`，页大小上限 200。
不传这两个参数始终保持上述数组响应。新增 `q` 支持服务名称/编码/说明、固定模型名称及工作流
名称/编码检索，可以与精确过滤组合。`q` 去除两端空白、忽略大小写，最多 128 字符，
`%`、`_` 和反斜杠按字面检索；空白等于不检索。单独传 `q` 仍返回过滤后的数组。

列表同时包含启用、停用和当前不可服务的部署。选择 `is_enabled=true` 且 `is_servable=true` 的记录，然后[读取签名并调用](#调用已发布模型)。

| 返回字段 | 说明 |
| ---------------------------------------- | ---------------------------------------------------------------- |
| id | 部署服务 UUID |
| code | 调用地址使用的服务编码，拼入 /open-models/{code} |
| name、description | 部署服务名称和说明 |
| model_version_id | 固定的模型版本 UUID |
| model_name、model_version | 模型名称与版本号 |
| task | 固定版本的模型任务类型，用于选择 :predict、:detect 或 :calculate |
| invoke_url | 对应任务的 POST 调用路径，包含 /api/v1/platform 前缀 |
| signature_url | 查询此部署输入输出参数的 GET 路径，包含 /api/v1/platform 前缀 |
| is_enabled | 部署是否启用 |
| is_servable、unservable_reason | 固定版本是否可服务，以及不可服务原因 |
| max_rows_per_call、rate_limit_per_minute | 单次行数与每分钟配额 |
| created_at、updated_at | UTC RFC3339 时间 |
| created_by_name | 创建者展示名，可为 null |
| revision | 部署修订号，修改或切换版本时用于并发检查 |
| key_count | 历史部署密钥数量的兼容字段，新接入可忽略，不需要再获取部署密钥 |

响应示例：

```json
{
  "code": 0,
  "message": "ok",
  "data": [
    {
      "id": "019c0000-0000-7000-8000-000000000005",
      "code": "chiller-01-energy-api",
      "name": "一号冷机能耗服务",
      "description": null,
      "model_version_id": "019c0000-0000-7000-8000-000000000004",
      "model_name": "一号冷机能耗版本",
      "model_version": 1,
      "task": "regression",
      "invoke_url": "/api/v1/platform/open-models/chiller-01-energy-api:predict",
      "signature_url": "/api/v1/platform/open-models/chiller-01-energy-api",
      "is_enabled": true,
      "is_servable": true,
      "unservable_reason": null,
      "max_rows_per_call": 200,
      "rate_limit_per_minute": 60,
      "revision": 1,
      "key_count": 0,
      "created_by_name": null,
      "created_at": "2026-10-28T01:00:00.000Z",
      "updated_at": "2026-10-28T01:00:00.000Z"
    }
  ],
  "trace_id": "f14ea9b77b154691aa947da963cd8e12"
}
```

调用示例，BASE_URL 和 DT_API_KEY 从环境变量读取：

```bash
curl --silent --show-error \
  "$BASE_URL/api/v1/platform/modeling-deployments" \
  -H "Authorization: Bearer $DT_API_KEY"
```

`task` 为必填字符串：`regression`、`classification` 调用 `:predict`，
`anomaly_detection` 调用 `:detect`，`rule_calculation` 调用 `:calculate`。
类型对应本记录固定的模型版本，不跟随源流水线或新发布的版本改变。
列表不包含完整输入输出签名。选择记录后 GET `signature_url` 读取真实输入字段，
再 POST `invoke_url` 调用。两个 URL 均为同源相对路径；停用或不可服务时仍返回路径，
不代表可以调用。签名顶层 `task` 和 `output.task` 与该部署固定版本一致。

## 找回实例、历史运行和历史版本

以下读取均需 `modeling:view`，成功 HTTP 200。实例列表包含未训练、失败、未发布、未部署的实例，部署列表不能替代它。

| 场景 | 方法与路径 | 当前查询参数 | data 形状 |
| ---------------- | ------------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| 模型实例全集 | `GET /modeling-instances` | 分页、`q`、`code`、模板/运行状态/归档筛选 | 页码或游标集合 |
| 实例详情 | `GET /modeling-instances/{instance_id}` | 无 | 实例对象 |
| 历史训练运行 | `GET /modeling-runs` | 分页、`instance_id`/`pipeline_id`、状态/时间筛选 | 页码或游标集合 |
| 全部固定模型版本 | `GET /modeling-model-versions` | 分页、`instance_id`/`pipeline_id`、任务/归档等筛选 | 页码或游标集合 |
| 单个模型版本详情 | `GET /modeling-model-versions/{version_id}` | 无 | 版本对象，含 signature、metrics、fingerprint |

这些列表默认 `page=1&size=20`，`size` 范围 1–200，返回 `{items,page,size,total}`；空页 `items=[]`。新接入可用 `pagination=cursor&limit=100`，返回 `{items,next,has_more}`。实例的 `q` 按名称或编码模糊匹配，精确编码查询使用 `code`。**从模板创建的实例，其 `instance.id` 与对应 `pipeline_id` 相同**，查询该实例运行和版本推荐传 `instance_id`，原 `pipeline_id` 继续兼容。通用设计流水线对应的 `instance_id` 为 null；两个筛选同时给出但不同会返回 400。

页码模式的实例按 `(updated_at DESC,id DESC)`，运行按 `(created_at DESC,id DESC)`，版本按 `(version DESC,id DESC)` 排序；页码翻页期间新增或修改资源可能改变页边界。游标模式统一按 `(created_at DESC,id DESC)`，绑定筛选条件，不提供跨请求快照保证。筛选参数、归档可见范围及关联部署查询见 [管理查询契约](MODELING_MANAGEMENT_API.md#1-模型列表与关系)。

### 实例和运行字段

实例列表与详情返回相同形状：

| 字段 | 含义 |
| -------------------------------------------- | ------------------------------------- |
| id、code、name、description | 实例 UUID、唯一编码、名称、可空说明 |
| template_id、template_name、template_version | 创建时固定的模板版本；不会随模板更新 |
| task | 实例对应的模型任务类型，训练前即可读取 |
| revision | 当前配置修订号，用于完整配置保存 |
| archived_at | 归档 UTC 时间，未归档为 null |
| latest_run | 最近创建的运行摘要；从未训练时为 null |
| created_at、updated_at | 实例的 UTC 时间 |

`latest_run` 和运行列表条目含 `id`、`pipeline_id`、`instance_id`、`published_version_id`、`auto_publish`、`publication_status`、`publication_error`、`status`、`trigger`、`started_at`、`finished_at`、`duration_ms`、`row_count`、`is_source_truncated`、`is_keeping_frames`、`error_text`、`created_by_name`、`created_at`。
`published_version_id` 是该次运行产出的已封存版本 UUID，尚未封存时可为 null。与部署的对应关系可通过版本的 `deployments_url` 核对。
开始和结束时刻、时长、行数、错误及创建者展示名可能为空。

实例列表示例（为便于阅读，后续示例中的对象均放在统一信封的 `data` 内）：

```json
{
  "items": [
    {
      "id": "019c0000-0000-7000-8000-000000000002",
      "code": "chiller-01-energy",
      "name": "一号冷机能耗模型",
      "description": null,
      "template_id": "019c0000-0000-7000-8000-000000000001",
      "template_name": "冷机能耗模板",
      "template_version": 1,
      "task": "regression",
      "revision": 1,
      "archived_at": null,
      "latest_run": null,
      "created_at": "2026-10-30T01:00:00.000Z",
      "updated_at": "2026-10-30T01:00:00.000Z"
    }
  ],
  "page": 1,
  "size": 20,
  "total": 1
}
```

### 版本字段和反查关系

版本列表条目含 `id`、`pipeline_id`、`instance_id`、`run_id`、`folder_id`、`version`、`name`、`algo`、`task`、`is_servable`、`serving_channel`、`unservable_reason`、`feature_keys`、`target_key`、`created_by_name`、`created_at`、`archived_at`、`deployment_count`、`deployments_url`。`target_key` 对异常检测和规则为 null；`serving_channel` 为 `json` 或 `binary`。版本详情另含 `description`、`signature`、`metrics`、`fingerprint` 和 `has_legacy_utc_time_features`（是否含按 UTC 缺省值计算的历史时间特征），关联部署按返回的 `deployments_url` 游标读取，不内嵌无限数组。

版本详情的完整形状示例：

```json
{
  "id": "019c0000-0000-7000-8000-000000000004",
  "pipeline_id": "019c0000-0000-7000-8000-000000000002",
  "instance_id": "019c0000-0000-7000-8000-000000000002",
  "run_id": "019c0000-0000-7000-8000-000000000003",
  "version": 1,
  "name": "一号冷机能耗版本",
  "folder_id": null,
  "algo": "linear_regression",
  "has_legacy_utc_time_features": false,
  "task": "regression",
  "is_servable": true,
  "serving_channel": "json",
  "unservable_reason": null,
  "feature_keys": ["temperature", "load"],
  "target_key": "energy",
  "created_by_name": null,
  "created_at": "2026-10-30T02:00:00.000Z",
  "archived_at": null,
  "deployment_count": 0,
  "deployments_url": "/api/v1/platform/modeling-model-versions/019c0000-0000-7000-8000-000000000004/deployments",
  "description": null,
  "signature": {
    "format_version": "1.0",
    "requires_timestamp": false,
    "inputs": [
      {
        "key": "temperature",
        "label": "温度",
        "unit": "℃",
        "dtype": "number",
        "is_required": true,
        "default_on_missing": null,
        "training_stats": { "min": 10.0, "max": 40.0 }
      },
      {
        "key": "load",
        "label": "负荷",
        "unit": "kW",
        "dtype": "number",
        "is_required": true,
        "default_on_missing": null,
        "training_stats": { "min": 100.0, "max": 800.0 }
      }
    ],
    "derived": [],
    "output": {
      "key": "energy",
      "label": "能耗",
      "unit": "kWh",
      "dtype": "number",
      "task": "regression"
    }
  },
  "metrics": {"r2":0.9,"rmse":12.0},
  "fingerprint": {}
}
```

该示例说明字段结构，不代表任意真实模型具有这些指标或训练统计。管理端版本详情可能含训练分布信息；对外 `GET /open-models/{code}` 会去掉输入的 `training_stats`，二者不能作为完全相同的响应使用。`fingerprint`、报告和签名目前是可扩展对象，应保留实际结构，不能从示意值补出缺失信息。

从部署打开配置的真实反查顺序：

1. 部署的 `model_version_id` → `GET /modeling-model-versions/{version_id}`。
2. 使用版本的 `pipeline_id` 读取 `GET /modeling-pipelines/{pipeline_id}` 获得当前工作流。
3. 使用版本的 `run_id` 读取运行详情，`data.graph` 为训练时冻结的完整图。
4. 对于 `instance_id` 有值的历史模型实例，也可用 `GET /modeling-instances/{instance_id}/configuration?run_id={run_id}` 读取历史参数映射，省略 `run_id` 时读取当前实例配置。

版本关联部署使用 `GET /modeling-model-versions/{version_id}/deployments`；运行列表及详情中的 `published_version_id` 可定位发布版本。所有反查均使用 UUID，调用服务时才使用部署 `code`；不能用名称、部署 UUID 或模型版本 ID 代替实例 UUID。

## 历史模型实例兼容接入

本节供已有 `/modeling-instances` 集成继续维护实例的配置、训练和部署使用。

### 第一步 选择模板

`GET /modeling-templates?page=1&size=20`

权限：`modeling:view`。成功：HTTP 200。无请求体。

| 参数 | 是否必填 | 说明 |
| ---- | -------- | ----------------------------- |
| page | 否 | 页码，默认 1，最小 1 |
| size | 否 | 每页数量，默认 20，范围 1–200 |
| q | 否 | 可选检索词 |

返回 `data.items` 模板数组，以及 `page`、`size`、`total`。需要更多模板时继续翻页。

选择 `is_enabled=true` 的模板，并保存以下字段：

| 返回字段 | 用途 |
| ---------- | ------------------------------------------------ |
| id | 具体模板版本的 ID，后续作为 template_id |
| name、code | 模板名称和业务编码 |
| version | 模板版本号 |
| task | 此模板快照的模型任务类型，发布新版不改变旧版类型 |
| node_count | 节点数量，帮助核对配置是否完整 |
| is_enabled | 是否允许基于该模板创建新实例 |

模板后续发布新版本不会自动升级已有模型实例。

### 第二步 获取全部配置

`GET /modeling-templates/{template_id}/configuration`

权限：`modeling:view`。成功：HTTP 200。`template_id` 使用第一步取得的模板 ID。

| 返回字段 | 说明 |
| ------------------------ | ------------------------------------------------------------ |
| data.configuration | 可供创建和配置模型使用的完整参数对象 |
| data.configuration.nodes | 节点 ID 到参数对象的映射 |
| data.json_schema | 用于校验整份 configuration 的 JSON Schema |
| data.nodes | 每个节点的 id、alias、operator、config、known_columns 等说明 |

`nodes[].operator` 包含算子说明、参数 Schema 和输入输出端口。第三方应基于这些信息展示和校验参数，保留全部节点 ID，只修改节点参数，不修改模板结构。

### 第三步 创建模型

`POST /modeling-instances`

权限：`modeling:run`。成功：HTTP 201。建议携带 `Idempotency-Key`，避免网络重发造成重复创建。

| 字段 | 必填 | 说明 |
| ------------- | ---- | ------------------------------------------------------------------------- |
| template_id | 是 | 第一步选中的模板 UUID |
| code | 是 | 唯一编码，1–64 字符；以字母或数字开头，可含字母、数字、点、下划线和连字符 |
| name | 是 | 模型名称，1–128 字符 |
| description | 否 | 模型说明；非空时 1–512 字符 |
| configuration | 否 | 第二步取得并修改后的完整参数对象；省略或为 null 时使用模板默认配置 |

```json
{
  "template_id": "019c0000-0000-7000-8000-000000000001",
  "code": "chiller-01-energy",
  "name": "一号冷机能耗模型"
}
```

保存返回的 `data.id` 作为 `instance_id`，并保存 `data.revision`。新实例的修订号为 1。返回对象还包括模型名称、编码、来源模板版本、`task` 和最近运行摘要等信息。

读取模型实例列表使用 `GET /modeling-instances?page=1&size=20`（支持 `q`，权限 `modeling:view`），
详情使用 `GET /modeling-instances/{instance_id}`。`task` 在训练前就可获取，
表示当前实例固定结构对应的任务种类；它不表示已经有可调用的模型版本或部署。
已发布模型版本列表 `GET /modeling-model-versions` 的每条记录同样包含 `task`。

创建时已提交完整 configuration，且不需再修改时，可以直接进入第五步训练。

### 第四步 一次配置所有参数

更新已有模型前，可读取当前配置和修订号：

`GET /modeling-instances/{instance_id}/configuration`

该读取接口需要 `modeling:view`。取同一响应中的 `data.configuration` 和 `data.instance.revision` 作为编辑起点。

需要基于历史训练继续优化时，使用
`GET /modeling-instances/{instance_id}/configuration?run_id={run_id}`。
使用该次运行固定的流水线生成节点配置与 Schema，同时返回实例当前修订号；读取本身不修改实例。
先核对历史参数，再通过下述 PUT 保存和重新训练。`run_id` 必须属于当前实例，其他实例的运行返回 404。
从已部署版本继续优化时，可先读取 `GET /modeling-model-versions/{model_version_id}`，取得其 `run_id`。
历史流水线结构与当前实例不兼容，或参数已不受当前算子支持时返回 400；
此时应核对相应模板和算法版本，不能把历史参数直接应用到不同结构。

节点和连线的结构变更属于设计权限。具有 `modeling:manage` 的平台设计者可在实例页
保存当前草稿后使用“优化流水线结构”，从该模型已保存的流水线和配置复制新设计，
编辑保存后可直接训练新工作流。只具备查看、训练和发布权限的账号可配置既定结构。
复制和调整新工作流不会改写原模型或线上部署。

提交全部参数：

`PUT /modeling-instances/{instance_id}/configuration`

权限：`modeling:run`。成功：HTTP 200。

| 字段 | 必填 | 说明 |
| ----------------- | ---- | ---------------------------------------- |
| expected_revision | 是 | 当前模型修订号，至少为 1 |
| configuration | 是 | 完整节点参数对象，节点集合必须与模板一致 |
| name | 否 | 同时修改模型名称；省略或为 null 时不修改 |
| description | 否 | 省略时不修改，显式 null 可清空说明 |

下面与页面示例一致，演示 source、split、model 三个节点的配置结构。实际模板若还有其他节点，必须一并提交；应从接口返回的 configuration 复制并修改，不能直接套用这三个节点。

```json
{
  "expected_revision": 1,
  "configuration": {
    "nodes": {
      "source": {
        "table_code": "chiller-01",
        "columns": ["temperature", "load", "energy"],
        "since": "-90d",
        "until": ""
      },
      "split": {
        "target_column": "energy",
        "test_ratio": 0.2,
        "method": "time_order"
      },
      "model": {"use_intercept": true}
    }
  }
}
```

成功后返回更新的模型实例，`revision` 增加 1。参数不合法返回 400；修订冲突或模型仍在训练时返回 409。遇到冲突应重新读取并核对修改，不要直接用新修订号覆盖其他人的配置。

#### 选择真实训练数据

先检查 `nodes[].operator.code`，按实际来源选择参数和目录。“台账取数” `ledger_source` 和“能管取数” `bdm_source` 是两条数据路径，不能把同名目录、点位 ID 和台账编码混用。模板中的 `known_columns` 是当前图的静态列推导，可能为 null，不是当前 APIKey 的完整数据目录，也不证明所选时间段已有数据。

**平台台账 `ledger_source`** 使用 `table_code`、`columns`、`since`、`until`、`row_source`、`row_limit`。其中 `columns=[]` 表示当前全部列，`row_source` 是 `collect/manual/import/all`，默认 `collect`；`all` 中同一时刻可能有多条人工/导入记录。取数默认保留最新 50,000 行，最大 200,000 行，截断会进入运行标记。`should_drop_empty_columns` 默认 false，开启后全空列可能不再出现在下游。

以下平台台账读取另需 `dataset:view`，成功 HTTP 200：

| 方法与路径 | 选项和结果 |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /dataset-tables?page=1&size=20&q=...` | `data.items` 中读取真实 `id/code/name`、`collect_interval_ms`、`last_collected_ts`、`is_enabled`；后两者不是完整数据覆盖证明 |
| `GET /dataset-tables/{table_id}` | 表详情含全部 `columns` |
| `GET /dataset-tables/{table_id}/columns` | `data` 是列数组，含 `key/name/unit/decimals/data_type/source/agg/node_key`；配置 `columns` 使用 key |
| `GET /dataset-tables/{table_id}/records` | 按 `since/until` 查真实数据行；`limit` 默认 100、最大 200，下一页原样传 `after=data.next`，以 `has_more` 判断结束 |
| `GET /dataset-tables/{table_id}/series` | 重复 `keys=列key` 传选中列，支持 `since/until`；最多 50 列、20,000 行，返回序列及截断信息 |

目录地址用表 UUID；保存模型源参数使用该表返回的 `code`。记录时间字段是 `ts`；序列返回 `data.series[列key][]`，每个元素为 `{ts,value}`，另有 `is_truncated/limit`。不要求在列选择器里伪造一列时间。读取样本可以做训练前核对，但当前没有独立的“训练数据覆盖报告”或“一键预检”契约。没有数据时不能以占位行、0 或随机数据替代。

**能管取数 `bdm_source`** 在训练时由 platform worker 主动调用部署配置授权的外部能管历史接口。浏览器和模型参数不提交外部 URL 或密钥，保存 configuration 本身不上传历史数据。当前按需拉取，不维护独立历史副本或增量同步任务；每次运行按当前窗口重新取数。

以下目录读取使用平台账号 APIKey 与 `modeling:view`，不使用外部能管密钥：

| 方法与路径 | 查询与 data 字段 |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /modeling-bdm-capabilities` | `is_configured/timezone/minute_intervals/max_identifiers/max_formula_identifiers/max_rows/load_timeout_s`；反映配置和上限，不探测连通性 |
| `GET /modeling-bdm-catalogs` | `kind=point/raw/formula`；`page=1,size=50` 默认，size 最大 200；data 含 `kind/items/page/size/total/system_filter_available` |
| `GET /modeling-bdm-systems` | `items` 系统名数组与 `system_filter_available` |
| `GET /modeling-bdm-indicators` | `page/size/code`；data 含 `items/page/size/total`；指标的 `sources` 给出 `source_type/source_id/source_property/alias/unit/is_selectable` |

能管目录条目含 `identifier/code/name/system/history_available/table_type/unit`。`history_available` 可能为 null，仅是上游声明，不包含最早/最晚覆盖时刻。点目录支持 `name/keyword/code/system/include_unqueryable`；属性和公式不支持 keyword/code 过滤，公式不支持 system 过滤；不支持的组合返回 400。`system_filter_available=false` 时不可继续按系统筛选。指标来源仅 `source_type=unitProperty` 且 `source_id` 有效时标为可选，不把所有指标来源都当历史取数能力。

节点配置中 `kind=point` 的 identifiers 是真实 `pointId`，`raw` 是 `propertyId`，`formula` 是公式 `code`。标识至少一项且不得重复，配置无固定项数上限，每个标识输出一列。能力中的 `max_identifiers` 与 `max_formula_identifiers` 均为源节点请求预算推导出的理论上限，一个标识可能有多次请求。`value_type=number/string`，无法转数值的样本保留为空并计数。`row_limit` 默认 50,000、最大 200,000，按对齐后最新行截断。保留行数乘以标识数超过 200 万时，源节点明确报错。

`since` 可用 UTC 绝对时刻或 `-7d/-12h`，`until` 留空固定为本次运行时刻；区间左闭右开。上游无时区时间按能力返回的显式能管时区解释，再转 UTC 精确对齐；缺值不补零、不自动插值。公式支持 `day/month/hour/minute`，分钟间隔以 capabilities 为准；小时/分钟 `time_alignment=complete` 向内取完整周期，`strict` 要求请求边界严格对齐。

当前 worker 调用外部 `/points/query`、`/raw/query` 或 `/formula/query`，长窗分段、按标识分页，并有请求次数、offset、响应大小及总时限上限。上游 offset 分页没有跨页快照保证；同标识同时间的不同值会被拒绝。取数失败使该节点失败，不返回空成功帧。这些外部地址由部署连接的基础地址解析，不能直接拼到本平台 `/api/v1/platform` 下调用。需要快照或游标一致性、独立覆盖时段查询或增量同步时，需先补上游与平台契约。

### 第五步 训练与查询结果

开始训练：

`POST /modeling-instances/{instance_id}:train`

权限：`modeling:run`。成功：HTTP 202。建议携带 `Idempotency-Key`。

```json
{"trigger": "api"}
```

202 表示训练已提交，尚未完成。保存返回的 `data.id` 作为 `run_id`。

查询训练结果：

`GET /modeling-runs/{run_id}`

权限：`modeling:view`。成功：HTTP 200。可按例如 2 秒的间隔轮询；这是接入建议，不是服务端完成时限。

| data.status | 含义 | 接入方处理 |
| ----------- | ---------- | --------------------------------------- |
| pending | 排队等待 | 继续查询 |
| running | 训练执行中 | 继续查询 |
| cancelling | 正在取消 | 等待终态 |
| succeeded | 训练成功 | 查询 `publication_status`、`published_version_id`；已有可服务版本时进入第七步 |
| failed | 训练失败 | 读取 error_text，修正配置后使用新键训练 |
| cancelled | 已取消 | 结束本次流程 |

返回对象还包括 `nodes` 节点状态、`duration_ms`、`row_count`、`error_text` 等。`is_source_truncated=true` 表示取数达到上限，需要核对训练样本是否充分。

需要取消时调用：

`POST /modeling-runs/{run_id}:cancel`

该接口需要 `modeling:run`，无请求体。取消在节点边界生效，应继续查询至终态。同一实例只允许一个在途运行，排队、训练或取消期间不能同时启动另一次训练。

#### 读取真实评估和节点结果

运行详情的 `graph` 是本次运行冻结的图，`nodes` 只有节点状态摘要，轮询它不会取得完整评估数据。每个摘要含 `node_id/operator/alias/ordinal/status/duration_ms/has_preview/error_text`，按节点读取：

`GET /modeling-runs/{run_id}/nodes/{node_id}`

权限 `modeling:view`，成功 HTTP 200。node_id 使用冻结运行中的真实节点 ID，不能使用显示别名。响应在摘要字段上增加：

| 字段 | 使用方式 |
| -------------------- | ----------------------------------------------- |
| preview | 按输出端口组织的有界摘要，不是完整训练数据 |
| is_preview_truncated | 摘要是否被截断；不能把截断摘要当全样本 |
| report | 真实算子报告与图表数据，可为 null；按返回块渲染 |
| fitted | 学到的参数，可为 null；读取不修改拟合结果 |
| exported_ports | 本次已留下 CSV 的输出端口名数组 |

各任务实际产物不同，只有流水线中对应算子执行并留下结果时才能展示：

| 任务 | 已有评估/报告举例 | 不可推断的内容 |
| ---------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| 回归 | R²、RMSE、MAE、MAPE、最大误差、残差统计、真实-预测散点；线性系数、树模型重要性等依实际算法 | 不能要求所有算法都有同一套贡献；MAPE 等未定义时可为 null |
| 数值二分类 | accuracy/precision/recall/f1、混淆矩阵、类别分布；打分帧有概率列时可有 ROC/PR/校准等报告 | 没有概率列不能补概率曲线，分母为 0 的指标不能改成 0 |
| 异常检测 | 测试行数、异常率、阈值、判定分布 | 没有故障标签不能声称测试准确率、故障概率或故障原因 |
| 规则计算 | 按冻结业务规则计算的主数值、明细、命中条件及摘要 | 不生成训练准确率或拟合曲线 |

模型版本详情中的 `metrics` 是发布时冻结的指标集合；节点 report/preview 才是运行中更详细的结果入口。旧运行可能没有 report 或 fitted，未发布运行受保留策略清理，不能承诺永久保留所有训练过程。

#### 下载已保留的端口 CSV

训练请求可显式使用 `{"trigger":"api","is_keeping_frames":true}`。默认 false。开启后仍须对象存储可用且导出成功；先查看节点的 `exported_ports`，只对确实存在的端口提供下载按钮。

`GET /modeling-runs/{run_id}/frames/{node_id}?port={port}`

权限须同时具备 `modeling:view`、`dataset:record:export`。成功 HTTP 200，`Content-Type: text/csv; charset=utf-8`，`Content-Disposition` 给出文件名；此端点直接返回文件，**不走 JSON 信封**。`port` 默认 `frame`，应优先使用 exported_ports 返回的真实端口名。

CSV 有时间索引时第一列叫 `__ts__`，当前导出值为 Unix 毫秒整数；它与推理请求中 RFC3339 字符串的同名保留键格式不同。每个导出最多 200,000 行。未启用保留、端口无产物、对象存储未配置或产物已过期时返回 404；不能把重跑出的新数据冒充上一次运行的原始产物。

### 第六步 封存或命名模型版本

`POST /modeling-model-versions`

权限：`modeling:publish`。成功：HTTP 201。建议携带 `Idempotency-Key`；成功响应的 `Location` 指向版本详情。

| 字段 | 必填 | 说明 |
| ----------- | ---- | ---------------------------------- |
| run_id | 是 | 第五步状态为 succeeded 的运行 UUID |
| name | 是 | 版本名称，1–128 字符 |
| description | 否 | 版本说明；非空时 1–512 字符 |

```json
{
  "run_id": "019c0000-0000-7000-8000-000000000003",
  "name": "一号冷机能耗版本"
}
```

保存返回的 `data.id` 作为 `model_version_id`。`data.signature` 是实际输入输出签名。必须确认 `data.is_servable=true` 才进入部署；为 false 时查看 `unservable_reason`。

同一次运行只保留一个模型版本。训练已自动封存版本时，此接口复用该版本并更新名称和说明，省略 `description` 会清空原说明。只改名称且需保留说明时，使用版本 PATCH 并省略 `description`。
同一账号以原 `Idempotency-Key` 重放时返回原提交回执。

### 第七步 部署模型

`POST /modeling-instances/{instance_id}:deploy`

需要 `modeling:publish`，成功返回 HTTP 201。建议携带 `Idempotency-Key`。所选版本必须属于当前模型实例，且可以提供服务。该接口仅用于首次创建部署。已有部署时请使用[换版接口](#已有部署维护回切和版本退役)。

| 字段 | 必填 | 说明 |
| --------------------- | ---- | ------------------------------------------------------------------- |
| model_version_id | 是 | 已封存且可服务的版本 UUID，可从运行的 `published_version_id` 取得 |
| code | 是 | 稳定服务编码，2–63 字符；仅小写字母、数字和连字符，以字母或数字开头 |
| name | 是 | 服务名称，1–128 字符 |
| description | 否 | 服务说明；非空时 1–512 字符 |
| max_rows_per_call | 否 | 单次行数上限，默认 200，范围 1–1000 |
| rate_limit_per_minute | 否 | 每个用户账号在此部署上的每分钟配额，默认 60，范围 1–6000 |

```json
{
  "model_version_id": "019c0000-0000-7000-8000-000000000004",
  "code": "chiller-01-energy-api",
  "name": "一号冷机能耗服务",
  "max_rows_per_call": 200,
  "rate_limit_per_minute": 60
}
```

保存 `data.code` 用于[模型调用](#调用已发布模型)，`data.id` 用于部署管理。部署完成后继续使用原来的账号 API 密钥。

部署固定指定版本。普通训练只封存新版本，部署换版由发布动作或明确启用的自动发布执行。

## 已有部署维护、回切和版本退役

| 操作 | 方法与路径 | 权限与成功状态 |
| ------------------ | ------------------------------------------------------ | ----------------------------------------------------- |
| 部署详情 | `GET /modeling-deployments/{deployment_id}` | modeling:view，200 |
| 修改部署 | `PATCH /modeling-deployments/{deployment_id}` | modeling:publish，200，返回完整部署对象 |
| 删除部署 | `DELETE /modeling-deployments/{deployment_id}` | modeling:publish，204，无响应体 |
| 近 30 天调用统计 | `GET /modeling-deployments/{deployment_id}/call-stats` | modeling:view，200，data 为 `{day,total,failed}` 数组 |
| 修改版本名称、说明和文件夹 | `PATCH /modeling-model-versions/{version_id}` | modeling:publish，200，返回完整版本对象 |
| 退役版本 | `DELETE /modeling-model-versions/{version_id}` | modeling:publish，204，无响应体 |

部署 PATCH 接受 `name`、`description`、`model_version_id`、`is_enabled`、`max_rows_per_call`、`rate_limit_per_minute`、`expected_revision` 和 `is_signature_change_confirmed`。切换到其他版本时必须提交当前修订号。
部署编码在创建时确定。配额范围同创建接口。部署 PATCH 的业务字段为 null 时保留原值。版本元数据 PATCH 的 `description:null` 会清空说明，`name:null` 会保留名称，`folder_id:null` 会将版本移至未归类。

停用示例：

```json
{"expected_revision": 1, "is_enabled": false}
```

部署 PATCH 换版与专用切换动作都校验修订号、归属和签名。新接入可使用 `POST /modeling-deployments/{deployment_id}:switch`。请求示例：

```json
{
  "expected_revision": 2,
  "model_version_id": "019c0000-0000-7000-8000-000000000006",
  "is_signature_change_confirmed": false
}
```

部署更新在同一事务中修改版本引用并推进 `revision`；带 `expected_revision` 的 PATCH 会拒绝覆盖冲突，只修改名称、说明、配额或启停时可以省略修订号，此时没有覆盖冲突保护。受控 `:switch` 和 `:rollback` 必须给修订号，并校验同一模型、同任务、未归档、可服务及签名变化确认；切换历史与请求说明见 [部署管理契约](MODELING_MANAGEMENT_API.md#3-部署修订换版与回滚)。已解析版本的在途推理继续使用原版，提交后新解析请求使用新引用；这不是所有在途请求同时切换的全局屏障，不提供自动健康探测或自动回滚。

单独删除部署会清理历史部署密钥和调用记录，模型版本与换版历史继续保留。旧版退役接口有部署、公式绑定或切换历史引用时返回 409，停用引用仍算引用。可恢复管理使用实例和版本的 `:archive/:restore`，保留编码、版本与历史。
工作流、训练记录和模型版本可先读取 `/deletion-impact`，再通过 `:delete` 确认删除关联资源，见[建模管理与命令恢复接入](MODELING_MANAGEMENT_API.md#4-持久命令与超时核查)。
删除请求携带同一幂等键时可回放原提交结果。未带键删除已不存在的资源时返回 404。

调用统计只列实际记录过调用的日期，不补齐空日；签名读取、鉴权和配额阶段的拒绝不属于已记录推理调用，不能把该统计当完整访问审计。原始账号 APIKey 不应进入统计或日志。

## 调用已发布模型

### 读取模型签名

`GET /open-models/{code}`

权限为 `modeling:view`，成功返回 HTTP 200。`code` 使用部署列表或发布响应中的服务编码。

此接口的 `data` 本身就是模型签名。重点读取：

| 字段 | 用途 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| task、invoke_url | 固定版本的模型任务和推荐 POST 调用路径，无需根据名称或算法猜测 |
| inputs[].key | 每行 JSON 中应提供的输入字段名 |
| inputs[].dtype、unit | 输入类型及单位 |
| inputs[].is_required、default_on_missing | 必填提示与可用填充值提示；当前 default_on_missing 为数值或 null，不是策略对象；null 不表示填零 |
| inputs[].missing_policy | 回归和分类推理格式 2.1、2.2 声明的缺字段与显式 null 策略；历史及其他任务签名可能省略 |
| requires_timestamp、timestamp_key | 为 true 时每行额外提供 timestamp_key 指定的 `__ts__`，值为带时区的 RFC3339 时间 |
| data_period | 随模型版本冻结的入口数据周期，历史版本未记录或无法确定时为 null |
| output.task | 决定使用预测、异常检测还是规则计算接口 |

输入字段使用 `inputs[].key`，不使用训练后的 `feature_keys`，也不要提交训练目标列。对外签名不提供训练统计的具体数值。
签名响应及各输入字段已在 OpenAPI 中声明，可生成客户端类型；历史签名未包含的缺省策略
仍保持缺省，不补造拟合值。`timestamp_key` 在不需要时间时为 null。

`data_period` 说明每行输入对应的数据粒度，第三方应据此准备相同周期的数据。
固定周期示例为 `{"kind":"fixed","interval_ms":1800000,"calendar_unit":null,"timezone":null}`，
表示每 30 分钟一个数据周期。能管日/月公式保留日历周期，例如
`{"kind":"calendar","interval_ms":null,"calendar_unit":"month","timezone":"Asia/Shanghai"}`；
月周期不能按固定 30 天换算，日周期按返回的业务时区解释。
此字段不是接口调用频率、配额或定时训练周期，不要求每个 HTTP 请求之间等待相同间隔。

周期来自训练时的采集台账周期、能管公式粒度或入口前重采样的桶宽，沿实际入口传递。
台账仅在采用聚合采集、实际扫描行均为采集行且相邻间隔均符合配置时声明周期；
人工与导入行、间隔不符或不足两行时返回 `null`。多源周期不一致、分组统计后失去时间轴、
没有明确周期及旧运行未记录周期时也返回 `null`，不按少量时间戳猜测。
模型版本创建后修改台账或工作流不会改变已保存周期。周期变化属于签名变化，自动发布保留
当前版本，手动换版须核对调用方后明确确认。历史版本需重新训练并发布才能记录周期。

当前签名输入 dtype 来自 `number/bool/string`，规则输出可标为 `object`；dtype 描述训练入口元信息，不代表所有任务的线上调用都接受所有这些类型。线上 rows 是扁平字段对象，不支持任意嵌套对象或数组。回归和分类的普通预测接受有限数值或 null，签名为 `string` 的字段也接受原样传递的文本。数值字段仍拒绝数值字符串，预测输入仍拒绝布尔，缺少必填字段返回 400。独热编码继续按训练所得的类目表处理，未见类目沿用全零编码。

回归和分类的 `missing_policy.on_missing`、`on_null` 分别描述缺字段和显式 null 的处理。
对应取值为 `fitted_default` 时使用冻结的 `default_on_missing`，包括模型明确记录的 0。
`reject` 拒绝该输入，`return_null` 返回空预测。历史 1.0、2.0 模型的签名可能省略此策略，缺值仍可能返回 null。
异常和规则调用遵守各自的输入契约。

`requires_timestamp=true` 时，每行的 `__ts__` 使用 UTC RFC3339 字符串，例如 `2026-10-30T01:00:00Z`。
含命名时区的推理格式 2.2 按输入时刻在冻结 IANA 时区中的历史偏移派生时间特征，存量模型按各自冻结的 UTC 或固定偏移执行。
规则计算请求省略 `__ts__`。
[时间特征的时区契约](../server/services/platform-server/docs/adr/0013-训练和推理按历史时刻使用业务时区.md)

回归模型的预测值包含发布版本中已冻结的后处理，例如截限、替换或取整，调用方可直接使用返回的值。
[预测后处理契约](../server/services/platform-server/docs/adr/0011-预测后处理作为推理链上模型之后的步骤.md)

### 按任务类型执行调用

| 模型任务 | 调用接口 |
| ---------------------------- | ------------------------------------ |
| regression 或 classification | `POST /open-models/{code}:predict` |
| anomaly_detection | `POST /open-models/{code}:detect` |
| rule_calculation | `POST /open-models/{code}:calculate` |

以上三种调用均需 `modeling:view`，成功为 HTTP 200。对一个具体模型选择对应的一种，均以 `{"rows":[{...}]}` 为请求体。

**预测示例**。假设签名要求 temperature 和 load：

```json
{"rows": [{"temperature": 25.0, "load": 430.0}]}
```

对应响应 data 的格式示例：

```json
{
  "model": {"code": "chiller-01-energy-api", "version": 1},
  "predictions": [1345.0],
  "warnings": []
}
```

`predictions` 与输入行顺序一致；数值仅为示例，实际值由模型计算。结果可能为 null，不能当作 0。`warnings` 中的 `row` 从 0 开始，训练区间外告警为 `out_of_training_range`。需要时间特征时，在每行增加 `"__ts__":"2026-10-28T01:00:00Z"`。

当前 warnings 条目的完整结构示例：

```json
{
  "row": 0,
  "column": "temperature",
  "kind": "out_of_training_range",
  "message": "这一路输入超出训练区间，属于外推"
}
```

`column` 是入口字段 key；告警不包含训练区间具体上下限。出现外推告警仍可能有预测值，不表示该值达到业务精度。无告警返回空数组。

**分类的真实输出**。当前可服务逻辑回归为数值二分类，训练目标须有两个数值类目。仍调用 `:predict`，例如 `predictions:[0.0,1.0]` 表示逐行判定的类目，不是回归量也不是正类概率。类别由已发布模型和阈值固定，不能统一按 0/1 之外的猜测映射名称。线上当前不返回概率数组、文本标签名或多分类结果；训练打分帧中出现 `y_proba` 不代表调用响应已有 probability 字段。需要这些输出时须另行扩展契约。

**异常检测示例**。假设检测模型签名要求电流、频率和温度：

```json
{"rows": [{"电流": 33.65, "频率": 40, "温度": 71}]}
```

响应 data 的格式示例：

```json
{
  "model": {"code": "device-anomaly", "version": 1},
  "results": [
    {"row": 0, "is_anomaly": false, "score": 0.42, "threshold": 1.0}
  ],
  "warnings": []
}
```

检测输入必须为签名要求的完整有限数值，不能缺失、为 null、为布尔值或数值字符串。异常判定为 `score > threshold`，分数不是故障概率，报警去抖和通知由第三方实现。

`results[].row` 必有，从 0 开始，与输入顺序一致；`is_anomaly/score/threshold` 均必有且不为空。不能计算有效异常分数时请求失败，不以正常判定代替“无法判断”。warnings 形状与预测相同。

**规则计算示例**。假设单位能耗模型要求能耗和产量：

```json
{"rows": [{"能耗": "0.30", "产量": "0.10"}]}
```

精确计量值优先用十进制字符串。返回 `data.model` 和 `data.results`，结果按输入行顺序对应；单位能耗模型可返回 `unit_consumption: "3"`，其他规则的结构以对应模型说明为准。当前规则结果不声明 `warnings` 字段，也不要额外提交 `__ts__`。

规则结果公共字段为 `kind`、`calculation_method="deterministic_rule"`、`decimal_places`，再按冻结规则追加不同字段。精确明细保留十进制字符串；`summary_value` 是展示摘要数值，不能替代精确核算明细。当前签名只把输出描述为 object，没有完整的逐规则输出 JSON Schema，应结合实际规则说明与返回展示。

| kind | 实际规则结果举例 |
| ---------------------- | ---------------------------------------------------------------------------------------------- |
| hvac_compliance | `is_compliant/violations/observations`，按冻结温湿度范围判定 |
| efficiency_fluctuation | `change_pct/threshold_pct/is_fluctuating/comparison_scope`，比较调用方明确提供的当前值与参考值 |
| unit_consumption | `energy/output/unit_consumption`，计量单位必须由业务输入约定 |
| efficiency_benchmark | `ratio/deviation_pct/grade/comparison_direction` |
| equipment_efficiency | `cop/threshold/grade/measurement_requirement`，要求同周期同功率口径 |
| supply_diagnosis | 观测越界与命中条件，不推断未观测的故障根因 |
| energy_aggregation | 按配置计量分类与折标系数归集的明细 |
| energy_trace | 显式计量拓扑的路径和节点收支差额，不把差额解释为泄漏原因 |

单位能耗响应 data 示例，假设冻结规则 decimal_places=6：

```json
{
  "model": {"code":"unit-consumption","version":1},
  "results": [
    {
    "kind":"unit_consumption",
    "calculation_method":"deterministic_rule",
    "decimal_places":6,
    "energy":"0.3",
    "output":"0.1",
    "unit_consumption":"3",
    "summary_value":3.0
    }
  ]
}
```

精度参数是最多小数位数，字符串不保证补齐末尾零；分母为 0、缺字段、显式 null 或无效十进制输入均不能当正常结果。规则输入不接受签名外字段。

预测行数受 `max_rows_per_call` 限制；检测和规则计算还各有 256 行的上限。三类调用至少提交 1 行。相同账号的多把 APIKey 共用该账号在同一部署上的配额，签名读取也计入配额；网关另有限流和 256 KiB 请求体限制。

### 页面联调

可在系统“分析建模 → 已发布模型”中打开所选服务的“调用说明”，使用“在线试算”核对输入和结果。
页面使用当前登录账号，无需在页面另填 APIKey。页面读取真实签名并展示字段、类型、单位、
必填及时间要求，按模型任务自动选择 `:predict`、`:detect` 或 `:calculate`。
将“试算输入 JSON”中的 `null` 替换为实际输入后点击“运行试算”，查看 JSON 结果。
停用或不可服务的部署不能试算；签名读取和试算计入当前账号在该部署上的配额。
第三方程序继续按本文使用账号 APIKey 接入相同端点。

### cURL 调用样例

将域名、服务编码和输入字段替换为真实值。用户 APIKey 从环境变量注入：

```bash
export BASE_URL='https://platform.example.com'
export MODEL_CODE='chiller-01-energy-api'
# DT_API_KEY 由本地环境或密钥管理器注入

curl --silent --show-error \
  "$BASE_URL/api/v1/platform/open-models/$MODEL_CODE" \
  -H "Authorization: Bearer $DT_API_KEY"

curl --silent --show-error --request POST \
  "$BASE_URL/api/v1/platform/open-models/${MODEL_CODE}:predict" \
  -H "Authorization: Bearer $DT_API_KEY" \
  -H 'Content-Type: application/json' \
  --data '{"rows":[{"temperature":25.0,"load":430.0}]}'
```

## 幂等与常见错误

从模板创建工作流、导入、提交或取消训练以及按运行发布支持持久 `Idempotency-Key`。
直接创建工作流也接受幂等键，沿用通用缓存回执。整图保存与定时规则用各自的修订号协调并发修改。
同一账号重发同一逻辑请求时沿用原路径、参数和幂等键。修改参数、发布另一运行或启动下一次训练时使用新键。
[持久命令完整清单](MODELING_MANAGEMENT_API.md#4-持久命令与超时核查)

```http
Idempotency-Key: 03b87444-47c4-4e04-8101-9db847a7e397
```

以下恢复规则仅适用于清单内带键的持久命令。幂等范围由操作、资源、键和账号共同确定，同一账号更换 APIKey 后仍可查询。同键不同参数返回 409/41442；处理中返回 409/41443、`Retry-After: 1` 和命令 ID。成功结果与业务变更同事务持久化，不依赖原 24 小时 Redis 缓存。已知 4xx 且动作回滚的拒绝会保存失败回执；非确定错误保留 pending，超过 5 分钟查询呈现 unknown，不自动接管或重做。修订号解决并行编辑覆盖，幂等键解决同一命令重复提交，两者不能替代。

收到 `Modeling-Command-Id` 响应头时保存它，通过 `GET /modeling-commands/{command_id}` 查询。未取得命令 ID 时使用 `GET /modeling-commands?operation=...&resource_id=...` 并携带原 `Idempotency-Key` 找回。仅原账号同时拥有 `modeling:view` 和对应操作权限时可读。训练命令 succeeded 可能仅代表 HTTP 202 已提交，仍需按 run_id 查询终态。超时、5xx 或 unknown 时不生成新键盲重做。升级前旧缓存命中返回 409/41444，缓存已过期且无持久记录的历史请求仍需按已知资源人工核查；新机制不补造过去的参数指纹。

APIKey 代表平台账号；创建者和认证主体不接受客户端伪造。需要区分能管操作人时，仅部署配置授权的专用网关账号可提交 `X-Modeling-Operator-Id`，外部操作人与平台账号分别审计，详见 [可信操作人契约](MODELING_MANAGEMENT_API.md#5-外部操作人和调用审计)。不允许伪造 `X-Auth-*` 或借外部标识提权。本次保持共享权限域，前端隐藏列表或分发不同账号均不构成模型租户隔离。

| HTTP 状态 | 处理方式 |
| --------- | -------------------------------------------------------- |
| 400 | 参数、节点配置或输入数据不合法；读取 details 并修正 |
| 401 | 检查用户 APIKey、到期吊销情况及账号启用状态 |
| 403 | 检查账号权限；调用模型时还需确认部署已启用 |
| 404 | 检查模板、实例、运行、版本或服务编码及所在环境 |
| 409 | 修订冲突、仍在训练、编码占用或重复发布；先读取现状再处理 |
| 410 | 固定的模型版本不可服务，需要平台方检查版本 |
| 413 | 请求体过大，缩小批量 |
| 429 | 触发配额，降低并发并延迟重发 |
| 5xx | 保存时间、接口路径和 trace_id；写请求先确认是否已生效 |

平台错误 JSON 的 `data` 为 null；`details` 仅在有字段错误时出现。真实错误码示例：

```json
{
  "code":41429,
  "message":"模型配置已经更新，请重新加载后再保存",
  "data":null,
  "trace_id":"f14ea9b77b154691aa947da963cd8e12"
}
```

上例 HTTP 409。请求形状校验的 HTTP 400 示例：

```json
{
  "code":40001,
  "message":"参数校验失败",
  "data":null,
  "trace_id":"f14ea9b77b154691aa947da963cd8e12",
  "details": [
    {
      "field": "expected_revision",
      "code": "greater_than_equal",
      "message": "Input should be greater than or equal to 1"
    }
  ]
}
```

| code | HTTP | 含义 |
| ------------------------------------- | --------- | ------------------------------------------------- |
| 40002 | 429 | 平台固定窗口限流 |
| 40004 | 409 | 通用冲突，例如同幂等键正在处理 |
| 40106 | 403 | 账号缺权限 |
| 41402 / 41418 | 409 | 工作流或实例编码 / 部署编码占用 |
| 41403 | 400 | 图或节点参数不合法，可能带 details |
| 41401 / 41405 / 41409 / 41417 / 41426 / 41428 | 404 | 工作流 / 运行 / 版本 / 部署 / 模板 / 实例不存在 |
| 41406 / 41407 | 409 | 已有在途运行 / 当前运行不能取消 |
| 41410 / 41411 / 41412 / 41413 | 409 | 运行不可发布 / 已发布 / 版本不可服务 / 版本被引用 |
| 41419 / 41420 | 403 / 410 | 部署已停用 / 固定版本当前不可服务 |
| 41423 | 400 | 调用输入或行数不合法 |
| 41425 | 404 | 端口全量结果未保留或已过期 |
| 41427 / 41429 | 409 | 模板不可创建实例 / 配置修订冲突或训练中 |
| 41430 | 410 | 旧部署密钥签发入口已停用 |
| 41435 / 41438 | 409 | 签名变化待确认 / 重复创建部署或工作流已有多个历史部署 |
| 41441 / 41442 | 409 / 400 | 定时规则修订冲突 / 定时配置无效，适用于 PUT schedule |
| 41469 | 409 | 工作流画布版本不兼容或整图修订冲突 |
| 51401 | 503 | 能管连接或历史读取未能提供可信结果 |

错误 message 会随具体情况变化，接入方按接口、HTTP 与 code 分支，不匹配整段文案。模型部署配额 429 返回 `Retry-After: 60`；边缘限流格式和响应头可能不同，写操作仍先核查结果。409 不是通用“稍后重试”信号：修订冲突需重新读取并合并，编码占用需核对资源，已在训练需找回该运行，已发布需找回同 run_id 的版本，未知命令不得自动重做。新增管理和命令错误码见 [错误与升级步骤](MODELING_MANAGEMENT_API.md#6-新错误与发布顺序)。

## 当前边界与后续扩展

以上列表、筛选、反查、目录、节点结果、归档恢复、部署维护和命令恢复已有本仓实现，客户接入前仍须完成迁移和版本升级，并按真实权限与数据联调。完整逐规则输出 JSON Schema、线上分类概率/多分类、独立覆盖时段统计和增量同步不属于此次管理接口扩展；其现有支持范围已在对应章节明确，不能从管理页面完成推断这些能力已具备。

“点位历史段 → 未来一段预测 → 统计置信带”是独立业务能力。现有 `:predict` 按输入行计算，不自动读取某点历史或生成未来时间，不返回模型预测区间。历史平移和时间特征算子不改变此边界。规划见 [时序预测专项方案](MODELING_TIMESERIES_FORECAST_PLAN.md)，其中候选接口和算法不是当前可调用契约。
