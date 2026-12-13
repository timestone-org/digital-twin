---
status: accepted
date: 2026-09-01
---

# ADR-0032：知识库独立成代码单元，共享模型与对话机制进入 llmcore

`knowledge-server` 独立持有 `knowledge` schema，并以同一代码单元的 `api` 与 `worker` 角色隔离在线请求和摄取重活。它与 `ai-assistant` 互不 import、互不代理，也不形成双向同步 RPC。

两者真实共用的无状态模型调用和产品无关对话机制放在 `server/domain/llmcore`：模型适配器、回合与工具协议、SSE 事件和持久化端口。该包不含 ORM、具体提示词或业务工具；每个服务仍使用自己的 schema、会话存储、提示词和工具集。前端共享通用回合驱动，但页面语义各自维护。

## 技能包与宿主边界

`llmcore.skills` 统一解析 Agent Skills 的 `name/SKILL.md` 和 YAML frontmatter，接收宿主提供的目录，按需读取资源并校验工具参数。资源路径必须位于技能目录内，读取有大小限制。`scripts/` 可作参考资料，禁止执行。共享层不读取环境变量，不注册业务工具。

技能正文、权限政策、检索范围和工具结果语义由各服务维护。`allowed-tools` 等元数据不会授予工具、脚本、文件系统或业务写入权限。业务工具来自宿主的实际注册与配置，执行时还要核验用户权限和客户端能力。路径映射可选，多页面助手启用映射，知识库固定使用单入口目录。

- [助手 ADR-0002](../../server/services/ai-assistant/docs/adr/0002-标准技能包与页面映射分离.md) 规定多页面推荐、工作面回退和历史压缩后的恢复。
- [知识库 ADR-0001](../../server/services/knowledge-server/docs/adr/0001-知识库对话使用标准技能且保留检索边界.md) 规定单入口固定目录、会话范围、引用与预算。

本条合并原 ADR-0037；边界与部署细节见 [知识库上下文](../../server/services/knowledge-server/CONTEXT.md) 和 [llmcore](../../server/domain/llmcore/README.md)。
