"""定义采集控制面命令总线的键名、动作、状态与失败原因契约。"""

REQUEST_KEY = "collect:cmd:req"  # 命令请求列表键名
REPLY_PREFIX = "collect:cmd:reply"  # 命令应答键前缀
TRACEPARENT_KEY = "traceparent"  # 链路追踪上下文键名
BLOCK_SOCKET_MARGIN_S = 5.0  # 阻塞等待额外套接字超时余量
REPLY_PAIR_LENGTH = 2  # 阻塞应答键值对长度

DEFAULT_BROWSE_LIMIT = 200  # 默认单页浏览节点数
MAX_BROWSE_LIMIT = 500  # 单页浏览节点数上限
MAX_BROWSE_TOKEN_LENGTH = 256  # 浏览续传令牌最大长度
MAX_SUBTREE_ITEMS = 2000  # 子树遍历最大节点数

ACTION_BROWSE = "browse"  # 单层浏览动作
ACTION_BROWSE_SUBTREE = "browse_subtree"  # 子树浏览动作
ACTION_DISCOVER_CERTIFICATE = "discover_certificate"  # 发现服务端证书动作
ACTION_READ_CLIENT_CERTIFICATE = "read_client_certificate"  # 读取客户端证书动作
# 签发客户端证书动作
ACTION_ISSUE_CLIENT_CERTIFICATE = "issue_client_certificate"
# 客户端证书已变更原因
REASON_CERTIFICATE_CHANGED = "client_certificate_changed"
# 客户端证书为外部托管原因
REASON_CERTIFICATE_EXTERNAL = "client_certificate_external"
ACTION_READ = "read"  # 单次读取点位动作
ACTION_WRITE = "write"  # 单次写入点位动作
ACTION_VALIDATE = "validate"  # 连接与配置校验动作

ACTIONS = (  # 命令总线支持的全部动作集合
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_DISCOVER_CERTIFICATE,
    ACTION_READ_CLIENT_CERTIFICATE,
    ACTION_ISSUE_CLIENT_CERTIFICATE,
    ACTION_READ,
    ACTION_WRITE,
    ACTION_VALIDATE,
)

STATUS_OK = "ok"  # 命令执行成功状态
STATUS_ERROR = "error"  # 命令执行失败状态

REASON_SOURCE_OFFLINE = "source_offline"  # 数据源离线原因
REASON_BROWSE_UNSUPPORTED = "browse_unsupported"  # 协议不支持浏览原因
# 续传令牌无效原因
REASON_BROWSE_CONTINUATION_INVALID = "browse_continuation_invalid"
REASON_BROWSE_PAGE_TOO_LARGE = "browse_page_too_large"  # 浏览分页超限原因
REASON_WRITE_OUTCOME_UNKNOWN = "write_outcome_unknown"  # 写入结果未知原因
REASON_WRITE_REJECTED = "write_rejected"  # 写入被拒绝原因
REASON_WRITE_UNSUPPORTED = "write_unsupported"  # 协议不支持写入原因
REASON_UNKNOWN_ACTION = "unknown_action"  # 未知命令动作原因
REASON_MISSING_POINT_CODE = "missing_point_code"  # 缺少点位编码原因
REASON_POINT_NOT_LOADED = "point_not_loaded"  # 点位未加载原因
REASON_UNKNOWN_PROTOCOL = "unknown_protocol"  # 未知协议原因
REASON_PLAN_UNAVAILABLE = "plan_unavailable"  # 采集计划不可用原因
REASON_COLLECT_FAILED = "collect_failed"  # 采集执行失败原因
REASON_DRIVER_FAILED = "driver_failed"  # 驱动异常失败原因
REASON_DRIVER_NOT_CONNECTED = "driver_not_connected"  # 驱动未连接原因
REASON_HTTP_CONFIG_INVALID = "http_config_invalid"  # HTTP 配置无效原因
REASON_HTTP_AUTH_REJECTED = "http_auth_rejected"  # HTTP 鉴权被拒原因
REASON_HTTP_REQUEST_FAILED = "http_request_failed"  # HTTP 请求失败原因
REASON_HTTP_RESPONSE_INVALID = "http_response_invalid"  # HTTP 响应无效原因
REASON_MALFORMED_REPLY = "malformed_reply"  # 应答格式异常原因
REASON_COLLECTOR_UNREACHABLE = "collector_unreachable"  # 采集器不可达原因


def reply_key(request_id: str) -> str:
    """生成指定请求的应答键名。

    Args: request_id。
    """
    return f"{REPLY_PREFIX}:{request_id}"
