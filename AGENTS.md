# DigitalTwin

本文件是本仓库的统一代理指令入口，适用于 Codex。下文引用的 `docs/agents/*.md` 是工程规范。**开始编辑代码前必须完成上下文预检**：按修改范围阅读对应工程规范；从 `CONTEXT-MAP.md` 找到并阅读所有相关上下文的 `CONTEXT.md`；再按领域词与修改路径检索 `docs/adr/` 和上下文自己的 `docs/adr/`，读完所有命中的 ADR。开始编辑前的进度更新必须列出本次读过的上下文与 ADR；没有命中 ADR 时明确写“未找到相关 ADR”。完整检索规则见 `docs/agents/domain.md`。

## Agent skills

### 提交代码

开始修改仓库文件、提交已有改动或接手未完成的 PR 时，先读 [submit-changes](.agents/skills/submit-changes/SKILL.md)。所有改动一律在修改分支提交，通过 PR 合并到 `main`，禁止直推。常规 PR 合并前请用户选择一次性合并、逐个合并或自定义合并顺序，已明确选择时沿用；CI 发现问题时直接定位并修复至全绿，无需询问用户。用户要求提交代码时，默认执行到每个合并提交的正式 CI 通过；用户明确限定阶段时按其要求停下。

### 功能开发多代理协作（Subagents）

项目在 `.agents/agents/` 定义了五个专职 subagents：`architect`（架构师）、`ui-ux-designer`（UI/UX 设计）、`backend-engineer`（后端）、`frontend-engineer`（前端）与 `qa-engineer`（独立测试）。开发新功能、跨端/多模块改造或页面与接口联动开发时，主代理充当编排者，先读 [feature-team](.agents/skills/feature-team/SKILL.md) 并按任务范围裁剪后并行调用 `invoke_subagent`（单点微调或纯问答排查不强行铺满）：Wave 1 并行 `architect` + `ui-ux-designer` 冻结契约与界面规格；Wave 2 并行 `backend-engineer`（仅改 `server/`）+ `frontend-engineer`（仅改 `web/`）+ `qa-engineer`（并行备测）；Wave 3 由 `qa-engineer` 独立实测验收，发现缺陷经主代理打回开发修复后再复验（`qa-engineer` 禁改业务源码）。

### Issue tracker

议题与规格以 GitHub issue 的形式存放，统一用 `gh` CLI 操作。见 `docs/agents/issue-tracker.md`。

### Triage labels

五个标准分诊角色沿用默认标签串。见 `docs/agents/triage-labels.md`。

### Domain docs

多上下文——根 `CONTEXT-MAP.md` 指向各上下文自己的 `CONTEXT.md`。见 `docs/agents/domain.md`。

### Service topology

后端 **7 个服务代码单元**，连同边缘网关共 **11 个部署单元**（含可选层级图服务）：`auth-server` / `platform-server` / `collector-server` / `opcua-server` / `realtime-hub` / `ai-server` / `hierarchy-server`；`platform-server` 按 `ROLE=api|worker|publisher` 跑出三种进程，`ai-server` 按 `ROLE=api|worker` 跑出两种进程，`opcua-server` 独占 opc.tcp 端口段、单活且不经边缘。**代码单元 ≠ 部署单元**——扩缩与故障隔离在部署层解决，不为运行角色另建服务目录。数据是一库多 schema、**写独占读放行**。见 `docs/ARCHITECTURE_MICROSERVICES.md` 与 `docs/adr/`。

### Project structure

后端整体在 `server/`（uv workspace 根），与 `web/` 左右对称，分三层：基础设施只有一份在 `server/lib/`，领域共享包在 `server/domain/*`，服务在 `server/services/<svc>/` 各出一个入口函数，依赖方向 `services → domain → lib`。**`lib` 内零项目名词**（数字孪生/大屏/点位/台账等一律不许出现，产品差异靠参数注入）；`domain` 可含项目名词，但**不许含 ORM 模型/CRUD**，也不许互相 import，入场券是「已有 ≥ 2 个服务真实消费」。`lib` 不许 import domain 与服务、服务之间不许互相 import、服务下不许再出现 `core/`|`config/`|`utils/`。业务只写在 `apps/<feature>/`，依赖方向 `api → services → crud → models`。前端 `web/` 是 pnpm workspace，`@dt/*` 包分四层无环，`packages/*` 不许依赖 `app/`，不许深链包内部路径。页面一个路由一个目录，主组件固定 `index.vue`，**私有组件只放 `components/`（只 .vue）、脚本只放 `scripts/`（只 .ts，组合式函数与纯逻辑同一个文件夹）**，页面根目录不许平铺 `.ts`。
按语言见 `docs/agents/project-structure-python.md` 与 `docs/agents/project-structure-typescript.md`；镜像构建见 `docs/agents/docker-build.md`。

