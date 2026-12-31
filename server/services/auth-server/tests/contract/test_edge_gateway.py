"""验证边缘网关配置在鉴权、限流、超时与素材安全等方面的契约。"""

import json
import re
from dataclasses import dataclass
from pathlib import Path

import pytest

from lib.auth import IDENTITY_HEADERS

ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录
# 待校验的网关配置列表
CONFIGS = ("nginx.conf.template", "dt-edge.windows.conf")
# 匹配引号串、注释与花括号的词法模式
_LEXEME = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"|#[^\n]*|[{}]")

# 匹配 location 块声明的正则模式
_LOCATION = re.compile(
    r"""\blocation\s+((?:"(?:\\.|[^"\\])*"|'[^']*'|[^{}"'])+?)\s*\{"""
)


@dataclass(frozen=True)
class Block:
    """表示单个 location 块的匹配串与块体内容。"""

    match: str
    body: str


def _strip_comments(source: str) -> str:
    """移除配置文本中的注释内容并保留字符串字面量。

    Args: source。
    """
    return _LEXEME.sub(
        lambda found: "" if found.group().startswith("#") else found.group(),
        source,
    )


def _close_of(text: str, start: int) -> int:
    """查找指定左花括号对应的右花括号位置。

    Args: text, start。
    """
    depth = 0
    for found in _LEXEME.finditer(text, start):
        if found.group() == "{":
            depth += 1
        elif found.group() == "}":
            depth -= 1
            if depth == 0:
                return found.start()
    raise AssertionError("花括号不配对")


def _server_body(text: str) -> str:
    """提取配置文本中 server 块的完整文本。

    Args: text。
    """
    found = re.search(r"\bserver\s*\{", text)
    assert found is not None
    return text[found.end() - 1 : _close_of(text, found.end() - 1) + 1]


def load(filename: str) -> tuple[str, list[Block]]:
    """读取网关配置并返回 server 级指令与 location 块列表。

    Args: filename。
    """
    text = _strip_comments(
        (ROOT / "docker" / "nginx" / filename).read_text(encoding="utf-8")
    )
    server = _server_body(text)
    blocks: list[Block] = []
    outside: list[str] = []
    cursor = 1
    for found in _LOCATION.finditer(server):
        if found.start() < cursor:
            continue
        end = _close_of(server, found.end() - 1)
        outside.append(server[cursor : found.start()])
        blocks.append(Block(found.group(1).strip(), server[found.end() : end]))
        cursor = end + 1
    outside.append(server[cursor:-1])
    return "".join(outside), blocks


def find(blocks: list[Block], match: str) -> Block:
    """按匹配串查找对应的 location 块。

    Args: blocks, match。
    """
    return next(block for block in blocks if block.match == match)


def _includes(body: str, name: str) -> bool:
    """判断配置块是否引入了指定配置文件。

    Args: body, name。
    """
    return (
        re.search(rf"\binclude\s+(?:\S*/)?{re.escape(name)}\s*;", body)
        is not None
    )


def _sets_header(body: str, header: str) -> bool:
    """判断配置块是否设置了指定代理请求头。

    Args: body, header。
    """
    return re.search(rf"\bproxy_set_header\s+{header}\s", body) is not None


def test_docker_server_loads_the_optional_deployment_policy() -> None:
    """验证容器网关配置加载可选部署策略目录。"""
    server, _ = load("nginx.conf.template")
    assert "include /etc/nginx/dt-edge/*.conf;" in server


@pytest.mark.parametrize(
    "compose_file", ["compose.yml", "compose.without_ai.yml"]
)
def test_docker_opcua_upstream_has_local_default(compose_file: str) -> None:
    """验证容器编排与网关模板为 OPC UA 上游提供本地默认值。

    Args: compose_file。
    """
    directory = ROOT / "docker"
    compose = (directory / compose_file).read_text(encoding="utf-8")
    template = (directory / "nginx/nginx.conf.template").read_text(
        encoding="utf-8"
    )
    assert "OPCUA_UPSTREAM: ${OPCUA_UPSTREAM:-opcua-server:8008}" in compose
    assert re.search(r"NGINX_ENVSUBST_FILTER: .*OPCUA_UPSTREAM\$", compose)
    assert "default '${OPCUA_UPSTREAM}';" in template


