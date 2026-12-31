# DigitalTwin 平台 MCP 安装与接入指令手册（AI Agent 专用）

> 本文档可直接发送给任意支持 MCP（Model Context Protocol）的 AI 助手 / 编程 Agent（如 Codex、Claude Code、Cursor、VS Code Copilot、Windsurf、Cline / Roo Code、OpenCode、Claude Desktop、Cherry Studio 等），指导其自助完成 **DigitalTwin 平台 MCP 服务端**（`digitaltwin-platform`）的安装、配置、连通性验收与首调上手。
>
> **范围说明**：本手册用于把外部 AI 客户端接入 DigitalTwin 平台提供的远程 MCP 配置面（遵循 ADR-0068），而非在 DigitalTwin 内部 AI 助手里挂载外部 MCP。

---

## 1. 给 AI 执行者的操作指令（收到本手册后请按序执行）

如果你是收到本文件的 AI Agent，用户希望你帮他安装并接入 DigitalTwin MCP，请严格遵循以下步骤：

1. **无需安装本地服务端代码**：DigitalTwin 平台 MCP 是**纯远程、无状态 Streamable HTTP 服务**。**不要**尝试 `git clone` 仓库，也**不要**尝试通过 `npm` / `pip` / `uvx` 安装不存在的本地 DigitalTwin MCP 包（仅当当前客户端完全不支持原生 HTTP MCP 时，才按第 4.8 节使用 `mcp-remote` 桥接）。
2. **确认必填信息（缺项一次性询问用户）**：先检查当前对话上下文与环境变量中是否已有以下两项；若缺失，请一次性向用户索取：
   - **网关根地址（`<GATEWAY_ORIGIN>`）**：例如 `https://dt.example.com` 或本地 Docker 默认 `http://127.0.0.1:8080`（末尾不带 `/`）。
   - **DigitalTwin 账号 API 密钥（`DIGITALTWIN_API_KEY`）**：格式为 `dtk_<前缀>_<密钥体>`；若用户尚未签发，请引导其按第 3 节到 `<GATEWAY_ORIGIN>/ai/system/api-keys` 生成。
3. **凭据安全红线**：
   - 优先通过环境变量 `DIGITALTWIN_API_KEY` 注入凭据，不要把明文密钥写进会被 Git 追踪的项目配置文件（如 `.mcp.json`、`.cursor/mcp.json`、`.vscode/mcp.json`、`.codex/config.toml`）。
   - 严禁在聊天回复、终端日志或提交记录中回显完整 API 密钥明文。
4. **写入对应客户端配置**：识别你当前所在的客户端/宿主环境，按第 4 节写入服务器别名为 `digitaltwin` 的配置。若客户端需要重载或重启以加载 MCP，请明确提示用户。
5. **执行第 5 节验收**：
   - 先用终端 `curl` 验证 `initialize` 握手、`notifications/initialized`（HTTP `202`）与 `tools/list`（返回 5 个常驻工具）。
   - 再通过客户端 MCP 工具执行一次只读 `platform_discover({})` 与 `platform_describe({"topic": "tools"})` 冒烟验证。
6. **如实汇报结果**：向用户列出配置文件路径、MCP 接入地址、协商出的协议版本、已发现的 5 个工具及冒烟结果；若某一步尚未实测（例如需要用户先重启客户端），明确标明待用户操作项，不得跳过或宣称已完成。

---

## 2. 核心连接规格（Connection Specification）

