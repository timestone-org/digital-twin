"""验证服务配置校验与端点开关行为。"""

import pytest
from pydantic import SecretStr

from knowledge_server.settings import (
    ROLE_WORKER,
    MigrationSettings,
    Settings,
)

PLACEHOLDER = "knowledge-test"  # 配置测试占位值


def _base() -> dict[str, object]:
    """构造最小必填配置字典。"""
    return {
        "_env_file": None,
        "postgres_host": PLACEHOLDER,
        "postgres_user": PLACEHOLDER,
        "postgres_password": SecretStr(PLACEHOLDER),
        "postgres_db": PLACEHOLDER,
        "redis_host": PLACEHOLDER,
        "objectstore_endpoint": "http://knowledge-test:9000",
        "objectstore_bucket": PLACEHOLDER,
        "objectstore_access_key": SecretStr(PLACEHOLDER),
        "objectstore_secret_key": SecretStr("s" * 16),
        "edge_signing_secret": SecretStr("s" * 32),
        "edge_service_key": SecretStr("k" * 32),
    }


def test_defaults_leave_both_model_paths_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证默认配置下嵌入与对话模型均处于关闭状态。Args: monkeypatch。"""
    monkeypatch.delenv("KNOWLEDGE_EMBEDDING_DIMENSIONS", raising=False)
    settings = Settings(**_base())  # pyright: ignore[reportArgumentType]
    assert settings.embedding_dimensions == 1024
    assert settings.chat_max_active_live_cards == 0
    assert settings.embedding_enabled is False
    assert settings.model_enabled is False
    assert settings.app_http_port == 8009
    assert settings.postgres_schema == "knowledge"


def test_embedding_enabled_without_key_is_rejected() -> None:
    """验证开启嵌入模型但缺少密钥时拒绝构建配置。"""
    with pytest.raises(ValueError, match="KNOWLEDGE_EMBEDDING_API_KEY"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(),
            embedding_enabled=True,
            embedding_base_url="http://embed",
            embedding_model="text-embedding",
        )


def test_embedding_enabled_without_model_is_rejected() -> None:
    """验证开启嵌入模型但缺少模型名时拒绝构建配置。"""
    with pytest.raises(ValueError, match="KNOWLEDGE_EMBEDDING_MODEL"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(),
            embedding_enabled=True,
            embedding_base_url="http://embed",
            embedding_api_key=SecretStr("key"),
        )


def test_embedding_enabled_with_everything_is_accepted() -> None:
    """验证嵌入模型必填项齐全时可成功构建配置。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(),
        embedding_enabled=True,
        embedding_base_url="http://embed",
        embedding_model="text-embedding",
        embedding_api_key=SecretStr("key"),
    )
    assert settings.embedding_enabled is True


def test_model_enabled_without_key_is_rejected() -> None:
    """验证开启对话模型但缺少密钥时拒绝构建配置。"""
    with pytest.raises(ValueError, match="KNOWLEDGE_MODEL_API_KEY"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(),
            model_enabled=True,
            model_base_url="http://chat",
            model_chat="qwen",
        )


def test_model_and_embedding_are_judged_apart() -> None:
    """验证开启嵌入模型不会强制要求开启对话模型。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(),
        embedding_enabled=True,
        embedding_base_url="http://embed",
        embedding_model="text-embedding",
        embedding_api_key=SecretStr("key"),
    )
    assert settings.model_enabled is False


def test_worker_role_is_recognised() -> None:
    """验证工作进程角色会被正确识别。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(), app_role=ROLE_WORKER
    )
    assert settings.is_worker is True


def test_migration_settings_need_only_the_database(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证迁移配置仅需数据库连接参数。Args: monkeypatch。"""
    monkeypatch.delenv("KNOWLEDGE_EMBEDDING_DIMENSIONS", raising=False)
    settings = MigrationSettings(
        _env_file=None,
        postgres_host=PLACEHOLDER,
        postgres_user=PLACEHOLDER,
        postgres_password=SecretStr(PLACEHOLDER),
        postgres_db=PLACEHOLDER,
    )
    assert settings.postgres_schema == "knowledge"
    assert settings.embedding_dimensions == 1024


def test_no_embedding_endpoint_when_the_switch_is_off() -> None:
    """验证开关关闭时不返回嵌入与对话端点配置。"""
    settings = Settings(**_base())  # pyright: ignore[reportArgumentType]
    assert settings.embedding_endpoint() is None
    assert settings.chat_endpoint() is None


def test_the_embedding_endpoint_carries_its_dimensions() -> None:
    """验证嵌入端点配置携带维度与模型名。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(),
        embedding_enabled=True,
        embedding_base_url="http://embed/v1",
        embedding_model="text-embedding",
        embedding_api_key=SecretStr("key"),
        embedding_dimensions=1536,
    )
    made = settings.embedding_endpoint()
    assert made is not None
    assert made.dimensions == 1536
    assert made.model == "text-embedding"