### API contract

全服务同一套口径：URL `/api/v1/<service>/<资源复数>`、动作端点 `POST …:verb`、统一信封 `{code,message,data,trace_id}` 且 **HTTP 状态码必须真实（严禁恒 200）**、错误码分段十进制、时序集合用游标分页（页码分页会静默重复漏行）、时间一律 UTC RFC3339、精确小数走 string、**禁数字枚举**、下发写值与长任务必须支持 `Idempotency-Key`、内部接口挂 `/internal/` 并用服务级密钥。`openapi.json` 提交进仓、CI 校验一致；前端类型目标由它生成，现存手写形状按 ADR-0019 的迁移闸逐字段比对。见 `docs/agents/api-contract.md`。

### Database

命名/约束显式化，主键默认 UUIDv7（超大追加表除外），时刻一律 `timestamptz` 存 UTC，精确值 `numeric`，**禁原生 ENUM**。**迁移按扩展—收缩两次发布**：加列必可空、删列两步、**禁改名与原地改类型**、加索引 `CONCURRENTLY`、加约束先 `NOT VALID` 再 `VALIDATE`；迁移里**禁止回填数据**（走 worker 批处理），开头必设 `lock_timeout`。事务由 service 层持有、**禁提前 commit 取 id（用 flush）**、**禁事务内做外部 IO 与投队列**。见 `docs/agents/database-standard.md`。

### Observability

结构化 JSON 日志，`event` 必须是稳定字面量不许拼变量；**4xx 不是 ERROR**；密钥/PII/请求体全文禁入日志。`traceparent` 跨服务传播，**队列消息信封里必须带它**（否则链路在异步处齐断），长循环按批切 trace，错误链路 100% 采样。指标只用低基数标签。**liveness 严禁查依赖**（否则依赖抖动会引发全副本重启风暴）；collector 的 readiness 与是否 leader 无关。写值/授权/发布等操作的审计记录**写在业务事务内**。见 `docs/agents/observability.md`。

### Runtime resilience

异常三层（领域/应用/基础设施），业务层不构造 HTTP 响应；**每个跨进程调用必须有超时**且下游之和 < 上游；**一条链路只有一层负责重试**（逐层重试会相乘成雪崩）；**写操作超时按不可重试处理**；队列是 at-least-once 故消费者必须幂等（"先查再插"不是幂等）；**锁内禁长 IO**、租约 renew-or-die、Redis 不可达一律判非 leader；关停顺序 = 先摘就绪 → 停收新活 → drain → 让租约，**停止顺序不是启动的逆序**；降级方向逐项显式，**返回陈旧数据必须标注为陈旧**。见 `docs/agents/runtime-resilience.md`。

### Config & secrets

启动即全量校验、缺失即退出（不给 WARN continue）；**密钥类绝不给默认值**——弱默认的密钥等于没有密钥；跨服务共享值的回退链**必须每个服务都写全**，否则非对称失效；环境差异只能是取值不能是行为（**禁 `if env == "prod"`**）；密钥不进版本库/镜像层/日志/URL，且要能不停机轮换；**环境变量是永久默认值，不是一次性播种**。见 `docs/agents/config-and-secrets.md`。

### Testing

按公网发布的生产标准：四层分层（单元/集成/契约/E2E）、整体行覆盖 ≥ 80% 且分支 ≥ 75%、**增量覆盖 ≥ 85%** 且整体不低于基线（棘轮基线按行 90%/分支 80% 封顶）、零容忍 flaky、CI 不重试。缺陷修复必须先有一条修复前必红的用例。
按语言见 `docs/agents/testing-standard-python.md` 与 `docs/agents/testing-standard-typescript.md`。

