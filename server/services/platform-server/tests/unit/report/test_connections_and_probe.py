"""第三方 HTTP 连接在线管理、一键接口探针与报告图片资源服务的单元测试。"""

from __future__ import annotations

import io
import json
import uuid
from collections.abc import Sequence
from typing import cast

import pytest
from PIL import Image
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from lib.crypto import SecretCipher
from lib.objectstore import ObjectNotFound, ObjectStore
from platform_server.apps.report.errors import (
    ReportConflict,
    ReportInvalid,
    ReportNotFound,
)
from platform_server.apps.report.models.entities import (
    ReportApiConnectionRecord,
)
from platform_server.apps.report.schemas.api_source import (
    ReportApiConnection,
    ReportApiConnectionCreateIn,
    ReportApiConnectionUpdateIn,
    ReportApiProbeIn,
)
from platform_server.apps.report.services import connection_service
from platform_server.apps.report.services.api_probe import probe_api_source
from platform_server.apps.report.services.api_request import ApiResponseMeta
from platform_server.apps.report.services.asset_service import (
    MAX_IMAGE_BYTES,
    extract_asset_key,
    load_image,
    upload_image,
)
from platform_server.apps.report.services.connection_service import (
    _build_runtime_headers,
    _check_origin_allowed,
    create_connection,
    delete_connection,
    list_connections,
    list_runtime_summaries,
    merge_connections,
    resolve_runtime_connections,
    update_connection,
)
from platform_server.settings import Settings


class _FakeObjectStore:
    """内存态对象存储桩。"""

    def __init__(self) -> None:
        """初始化内存对象表。"""
        self.items: dict[str, tuple[bytes, str]] = {}

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        """写入字节对象及其内容类型。

        Args: key, data, content_type。
        """
        self.items[key] = (data, content_type)

    async def get_bytes(self, key: str) -> bytes:
        """按键读取字节对象，不存在时抛错。

        Args: key。
        """
        if key not in self.items:
            raise ObjectNotFound(key)
        return self.items[key][0]

    async def stat(self, key: str) -> object | None:
        """查询对象元信息，断言图片读取不再额外探测。

        Args: key。
        """
        raise AssertionError(f"load_image 不应调用 stat({key})")


def _png_bytes(width: int = 4, height: int = 4) -> bytes:
    """生成指定尺寸的测试 PNG 图片字节。

    Args: width, height。
    """
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color=(20, 80, 140)).save(
        buf, format="PNG"
    )
    return buf.getvalue()


def _base_settings(
    *,
    report_http_allowed_origins: str = "",
    report_api_connections: list[ReportApiConnection] | None = None,
) -> Settings:
    """构造测试用最小报告配置对象。

    Args: report_http_allowed_origins, report_api_connections。
    """
    return Settings.model_construct(
        collect_credential_secret=SecretStr(
            "unit-test-secret-key-for-fernet-32b"
        ),
        report_http_allowed_origins=report_http_allowed_origins,
        report_api_connections=report_api_connections or [],
        bdm_enabled=False,
        bdm_base_url=None,
        bdm_api_key=None,
    )


def test_connection_create_and_allowlist_validation() -> None:
    """验证连接创建输入、URL 协议及来源白名单校验规则。"""
    created = ReportApiConnectionCreateIn(
        code="mes_api",
        name="工厂 MES",
        base_url="https://mes.example.com/api",
        auth_type="bearer",
        credential="secret-token",
    )
    assert created.auth_type == "bearer"

    with pytest.raises(ValueError, match="HTTP\\(S\\) URL"):
        ReportApiConnectionCreateIn(
            code="bad",
            name="Bad",
            base_url="ftp://example.com",
        )

    _check_origin_allowed("https://mes.example.com/v1", _base_settings())
    restricted = _base_settings(
        report_http_allowed_origins="https://mes.example.com,https://erp.io"
    )
    _check_origin_allowed("https://mes.example.com/v1", restricted)
    with pytest.raises(ReportInvalid, match="白名单"):
        _check_origin_allowed("https://evil.example.org/v1", restricted)

    upd = ReportApiConnectionUpdateIn(expected_version=1, name="新名称")
    assert upd.expected_version == 1


