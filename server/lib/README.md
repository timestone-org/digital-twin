# lib —— 通用基础设施

后端唯一的一份基础设施。**零项目名词**：把整个目录拷进一个完全无关的新项目里必须仍然成立。
产品差异一律由调用方注入（服务名、头名、密钥、错误码取值、限流场景）。

约束与判例见 [`../../docs/agents/project-structure-python.md`](../../docs/agents/project-structure-python.md) §3–§5，
质量水位见同文 §9（行覆盖 ≥ 95%、分支 ≥ 90%）。

## 内容

| 子包 | 提供什么 |
|---|---|
| `config` | `Settings` 基类与装载顺序（pydantic-settings） |
| `logging` | 结构化 JSON 日志器、请求上下文、W3C traceparent 的组装与解析 |
| `errors` | 异常基类、可重试标注、FastAPI 异常映射 |
| `web` | 统一响应信封、分页、中间件、`create_app()` 工厂、闸 2 的依赖注入件 |
| `db` | 声明基类与命名约定、列混入、异步引擎与会话、通用 CRUD、外部只读 SQL 源 |
| `cache` | Redis 客户端与 JSON 缓存管理器 |
| `ratelimit` | 固定窗口限流器基类（限流场景由服务注册） |
| `auth` | JWT 签发与校验、口令散列、调用者身份载体、签名头编解码与解身份 |
| `idempotency` | 幂等键的占坑与结果回放，命名空间按服务注入 |
| `stream` | Redis Stream 的发布、消费组、陈旧认领与 owner 原子续期/确认 |
| `objectstore` | S3 字节访问、直传凭证与明确的读取错误可重试标记 |
| `lifespan` | 启动/关停钩子编排 |
| `utils` | 无状态纯函数：时间、标识、文本。**叶子包，不许 import 其它子包** |
| `testing` | 共享测试假件，排除出覆盖率统计 |

## 依赖 extras

```
db        sqlalchemy / asyncpg / alembic
mssql     pymssql（外部只读 SQL 源，自带 FreeTDS，不依赖系统 ODBC）
tdengine  taos-ws-py（时序库 WebSocket 驱动，Rust 预编译轮子，无 C 依赖）
redis     redis
web       fastapi / uvicorn
auth      pyjwt / argon2-cffi
s3        boto3（S3 兼容字节面）
```

## 对象存储错误

`ObjectStoreError.is_retryable` 默认 `false`，包括权限、凭据、未知故障及结果不确定的
写操作失败。`ObjectStoreUnavailable` 是其兼容子类，只用于明确可恢复的读取故障，
标记为 `true`；对象不存在仍使用不可重试的 `ObjectNotFound`。调用方读取这份元数据，
不解释 SDK 异常、响应或消息。此标记不发起重试，也不改变 SDK 配置。

## 日志级别

默认 `INFO` 保留应用的启动、停止和状态变化事件，以及全部告警与错误。
第三方库的普通通信日志和 HTTP 成功请求（2xx/3xx）只在 `DEBUG` 输出；
HTTP 4xx 为 `WARNING`，5xx 为 `ERROR`。业务审计仍走原有持久化路径。
排障时将对应服务的 `<前缀>_APP_LOG_LEVEL` 设为 `DEBUG` 并重启，结束后恢复 `INFO`。

## 本地命令

```bash
uv run --package lib pytest -q --cov=lib --cov-branch
```
