"""模型调用的账号鉴权、模型签名与独立调用记录契约。"""

import ast
import inspect
import json
import textwrap
from pathlib import Path

from platform_server.apps.modeling.api import ROUTERS, open_models
from platform_server.apps.modeling.services import (
    calculation,
    detection,
    open_model_service,
)

SOURCE = (  # 开放模型接口源码路径
    Path(__file__).resolve().parents[2]
    / "src/platform_server/apps/modeling/api/open_models.py"
)
SPEC = Path(__file__).resolve().parents[2] / "openapi.json"  # 开放接口契约文档
OPEN_PREFIX = "/api/v1/platform/open-models"  # 开放模型路由前缀
CALL_DEPENDENCY = "CallDep"  # 开放接口鉴权依赖名


def _routes() -> list[ast.FunctionDef | ast.AsyncFunctionDef]:
    """提取开放模型接口模块中的全部路由函数。"""
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"))
    return [
        node
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        and node.decorator_list
    ]


def _annotations(node: ast.FunctionDef | ast.AsyncFunctionDef) -> list[str]:
    """提取函数形参的类型注解文本列表。Args: node。"""
    return [
        ast.unparse(arg.annotation)
        for arg in node.args.args
        if arg.annotation is not None
    ]


def test_every_open_route_carries_the_auth_dependency() -> None:
    """验证每个开放模型路由均声明鉴权依赖。"""
    missing = [
        node.name
        for node in _routes()
        if CALL_DEPENDENCY not in _annotations(node)
    ]
    assert missing == []


def test_the_open_face_has_exactly_the_documented_endpoints() -> None:
    """验证开放模型接口仅暴露约定端点集合。"""
    paths = sorted(
        route.path  # pyright: ignore[reportUnknownMemberType]
        for route in open_models.open_models.routes
    )
    assert paths == [
        f"{OPEN_PREFIX}/{{code}}",
        f"{OPEN_PREFIX}/{{code}}:calculate",
        f"{OPEN_PREFIX}/{{code}}:detect",
        f"{OPEN_PREFIX}/{{code}}:predict",
    ]


def test_the_open_prefix_is_registered_once() -> None:
    """验证开放模型路由前缀仅注册一次。"""
    prefixes = [
        router.prefix  # pyright: ignore[reportUnknownMemberType]
        for router in ROUTERS
    ]
    assert prefixes.count(OPEN_PREFIX) == 1


def test_the_key_never_travels_in_the_url() -> None:
    """验证调用密钥仅通过请求头传递而非 URL 参数。"""
    text = SOURCE.read_text(encoding="utf-8")
    assert 'Header(alias="X-Api-Key")' not in text
    assert "Query(" not in text


def test_the_open_endpoints_declare_account_bearer_auth() -> None:
    """验证开放接口在 OpenAPI 契约中声明 Bearer 鉴权。"""
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    paths = [path for path in spec["paths"] if path.startswith(OPEN_PREFIX)]
    assert len(paths) == 4
    for path in paths:
        for operation in spec["paths"][path].values():
            names = [item["name"] for item in operation.get("parameters", [])]
            assert "X-Api-Key" not in names
            assert operation["security"] == [{"UserApiKey": []}]
    assert (
        spec["components"]["securitySchemes"]["UserApiKey"]["scheme"]
        == "bearer"
    )


def test_signature_inputs_and_invocation_are_discoverable_in_openapi() -> None:
    """验证模型签名输入与调用信息在 OpenAPI 契约中完整可发现。"""
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    response = spec["paths"][f"{OPEN_PREFIX}/{{code}}"]["get"]["responses"]
    reference = response["200"]["content"]["application/json"]["schema"]["$ref"]
    assert reference.endswith("/ApiResponse_OpenModelSignatureOut_")
    schemas = spec["components"]["schemas"]
    signature = schemas["OpenModelSignatureOut"]
    assert set(signature["required"]) >= {
        "task",
        "invoke_url",
        "timestamp_key",
        "inputs",
        "output",
    }
    fields = schemas["OpenModelInputOut"]["properties"]
    assert set(fields) == {
        "key",
        "label",
        "unit",
        "dtype",
        "is_required",
        "default_on_missing",
        "missing_policy",
    }


def test_the_call_log_is_written_in_its_own_transaction() -> None:
    """验证开放模型调用记录使用独立会话持久化。"""
    body = _stripped(inspect.getsource(open_model_service.record_call))
    assert "deps.sessions.session()" in body


def test_a_failed_call_is_recorded_too() -> None:
    """验证失败的模型调用在异常传播前同样通过公共包装记录调用日志。"""
    body = _stripped(inspect.getsource(open_model_service.invoke_and_record))
    error_branch = body.index("except AppError")
    assert body.index("record_call", error_branch) < body.index(
        "raise", error_branch
    )
    for entrypoint in (
        open_model_service.predict_and_record,
        detection.detect,
        calculation.calculate_and_record,
    ):
        assert "invoke_and_record" in _stripped(inspect.getsource(entrypoint))


def _stripped(source: str) -> str:
    """移除源码中的文档字符串后返回规范化文本。Args: source。"""
    tree = ast.parse(textwrap.dedent(source))
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            node.body = [
                item
                for item in node.body
                if not (
                    isinstance(item, ast.Expr)
                    and isinstance(item.value, ast.Constant)
                    and isinstance(item.value.value, str)
                )
            ]
    return ast.unparse(tree)