def test_the_chat_endpoint_only_appears_when_wired() -> None:
    """验证对话端点仅在启用对话模型时返回。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(),
        model_enabled=True,
        model_base_url="http://chat/v1",
        model_chat="qwen",
        model_api_key=SecretStr("key"),
    )
    made = settings.chat_endpoint()
    assert made is not None
    assert made.model == "qwen"


def test_the_two_lanes_are_independent() -> None:
    """验证嵌入端点与对话端点开关相互独立。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(),
        embedding_enabled=True,
        embedding_base_url="http://embed/v1",
        embedding_model="text-embedding",
        embedding_api_key=SecretStr("key"),
    )
    assert settings.embedding_endpoint() is not None
    assert settings.chat_endpoint() is None


def test_mineru_on_without_an_address_refuses_to_start() -> None:
    """验证启用解析服务但未配置地址时拒绝构建配置。"""
    with pytest.raises(ValueError, match="KNOWLEDGE_MINERU_BASE_URL"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(), mineru_enabled=True
        )


def test_mineru_address_must_carry_a_scheme() -> None:
    """验证解析服务地址必须包含协议头。"""
    with pytest.raises(ValueError, match="http://"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(), mineru_enabled=True, mineru_base_url="mineru:8000"
        )


def test_mineru_off_by_default_and_configurable() -> None:
    """验证解析服务默认关闭且支持按需配置启用。"""
    settings = Settings(  # pyright: ignore[reportArgumentType]
        **_base(),
        mineru_enabled=True,
        mineru_base_url="http://mineru:8000",
    )
    assert settings.mineru_base_url == "http://mineru:8000"
    assert settings.mineru_lang == "ch"
    assert (
        Settings(**_base()).mineru_enabled is False
    )  # pyright: ignore[reportArgumentType]


def test_office_preview_is_optional_but_requires_a_command_when_enabled() -> (
    None
):
    """验证文档预览默认关闭且启用时必须提供非空命令。"""
    defaults = Settings(**_base())  # pyright: ignore[reportArgumentType]
    assert defaults.office_preview_enabled is False
    with pytest.raises(ValueError, match="KNOWLEDGE_OFFICE_PREVIEW_COMMAND"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(), office_preview_enabled=True, office_preview_command=" "
        )


def test_office_preview_and_parse_must_fit_the_total_ingest_budget() -> None:
    """验证预览与解析超时预算不得超出摄取总超时。"""
    with pytest.raises(ValueError, match="KNOWLEDGE_INGEST_TIMEOUT_S"):
        Settings(  # pyright: ignore[reportArgumentType]
            **_base(),
            office_preview_enabled=True,
            ingest_timeout_s=900,
        )


def test_generation_writes_use_a_reader_first_rollout_switch() -> None:
    """验证世代写入开关默认关闭且可显式开启。"""
    defaults = Settings(**_base())  # pyright: ignore[reportArgumentType]
    enabled = Settings(  # pyright: ignore[reportArgumentType]
        **_base(), ingest_generation_write_enabled=True
    )
    assert defaults.ingest_generation_write_enabled is False
    assert enabled.ingest_generation_write_enabled is True


def test_default_external_parse_budget_accommodates_large_manuals() -> None:
    """验证默认外部解析与摄取总超时预算可容纳数百页大型手册。"""
    defaults = Settings(**_base())  # pyright: ignore[reportArgumentType]
    assert defaults.external_parse_timeout_s == 1800.0
    assert defaults.ingest_timeout_s == 3600.0
    assert defaults.external_parse_timeout_s < defaults.ingest_timeout_s