@pytest.mark.asyncio
async def test_resolve_runtime_connections_merges_db_and_env_priority(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证运行时连接合并时环境变量优先于数据库记录。

    Args: monkeypatch。
    """
    cipher = SecretCipher(
        "unit-test-secret-key-for-fernet-32b", label="collect-credential"
    )
    db_row = ReportApiConnectionRecord(
        id=uuid.uuid4(),
        code="erp",
        name="ERP 在线",
        base_url="https://erp.example.com",
        auth_type="bearer",
        credential_enc=cipher.encrypt("tok-123"),
        headers_json={"X-App": "dt"},
        is_enabled=True,
    )
    shadowed_row = ReportApiConnectionRecord(
        id=uuid.uuid4(),
        code="env_first",
        name="被环境变量覆盖",
        base_url="https://ignored.example.com",
        auth_type="none",
        headers_json={},
        is_enabled=True,
    )

    async def _fake_list_all(
        _session: object,
        *,
        is_enabled_only: bool = False,
    ) -> Sequence[ReportApiConnectionRecord]:
        """返回预设的启用连接记录。

        Args: _session, is_enabled_only。
        """
        assert is_enabled_only is True
        return [db_row, shadowed_row]

    monkeypatch.setattr(
        "platform_server.apps.report.services.connection_service.connection_crud.list_all",
        _fake_list_all,
    )
    env_conn = ReportApiConnection(
        code="env_first",
        name="环境变量连接",
        base_url="https://env.example.com",
        headers={"Authorization": SecretStr("Bearer env-secret")},
    )
    settings = _base_settings()
    monkeypatch.setattr(
        Settings,
        "report_connections",
        property(lambda _self: (env_conn,)),
    )
    resolved = await resolve_runtime_connections(
        cast(AsyncSession, object()),
        settings,
        cipher,
    )
    by_code = {item.code: item for item in resolved}
    assert by_code["env_first"].base_url == "https://env.example.com"
    assert by_code["erp"].headers["Authorization"].get_secret_value() == (
        "Bearer tok-123"
    )
    assert by_code["erp"].headers["X-App"].get_secret_value() == "dt"


@pytest.mark.asyncio
async def test_probe_api_source_auto_detects_envelope_time_and_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证接口探针自动识别响应信封、时间字段与列类型。

    Args: monkeypatch。
    """
    payload = json.dumps(
        {
            "code": 0,
            "data": {
                "items": [
                    {
                        "timestamp": "2026-11-01T00:00:00Z",
                        "workshop": "一车间",
                        "power_kwh": 128.5,
                        "online": True,
                    },
                    {
                        "timestamp": "2026-11-02T00:00:00Z",
                        "workshop": "二车间",
                        "power_kwh": "142.0",
                        "online": False,
                    },
                ]
            },
        }
    ).encode("utf-8")

    async def _fake_fetch(*_args: object, **_kwargs: object) -> ApiResponseMeta:
        """返回预设的信封响应元数据。

        Args: _args, _kwargs。
        """
        return ApiResponseMeta(
            status_code=200,
            duration_ms=18,
            payload=payload,
        )

    monkeypatch.setattr(
        "platform_server.apps.report.services.api_probe.fetch_single_with_meta",
        _fake_fetch,
    )
    conn = ReportApiConnection(
        code="mes", name="MES", base_url="https://mes.example.com"
    )
    result = await probe_api_source(
        ReportApiProbeIn(
            connection="mes",
            path="/energy",
            period="2026-11",
            granularity="month",
        ),
        [conn],
        "Asia/Shanghai",
    )
    assert result.http_status == 200
    assert result.detected_rows_pointer == "/data/items"
    assert result.detected_row_shape == "auto"
    assert result.suggested_time_pointer == "/timestamp"
    assert result.row_count == 2
    by_key = {col.key: col for col in result.suggested_columns}
    assert by_key["power_kwh"].data_type == "number"
    assert by_key["workshop"].data_type == "text"
    assert by_key["online"].data_type == "boolean"


@pytest.mark.asyncio
async def test_report_asset_upload_read_and_validation() -> None:
    """验证报告图片上传、读取以及损坏、超限与非法路径拦截。"""
    store = cast(ObjectStore, _FakeObjectStore())
    png = _png_bytes(16, 12)
    uploaded = await upload_image(store, png)
    assert uploaded.width_px == 16
    assert uploaded.height_px == 12
    assert uploaded.asset_key.endswith(".png")
    assert extract_asset_key(uploaded.url) == uploaded.asset_key

    loaded = await load_image(store, uploaded.asset_key)
    assert loaded.payload == png
    assert loaded.content_type == "image/png"

    with pytest.raises(ReportInvalid, match="图片文件损坏或不受支持"):
        await upload_image(store, b"not-an-image")
    with pytest.raises(ReportInvalid, match="超过 5 MB"):
        await upload_image(store, b"x" * (MAX_IMAGE_BYTES + 1))
    with pytest.raises(ReportNotFound):
        await load_image(store, "../evil.png")
    with pytest.raises(ReportNotFound):
        await load_image(store, f"{uuid.uuid4()}.png")


def test_connection_auth_variants_and_schema_validation() -> None:
    """验证多种鉴权模式的运行时请求头构造及参数校验。"""
    cipher = SecretCipher(
        "unit-test-secret-key-for-fernet-32b", label="collect-credential"
    )
    api_key_row = ReportApiConnectionRecord(
        id=uuid.uuid4(),
        code="ak",
        name="API Key",
        base_url="https://api.example.com",
        auth_type="api_key",
        auth_header_name="X-Token",
        credential_enc=cipher.encrypt("sec-1"),
        headers_json={},
    )
    assert (
        _build_runtime_headers(api_key_row, cipher)[
            "X-Token"
        ].get_secret_value()
        == "sec-1"
    )

    basic_row = ReportApiConnectionRecord(
        id=uuid.uuid4(),
        code="bs",
        name="Basic",
        base_url="https://api.example.com",
        auth_type="basic",
        username="user",
        credential_enc=cipher.encrypt("pass"),
        headers_json={},
    )
    assert (
        _build_runtime_headers(basic_row, cipher)["Authorization"]
        .get_secret_value()
        .startswith("Basic ")
    )

    custom_row = ReportApiConnectionRecord(
        id=uuid.uuid4(),
        code="ch",
        name="Custom",
        base_url="https://api.example.com",
        auth_type="custom_headers",
        credential_enc=cipher.encrypt('{"X-Sign":"abc"}'),
        headers_json={},
    )
    assert (
        _build_runtime_headers(custom_row, cipher)["X-Sign"].get_secret_value()
        == "abc"
    )

    with pytest.raises(ValueError, match="用户名"):
        ReportApiConnectionCreateIn(
            code="bad_basic",
            name="Bad",
            base_url="https://example.com",
            auth_type="basic",
            credential=SecretStr("p"),
        )
    with pytest.raises(ValueError, match="JSON 对象"):
        ReportApiConnectionCreateIn(
            code="bad_custom",
            name="Bad",
            base_url="https://example.com",
            auth_type="custom_headers",
            credential=SecretStr("not-json"),
        )


def _patch_connection_crud(
    monkeypatch: pytest.MonkeyPatch,
    stored: dict[uuid.UUID, ReportApiConnectionRecord],
) -> None:
    """将连接 CRUD 操作替换为基于内存字典的测试实现。

    Args: monkeypatch, stored。
    """

    async def _create(
        _session: object, record: ReportApiConnectionRecord
    ) -> ReportApiConnectionRecord:
        """创建并保存内存连接记录。

        Args: _session, record。
        """
        record.id = uuid.uuid4()
        record.row_version = 1
        stored[record.id] = record
        return record

    async def _get_by_id(
        _session: object, cid: uuid.UUID, *, should_lock: bool = False
    ) -> ReportApiConnectionRecord | None:
        """按标识读取内存连接记录。

        Args: _session, cid, should_lock。
        """
        del should_lock
        return stored.get(cid)

    async def _list_all(
        _session: object, *, is_enabled_only: bool = False
    ) -> list[ReportApiConnectionRecord]:
        """按启用条件列出内存连接记录。

        Args: _session, is_enabled_only。
        """
        return [
            item
            for item in stored.values()
            if not is_enabled_only or item.is_enabled
        ]

    async def _delete(
        _session: object, record: ReportApiConnectionRecord
    ) -> None:
        """从内存存储移除连接记录。

        Args: _session, record。
        """
        stored.pop(record.id, None)

    async def _referencing_templates(_session: object, _code: str) -> list[str]:
        """返回空的模板引用列表。

        Args: _session, _code。
        """
        return []

    monkeypatch.setattr(connection_service.connection_crud, "create", _create)
    monkeypatch.setattr(
        connection_service.connection_crud, "get_by_id", _get_by_id
    )
    monkeypatch.setattr(
        connection_service.connection_crud, "list_all", _list_all
    )
    monkeypatch.setattr(connection_service.connection_crud, "delete", _delete)
    monkeypatch.setattr(
        connection_service.template_crud,
        "referencing_api_connection",
        _referencing_templates,
    )


@pytest.mark.asyncio
async def test_connection_service_crud_and_merge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证连接增删改查、乐观锁冲突检测与去重合并。Args: monkeypatch。"""
    cipher = SecretCipher(
        "unit-test-secret-key-for-fernet-32b", label="collect-credential"
    )
    settings = _base_settings()
    stored: dict[uuid.UUID, ReportApiConnectionRecord] = {}

    class _FakeSession:
        """最小异步会话桩。"""

        def add(self, _item: object) -> None:
            """忽略添加操作。Args: _item。"""
            return None  # noqa: RET501

        async def flush(self) -> None:
            """忽略刷新操作。"""
            return None  # noqa: RET501

    _patch_connection_crud(monkeypatch, stored)
    session = cast(AsyncSession, _FakeSession())

    created = await create_connection(
        session,
        ReportApiConnectionCreateIn(
            code="mes_db",
            name="MES",
            base_url="https://mes.example.com",
            auth_type="bearer",
            credential=SecretStr("tok-1"),
        ),
        actor="admin",
        settings=settings,
        cipher=cipher,
    )
    assert created.id is not None
    assert created.has_credential is True
    assert len(await list_connections(session, settings)) == 1
    assert len(await list_runtime_summaries(session, settings)) == 1

    updated = await update_connection(
        session,
        created.id,
        ReportApiConnectionUpdateIn(
            expected_version=1,
            name="MES-V2",
            auth_type="none",
            should_clear_credential=True,
        ),
        actor="admin",
        settings=settings,
        cipher=cipher,
    )
    assert updated.name == "MES-V2"
    assert updated.has_credential is False
    with pytest.raises(ReportConflict):
        await update_connection(
            session,
            created.id,
            ReportApiConnectionUpdateIn(expected_version=1, name="Stale"),
            actor="admin",
            settings=settings,
            cipher=cipher,
        )
    await delete_connection(session, created.id, actor="admin")
    assert stored == {}

    first = ReportApiConnection(
        code="a", name="A1", base_url="https://a1.example.com"
    )
    second = ReportApiConnection(
        code="a", name="A2", base_url="https://a2.example.com"
    )
    merged = merge_connections([first], [second])
    assert len(merged) == 1
    assert merged[0].name == "A1"


@pytest.mark.asyncio
async def test_probe_api_source_single_list_and_missing_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证探针处理单行数组响应并拒绝缺失连接配置。

    Args: monkeypatch。
    """
    payload = json.dumps([12.5, "ok", True]).encode("utf-8")

    async def _fake_fetch(*_args: object, **_kwargs: object) -> ApiResponseMeta:
        """返回预设的数组响应元数据。

        Args: _args, _kwargs。
        """
        return ApiResponseMeta(status_code=200, duration_ms=9, payload=payload)

    monkeypatch.setattr(
        "platform_server.apps.report.services.api_probe.fetch_single_with_meta",
        _fake_fetch,
    )
    conn = ReportApiConnection(
        code="bdm", name="能管", base_url="https://bdm.example.com"
    )
    out = await probe_api_source(
        ReportApiProbeIn(
            connection="bdm",
            path="/list",
            period="2026-11",
            granularity="month",
            row_shape="single",
        ),
        [conn],
        "Asia/Shanghai",
    )
    assert out.detected_row_shape == "single"
    assert [col.pointer for col in out.suggested_columns] == ["/0", "/1", "/2"]

    with pytest.raises(ReportInvalid, match="未配置或已停用"):
        await probe_api_source(
            ReportApiProbeIn(
                connection="missing",
                path="/list",
                period="2026-11",
                granularity="month",
            ),
            [conn],
            "Asia/Shanghai",
        )