| 项目 | 规格与取值 |
| --- | --- |
| 推荐客户端服务器别名 | `digitaltwin` |
| 服务端自报标识 | `serverInfo.name = "digitaltwin-platform"`，`version = "1.0"` |
| 传输类型 | **Streamable HTTP（无状态 JSON-RPC 2.0，仅返回 JSON）** |
| 服务端点 URL | `<GATEWAY_ORIGIN>/api/v1/platform/mcp` |
| HTTP 方法 | 仅支持 `POST`（`GET` 与 `DELETE` 返回 `405 Method Not Allowed`，`Allow: POST`） |
| 认证方式 | `Authorization: Bearer <DIGITALTWIN_API_KEY>`（账号 API 密钥） |
| 必填请求头 | `Content-Type: application/json`、`Authorization: Bearer ...` |
| 支持的 MCP 协议版本 | `2025-11-25`、`2025-06-18`、`2025-03-26`（可选头 `MCP-Protocol-Version`，省略时服务端按 `2025-03-26` 处理） |
| **禁止携带的请求头** | **`Origin`**（含 `Origin: null`；带此头一律返回 HTTP `403`，服务端面向原生 Agent，拒绝浏览器跨域） |
| 会话粘滞 / SSE | **无状态**：不签发 `Mcp-Session-Id`，不开启服务端 SSE 事件流，跨请求无需会话粘滞 |
| 载荷与超时上限 | 平台单条 JSON-RPC 上限 `8 MiB`（若前置反代未放宽则受默认限制，见第 8 节）；单次业务返回上限 `4 MiB`；单次工具预算 `22s`（网关单次转发 `18s`；大屏预览读文档+绑定核对 `4s`，渲染 `17s`） |
| 访问路径要求 | **必须经由边缘网关访问**；禁止直连后端 `platform-server:8005`（直连缺少边缘网关签名身份头 `X-Auth-*`，一律返回 `401`） |

---

## 3. 前置准备：获取账号 API 密钥与设置环境变量

### 3.1 在 DigitalTwin 平台签发 API 密钥

1. 使用具备 `user:manage` 权限的账号登录 DigitalTwin Web 端。
2. 打开 **系统管理 -> API 密钥**（页面路径：`<GATEWAY_ORIGIN>/ai/system/api-keys`）。
3. 点击 **签发 API 密钥**，选择目标归属账号与有效期：
   - **权限继承规则**：API 密钥**完全继承所属账号的有效权限**（角色权限 ∪ 直权），密钥本身不单独配置权限码。
   - **最小权限建议**：仅做查询、诊断和大屏截图预览时，请签发给**只读账号**；需要编辑大屏、管理采集/台账/分析建模/报告/三维特效插件时，请签发给具备对应业务权限的专用账号。
   - **安全限制**：API 密钥不可调用 `/api/v1/auth/*` 认证管理面；吊销、到期或停用所属账号后**立即失效**。
4. **立即复制明文密钥**（形如 `dtk_<前缀>_<密钥体>`）：平台只存慢哈希，明文仅在签发弹窗显示一次，关闭后无法找回。

### 3.2 配置本地环境变量（推荐）

**macOS / Linux（zsh / bash）**：

```bash
export DIGITALTWIN_MCP_URL="https://<你的网关地址>/api/v1/platform/mcp"
export DIGITALTWIN_API_KEY="<粘贴你的账号API密钥>"
```

持久化时可写入 `~/.zshrc` 或 `~/.bashrc`，然后执行 `source ~/.zshrc`。

**Windows PowerShell**：

```powershell
[Environment]::SetEnvironmentVariable("DIGITALTWIN_MCP_URL", "https://<你的网关地址>/api/v1/platform/mcp", "User")
[Environment]::SetEnvironmentVariable("DIGITALTWIN_API_KEY", "<粘贴你的账号API密钥>", "User")
```

> 本地 Docker Compose 开发环境默认网关端口为 `EDGE_HTTP_PORT=8080`，对应地址通常为 `http://127.0.0.1:8080/api/v1/platform/mcp`。

---

## 4. 主流 AI 客户端安装与配置指南

以下配置均以将服务器命名为 `digitaltwin` 为例，请按当前使用的客户端任选其一，并将 `<你的网关地址>` 替换为真实域名或内网 `IP:端口`。

### 4.1 Codex CLI / Codex App

编辑用户级配置 `~/.codex/config.toml`（或受信任项目级 `.codex/config.toml`），追加：

```toml
[mcp_servers.digitaltwin]
url = "https://<你的网关地址>/api/v1/platform/mcp"
bearer_token_env_var = "DIGITALTWIN_API_KEY"
```

确认启动 Codex 的 Shell 环境已导出 `DIGITALTWIN_API_KEY`。

### 4.2 Claude Code

**方式 A（推荐，写入 `.mcp.json` 或 `~/.claude.json`，不落盘明文密钥）**：

```json
{
  "mcpServers": {
    "digitaltwin": {
      "type": "http",
      "url": "https://<你的网关地址>/api/v1/platform/mcp",
      "headers": {
        "Authorization": "Bearer ${DIGITALTWIN_API_KEY}"
      }
    }
  }
}
```

