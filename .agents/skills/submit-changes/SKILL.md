---
name: submit-changes
description: 修改 DigitalTwin 仓库文件、提交已有改动、创建或合并 PR、跟踪并自动修复 CI 失败时使用。指导从修改分支、PR 合并到 main 正式 CI 全绿的完整流程。
---

# 提交代码并验证主干

用户要求“提交代码”时执行完整流程；仅要求本地修改、只开 PR 或指定其他终点时，遵守该范围。继续已有任务时先核对分支、PR 和 CI 的真实状态，从第一个未完成的步骤继续；已合并的 PR 直接查合并结果。部署另行授权。

**CI 自治原则**：本地闸门/定向测试、PR 检查或合并后的 `main` 正式 CI 发现任何问题时，**一律直接查明根因并修复至全绿，无需询问或等待用户确认**（包括修复 PR 的创建与合并）；仅在第 6.5 节列出的硬性阻塞时暂停汇报。

## 1. 确定修改分支

- 按根目录 [AGENTS.md](../../../AGENTS.md) 完成编辑前预检。用 `git status --short --branch`、`git diff`、`git diff --cached` 和 `git remote -v` 核对当前工作、暂存区和推送目标。
- 复用本任务的修改分支，或先确认最新 `origin/main` 再新建短期分支。已有未提交改动时先保护现场，确保目标改动随分支保留。隔离无关提交和文件，禁止在 `main` 上提交或直推。
- 按[工程协作规范](../../../docs/agents/engineering-workflow.md) §1–3、§5.2 确定 PR 范围、拆分和评审要求。每个 PR 独立验证，按本次任务的合并计划推进。

## 2. 本地验证、修复、提交并推送

1. 运行 `scripts/ci-local.sh --fast` 和改动范围内的定向测试，按 [CI 闸门地图](../../../docs/agents/ci-gates.md) §1.1 在高风险或 CI 改动时补跑 `--affected` / `--all`。**任一检查或测试失败时，直接阅读报错、定位根因并修复，重跑至全部通过再提交，不要询问用户。**
2. 仅暂存本任务的文件或片段，检查 `git diff --cached --check` 与完整暂存差异。按 `类型(范围): 摘要` 提交，记录 `head_sha=$(git rev-parse HEAD)`。
3. 核对 `git remote get-url --push --all origin`，有多个地址时仅向本任务的目标仓库推送修改分支。确认远端分支 SHA 与 `head_sha` 一致。

## 3. 创建并检查 PR

1. 按来源仓库、分支和目标 `main` 查找已有 PR，避免重复创建。新建时显式指定 `--base main --head <branch>`，默认先开草稿，按工程协作规范 §3.2 写明关联 issue、动机、验证结果、风险和回滚方式（CI 修复 PR 额外写明失败 CI 链接、根因与关联原 PR）。
2. 核对 PR 差异与已验证提交无误后转为可评审，等待 `gh pr checks "$pr" --watch` 中的 `logic-version.yml` 及其他必需检查通过。**PR 检查失败或与 `main` 发生冲突时，直接在当前分支定位修复或同步 `origin/main`，重跑第 2 步并推送，直到检查全绿，不要询问用户。** 若存在必需人工评审则按仓库保护规则落实。完整 CI 在合并到 `main` 后触发。

## 4. 合并策略与执行合并

常规任务 PR 合并前，列出 PR 编号、标题、依赖和就绪状态；即使只有一个 PR，也先请用户选择合并方式。若用户已明确指定本批次方式，直接沿用；**为修复 CI 失败而创建的修复 PR（第 6 步）不再重复询问合并方式**，检查通过后直接合并。未收到常规 PR 选择时可继续检查，暂不合并。

- **一次性合并**。按依赖顺序连续合并本批次已就绪的 PR，无须等每轮 CI 通过才合下一个。逐个记录合并 SHA，随后逐一核对 CI。主流水线按每次 main 推送独立排队，连续合并可能出现多轮并发或排队。
- **逐个合并（推荐）**。每合并一个 PR 即执行第 5 步，正式 CI 全绿（含第 6 步自动修复）后再合下一个。
- **自定义合并**。请用户指定 PR 顺序、分组和等待节点。按指定方案执行，结束前核对每个合并提交的 CI。

只处理用户选定的 PR（以及由其触发的 CI 修复 PR）。顺序与依赖冲突或范围不明确时先澄清。合并前用 `gh run list --workflow ci.yml --branch main --limit 5 --json databaseId,headSha,status,conclusion` 检查排队与运行状态，避免漏看前一轮结果。

