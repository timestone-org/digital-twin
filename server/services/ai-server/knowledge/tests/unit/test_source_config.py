"""验证来源配置校验规则与对外配置模式一致性。"""

from collections.abc import Mapping
from typing import cast

import httpx
import pytest

from knowledge_server.apps.knowledge.schemas.source_config import (
    PlatformSourceConfig,
    UploadSourceConfig,
    validate_source_config,
)
from knowledge_server.apps.knowledge.services.sources import (
    PlatformSource,
    UploadSource,
)
from lib.errors import ValidationFailed
from lib.objectstore import ObjectStore


@pytest.mark.parametrize(
    ("kind", "config"),
    [
        ("upload", {}),
        ("platform", {"path": "/api/v1/platform/dataset-tables"}),
        (
            "platform",
            {
                "path": "/x",
                "id_field": "",
                "title_field": "中文名称",
                "page_param": "页码",
                "size_param": "每页",
            },
        ),
    ],
)
def test_valid_configurations_preserve_supported_source_choices(
    kind: str, config: dict[str, object]
) -> None:
    """验证合法来源配置保留支持的选项字段。Args: kind, config。"""
    validate_source_config(kind, config)
    models = {"platform": PlatformSourceConfig, "upload": UploadSourceConfig}
    assert (
        models[kind].model_validate(config).model_dump(exclude_unset=True)
        == config
    )


@pytest.mark.parametrize(
    ("kind", "config"),
    [
        ("not-installed", {}),
        ("upload", {"key": "unknown"}),
        ("platform", {}),
        ("platform", {"path": 1}),
        ("platform", {"path": ""}),
        ("platform", {"path": "http://127.0.0.1/"}),
        ("platform", {"path": "//169.254.169.254/latest/meta-data"}),
        ("platform", {"path": "/x", "id_field": None}),
        ("platform", {"path": "/x", "size_param": 50}),
        ("platform", {"path": "/x", "ignored_typo": "true"}),
    ],
)
def test_invalid_configs_produce_the_public_validation_error(
    kind: str, config: dict[str, object]
) -> None:
    """验证非法来源配置抛出不可重试的校验错误。Args: kind, config。"""
    with pytest.raises(ValidationFailed) as caught:
        validate_source_config(kind, config)
    assert caught.value.http_status == 400
    assert caught.value.is_retryable is False


async def test_platform_schema_matches_validation_properties() -> None:
    """验证平台来源对外配置模式与校验模型一致。"""
    async with httpx.AsyncClient(base_url="http://unused") as client:
        advertised = PlatformSource(client, {}).config_schema()
    validated = PlatformSourceConfig.model_json_schema()
    properties = cast(
        Mapping[str, Mapping[str, object]], advertised["properties"]
    )
    assert set(properties) == set(validated["properties"])
    assert (
        advertised["additionalProperties"]
        is validated["additionalProperties"]
        is False
    )
    assert advertised["required"] == validated["required"] == ["path"]
    assert (
        properties["path"]["pattern"]
        == validated["properties"]["path"]["pattern"]
        == "^/(?!/)"
    )


def test_upload_schema_rejects_unknown_fields() -> None:
    """验证上传来源配置模式拒绝未知字段。"""
    advertised = UploadSource(cast(ObjectStore, None)).config_schema()
    validated = UploadSourceConfig.model_json_schema()
    assert advertised["properties"] == validated["properties"] == {}
    assert (
        advertised["additionalProperties"]
        is validated["additionalProperties"]
        is False
    )