**方式 B（通过 CLI 添加到用户级配置）**：

```bash
claude mcp add --transport http --scope user digitaltwin \
  "https://<你的网关地址>/api/v1/platform/mcp" \
  --header "Authorization: Bearer ${DIGITALTWIN_API_KEY}"
```

> 注意：在 Shell 中使用双引号执行 `claude mcp add` 时，`${DIGITALTWIN_API_KEY}` 会被当前 Shell 展开后写入用户级 `~/.claude.json`；如希望保留环境变量占位符，请使用单引号包裹 `--header` 或直接按方式 A 编辑配置。

### 4.3 Cursor

编辑用户级 `~/.cursor/mcp.json`（或项目级 `.cursor/mcp.json`）：

```json
{
  "mcpServers": {
    "digitaltwin": {
      "url": "https://<你的网关地址>/api/v1/platform/mcp",
      "headers": {
        "Authorization": "Bearer ${env:DIGITALTWIN_API_KEY}"
      }
    }
  }
}
```

> 若所用 Cursor 版本不支持 `${env:...}` 展开，仅允许在**用户级** `~/.cursor/mcp.json` 中填入密钥，切勿把明文写入项目级 `.cursor/mcp.json`。

### 4.4 VS Code / GitHub Copilot

编辑工作区 `.vscode/mcp.json`（或用户级 `mcp.json`），使用 `inputs` 提示输入密码，避免明文落盘：

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "digitaltwin-api-key",
      "description": "DigitalTwin Account API Key",
      "password": true
    }
  ],
  "servers": {
    "digitaltwin": {
      "type": "http",
      "url": "https://<你的网关地址>/api/v1/platform/mcp",
      "headers": {
        "Authorization": "Bearer ${input:digitaltwin-api-key}"
      }
    }
  }
}
```

### 4.5 Windsurf

编辑 `~/.codeium/windsurf/mcp_config.json`（本地用户级文件）：

```json
{
  "mcpServers": {
    "digitaltwin": {
      "serverUrl": "https://<你的网关地址>/api/v1/platform/mcp",
      "headers": {
        "Authorization": "Bearer <你的账号API密钥>"
      }
    }
  }
}
```

### 4.6 Cline / Roo Code

编辑 Cline 的 `cline_mcp_settings.json` 或 Roo Code 的 `.roo/mcp.json`（建议在用户级设置中填写凭据）：

```json
{
  "mcpServers": {
    "digitaltwin": {
      "type": "streamableHttp",
      "url": "https://<你的网关地址>/api/v1/platform/mcp",
      "headers": {
        "Authorization": "Bearer <你的账号API密钥>"
      }
    }
  }
}
```

### 4.7 OpenCode

编辑 `opencode.json`（用户级或项目级）：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "digitaltwin": {
      "type": "remote",
      "url": "https://<你的网关地址>/api/v1/platform/mcp",
      "headers": {
        "Authorization": "Bearer {env:DIGITALTWIN_API_KEY}"
      },
      "enabled": true
    }
  }
}
```

### 4.8 仅支持 `stdio` 的客户端兜底方案（如旧版 Claude Desktop 本地 JSON 配置）

若宿主客户端**不支持原生远程 Streamable HTTP + Bearer Header**，可使用 `mcp-remote` 作为本地 `stdio -> HTTP` 转发桥（需要本机已安装 Node.js 18+）：

```json
{
  "mcpServers": {
    "digitaltwin": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://<你的网关地址>/api/v1/platform/mcp",
        "--transport",
        "http-only",
        "--header",
        "Authorization: Bearer ${DIGITALTWIN_API_KEY}"
      ],
      "env": {
        "DIGITALTWIN_API_KEY": "<你的账号API密钥>"
      }
    }
  }
}
```

- **必须带 `--transport http-only`**：DigitalTwin MCP 为无状态 JSON 响应，`GET` SSE 会返回 `405`。
- **内网 HTTP 地址补充参数**：如果网关地址是 `http://` 而非 `https://`（例如本地 `http://127.0.0.1:8080/api/v1/platform/mcp`），请在 `args` 中额外增加 `"--allow-http"`。

### 4.9 其他支持 Streamable HTTP 的客户端（Cherry Studio / Antigravity / Orca / 自定义 SDK）