def test_without_ai_policy_returns_the_standard_error_envelope() -> None:
    """验证禁用 AI 策略返回统一错误响应信封。"""
    policy = (ROOT / "docker/nginx/disable-ai.conf").read_text(encoding="utf-8")
    server = f"server {{ {policy} }}"
    handler = re.search(r"error_page\s+(\d+)\s+=\s+(@[\w-]+);", server)
    assert handler is not None
    assert f"return {handler[1]};" in server
    location = re.search(rf"location\s+{handler[2]}\s*\{{", server)
    assert location is not None
    body = server[location.end() : _close_of(server, location.end() - 1)]
    assert "default_type application/json;" in body
    response = re.search(r"return 404 '([^']+)';", body)
    assert response is not None
    assert json.loads(response[1]) == {
        "code": 40003,
        "message": "当前部署未启用 AI",
        "data": None,
        "trace_id": "$request_id",
    }


@pytest.mark.parametrize(
    ("path", "is_blocked"),
    [
        ("/api/v1/ai", True),
        ("/api/v1/ai/ready", True),
        ("/api/v1/ai/future:generate", True),
        ("/api/v1/air-conditioning", False),
        ("/api/v1/platform/collect-point-matches", False),
        ("/api/v1/assistant", True),
        ("/api/v1/assistant/sessions", True),
        ("/api/v1/knowledge/health", True),
        ("/api/v1/platform/llm-providers", True),
        ("/api/v1/platform/llm-providers/uuid:verify", True),
        ("/api/v1/platform/llm-provider-kinds", True),
        ("/api/v1/platform/llm-purposes:assign", True),
        ("/api/v1/platform/llm-point-embeddings", True),
        ("/api/v1/platform/llm-point-embeddings:rebuild", True),
        ("/api/v1/auth/health", False),
        ("/api/v1/platform/modeling/deployments", False),
        ("/api/v1/platform/llm-providers-archive", False),
        ("/api/v1/knowledge-base", False),
    ],
)
def test_without_ai_policy_only_blocks_ai_routes(
    path: str, is_blocked: bool
) -> None:
    """验证禁用 AI 策略仅拦截 AI 相关路由。

    Args: path, is_blocked。
    """
    policy = (ROOT / "docker/nginx/disable-ai.conf").read_text(encoding="utf-8")
    patterns = re.findall(
        r'if\s*\(\$uri\s*~\s*"([^"]+)"\)\s*\{\s*return 418;\s*\}', policy
    )
    assert patterns
    assert (
        any(re.search(pattern, path) is not None for pattern in patterns)
        is is_blocked
    )


def test_docker_auth_audit_source_is_set_by_the_edge() -> None:
    """验证认证与注册路由由边缘网关注入审计来源头。"""
    server, blocks = load("nginx.conf.template")
    auth = find(blocks, "/api/v1/auth/")
    registrations = find(blocks, "= /api/v1/auth/registrations")
    assert _includes(auth.body, "auth-inject.conf")
    for block in (auth, registrations):
        assert "proxy_set_header X-Edge-Source-IP $remote_addr;" in block.body
        assert (
            'proxy_set_header X-Edge-Audit-Key "${AUTH_EDGE_SERVICE_KEY}";'
            in block.body
        )
    assert not _sets_header(server, "X-Edge-Audit-Key")
    assert all(
        not _sets_header(block.body, "X-Edge-Audit-Key")
        for block in blocks
        if block not in (auth, registrations)
    )


