"""定义实时网关接口的路由鉴权规则（订阅鉴权契约见 ADR-0007）。"""

from auth_server.apps.auth.catalog.specs import RouteRuleSpec

_R = "/api/v1/realtime"  # 实时网关路由前缀

REALTIME_RULES: tuple[RouteRuleSpec, ...] = (  # 实时网关路由规则
    RouteRuleSpec(f"{_R}/health", "GET", priority=999, description="存活探针"),
    RouteRuleSpec(f"{_R}/ready", "GET", priority=999, description="就绪探针"),
    RouteRuleSpec(f"{_R}/docs", "GET", priority=998, description="文档"),
    RouteRuleSpec(f"{_R}/redoc", "GET", priority=998, description="文档"),
    RouteRuleSpec(
        f"{_R}/openapi.json", "GET", priority=998, description="契约"
    ),
    RouteRuleSpec(
        f"{_R}/ws",
        "GET",
        priority=990,
        description=(
            "WebSocket 端点。任意已登录用户可连；持公开令牌的匿名访客同样"
            "可连（ADR-0021），只能订那枚令牌换来的别名主题。能收到什么由"
            "每个主题声明的码另判（ADR-0007），连接本身不另设码。"
            "⚠ token 走子协议，闸 1 认不出它：匿名可达性由边缘免认证"
            " location 保证，认证在 hub 内部完成"
        ),
    ),
)