按客户端表单或配置文件填入以下等价参数即可：

- **传输方式（Transport）**：`Streamable HTTP`（无状态 POST JSON，不建立 SSE 长连接）
- **URL**：`https://<你的网关地址>/api/v1/platform/mcp`
- **认证（Auth / Headers）**：`Authorization: Bearer <你的账号API密钥>`
- **Content-Type**：`application/json`
- **注意事项**：确保客户端不会自动附加 `Origin` 请求头

---

## 5. 安装后验收步骤（必做）

### 5.1 协议与连通性冒烟（终端可执行）

先在终端确认已导出 `DIGITALTWIN_MCP_URL` 和 `DIGITALTWIN_API_KEY`，依次执行三条请求：

**1) 握手（`initialize`）**——预期 HTTP `200`，返回 `serverInfo.name == "digitaltwin-platform"` 及 `protocolVersion`：

```bash
curl -sS -i -X POST "$DIGITALTWIN_MCP_URL" \
  -H "Authorization: Bearer $DIGITALTWIN_API_KEY" \
  -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
      "protocolVersion": "2025-11-25",
      "capabilities": {},
      "clientInfo": {"name": "install-check", "version": "1.0"}
    }
  }'
```

**2) 初始化完成通知（`notifications/initialized`）**——预期 HTTP `202 Accepted` 且响应体为空：

```bash
curl -sS -i -X POST "$DIGITALTWIN_MCP_URL" \
  -H "Authorization: Bearer $DIGITALTWIN_API_KEY" \
  -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
```

**3) 拉取工具列表（`tools/list`）**——预期 HTTP `200`，包含以下全部 5 个常驻工具：

```bash
curl -sS -X POST "$DIGITALTWIN_MCP_URL" \
  -H "Authorization: Bearer $DIGITALTWIN_API_KEY" \
  -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

预期返回的 5 个工具名：
1. `platform_discover`
2. `platform_describe`
3. `platform_read`
4. `platform_write`
5. `dashboard_preview`

### 5.2 在 AI 客户端内完成首调自检

重载/重启 AI 客户端使配置生效后，在对话中直接调用：

1. **目录自发现**：
   ```json
   {"name": "platform_discover", "arguments": {}}
   ```
   预期：`isError` 为 `false`，返回 **12 个功能组**、**9 份专题手册**、**5 个工具** 与入门指引 `startHere`。
2. **加载完整工具手册**：
   ```json
   {"name": "platform_describe", "arguments": {"topic": "tools"}}
   ```
   预期：`isError` 为 `false`，返回 5 个工具的参数说明、返回信封、错误恢复策略与能力边界。
3. **（可选）权限边界确认**：若使用的是只读账号密钥，调用任一写操作应返回 `isError: true` 且 `http_status: 403`，证明账号权限隔离生效。

---

## 6. 接入后的 AI 操作指南（零先验上手速查）

DigitalTwin 平台 MCP 采用**按需自发现**架构：所有工具参数、296 个已登记业务操作契约、大屏模块清单及 9 份领域专题手册都可从服务端实时读取，**切勿凭记忆猜测字段名或路径**。

### 6.1 五个常驻工具

| 工具名 | 注解 | 用途与调用要点 |
| --- | --- | --- |
| `platform_discover` | 只读 | 空参数列全部分组/专题/工具；传 `group`（12 个业务组名或 `modules` / `tools` / `topics`）或中文/英文 `search` 检索操作、模块与专题 |
| `platform_describe` | 只读 | **四选一**：`topic` 查专题手册；`operation` 查接口 `path`/`query`/`body` 契约、权限组、前置 `usageGuide` 与 `recovery`（`include_output: true` 带出参）；`module_type` 查大屏模块手册；`node_id` 查节点当前值与绑定（支持 `section` 分段与 `field` 精准寻址） |
| `platform_read` | 只读 | 执行只读查询及无副作用预检/试算/导出/推理（如 `modeling.find_command` 需顶层传 `idempotency_key`）；大屏读取支持 `view="outline"` + `region` / `module_type` / `client_key` 轻量过滤 |
| `platform_write` | 可写 / 具破坏性 | 执行创建、修改、删除、发布或启动异步任务；`describe` 标明 `idempotencyKey: "required"` 时必须在顶层传稳定 `idempotency_key`（`design.apply_node_edits` 必须为 UUID） |
| `dashboard_preview` | 只读 | 在隔离 Chromium 中渲染大屏（含未发布草稿）为 PNG；支持 `720p` / `1080p`（默认）/ `4k` / `design` 视口、`changes` 内存预演、`focus_node_id` 单节点裁切、`diagnostics` 视觉诊断与 `probe_bindings` 绑定样本核对 |

### 6.2 标准工作流

```text
platform_discover（找操作 / 模块 / 专题）
  -> platform_describe（查精确 Schema、前置条件、权限与恢复策略）
  -> platform_read / dashboard_preview（查现状 / 内存预演候选修改）
  -> platform_write（带幂等键或版本断言提交，按 isError 与 recovery 处理结果）