@pytest.mark.parametrize("filename", CONFIGS)
def test_every_rate_limit_rejects_with_429_not_503(filename: str) -> None:
    """验证所有限流配置返回 429 状态码。

    Args: filename。
    """
    server, blocks = load(filename)
    server_wide = "limit_req_status 429;" in server
    limited = [block for block in blocks if "limit_req " in block.body]
    assert limited
    for block in limited:
        assert server_wide or "limit_req_status 429;" in block.body, block.match


@pytest.mark.parametrize("filename", CONFIGS)
def test_rate_limit_status_is_inherited_from_server(filename: str) -> None:
    """验证限流状态码统一在 server 级声明且子路由不重复声明。

    Args: filename。
    """
    server, blocks = load(filename)
    assert "limit_req_status 429;" in server
    redundant = [
        block.match
        for block in blocks
        if re.search(r"\blimit_req_status\b", block.body) is not None
    ]
    assert not redundant, redundant


@pytest.mark.parametrize("filename", CONFIGS)
def test_edge_rejections_carry_the_unified_envelope(filename: str) -> None:
    """验证网关限流拒绝响应遵循统一信封格式。

    Args: filename。
    """
    server, blocks = load(filename)
    page = re.search(r"\berror_page\s+429\s+(@[\w-]+)\s*;", server)
    assert page is not None
    named = find(blocks, page.group(1))
    assert "default_type application/json;" in named.body
    assert '"code":40002' in named.body
    assert '"trace_id":"$request_id"' in named.body
    for block in blocks:
        if "limit_req " in block.body:
            assert "error_page" not in block.body, block.match


@pytest.mark.parametrize("filename", CONFIGS)
def test_client_sent_identity_headers_never_reach_an_upstream(
    filename: str,
) -> None:
    """验证所有自定义请求头路由均屏蔽客户端伪造的身份头。

    Args: filename。
    """
    _, blocks = load(filename)
    for block in blocks:
        writes_headers = "proxy_set_header" in block.body or _includes(
            block.body, "proxy-common.conf"
        )
        if not writes_headers or _includes(block.body, "auth-inject.conf"):
            continue
        missing = [
            h for h in IDENTITY_HEADERS if not _sets_header(block.body, h)
        ]
        assert not missing, (block.match, missing)


@pytest.mark.parametrize("filename", CONFIGS)
def test_protected_routes_forward_the_signed_account_name(
    filename: str,
) -> None:
    """验证受保护路由向后端转发网关签名头。

    Args: filename。
    """
    _, blocks = load(filename)
    shared = (ROOT / "docker/nginx/auth-inject.conf").read_text()
    protected = [
        shared,
        *(
            block.body
            for block in blocks
            if re.search(r"\bauth_request\s+/_auth(?:_ws)?;", block.body)
        ),
    ]
    for body in protected:
        source = re.search(
            r"auth_request_set\s+(\$\w+)\s+\$upstream_http_x_auth_sig_v2;", body
        )
        assert source is not None
        assert re.search(
            rf"proxy_set_header\s+X-Auth-Sig-V2\s+{re.escape(source.group(1))};",
            body,
        )


@pytest.mark.parametrize("filename", CONFIGS)
def test_opcua_api_route_reuses_shared_auth_inject(filename: str) -> None:
    """验证 OPC UA 管理面路由复用共享鉴权与公共代理配置。

    Args: filename。
    """
    _, blocks = load(filename)
    block = find(blocks, "/api/v1/opcua/")
    assert _includes(block.body, "auth-inject.conf")
    assert _includes(block.body, "proxy-common.conf")
    assert re.search(r"\bauth_request\b", block.body) is None
    assert re.search(
        r"\bproxy_pass\s+http://\$(?:dt_)?opcua_upstream\$request_uri;",
        block.body,
    )


@pytest.mark.parametrize("filename", CONFIGS)
def test_asset_bytes_cannot_run_script_in_the_app_origin(filename: str) -> None:
    """验证素材响应设置禁止脚本执行的安全策略头。

    Args: filename。
    """
    _, blocks = load(filename)
    body = find(blocks, "^~ /oss/").body
    policy = re.search(
        r"add_header\s+Content-Security-Policy\s+\"([^\"]+)\"\s+always;", body
    )
    assert policy is not None
    directives = {item.strip() for item in policy.group(1).split(";")}
    assert "sandbox" in directives
    assert "default-src 'none'" in directives


