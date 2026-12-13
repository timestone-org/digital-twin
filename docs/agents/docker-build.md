# 镜像构建与部署

如何让每个服务的镜像**只装该装的东西**。结构前提见 [`project-structure-python.md`](project-structure-python.md)。

## 1. 两个不同的问题

"不相关文件进了镜像"其实是两件事，机制不同，必须分开治：

| | 是什么 | 由谁控制 | 症状 |
|---|---|---|---|
| **构建上下文** | 发送给 Docker daemon 的文件集合 | `.dockerignore` + `context:` | 构建慢、传几百 MB、缓存频繁失效 |
| **镜像内容** | 最终镜像里真实存在的文件 | `COPY` 指令 + 多阶段构建 | 镜像臃肿、攻击面变大、泄漏源码或密钥 |

**`.dockerignore` 管不住镜像内容，`COPY` 也管不住上下文大小。** 两个都要治。

最容易被忽略的是前者：`COPY services/auth-server/ .` 看起来很精确，但如果上下文是仓库根且没有 `.dockerignore`，daemon 仍然会先收到整个仓库——包括 `node_modules/`、`.venv/`、`.git/`。构建日志里那句 `Sending build context to Docker daemon  480MB` 就是这个。

**第一刀是选对 `context`**：后端取 `server/`、前端取 `web/`，两边天然看不见对方，剩下的才交给 `.dockerignore` 处理各自内部的噪音。

## 2. 构建上下文

Python 服务与迁移作业以 `server/` 为构建上下文，共用 [server/.dockerignore](../../server/.dockerignore)。只放行 workspace 清单、锁文件、共享包、服务和部署工具，排除本地环境、凭据、测试、缓存、日志和普通 Markdown。

AI 助手的对话技能、工作流技能及知识库的对话技能属于运行时资源。`**/*.md` 后的例外必须覆盖这些目录及按需读取的参考资料。新增资源时同时检查构建上下文和最终镜像。

前端构建见 [web/Dockerfile](../../web/Dockerfile) 和 [web/.dockerignore](../../web/.dockerignore)。网关使用构建产物和 [Nginx 配置](../../docker/nginx/)。宿主机已有构建产物时可按[部署指南](../../docker/README.md)叠加 `web-host.override.yml`。

## 3. 服务镜像

每个代码单元在 `server/services/<服务名>/Dockerfile` 中声明自己的依赖。新增依赖时同时核对 `pyproject.toml`、锁文件和 Dockerfile 中的复制范围。

以 [auth-server](../../server/services/auth-server/Dockerfile) 为例，构建阶段先复制清单和锁文件并安装依赖，再复制源代码，以 `uv sync --package auth-server --frozen --no-dev` 完成安装。运行阶段使用非 root 用户，工作目录为 `/src/services/auth-server`，从该目录调用服务入口或 `python -m scripts.<模块>`。

- [平台](../../server/services/platform-server/Dockerfile)显式复制所需的领域共享包，并安装模型压缩与画面预览所需的运行工具。
- [知识库](../../server/services/knowledge-server/Dockerfile)包含 DOCX 预览所需的 LibreOffice 和中文字体。API 和 worker 共用镜像，转换任务在 worker 执行。

## 4. Compose 接线

在 [默认编排](../../docker/compose.yml) 和 [无 AI 编排](../../docker/compose.without_ai.yml) 中核对 `build.context`、相对该上下文的 `dockerfile`、镜像标签、角色和启动依赖。发布使用可追溯的版本与提交 SHA。角色和副本策略见[服务架构](../ARCHITECTURE_MICROSERVICES.md)。

## 5. 验证镜像

在仓库根目录用本地测试标签构建，检查实际包含的服务、运行身份、依赖与体积。

```bash
docker build --progress=plain -t auth-server:ci -f server/services/auth-server/Dockerfile server/
docker run --rm auth-server:ci ls /src/services
docker run --rm auth-server:ci id -u
docker run --rm auth-server:ci ls /src/.venv/lib/python3.12/site-packages
docker image inspect auth-server:ci --format '{{.Size}}'
```

预期只含 auth-server，UID 为 10001，不含平台的训练依赖。[每日流水线](../../.github/workflows/nightly.yml)的 images 作业分别检查认证和知识库镜像，体积上限为 400 MiB 和 800 MiB。知识库还执行真实 DOCX 转 PDF 探测。

## 6. 镜像排除项

- 密钥和本地环境文件在发送构建上下文前排除。后续层删除文件无法清除历史层内容。
- 运行镜像不带测试依赖、构建缓存和其他服务源码。迁移作业的源码范围见 §8。
- 共享包按真实依赖引入。开发环境共用的虚拟环境可能掩盖缺失依赖。

## 7. 修改后的检查

运行 [workspace 镜像检查](../../scripts/gates/check_docker_workspace.py)，按 §5 构建受影响的服务并验证入口和必要资源。涉及 Compose 时用对应环境文件执行 `docker compose config --quiet`。配置解析通过仅证明编排可以解析。

## 8. 部署迁移镜像

数据库迁移统一由 `server/deploy/Dockerfile` 构建的部署镜像执行，决策见
[ADR-0058](../adr/0058-数据库迁移由单一部署作业调度.md)。它是 §6「其他服务源码」
规则的显式例外：调用各属主原有迁移链及种子需要这些源码，但只安装迁移所需的
锁定依赖，不安装业务重依赖或测试依赖。它不运行 HTTP 服务，也不进入业务镜像。

Compose 中同一代码单元的 API、worker、publisher 角色复用构建定义、镜像名与 tag；
单独启动任一角色仍可构建所需镜像，不在应用入口执行数据库迁移。
