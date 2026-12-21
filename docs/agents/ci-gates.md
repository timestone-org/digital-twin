# CI 闸门地图

`docs/agents/` 里的每条规范，落到 CI 上是哪个作业、哪条命令。这份文档回答两个问题：
**「这条规范谁在守？」**与**「这个红灯对应哪条规范？」**

> ⚠ 只是约定的阈值等于没有阈值。这里列的每一条都必须是**红灯**，不是告警。

---

## 1. 流水线分段

`.github/workflows/ci.yml` 在 main 的 push 上按改动选测，手动补验和每周日北京时间 03:17 执行全量。

```
1 快闸 ─┬─ 2 前后端静态检查与前端构建 ──────────┐
        ├─ 3 后端测试矩阵 → 后端覆盖率汇总 ────┤
        ├─ 3 前端测试矩阵 → 前端覆盖率汇总 ────┼─ 5 全部闸门
        └─ 4 契约、迁移与供应链 ────────────────┘
```

快闸通过后，独立作业同时启动（`1·结构与规范闸` 内通过 `scripts/ci/run_structure_gates.py` 多核并行执行 16 项只读闸门）。第一波按并发预算（默认 `profile=18`，手动可选 `profile=20`）扣除实际启用的非后端测试作业后，将剩余槽位按预估负载动态分配给后端分片（上限 `platform` 10 片、`opcua` 4 片、`rest` 2 片）。全量默认档（18 路）为 `platform-server` 6 片、`opcua-server` 1 片、轻量后端按耗时拆 2 片、Vitest 3 片、ESLint 2 片（每片内置多线程 `--concurrency`），其余检查 4 路；手动 `profile=20` 为 `platform` 7 片、`opcua` 2 片、轻量后端 2 片；单服务选测时自动利用空余槽位扩片。
每个后端分片使用独立 PostgreSQL 与 Redis，仅执行本分片所含套件需要的迁移。首次按文件内用例数估重，后端通过后按 `platform` 与 `opcua` 各自保存
JUnit 耗时供下一轮分配。缺片、重复、跳过和收集不一致都使汇总失败。
覆盖率阈值、棘轮和增量覆盖检查在各自报告合并后执行。
GitHub 托管运行器使用 Node.js 24 的制品 Action 交接分片。本地 `--all` 通过 act 的
产物服务和 v5 Action 使用同样的制品名和目录。 [act 兼容性记录](https://github.com/nektos/act/issues/6021)

另外三条流水线：

| 文件 | 触发 | 管什么 |
|---|---|---|
| `logic-version.yml` | 只在 PR | 抽取逻辑与 `LOGIC_VERSION` 的代码版本一致性 |
| `nightly.yml` | 每日定时 | 变异测试（`lib` 与 3 分片 `opcua` 运行时）、关键页面可访问性扫描（缓存 Chromium 并使用 `build:bundle`）、镜像内容断言。**失败开 issue，不阻断合并** |
| `release-source.yml` | `v*` 标签推送 / 手动 | 通过 `scripts/ci/package_release_source.py` 按纯构建与部署白名单打包源码（排除文档、ADR、Agent、测试、示例与 CI，保留 AI 运行时技能），生成 `.tar.gz`、`.zip` 与 `SHA256SUMS.txt` 并发布到对应 GitHub Release |

流水线不检查 PR 文件数、服务数、提交格式、分支命名、锁文件是否单独成 PR 或描述结构。
测试、覆盖率、构建、契约与安全检查仍由主流水线执行。

前端关键页面扫描使用生产构建与本地合成响应，页面、视口和验收边界见
[`web/e2e/README.md`](../../web/e2e/README.md)。

后端服务的 pytest 用例与 Web 的 Playwright 验收分开运行。后者在每日流水线的 a11y 作业中执行。

### 1.1 ⚠ 开发期不等 GitHub 的 CI

**功能分支与 PR 上不自动触发主流水线**。
PR 上另有 `logic-version.yml` 检查抽取逻辑版本一致性。

于是日常规矩是两条：

1. 改完先运行**本地快闸** `scripts/ci-local.sh --fast`（不起容器），
   并补跑修改范围内的定向测试。覆盖的检查见 [§4](#4-本地怎么跑)。迁移、鉴权、并发、
   跨服务契约、CI 自身改动等高风险变更，或任务明确要求时，可再运行 `--all`。
2. **合并并推送 main 后监控对应流水线到终态**：这是正式运行器对本次改动的验证。
   红了先看失败作业与日志，查明根因后直接修复并验证至全绿；不在根因未明时猜改，也不拖到
   下一个提交。

理由是反馈时长与重复成本：快闸能在提交前挡住格式、类型、结构与静态契约问题，
正式 CI 再在 main 上覆盖真库、覆盖率、构建与供应链。每次本地用 act 完整复制一轮
会显著拖慢日常交付，且 linked worktree 中还可能因 `.git` 指针无法被容器解析而
产生环境性失败。要在真运行器上补跑一次分支，用 `ci.yml` 的
`workflow_dispatch` 手动触发，提供 `baseline=<完整 SHA>` 可以与 push
使用同一增量覆盖基线。

### 1.2 选测范围

[`ci_scope.py`](../../scripts/gates/ci_scope.py) 同时供本机、act 和 GitHub 使用。
本机比较 `origin/main` 与 HEAD 的合并基到工作树的差异，包含已提交、暂存、未暂存
和未跟踪且未忽略的文件。推送时比较 `github.event.before` 与当前提交，覆盖一次推送
的所有提交。重命名保留新旧两端，多处修改取并集。新建分支、历史缺失等导致基线
无法解析时按全量处理。每次 main 推送独立排队，避免连续推送挤掉尚未开始的验证。

| 改动 | 执行范围 |
|---|---|
| 根目录或 `docs/` 中的 Markdown | 主干保留机密、卫生、结构和结果汇总 |
| 单个后端服务 | 该服务的完整 pytest、覆盖率、依赖自洽，生产代码改动还检查契约与迁移。`ai-server` 按子模块单测（仅跑对应模块）、独立源码（跑 `assistant`+`knowledge` 及契约）与共享运行时/导出脚本（联测平台与认证）分层选测。后端类型检查保留完整范围自检 |
| 平台业务逻辑 | 默认只跑平台，测试库额外建立采集和实时表。修改建模等前端直接读取的源码时加跑跨端契约；改动 `ai_gateway/management.json` 加跑 `assistant`。平台 OpenAPI 变更还覆盖认证和 `ai-server` 助手消费者、生成类型及前端构建 |
| 共享包 | `timeseries`、`collectwire` 覆盖平台和采集，`llmcore` 覆盖平台与 `ai-server`（助手、知识库）。`lib` 覆盖后端全部套件和跨端契约 |
| 页面源码或同目录测试 | 同页面用例、路由及引用页面的契约。建模还覆盖空调。`web/e2e/` 跑前端静态与 lint 检查。前端共享代码跑完整前端，后端读取的前端样例和契约（含 `knowledgeSourcePreview.ts`）也会选中相应服务 |
| CI、后端锁文件、依赖清单、未知路径 | 全量。前端锁文件跑前端与供应链检查 |

每个选中的后端套件仍执行覆盖率阈值、棘轮和增量检查。前端仅选页面时按页面
采集覆盖率并检查改动行 ≥85%，仅选跨端契约时核对运行结果。全前端运行时才对全体
文件计算整体阈值与棘轮。每周全量用于发现遗漏的依赖和新披露的依赖漏洞。
新增共享包、跨服务读表、跨页面引用或直接读文件的测试时，同步更新选测规则与
[`test_ci_scope.py`](../../scripts/gates/tests/test_ci_scope.py)。

---

## 2. 规范 → 闸门

### 结构

| 规范 | 闸门 |
|---|---|
| project-structure-python §7 八条铁律 | `check_structure_python.py`（13 项） |
| project-structure-typescript §7 布局类 | `check_structure_web.py`（9 项） |
| 同 §4.2/§4.3 样式与页面布局 | `check_web_styles.py`（5 项） |
| 同 §2 分层依赖表、零环 | `check_web_deps.py`（3 项） |

### 代码风格

| 规范 | 闸门 |
|---|---|
| code-style-python §3 规模上限、§4 导入、§2.2 压制指令 | `check_python_style.py` |
| 同 §3 迁移函数行数 | `check_python_style.py` + `migration-function-length-baseline.json` |
| 同 §5–§7 异步/状态/数据结构、database-standard §6 事务边界 | `check_python_runtime.py` |
| 同 §1 命名 | `check_python_naming.py` |
| 同 §9 工具链 | `black --check` · `ruff`（零告警）· `pyright` strict |
| code-style-typescript §3 规模、§5.2 卸载清理、§6.3 key、§10 硬编码色值 | `check_ts_style.py` |
| 同 §11 必开的 ESLint 规则 | `eslint . --max-warnings=0` |
| 同 §2.1 编译器配置 | `vue-tsc --noEmit` |

各服务 `migrations/` 下的新函数最多 50 行。历史超限按仓库相对路径和顶层函数名
登记原有行数上限，缩短时同步下调或删除基线条目。已发布迁移的执行内容保留原样。

### 注释

| 规范 | 闸门 |
|---|---|
| comment-style-* 变更史、作者块、大横幅、JSDoc 类型、`@ts-ignore` | `check_comments.py` |
| 同 文件头 `@fileoverview` / 模块 docstring | `check_comments.py` · `ruff` |

### 契约与数据

| 规范 | 闸门 |
|---|---|
| api-contract §1 URL 形状、§5.2 分页上限、§6 序列化口径、§4.1 错误码 | `check_api_contract.py`（读提交进仓的 `openapi.json`） |
| 同 §9 openapi 与代码逐字节一致 | `contracts` 作业的各服务 `export_openapi.py --check`（覆盖全部导出契约的服务）；本地由 `check_openapi_sync.py` 从 `ci.yml` 现读并执行同一批命令 |
| 同 §9 OpenAPI 生成的前端类型一致 | `web-static` 作业的层级图、报告、空调季节与点位检索生成类型 `--check`；本地由 `check_generated_types.py` 从 `ci.yml` 现读并执行同一批命令 |
| database-standard §5 扩展—收缩、lock_timeout、禁回填/改名/改类型；§5.2 存量表加约束必须分两步（CHECK/外键先 `NOT VALID` 再 `VALIDATE`，唯一约束走 `USING INDEX`） | `check_migrations.py` |
| 同 §5.5 可逆性 | `contracts` 作业的 `upgrade → downgrade → upgrade`（覆盖全部拥有 Alembic 迁移的服务） |

### 运行时与配置

| 规范 | 闸门 |
|---|---|
| observability §2.2 `event` 字面量、§2.4 密钥/PII 不进日志、§5 liveness 不查依赖、§4.2 队列带 traceparent | `check_logging.py` |
| config-and-secrets §4.1 密钥无默认值、§6 禁环境分支、§8 模板列全变量、§4.3 回退链一致 | `check_config_secrets.py` |

### 测试

| 规范 | 闸门 |
|---|---|
| testing-standard-* §5.1 无断言/§2 命名/§6 skip 与 xfail/§1 分层 | `check_tests.py` |
| 同 §4.1 覆盖率阈值 | `pyproject.toml` 的 `fail_under` · `vitest.config.ts` 的 `thresholds` |
| 同 §4.2 棘轮（不低于基线，基线按 90%/80% 封顶） | `check_coverage.py` + `coverage-baseline.json` |
| 同 §4.1 增量覆盖 ≥85% | `diff-cover`，基线是本次推送前的 main（`github.event.before`）；本地跑时是与 `origin/main` 的合并基，两者判的是同一段 diff。前端 lcov 的 SF 路径口径由 `check_lcov_paths.py` 先验（对不上时 diff-cover 只报「0 行」照样放行） |
| 同 §4.3 `--cov=` 点号模块名、§6.2 禁外网、CI 里禁 skip | `check_pytest_run.py`（读 junit 与日志） |
| 同 §6.3 L2/L3 打真实 Postgres | `server-test` 的服务容器 |
| 同 §8 首屏包体预算 | `check_bundle_budget.py`（读真实产物） |

### 供应链与协作

| 规范 | 闸门 |
|---|---|
| engineering-workflow §5.4 Action 按 SHA 固定、§6.1 禁 `latest`、锁文件在仓 | `check_ci_hygiene.py`（同时扫描 `.github/workflows/` 与 `.github/actions/`） |
| 同 §5.3 许可证（GPL/AGPL 阻断） | `check_licenses.py` + `licenses-reviewed.json` |
| 同 §5.4 依赖漏洞 | `pip-audit --strict` · `pnpm audit --audit-level=high` |
| 密钥不进版本库 | `gitleaks` + `.gitleaks.toml` |
| docker-build §5 镜像内容/体积与 OS 包漏洞 | `nightly.yml` 的 `images` 作业（`ai-server` 另跑 DOCX 图形烟测） |
| 服务只用自己声明的依赖 | `check_service_deps.py` |

⚠ **`check_service_deps.py` 守的是一个在单仓里看不见的洞。** 开发与测试跑在
workspace 的**共享 venv** 里，一个服务可以用上另一个服务装进来的包而毫无察觉——
import 成功、pyright 通过、全部用例绿，只有按自己声明的依赖独立安装的生产镜像会崩。

它不猜「import 名 → 分发名」（`jwt`←`pyjwt` 这类映射既要人工维护，又会在条件
导入上漏判），而是复现生产条件：`uv export --package <svc>` 取该服务的依赖闭包，
装进一个全新的空 venv，再 `walk_packages` 把服务包下每个模块都 import 一遍。

真实案例：`opcua-server` 漏声明 `lib[auth]`，容器启动即
`ModuleNotFoundError: No module named 'jwt'` 并无限重启，而 385 条用例全绿。

### 领域不变量

有些口径只写在领域文档里，靠人记；它们同样得有红灯。

| 规范 | 闸门 |
|---|---|
| AC_STARTUP_DESIGN §5 改抽取逻辑必须手动 +1 `LOGIC_VERSION` | `check_logic_version.py`（`logic-version.yml` 与本地 `--fast`） |

⚠ 这条闸比的是「抽取与范围判定那四个文件**去掉 `#` 注释之后**的内容在基线与头之间
差没差」对「`LOGIC_VERSION` 的取值差没差」，**不对源码求哈希**：哈希一次格式化
就炸，而 +1 的代价是已有批次全部判为过期、要重跑一次全量抽取——为一条改过措辞的
注释付这个代价，这条闸很快就会被绕过。注释改不了抽取行为，去掉它不会漏报；
docstring 不去，它可能被程序读走。

⚠ **是否阻断合并取决于分支保护配置**：`logic-version.yml` 的作业只有被设为
必需检查后才会阻断合并。本地 `--fast` 也执行这条闸，失败时退出码非零。

---

## 3. 闸门自己也要被守住

闸门脚本是执行机制，它坏了比业务代码坏了更危险——**它坏的方式是「一直绿」**。
因此：

- 闸门脚本自己过 `black` / `ruff` / `pyright --project scripts`（strict）。
- **类型检查范围自检**（`check_typecheck_scope.py`）：断言 pyright 真的看了全部源码。
  ⚠ 本仓踩过：`include = ["services/*/src"]` 里的单个 `*` 匹配不到那一层目录，
  于是**一个服务文件都没被检查**，而输出仍然是「0 errors」。
- **测试运行结果自检**（`check_pytest_run.py`）：CI 里出现任何 skip 即红。
  ⚠ 本仓踩过：一条契约用例因为参数化列表为空被 pytest 标成 skip，
  它守的「闸 1 与闸 2 口径一致」于是长期空跑。
- **lcov 路径口径自检**（`check_lcov_paths.py`）：SF 路径必须能在仓库根解析到真实文件。
  ⚠ 本仓踩过（#59）：vitest 默认把 SF 写成 `web/` 相对路径，与 git diff 的
  `web/...` 前缀对不上，diff-cover 不报错、只报「0 行」——前端增量覆盖闸对
  **每个** PR 都静默放行。
- **CI 不配置任何重试**（`check_ci_hygiene.py` 扫 `continue-on-error` 与重试 Action）。
  重试会把不确定性藏起来；偶发失败按 P1 缺陷处理。

---

## 4. 本地怎么跑

开发期在本地执行快闸和定向测试。GitHub 主流水线在 main 的 push 上自动运行，
PR 流水线检查抽取逻辑版本一致性。

```bash
scripts/ci-local.sh --plan          # 查看本轮作业、后端套件、页面和跨端契约
scripts/ci-local.sh --fast          # 按影响范围执行快闸（不起容器）
scripts/ci-local.sh --test          # 本机 Vitest，后端通过 act 在隔离库运行
scripts/ci-local.sh --affected      # act 跑本轮选中的作业和覆盖率汇总
scripts/ci-local.sh --fast --full   # 强制全部快闸
scripts/ci-local.sh --fast -j 2     # 最多同时运行 2 项
scripts/ci-local.sh --fast --jobs 1 # 串行运行
scripts/ci-local.sh                 # act 跑第 1–2 段
scripts/ci-local.sh -j server-test  # act 跑计划内后端分片（含服务容器）
scripts/ci-local.sh --all -j server-test # 强制全部后端测试
scripts/ci-local.sh --all           # 可选：高风险或 CI 改动时用 act 跑整条流水线
```

选测入口使用 Python 3.9 及以上版本读取 Git 差异。`--test` 选中后端或契约迁移时需要 Docker
和 act。act 在本机串行执行，单独跑 `--test` 时平台和 OPC UA 各合成一个分片，并连同覆盖率
棘轮、增量覆盖（≥85%）、零跳过自检与 Alembic `upgrade → downgrade → upgrade` 一并验证；
前端选测与全量 `--test` 同样执行覆盖率阈值、棘轮、lcov 路径口径、零跳过与增量覆盖检查。
`--affected` 和 `--all` 则保持正式 CI 的分片方式。原生 `pytest` 和 `pnpm test`
仍按各自命令行传入的范围执行。

`--fast` 优先启动耗时较长的检查，有空位就启动下一项。每项完成时打印结果和耗时，
失败时一起打印该项日志。其余检查继续执行，最后汇总失败数和总耗时，任一失败则退出码为 1。

在 `--fast` 后用 `--jobs N` 或 `-j N` 指定并行上限，也可设置环境变量
`CI_LOCAL_JOBS`，命令行优先。取值为 `auto` 或正整数。数字限制同时运行的检查项数，
工具内部仍可能启动多个进程。内存紧张时可降到 2 或 1。直接使用
`scripts/ci-local.sh -j 作业名` 仍交给 act 选择作业。

`auto` 在启动时用 Node.js 采样 400 毫秒，取空闲核数、可用 CPU 核数减一、
可用内存预留 2 GiB 后每 3 GiB 一路这三者的最小值，至少运行一路。
应用源码 ESLint 通常分得一半预算（向下取整，最少 1、最多 8 个线程），
剩余预算用于其他检查。启动时会打印分配结果，本轮运行中保持不变。
内存用量是估算值。资源采样失败时使用两路检查和单线程 ESLint。

`--fast --full` 运行 23 道闸门脚本（含 `check_secrets` 复用 `ci.yml` 钉死版本 `gitleaks`
同时扫描 Git 历史与未提交工作树改动），以及前端契约测试（`web-contracts`，覆盖全仓
`*.contract.spec.ts` 与跨端线形测试）、前端构建与首屏包体预算（`web-build`）、
供应链漏洞检查（`pip-audit` / `pnpm-audit`，仅在 `supply-chain` 计划内或 `--full` 运行），
加上七项格式、lint 和类型检查：`pyright` 检查后端并自检覆盖范围，`pyright-scripts` 用
strict 模式检查 `scripts/gates/` 和 `scripts/ci/`，其余五项是 `prettier`、`black`、`ruff`、
`eslint` 和 `typecheck`（含 `web/e2e`）。本地将 `pnpm lint` 的配置、应用源码、测试、组件包
和 `e2e` 五个子命令分别调度，覆盖全量文件，因此共显示 38 项。手动指定并行上限至少为 4 时，
应用源码检查使用两个 ESLint 工作线程。GitHub CI 全量时按文件分片执行。仅改页面时，本机和
主干的 ESLint 都按页面目录分源码和测试两组，同时保留 `e2e` 检查与全局前端契约测试。

快闸按选测范围调用 `check_openapi_sync.py` 与 `check_generated_types.py`，提前发现路由、说明或 OpenAPI 生成类型未重新导出的情况；同时运行 `web-contracts`、`web-build` 与 `check_secrets`，把最容易在合入 `main` 后暴露的契约漂移、SCSS/打包错误与机密扫描提前拦截在本地快检内。主流水线的契约迁移、真库测试与覆盖率汇总则在 `--test` / `main` push 上执行。

正式 CI 在 main 上检查增量覆盖（diff-cover）并运行真库用例。高风险变更若要
在合并前验证增量覆盖，可运行带 `--cov-branch` 的 pytest，再运行
`uv run --project server diff-cover <cov.xml> --compare-branch origin/main
--fail-under=85`。前端先进入 `web/` 运行 `pnpm test:coverage`，再用
`web/coverage/lcov.info` 检查增量覆盖。

⚠ **跑 act 期间不要改工作树**：act 绑的是本地目录，跑到一半新写的文件会被当成
被测内容，报出来的红与已提交的状态无关。

⚠ 脚本给 act 喂一份写死 `ref: refs/heads/main` 的 push 负载：流水线的触发条件是
`push: branches: [main]`，不喂负载就得指望当前分支正好叫 main。负载里的 `before`
填的是与 `origin/main` 的合并基，增量覆盖那步于是按「这条分支相对 main 改了什么」判。

`act` 的参数在 `.actrc` 里，三处与默认不同的取值都写了理由：镜像必须是带完整
工具链的那档、串行跑（Docker Desktop 并发建容器会偶发失败）、以及显式补上
node 的 PATH（否则 JS action 的 post 步骤会把一个全绿的作业报成失败）。

GitHub 会等服务容器的 `health-cmd` 通过再执行步骤。流水线通过 `wait_for_deps.py`
显式等待依赖就绪，act 和 GitHub 都执行这一步。缓存差异见 [§6](#6-运行器与它的前提)。

---

## 5. 分支保护怎么配

**主流水线汇总不适合作为 PR 必需检查**：主流水线在 PR 上不跑，把 `5·全部闸门` 设成必需
只会让每个 PR 永远卡在 pending。合并前的基础绿灯由
`scripts/ci-local.sh --fast` 与定向测试给出；main 上的汇总作业核对选测计划与所有上游结果。
仅允许计划外作业跳过。计划内作业跳过、缺失、失败或取消均阻断通过。
推送后必须监控到终态，红了先定位根因并直接修复。

仍然要配的：禁止直推 `main`、禁止管理员绕过、要求分支为最新再合并。

`logic-version.yml` 在 PR 上执行 §2「领域不变量」的 `check_logic_version.py`。
若要让它阻断合并，需要在分支保护中将「抽取逻辑版本」设为必需检查；
它不检查 PR 的命名、范围或描述。

---

## 6. 运行器与它的前提

四条流水线都跑在 **GitHub 托管运行器**上：`runs-on: ubuntu-24.04`。

⚠ **钉版本，不写 `ubuntu-latest`**：`latest` 会跟着 GitHub 换镜像悄悄漂移，
而漂移带来的失败长得跟「闸门真的红了」一模一样。同一个理由也让 `.actrc` 里
只留这一个标签映射——act 的标签要与 workflow 里写的**逐字一致**，写错了它会
**静默跳过**那个作业，输出里看着像它压根不存在。

托管镜像自带 `git` / `curl` / `tar` / `docker` / `node`，流水线不必自检。
**Python、uv、pnpm 一律由流水线自己装**，版本也由它钉死。

三处仍然成立的取舍：

1. **闸门脚本用 uv 装的 3.12，不用运行器自带的 `python3`。**
   ⚠ 闸门脚本用了 3.12 的语法（`type` 别名、`X | Y` 形式的 isinstance）。
   镜像里那个 `python3` 的版本随镜像走——自己装一个钉死的，差异就不会跟着
   runner 镜像升级悄悄冒出来。
2. **主流水线在托管运行器上使用 Docker 分配的空闲宿主机端口。**
   后端测试和契约作业的首步从 `job.services` 读取映射，向后续步骤传递连接参数。
   本地 act 的 `job` 上下文没有服务容器端口，`.actrc` 用 55432 / 56379 为
   服务映射和连接参数提供同一组默认值。两种运行方式均连接 `localhost`。
3. **不依赖 `jq`。** pyright 原始输出的切分与逐条报错都在 `check_pyright.py` 里。

### 依赖缓存

托管运行器是**一次性**的：`~/.cache/uv` 与 pnpm 的 store 每轮从零开始，所以
`setup-uv` 开 `enable-cache`、`setup-node` 开 `cache: pnpm`，省的是整份依赖的
下载。缓存键跟着锁文件走，锁文件不变才命中。

`setup-server` 共用 `server/uv.lock` 对应的缓存，默认只恢复；仅托管运行器上由 `main` push
触发的后端静态检查作业在成功后保存。矩阵和夜间作业仍独立安装依赖，冷缓存未命中时
继续按锁文件安装。仅跑标准库脚本的 `setup-gates` 不恢复该依赖缓存。`web-static` 在 `pnpm typecheck` 之后调用 `pnpm build:bundle`（仅 `vite build`）避免重复执行 `vue-tsc`。

⚠ **`cache-dependency-path: web/pnpm-lock.yaml` 不能省**：仓库根没有锁文件，
不指路 setup-node 会以「找不到锁文件」直接失败。

⚠ **这一层本地验不到**：act 没有真的缓存后端，`enable-cache` 与 `cache: pnpm`
在本地既不命中也不保存。`ci-local.sh --all` 全绿也不代表缓存那几步在 GitHub 上
是对的——第一次推上去要单独看一眼这几步的日志。