@pytest.mark.parametrize("filename", CONFIGS)
def test_asset_and_error_responses_disable_mime_sniffing(filename: str) -> None:
    """验证素材及其错误响应均禁用内容类型嗅探。

    Args: filename。
    """
    _, blocks = load(filename)
    assert "proxy_hide_header X-Content-Type-Options;" in (
        find(blocks, "^~ /oss/").body
    )
    for route in ("^~ /oss/", "@dt_oss_denied", "@dt_oss_missing"):
        assert (
            "add_header X-Content-Type-Options nosniff always;"
            in find(blocks, route).body
        ), route


@pytest.mark.parametrize("filename", CONFIGS)
def test_asset_errors_do_not_leak_the_bucket(filename: str) -> None:
    """验证素材错误响应不泄露对象存储内部信息。

    Args: filename。
    """
    _, blocks = load(filename)
    body = find(blocks, "^~ /oss/").body
    assert "proxy_intercept_errors on;" in body
    for status in ("403", "404"):
        page = re.search(rf"\berror_page\s+{status}\s+(@[\w-]+)\s*;", body)
        assert page is not None, status
        named = find(blocks, page.group(1))
        assert "proxy_pass" not in named.body
        assert "types { }" in named.body
        assert "default_type text/plain;" in named.body


@pytest.mark.parametrize("filename", CONFIGS)
def test_asset_bytes_have_an_explicit_short_cache_lifetime(
    filename: str,
) -> None:
    """验证素材响应显式配置短时缓存周期。

    Args: filename。
    """
    _, blocks = load(filename)
    body = find(blocks, "^~ /oss/").body
    lifetime = re.search(
        r"add_header\s+Cache-Control\s+\"[^\"]*max-age=(\d+)[^\"]*\"\s*;", body
    )
    assert lifetime is not None
    assert int(lifetime.group(1)) <= 3600


@pytest.mark.parametrize("filename", CONFIGS)
def test_immutable_font_responses_are_limited_to_hashed_build_artifacts(
    filename: str,
) -> None:
    """验证长缓存字体响应仅适用于带哈希摘要的构建产物。

    Args: filename。
    """
    _, blocks = load(filename)
    fonts = [block for block in blocks if "gzip_static on;" in block.body]
    assert len(fonts) == 1
    font = fonts[0]
    expression = re.fullmatch(r'~\s+"([^"]+)"', font.match)
    assert expression is not None
    route = re.compile(expression[1])
    assert route.fullmatch("/ai/assets/HarmonyOS_Sans_SC_Regular-BuIQe7DE.ttf")
    assert route.fullmatch("/ai/assets/DS-DIGI-dG6DdXEc.TTF")
    for path in (
        "/ai/assets/System.ttf",
        "/ai/assets",
        "/ai/login",
        "/oss/logo.ttf",
    ):
        assert not route.fullmatch(path)
    assert "try_files $uri =404;" in font.body
    assert "gzip_vary on;" in font.body
    assert "default_type font/ttf;" in font.body
    assert (
        "add_header Cache-Control $dt_font_cache_control always;" in font.body
    )
    text = (ROOT / "docker" / "nginx" / filename).read_text(encoding="utf-8")
    assert re.search(
        r'map\s+"\$dt_embed_mode:\$status"\s+\$dt_font_cache_control\s*\{\s*'
        r"default\s+\$dt_embed_cache_control;\s*"
        r'"~\^0:\(200\|206\|304\)\$"\s+"public, max-age=31536000, immutable";',
        text,
    )


