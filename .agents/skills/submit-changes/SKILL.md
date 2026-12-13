---
name: submit-changes
description: 修改 DigitalTwin 仓库文件、提交已有改动、创建或合并 PR、跟踪合并后的 CI 时使用。指导从修改分支到 main 正式 CI 通过的完整提交流程。
---

# 提交代码并验证主干

用户要求“提交代码”时执行完整流程。仅要求本地修改、只开 PR 或指定其他终点时，遵守该范围。继续已有任务时先核对分支、PR 和 CI 的实际状态，从第一个未完成的步骤继续。已合并的 PR 直接查合并结果。部署另行授权。

## 1. 确定修改分支

- 按根目录 [AGENTS.md](../../../AGENTS.md) 完成编辑前预检。用 `git status --short --branch`、`git diff`、`git diff --cached` 和 `git remote -v` 核对当前工作、暂存区和推送目标。
- 复用本任务的修改分支，或从最新的 `origin/main` 新建短期分支。已有未提交改动时先保护现场，确保目标改动随分支保留。隔离无关提交和文件，禁止在 `main` 上提交或直推。
- 按[工程协作规范](../../../docs/agents/engineering-workflow.md) §1–3、§5.2 确定 PR 范围、拆分和评审要求。每个 PR 独立验证，按本次任务的合并计划推进。

## 2. 验证、提交并推送

1. 运行 `scripts/ci-local.sh --fast` 和改动范围内的定向测试，全部通过后再提交。按 [CI 闸门地图](../../../docs/agents/ci-gates.md) §1.1 选择是否补跑 `--all`。
2. 仅暂存本任务的文件或片段，检查 `git diff --cached --check` 和完整暂存差异。按 `类型(范围): 摘要` 提交，记录 `git rev-parse HEAD`。
3. 核对 `git remote get-url --push --all origin`，有多个地址时仅向本任务的目标仓库推送修改分支。确认远端分支 SHA 与本地提交一致。

## 3. 创建并检查 PR

1. 按来源仓库、分支和目标 `main` 查找已有 PR，避免重复创建。新建时显式指定 base 和 head，默认先开草稿。按工程协作规范 §3.2 写明关联 issue、动机、验证结果、风险和回滚方式等。
2. 核对 PR 差异与已验证的提交。准备就绪后转为可评审，等待 `gh pr checks "$pr" --watch` 中的抽取逻辑版本检查和其他必需检查通过，落实必要的人工评审。若有新提交，重新验证和核对。完整 CI 在合并后触发。

## 4. 合并前询问用户

列出本次任务的 PR 编号、标题、依赖和就绪状态。即使只有一个 PR，合并前也要询问用户选择哪种方式。若用户已明确指定本批次的方式，直接按选择执行。未收到选择时可以继续检查，暂不合并。

- **一次性合并**。按依赖顺序连续合并本批次已就绪的 PR，无须等每轮 CI 通过才合下一个。逐个记录合并 SHA，随后逐一核对 CI。主流水线按每次 main 推送独立排队，连续合并可能出现多轮并发或排队。
- **逐个合并（推荐）**。每合并一个 PR 就执行第 5 步，正式 CI 通过后再合下一个。
- **自定义合并**。请用户指定 PR 顺序、分组和等待节点。按指定方案执行，结束前核对每个合并提交的 CI。

只处理用户选定的 PR。顺序与依赖冲突或范围不明确时先澄清。合并前用 `gh run list --workflow ci.yml --branch main --status pending` 检查排队情况，等已有排队运行开始或结束。每轮按合并 SHA 核对，避免只查看最新提交而漏掉前一轮结果。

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

- 若运行尚未出现，间隔查询并检查触发情况。只选择匹配本次合并 SHA 的运行，将其 `databaseId` 作为 `run_id`。不要按 main 最新一条记录判断。
- 用 `gh run watch "$run_id" --exit-status` 等待。连接中断时用 `gh run view "$run_id" --json headSha,status,conclusion,url` 恢复跟踪。仅当对应运行已 `completed` 且结论为 `success`，才报告提交完成，附 PR 链接、合并 SHA、CI 链接和验证结果。
- 取消、跳过、缺失均未通过。区分监控断线、排队取消、外部故障和代码失败，禁止盲目重跑。若受权限、人工评审或外部故障阻塞，说明当前阶段、阻塞和待办事项。

## 6. main CI 失败时由用户决定处理方式

1. 立即暂停本批次后续合并。保留失败运行链接、合并 SHA 和作业日志，用 `gh run view "$run_id" --log-failed` 定位失败闸门。对照上次通过的提交、当前差异和后续 PR，必要时定向复现，确认根因、受影响的功能、依赖和主干状态。
2. 向用户说明证据、影响范围、回滚与直接修复各自的风险和建议，询问“回滚还是直接修复？”。证据不足时明确未知项，继续排查。收到用户决定前不回滚、不改代码、不继续合并。
3. **选择回滚**时，从最新 `origin/main` 建分支，核对后续依赖，用 `git revert` 撤销确认的合并提交，单独开回滚 PR。确认回滚后的 main CI 通过，再从恢复后的主干建新分支，重新应用所需改动并修复，另开 PR。涉及其他任务时先确认范围，不改写主干历史，不回滚数据库。
4. **选择直接修复**时，从最新 `origin/main` 建修复分支，按缺陷规范先复现再修复，开新 PR。
5. 每个回滚或修复 PR 都按第 2–5 步验证、询问合并方式、合并并跟踪各自的正式 CI。若再次失败，重新报告并等待用户决定。恢复后复核剩余 PR 的依赖和检查结果，再继续原计划。