前端可视化验收只使用 720p（1280×720）、1080p（1920×1080）和 4K UHD（3840×2160）三档桌面浏览器视口。逐档检查布局、操作关键控件并截图。手机适配仅在用户明确要求时另行处理。

### Code style

Python：`pyright` **strict** 无例外；`Any` 只在边界且立刻收敛，裸 `type: ignore` 打回；业务函数 ≤80 行（测试不限行数）/参数 ≤7/复杂度 ≤15/路由函数 ≤30 行；**禁函数内 import 打破循环**（惰性只是把环藏到运行期）；**`async` 里禁任何阻塞调用**，CPU 密集只进进程池（线程池救不了 GIL）；`create_task` 必须存强引用；**ORM 模型禁止直接返给 HTTP 层**；禁模块级可变状态与 import 副作用。
TypeScript：tsconfig 开满（含 `noUncheckedIndexedAccess`）；禁 `any`/`!`/`@ts-ignore`，**禁给后端数据写 `as` 断言**（类型来自 openapi 生成）；不用 `enum` 用 const 联合；**默认 `ref` 不用 `reactive`**（解构即失活）；**卸载必须清理**定时器/监听/Observer/echarts/three 资源；`computed` 禁副作用；`v-for` key 禁用索引；**可被快速切换触发的加载必须防竞态**；⚠ **模板里的 prop/插槽/注册名写错，typecheck 与 lint 双双放行**，只能靠契约测试兜；必开 `no-floating-promises`。
按语言见 `docs/agents/code-style-python.md` 与 `docs/agents/code-style-typescript.md`。

### Comment style

所有代码与测试文件均执行纯功能注释规范：文件头（Python 模块 docstring / TS 与 Vue `@fileoverview`）、所有具名类/方法/函数/具名嵌套函数、TS `interface`/`type` 以及测试函数与 `describe`/`it` 块均须添加纯功能注释（不描述实现细节，有参函数保留精简 `Args:` / `@param` 且不重复类型）；**函数内部禁止任何非工具指令注释**；Vue `.vue` 文件清空 `<template>` 与 `<style>` 区块注释；模块级与类级常量使用简短行内注释；禁止变更史注释、作者头块与大横幅。
按语言见 `docs/agents/comment-style-python.md` 与 `docs/agents/comment-style-typescript.md`。

### CI gates

规范不是靠记的，是靠红灯守的。主流水线在 `.github/workflows/ci.yml`，快闸通过后并行执行，**推送 main 时按改动选测，手动和每周定时触发时跑全量**；PR 上的代码版本一致性由 `logic-version.yml` 检查，流水线不检查 PR 范围、提交格式、分支命名、锁文件分批与描述结构；慢闸门（关键页面 a11y / 变异 / 镜像断言）在 `nightly.yml`。闸门脚本在 `scripts/gates/`，日常提交前跑 `scripts/ci-local.sh --fast` 并补修改范围内的定向测试；`--all` 只在高风险变更、CI 自身改动或明确要求时选跑。**⚠ 分支与 PR 上不自动触发主流水线**：改动合并并推送到 main 后，必须监控对应的正式 CI 到终态；失败后暂停后续合并，查明根因后直接修复并验证至全绿，无需询问用户，也不预先重复一轮完整本地 CI。**规范条目 → 作业 → 命令的对照表见 `docs/agents/ci-gates.md`**。闸门自己也被守：`pyright` 的覆盖范围、CI 里的 skip、以及「禁止任何重试」都各有一道自检。

### Engineering workflow

主干开发，分支 ≤2 天；PR 不设统一行数上限、≤20 文件且只碰一个服务，锁文件单独成 PR；迁移/鉴权/并发/对外契约/新增 `type: ignore` 必须逐行评审；**迁移先行且只做扩展步**——代码可回滚、数据库不回滚，故「新结构 + 旧代码」必须可用；镜像 tag 用版本+SHA、**禁 `latest`**；第三方 Action 按 commit SHA 固定；ADR 的触发条件见文档。见 `docs/agents/engineering-workflow.md`。