def test_no_ai_html_switch_is_scoped_to_static_pages() -> None:
    """验证禁用 AI 的页面开关仅作用于静态页面路由。"""
    folder = ROOT / "docker/nginx"
    tag = (folder / "disable-ai-page.conf").read_text(encoding="utf-8")
    assert '<meta name="dt-ai-enabled" content="false">' in tag
    for config in CONFIGS:
        server, blocks = load(config)
        assert "dt-edge/*.conf;" in server
        assert "dt-edge/pages/*.conf;" in find(blocks, "/ai/").body
    compose = (ROOT / "docker/compose.without_ai.yml").read_text(
        encoding="utf-8"
    )
    assert (
        "disable-ai-page.conf:/etc/nginx/dt-edge/pages/disable-ai-page.conf:ro"
        in compose
    )
    assert "disable-ai-page.conf" not in (
        ROOT / "docker/compose.yml"
    ).read_text(encoding="utf-8")


@pytest.mark.parametrize("filename", CONFIGS)
def test_no_proxy_pass_interpolates_decoded_uri(filename: str) -> None:
    """验证反向代理目标地址不拼接解码后的请求路径变量。

    Args: filename。
    """
    _, blocks = load(filename)
    for block in blocks:
        for target in re.findall(r"\bproxy_pass\s+([^;]+);", block.body):
            assert not re.search(r"\$(?:uri|document_uri)\b", target), (
                filename,
                block.match,
                target,
            )


@pytest.mark.parametrize("filename", CONFIGS)
def test_oss_locations_fail_closed_after_rewrite(filename: str) -> None:
    """验证对象存储相关路由在重写未命中时直接拒绝请求。

    Args: filename。
    """
    _, blocks = load(filename)

    oss_body = find(blocks, "^~ /oss/").body
    assert re.search(
        r"\brewrite\s+\^/oss/\(\.\*\)\$\s+/[^;\s]+/\$1\s+break;\s*return\s+400;",
        oss_body,
    ), (filename, oss_body)
    assert re.search(
        r"\bproxy_pass\s+http://\$(?:dt_)?oss_upstream;", oss_body
    ), (filename, oss_body)

    resolve_body = find(blocks, "^~ /oss/resolve/models/").body
    rewrite = re.search(
        r'\brewrite\s+"([^"]+)"\s+/api/v1/platform/public-assets/\$1/\$2\?\s+break;\s*return\s+404;',
        resolve_body,
    )
    assert rewrite is not None, (filename, resolve_body)
    pattern = re.compile(rewrite.group(1))
    valid_uuid = "123e4567-e89b-12d3-a456-426614174000"
    for variant in ("original", "high", "medium", "low"):
        assert pattern.fullmatch(f"/oss/resolve/models/{valid_uuid}/{variant}")
    for bad in (
        f"/oss/resolve/models/{valid_uuid}/original\r\nX-Inject: 1",
        f"/oss/resolve/models/{valid_uuid}/original HTTP/1.1",
        f"/oss/resolve/models/{valid_uuid}/original/extra",
        "/oss/resolve/models/not-a-uuid/original",
    ):
        assert not pattern.fullmatch(bad), bad
    assert re.search(
        r"\bproxy_pass\s+http://\$(?:dt_)?platform_upstream;", resolve_body
    ), (filename, resolve_body)


def test_compose_minio_init_uses_local_client_build() -> None:
    """验证全栈编排中的对象存储初始化使用本地客户端镜像构建。"""
    compose = (ROOT / "docker/compose.yml").read_text(encoding="utf-8")
    assert "minio/mc:RELEASE.2025-04-16T18-13-26Z" not in compose
    assert re.search(
        r"minio-init:\s*\n"
        r"\s+image:\s+digitaltwin/minio-client:2025\.08\.13-7394ce0d\s*\n"
        r"\s+pull_policy:\s+build\s*\n"
        r"\s+build:\s*\n"
        r"\s+context:\s+\./minio\s*\n"
        r"\s+target:\s+client\b",
        compose,
    )


