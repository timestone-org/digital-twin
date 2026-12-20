"""API 模板配置往返与连接目录的凭据隔离。"""

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from pydantic import SecretStr, ValidationError
from unit.wiring_fakes import build_settings

from platform_server.apps.report.api.renders import runtime
from platform_server.apps.report.models import ReportTemplate
from platform_server.apps.report.schemas.api_source import ReportApiConnection
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.template_service import to_output
from platform_server.apps.runtime_params.services import param_service
from platform_server.settings import Settings


def source_body() -> TemplateBody:
    """构造带 API 数据源的示例模板主体。"""
    return TemplateBody.model_validate(
        {
            "name": "API 能耗月报",
            "api_sources": [
                {
                    "code": "energy",
                    "name": "能耗接口",
                    "connection": "ems",
                    "path": "/energy",
                    "columns": [
                        {
                            "key": "energy",
                            "name": "能耗",
                            "pointer": "/value",
                            "data_type": "number",
                        }
                    ],
                }
            ],
        }
    )


def test_saved_template_preserves_api_sources_and_legacy_defaults() -> None:
    """验证已保存模板保留 API 数据源且存量模板默认为空列表。"""
    body = source_body()
    stamp = datetime(2026, 10, 30, tzinfo=UTC)
    row = ReportTemplate(
        id=uuid.uuid4(),
        code="api_monthly",
        name=body.name,
        description=None,
        granularity="month",
        is_enabled=True,
        row_version=1,
        created_at=stamp,
        updated_at=stamp,
        body_json=body.model_dump(mode="json"),
    )
    assert to_output(row).api_sources == body.api_sources
    assert TemplateBody(name="存量模板").api_sources == []


def test_connection_codes_are_unique_at_startup() -> None:
    """验证启动配置校验拒绝重复的 API 连接编码。"""
    connection = {"code": "ems", "name": "能管", "base_url": "https://ems.test"}
    fields = build_settings().model_dump()
    fields["report_api_connections"] = [connection, connection]
    with pytest.raises(ValidationError, match="报告 API 连接编码不能重复"):
        Settings(_env_file=None, **fields)


async def test_runtime_catalog_never_exposes_connection_secrets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证运行时连接目录不暴露地址与请求头凭据。Args: monkeypatch。"""
    fields = build_settings().model_dump()
    fields["report_api_connections"] = [
        {
            "code": "ems",
            "name": "能管",
            "base_url": "https://private.example.test",
            "headers": {"Authorization": "Bearer server-only-test-value"},
        }
    ]
    settings = Settings(_env_file=None, **fields)

    async def fake_enabled(_session: object, is_enabled: bool) -> bool:
        """原样返回报告启用状态。Args: _session, is_enabled。"""
        return is_enabled

    monkeypatch.setattr(param_service, "report_enabled", fake_enabled)
    result = await runtime(SimpleNamespace(settings=settings), None, None)
    assert result.data is not None
    assert [item.model_dump() for item in result.data.api_connections] == [
        {"code": "ems", "name": "能管"}
    ]
    wire = result.model_dump_json()
    assert "server-only-test-value" not in wire
    assert "private.example.test" not in wire


def bdm_settings(*declared: ReportApiConnection):
    """构造启用 BDM 且可选包含显式连接的配置。Args: declared。"""
    return build_settings().model_copy(
        update={
            "bdm_enabled": True,
            "bdm_base_url": "http://10.0.0.9:8080",
            "bdm_api_key": SecretStr("k" * 32),
            "report_api_connections": list(declared),
        }
    )


def test_enabled_bdm_is_offered_as_report_connection():
    """验证启用 BDM 时自动生成默认报告 API 连接。"""
    found = bdm_settings().report_connections

    assert [(item.code, item.name) for item in found] == [("bdm", "能管系统")]
    assert found[0].base_url == "http://10.0.0.9:8080"
    assert found[0].headers["X-API-Key"].get_secret_value() == "k" * 32


def test_disabled_bdm_adds_no_report_connection():
    """验证未启用 BDM 时不追加默认报告 API 连接。"""
    assert build_settings().report_connections == ()


def test_declared_connection_wins_over_derived_bdm():
    """验证显式声明的同名连接覆盖派生的 BDM 连接。"""
    declared = ReportApiConnection(
        code="bdm", name="能管报表", base_url="http://10.0.0.1"
    )

    found = bdm_settings(declared).report_connections

    assert [item.name for item in found] == ["能管报表"]
