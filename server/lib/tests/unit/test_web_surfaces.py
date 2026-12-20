"""验证独立接口文档快照与共享摘流状态契约。"""

from fastapi import APIRouter
from starlette.testclient import TestClient

from lib.web import ApiSurface, create_app


def test_snapshots_are_distinct_but_withdrawal_is_shared() -> None:
    """验证各接口面文档相互隔离且统一摘流对全部接口面生效。"""
    first = APIRouter(prefix="/first")
    second = APIRouter(prefix="/second")

    @first.get("/items")
    async def items() -> list[str]:
        """返回首个接口面的示例列表。"""
        return ["first"]

    @second.get("/values")
    async def values() -> list[str]:
        """返回第二个接口面的示例列表。"""
        return ["second"]

    app = create_app(
        title="Service",
        prefix="/service",
        surfaces=(
            ApiSurface("First", "/first", (first,)),
            ApiSurface("Second", "/second", (second,)),
        ),
    )
    with TestClient(app) as client:
        first_paths = client.get("/first/openapi.json").json()["paths"]
        second_paths = client.get("/second/openapi.json").json()["paths"]
        assert "/first/items" in first_paths
        assert "/first/items" not in second_paths
        assert "/second/values" in second_paths
        assert "/second/values" not in first_paths
        assert client.get("/first/items").json() == ["first"]
        assert client.get("/second/values").json() == ["second"]
        assert client.get("/service/ready").status_code == 200
        app.state.lifespan_runner.withdraw()
        for path in ("/first", "/second", "/service"):
            assert client.get(f"{path}/ready").status_code == 503
            assert client.get(f"{path}/health").status_code == 200