@pytest.mark.parametrize("filename", CONFIGS)
def test_platform_location_allows_4m_body_while_narrow_limits_hold(
    filename: str,
) -> None:
    """验证平台前缀与特定窄路由各自的请求体大小上限。

    Args: filename。
    """
    _, blocks = load(filename)
    assert re.search(
        r"\bclient_max_body_size\s+4m;", find(blocks, "/api/v1/platform/").body
    )
    assert re.search(
        r"\bclient_max_body_size\s+256k;",
        find(blocks, "^~ /api/v1/platform/open-models/").body,
    )
    assert re.search(
        r"\bclient_max_body_size\s+8m;",
        find(blocks, "= /api/v1/platform/effect-plugins:import").body,
    )


@pytest.mark.parametrize("filename", CONFIGS)
def test_report_asset_upload_allows_6m_body_with_auth_inject(
    filename: str,
) -> None:
    """验证报告配图上传路由配置 6m 请求体上限、鉴权注入与平台代理。

    Args: filename。
    """
    _, blocks = load(filename)
    block = find(blocks, "= /api/v1/platform/report-assets:upload")
    assert _includes(block.body, "auth-inject.conf")
    assert _includes(block.body, "proxy-common.conf")
    assert re.search(r"\bclient_max_body_size\s+6m;", block.body)
    assert re.search(
        r"\bproxy_pass\s+http://\$(?:dt_)?platform_upstream\$request_uri;",
        block.body,
    )


@pytest.mark.parametrize("filename", CONFIGS)
def test_llm_management_routes_proxy_directly_to_ai_server(
    filename: str,
) -> None:
    """验证模型管理公开路由在边缘直连 AI 服务且不影响点位嵌入等平台路由。

    Args: filename。
    """
    _, blocks = load(filename)
    match = (
        "~ ^/api/v1/platform/llm-"
        "(?:providers|provider-kinds|purposes)(?:[/:]|$)"
    )
    block = find(blocks, match)
    platform = find(blocks, "/api/v1/platform/")
    assert blocks.index(block) < blocks.index(platform)
    assert _includes(block.body, "auth-inject.conf")
    assert _includes(block.body, "proxy-common.conf")
    assert re.search(r"\bclient_max_body_size\s+4m;", block.body)
    assert re.search(
        r"\bproxy_pass\s+http://\$(?:dt_)?assistant_upstream\$request_uri;",
        block.body,
    )
    pattern = block.match.removeprefix("~ ").strip()
    sample_id = "11111111-1111-7111-8111-111111111111"
    for path in (
        "/api/v1/platform/llm-provider-kinds",
        "/api/v1/platform/llm-providers",
        "/api/v1/platform/llm-providers:probe",
        f"/api/v1/platform/llm-providers/{sample_id}",
        f"/api/v1/platform/llm-providers/{sample_id}:probe",
        f"/api/v1/platform/llm-providers/{sample_id}/credential",
        f"/api/v1/platform/llm-providers/{sample_id}/credential:start-login",
        f"/api/v1/platform/llm-providers/{sample_id}/credential:poll-login",
        "/api/v1/platform/llm-purposes",
        "/api/v1/platform/llm-purposes/assistant.chat",
        "/api/v1/platform/llm-purposes:assign",
    ):
        assert re.search(pattern, path) is not None, path
    for path in (
        "/api/v1/platform/llm-point-embeddings",
        "/api/v1/platform/llm-point-embeddings:rebuild",
        "/api/v1/platform/llm-providers-archive",
        "/api/v1/platform/dashboards",
    ):
        assert re.search(pattern, path) is None, path