```

### 6.3 12 个功能组与 9 份内置专题手册

- **12 个功能组**（`platform_discover({"group": "<组名>"})`）：
  `collection`（采集源/TLS 证书/点位/历史）、`ledger`（台账/公式/修正/回填/重算）、`equipment`（车间/房间/空调/EMS/预测）、`projects`（大屏项目/主题/模板）、`design`（大屏画布/节点/局部编辑/大纲/导入导出）、`bindings`（节点数据槽绑定）、`assets`（图片/图标/3D 模型素材）、`effects`（三维特效插件与模型特效方案）、`modeling`（算子/BDM/工作流/训练/部署/推理/命令回执）、`reports`（报告模板/预览/Word 导入/生成/定时）、`publication`（大屏校验与公开分享发布）、`runtime_params`（7 组在线运行参数）。
- **9 份专题手册**（`platform_describe({"topic": "<专题名>"})`）：
  `tools`、`collection`、`ledger`、`modeling`、`reports`、`dashboard_appearance`、`model_effects`、`bindings`、`workflows`。

### 6.4 关键操作约束（防踩坑）

1. **错误检查与丢包恢复**：每次调用先检查 `isError`；失败时读 `structuredContent.error`（含 `http_status`、`code`、`message`、`fields`、`trace_id`、`recovery` 及可能的 `command_id`）。写操作超时或返回 `transport_unknown` 时**严禁盲目重发**，必须按 `describe` 的 `recovery.mode` 处理：
   - `transactional_receipt`（`design.apply_node_edits`）：用原 UUID 键查 `design.read_edit_receipt`。
   - `durable_command`（建模写命令）：用原键查 `modeling.find_command` 或按 `command_id` 查 `modeling.get_command`。
   - `task_receipt`（报告生成/导入）：同键同参重发返回原任务。
   - `cached_receipt`：24 小时内同账号同键同参安全重放。
   - `version_guarded`：带 `expected_version`，遇 `409` 先重读再合并。
   - `verify_before_retry`：无自动重放保证，先查询业务状态确认。
2. **大屏改图闭环**：先读结构拿 `row_version` -> 用 `dashboard_preview(changes=...)` 内存预演确认画面与诊断（不推进版本）-> 确认无误再用同一 `changes` 与新生成 UUID 调 `platform_write(operation="design.apply_node_edits")`。注意 `dashboard_preview` 是静态配置预览，不加载实时点位流、台账查询、3D 模型与站外资源；核对实数另查点位/台账接口或启用 `probe_bindings`。
3. **大屏绑定线形约定**：`bindings.create_binding` / `update_binding` 的 `detail_json` 一律使用 **`snake_case`**（`node_key`、`dataset_key`、`range.last_window`、`from_ms`、`to_ms`），不要写成 `camelCase`。
4. **有意不开放的端点**：现场下发写值（`:write`）、`/internal/*`、健康探针（`/health` / `/ready`）、匿名公开面（`/public-*`）、账号与 API 密钥管理（`/api/v1/auth/*`）、AI 供应商凭据与 OAuth（`/llm-providers*` / `/llm-purposes*`）、已停用的历史部署密钥（`/api-keys*`）、以及原始二进制文件下载（`.docx`、训练 CSV 帧流、插件原始文件字节）。

---

## 7. 常见故障排查

| HTTP 状态码 / 现象 | 常见原因 | 排查与修复 |
| --- | --- | --- |
| `401 Unauthorized` | 未带 `Authorization: Bearer ...`；密钥错误/已吊销/已过期/账号被停用；或绕过边缘网关直连了 `platform-server:8005` | 核对环境变量是否生效、密钥是否在平台有效，且 URL 指向**边缘网关**而非内部端口 `8005` |
| `403 Forbidden`（握手阶段即失败） | 请求携带了 `Origin` 请求头（服务端明确拒绝浏览器来源） | 移除客户端或代理附加的 `Origin` 头；确认不是从浏览器页面直接发起跨域调用 |
| 工具返回 `isError: true` 且 `http_status: 403` | 当前 API 密钥所属账号缺少目标接口的网关路由权限或服务权限码 | 调 `platform_describe(operation=...)` 查看 `authorization.serviceGuards`，由管理员调整账号角色/权限或换用对应权限账号的密钥 |
| `405 Method Not Allowed`（`Allow: POST`） | 客户端尝试用 `GET` 建立 SSE 长连接或用 `DELETE` 结束会话 | 切换客户端为 Streamable HTTP POST JSON 模式；使用 `mcp-remote` 时务必加上 `--transport http-only` |
| `400 Bad Request` / JSON-RPC `-32600` | `MCP-Protocol-Version` 不在 `2025-11-25` / `2025-06-18` / `2025-03-26` 中，或非通知请求缺少有效 `id` | 将客户端协议版本调整到上述三版之一，或省略 `MCP-Protocol-Version` 请求头 |
| `415 Unsupported Media Type` | 缺少或写错 `Content-Type` | 显式发送 `Content-Type: application/json` |
| `413 Content Too Large` | 单条 JSON-RPC 超过平台 `8 MiB` 上限，或前置反代/网关默认 `1 MiB` 上限拦截 | 缩小单次载荷（或分页读写）；若是导入 `.dtefx.zip` 插件包或大屏整树，请管理员按第 8 节检查网关请求体限制 |
| `transport_unknown` / 超时 | 工具总预算 `22s` 或网关转发 `18s` 超时 | **写操作切勿直接重试**：先按 `recovery` 查回执或业务状态；只读查询可直接重试或缩小时间窗/分页 |
| `render_unavailable` / 预览失败 | 服务端未就绪 Chromium/Playwright、前端静态资源不可达，或同时渲染超过并发上限（每 API 进程最多 2 张） | 稍后重试；持续失败时联系平台管理员按第 8 节核对预览运行环境 |
| `mcp-remote` 拒绝 `http://` 内网地址 | `mcp-remote` 默认要求 HTTPS | 仅在可信内网环境下给 `mcp-remote` 的 `args` 增加 `"--allow-http"` |

---

## 8. 平台服务端核对清单（仅供部署管理员 / 联调排查）

如果客户端配置正确但始终无法连通或无法预览，可请 DigitalTwin 平台管理员核对以下四项（完整部署细节见仓库内 `docs/PLATFORM_MCP.md`）：

1. **认证路由种子**：`auth-server` 已执行最新种子并包含 `/api/v1/platform/mcp` 路由规则（优先级 `950`），且与边缘网关路由同步。
2. **平台 API 角色与回环网关地址**：MCP 挂载在 `platform-server` 的 `ROLE=api` 进程（不依赖 `ai-server`）；确认 `PLATFORM_MCP_EDGE_URL` 指向平台进程可访问的可信边缘网关根地址（Docker Compose 默认为 `http://edge-gateway`）。
3. **大屏预览渲染环境**：Docker 镜像默认内置 Node、`playwright-core`、Chromium 与中文字体；源码或 Windows 部署需在 `platform-server` 的 `nodetools` 目录执行 `npm ci` 并安装 Chromium（必要时设置 `PLATFORM_MCP_CHROMIUM`），且网关可正常提供 `/ai/index.html` 与构建产物。
4. **大载荷网关体量限制**：`platform-server` 允许单条 MCP JSON-RPC 最高 `8 MiB`（用于兼容 5 MiB `.dtefx.zip` 插件包 Base64 导入与整树导入）；若前置 nginx/反代对 `/api/v1/platform/mcp` 保持默认 `client_max_body_size 1m`，导入大插件包时需在反代层为 `/api/v1/platform/mcp` 放宽至 `8m`。
