"""独立接口文档与统一摘流行为。"""

from fastapi import APIRouter
from starlette.testclient import TestClient

from lib.web import ApiSurface, create_app


def test_snapshots_are_distinct_but_withdrawal_is_shared() -> None:
    first = APIRouter(prefix="/first")
    second = APIRouter(prefix="/second")

    @first.get("/items")
    async def items() -> list[str]:
        return ["first"]

    @second.get("/values")
    async def values() -> list[str]:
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
        a = client.get("/first/openapi.json").json()["paths"]
        b = client.get("/second/openapi.json").json()["paths"]
        assert "/first/items" in a
        assert "/first/items" not in b
        assert "/second/values" in b
        assert "/second/values" not in a
        assert client.get("/first/items").json() == ["first"]
        assert client.get("/second/values").json() == ["second"]
        assert client.get("/service/ready").status_code == 200
        app.state.lifespan_runner.withdraw()
        for path in ("/first", "/second", "/service"):
            assert client.get(f"{path}/ready").status_code == 503
            assert client.get(f"{path}/health").status_code == 200