@pytest.mark.parametrize("filename", CONFIGS)
def test_asset_finalize_and_replace_have_dedicated_read_timeout_and_auth(
    filename: str,
) -> None:
    """验证素材确认与替换路由配置独立读超时、鉴权与请求体上限。

    Args: filename。
    """
    _, blocks = load(filename)
    block = find(
        blocks, "~ ^/api/v1/platform/assets/[^/]+:(?:finalize|replace)$"
    )
    assert _includes(block.body, "auth-inject.conf")
    assert not _includes(block.body, "proxy-common.conf")
    assert re.search(
        r"\bproxy_set_header\s+traceparent\s+\$http_traceparent;", block.body
    )
    assert re.search(r"\bproxy_read_timeout\s+130s;", block.body)
    assert re.search(r"\bclient_max_body_size\s+4m;", block.body)
    pattern = re.compile(block.match.removeprefix("~ ").strip())
    assert pattern.fullmatch("/api/v1/platform/assets/asset-1:finalize")
    assert pattern.fullmatch("/api/v1/platform/assets/asset-1:replace")
    assert not pattern.fullmatch("/api/v1/platform/assets/a/b:finalize")
    assert not pattern.fullmatch("/api/v1/platform/assets/asset-1:recompress")


@pytest.mark.parametrize("filename", CONFIGS)
def test_knowledge_search_ask_sync_have_dedicated_read_timeout(
    filename: str,
) -> None:
    """验证知识库检索、问答与同步路由配置独立读超时、鉴权与请求体上限。

    Args: filename。
    """
    _, blocks = load(filename)
    block = find(
        blocks,
        "~ ^/api/v1/knowledge/"
        "(?:knowledge-bases/[^/]+:(?:search|ask)|sources/[^/]+:sync)$",
    )
    assert _includes(block.body, "auth-inject.conf")
    assert not _includes(block.body, "proxy-common.conf")
    assert re.search(
        r"\bproxy_set_header\s+traceparent\s+\$http_traceparent;", block.body
    )
    assert re.search(r"\bproxy_read_timeout\s+180s;", block.body)
    assert re.search(r"\bclient_max_body_size\s+8m;", block.body)
    pattern = re.compile(block.match.removeprefix("~ ").strip())
    assert pattern.fullmatch("/api/v1/knowledge/knowledge-bases/kb-1:search")
    assert pattern.fullmatch("/api/v1/knowledge/knowledge-bases/kb-1:ask")
    assert pattern.fullmatch("/api/v1/knowledge/sources/src-1:sync")
    assert not pattern.fullmatch("/api/v1/knowledge/sources/a/b:sync")
    assert not pattern.fullmatch("/api/v1/knowledge/knowledge-bases/kb-1")


@pytest.mark.parametrize("filename", CONFIGS)
def test_hierarchy_and_ai_probes_are_exempt_in_edge_configs(
    filename: str,
) -> None:
    """验证层级图与 AI 服务探针路由在网关配置中免认证直通。

    Args: filename。
    """
    _, blocks = load(filename)
    for suffix in ("health", "ready", "docs", "redoc", "openapi.json"):
        block = find(blocks, f"= /api/v1/hierarchy/{suffix}")
        assert not _includes(block.body, "auth-inject.conf")
        assert re.search(
            r"\bproxy_pass\s+http://\$(?:dt_)?hierarchy_upstream\$request_uri;",
            block.body,
        )
    for suffix in ("health", "ready"):
        block = find(blocks, f"= /api/v1/ai/{suffix}")
        assert not _includes(block.body, "auth-inject.conf")
        assert re.search(
            r"\bproxy_pass\s+http://\$(?:dt_)?assistant_upstream\$request_uri;",
            block.body,
        )


def test_windows_nssm_deploy_template_matches_minio_and_edge_port() -> None:
    """验证 Windows 部署文档与示例配置与插件前缀及网关端口一致。"""
    doc = (ROOT / "docs/DEPLOY_WINDOWS_NSSM.md").read_text(encoding="utf-8")
    assert (
        ".\\mc.exe anonymous set download dt/digitaltwin/effect-plugins" in doc
    )
    env_example = (
        ROOT / "server/services/platform-server/.env.example"
    ).read_text(encoding="utf-8")
    assert "PLATFORM_MCP_EDGE_URL=http://127.0.0.1:82" in env_example