逐项确认目标为 `main`，用已验证的分支 SHA 执行 `gh pr merge "$pr" --squash --match-head-commit "$head_sha"`。遵守分支保护，不绕过评审。排队期间继续跟踪，直到 PR 状态为 `MERGED` 且取得实际合并 SHA。

## 5. 等待本次合并的正式 CI 通过

在目标仓库中用 PR 编号 `pr` 查询合并结果。只有状态为 `MERGED` 且 `mergeCommit.oid` 非空时才用该值作为 `merge_sha`。

```sh
merge_sha=$(gh pr view "$pr" --json state,baseRefName,mergeCommit \
  --jq 'select(.state == "MERGED" and .baseRefName == "main") | .mergeCommit.oid // empty')
[ -n "$merge_sha" ] && \
gh run list --workflow ci.yml --branch main --event push --commit "$merge_sha" \
  --json databaseId,headSha,status,conclusion,url
```

- 若运行尚未出现，间隔查询并检查触发情况。只选择匹配本次合并 SHA 的运行，将其 `databaseId` 作为 `run_id`。不要按 `main` 最新一条记录判断。
- 用 `gh run watch "$run_id" --exit-status` 等待；连接中断时用 `gh run view "$run_id" --json headSha,status,conclusion,url` 恢复跟踪。仅当对应运行已 `completed` 且结论为 `success`，该合并提交才算通过。
- `failure`、`timed_out`、`startup_failure`、`cancelled`、`skipped` 或计划内作业缺失均视为未通过，禁止盲目重跑。排除纯监控断线与纯外部平台故障后，立即转入第 6 步直接修复。

## 6. main CI 失败时直接定位并自动修复

1. **暂停后续合并并完整取证**。立即暂停本批次剩余 PR 的合并。保留失败运行链接、`merge_sha` 与 `run_id`，用 `gh run view "$run_id" --log-failed`（必要时辅以 `gh run view "$run_id" --json jobs`）定位全部失败作业与精确报错。对照上次通过的提交与当前差异确认真实根因，不在根因未明时猜改。
2. **从最新主干建修复分支并直接修复（不询问用户）**。执行 `git fetch origin main` 并从 `origin/main` 建修复分支（如 `fix/ci-<简述>`），按失败类型对症修复并在本地复验：
   - **测试、行为、契约或迁移失败**：按缺陷规范先补复现失败用例再修复，重跑对应定向套件、契约同步或迁移检查。
   - **增量覆盖率（`diff-cover`）或覆盖率棘轮不达标**：补充有效边界与分支断言用例，按 [CI 闸门地图](../../../docs/agents/ci-gates.md) §4 本地实测确认覆盖率达标。
   - **静态检查、类型、结构、依赖、构建或 CI 配置失败**：修复对应代码、清单、锁文件或配置，本地复跑 `scripts/ci-local.sh --fast` 及对应失败项的等价验证（如 `--test` / `--affected`）。
   - **严禁凑绿**：不通过跳过测试、放宽阈值、添加无理由压制注释（`# type: ignore` / `# noqa` / `pragma: no cover`）或削弱闸门掩盖问题。
3. **直接提交修复 PR、自动合并并追绿**。按第 2–3 步完成验证、提交、推送并创建修复 PR（说明失败 CI 链接、根因并关联原 PR/issue）。PR 检查通过后，直接按第 4 步的 `--squash --match-head-commit` 命令合并到 `main`（不重复询问合并方式），再按第 5 步跟踪修复提交的正式 CI 到终态。若该轮 CI 暴露其他问题，继续按同样流程定位并直接修复，直到 `main` CI 全绿。
4. **恢复原计划并汇总汇报**。主干恢复全绿后，复核本批次剩余 PR；若因修复提交产生冲突或需更新基线，先同步 `origin/main` 并重验，再继续原定合并计划。全部完成后向用户统一汇报：原 PR 与合并 SHA、中间失败 CI 链接与根因摘要、各修复 PR 与合并 SHA、以及最终全绿的 CI 链接。
5. **仅在以下硬性阻塞时暂停汇报**：
   - 缺少仓库权限、触发必需人工评审，或外部平台/镜像源故障且非仓内代码与配置可解决；
   - 修复需触及禁区（改写 `main` 历史、回滚数据库、修改线上密钥或生产配置）；
   - 同一根因连续修复 3 轮仍未收敛。
   - **回滚仅在用户明确要求时执行**：不主动停下询问回滚；若用户明确指示回滚，再从最新 `origin/main` 用 `git revert` 单独开回滚 PR 并跟踪 `main` CI，不改写主干历史，不回滚数据库。
