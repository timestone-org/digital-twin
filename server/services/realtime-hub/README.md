# realtime-hub

维持 WebSocket 长连接、管理订阅关系、把其它服务推来的消息按订阅扇出给客户端。对外前缀 `/api/v1/realtime`，端口 8000。

它**不读任何业务表**：认识的是连接、用户、主题、载荷，不认识实例、点位或大屏。边界见 [ADR-0005](../../../docs/adr/0005-实时通道与边缘网关的职责分界.md)——**开放主题命名空间，订阅授权由推送方在登记主题时声明**。

设计与不变量见 [`CONTEXT.md`](CONTEXT.md)。

## 运行与检查

在本服务目录按 [.env.example](.env.example) 配置隔离开发库、Redis、认证地址和签名密钥。单服务调试时依次执行 `uv run alembic upgrade head` 与 `uv run realtime-hub`。整栈部署交给统一迁移作业。

连接和授权协议见 [CONTEXT.md](CONTEXT.md#6-连接的鉴权与时效)。[HTTP 契约](openapi.json) 与 [通道测试](tests/) 分别覆盖 HTTP 和实时交互。

## 结构

```
src/realtime_hub/
├── __main__.py      进程入口（可执行名 realtime-hub）
├── app.py           装配 FastAPI（中间件与异常映射由 lib.web.create_app 单点给）
├── container.py     组合根：配置 → 各协作对象
├── settings.py      继承 lib 的配置基类，只加本服务字段
└── apps/channel/
    ├── errors.py    领域异常（错误码领域号 20）
    ├── api/         客户端 WS 端点、内部登记与推送端点
    ├── services/    连接注册、订阅授权、扇出、seq 分配
    ├── crud/        数据访问，不提交
    ├── models/      ORM，绑定 realtime schema
    └── schemas/     对外模型（WS 消息信封见 api-contract §10）
migrations/          本服务独占的迁移链，绑定 realtime schema
tests/{unit,integration,contract,e2e}
```

## 依赖

运行依赖包括 `lib[auth,db,redis,web]` 与调用认证服务的 `httpx`，见 [pyproject.toml](pyproject.toml)。

`redis` 那一档是**跨副本扇出**用的：本服务按连接数水平扩，一条 HTTP 推送只落在一个副本上，而订阅连接分布在所有副本上（`CONTEXT.md` §4）。

## 配置

| 变量 | 说明 |
|---|---|
| `REALTIME_EDGE_SERVICE_KEY` | 内部端点的服务级密钥。**不给默认值**，启动时校验 |
| `REALTIME_AUTH_BASE_URL` | auth-server 地址，登记主题时校验声明的权限码 |

登录态握手还需核对 `REALTIME_JWT_SECRET`、`REALTIME_JWT_ISSUER` 与认证服务的配置。

## 两条最容易踩空的

- **WS 的 token 走子协议**，HTTP 头上的鉴权中间件对它不生效，闸 1 也认不出它。`/api/v1/realtime/ws` 在权限目录里是空码规则，匿名可达性由边缘免认证 location 保证，认证在本服务内部完成。
- **权限复核不满足时只退订相关主题**，不断整条连接——断整条会把用户正在看的其它无关主题一起牵连。
