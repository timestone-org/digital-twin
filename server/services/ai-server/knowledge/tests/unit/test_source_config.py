"""验证来源配置校验规则与模型约束契约。"""

import pytest

from knowledge_server.apps.knowledge.schemas.source_config import (
    PlatformSourceConfig,
    UploadSourceConfig,
    validate_source_config,
)
from lib.errors import ValidationFailed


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
