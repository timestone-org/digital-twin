"""验证外部解析后端在能力面、上传校验与装配间的一致性。"""

from pathlib import Path

import httpx
import pytest
from pydantic import SecretStr

from knowledge_server.apps.knowledge.errors import UnsupportedRawItem
from knowledge_server.apps.knowledge.schemas import UploadTicketIn
from knowledge_server.apps.knowledge.services import capability_of
from knowledge_server.apps.knowledge.services.assembly import external_parsers
from knowledge_server.apps.knowledge.services.capability import Installed
from knowledge_server.apps.knowledge.services.document_service import (
    presign_upload,
)
from knowledge_server.apps.knowledge.services.parsing import (
    MINERU_KIND,
    MineruBackend,
    RawItem,
)
from knowledge_server.settings import Settings
from llmcore import ModelCatalog

PLACEHOLDER = "knowledge-test"  # 占位配置取值


@pytest.fixture(autouse=True)
def isolate_dotenv(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """将测试工作目录隔离至临时路径。

    Args: monkeypatch, tmp_path。
    """
    monkeypatch.chdir(tmp_path)


def _settings(
    *, mineru_enabled: bool = False, mineru_base_url: str = ""
) -> Settings:
    """构造可开关 MinerU 的测试配置。

    Args: mineru_enabled, mineru_base_url。
    """
    return Settings(
        postgres_host=PLACEHOLDER,
        postgres_user=PLACEHOLDER,
        postgres_password=SecretStr(PLACEHOLDER),
        postgres_db=PLACEHOLDER,
        redis_host=PLACEHOLDER,
        objectstore_endpoint="http://knowledge-test:9000",
        objectstore_bucket=PLACEHOLDER,
        objectstore_access_key=SecretStr(PLACEHOLDER),
        objectstore_secret_key=SecretStr("s" * 16),
        edge_signing_secret=SecretStr("s" * 32),
        edge_service_key=SecretStr("k" * 32),
        mineru_enabled=mineru_enabled,
        mineru_base_url=mineru_base_url,
    )


def _wired() -> Settings:
    """构造已启用 MinerU 的测试配置。"""
    return _settings(mineru_enabled=True, mineru_base_url="http://mineru:8000")


def test_nothing_is_assembled_when_mineru_is_off() -> None:
    """验证关闭 MinerU 时不装配外部解析器。"""
    assert external_parsers(_settings()) == ()


def test_mineru_is_assembled_from_the_configured_address() -> None:
    """验证启用 MinerU 时按配置地址装配解析器。"""
    made = external_parsers(_wired())
    assert [one.name for one in made] == [MINERU_KIND]
    assert ".pdf" in made[0].suffixes


@pytest.mark.parametrize(
    ("configured", "prefix", "expected"),
    [
        (None, "", None),
        ("  ", "", None),
        (PLACEHOLDER, "/mineru", f"Bearer {PLACEHOLDER}"),
    ],
)
@pytest.mark.parametrize("selector", ["", "?model=mineru"])
async def test_mineru_requests_use_only_the_configured_bearer(
    monkeypatch: pytest.MonkeyPatch,
    configured: str | None,
    prefix: str,
    expected: str | None,
    selector: str,
) -> None:
    """验证 MinerU 请求仅携带配置提供的鉴权令牌。

    Args: monkeypatch, configured, prefix, expected, selector。
    """
    if configured is None:
        monkeypatch.delenv("KNOWLEDGE_MINERU_API_KEY", raising=False)
    else:
        monkeypatch.setenv("KNOWLEDGE_MINERU_API_KEY", configured)
    requests: list[tuple[str, str, str | None]] = []
    layout = '[{"type":"text","text":"样例","page_idx":0}]'
    replies: tuple[dict[str, object], ...] = (
        {"task_id": "sample-task"},
        {"status": "completed"},
        {"results": {"sample": {"content_list": layout}}},
    )

    async def handle(
        _transport: httpx.AsyncHTTPTransport, request: httpx.Request
    ) -> httpx.Response:
        """记录模拟请求并返回预设响应。

        Args: _transport, request。
        """
        requests.append(
            (
                request.method,
                request.url.raw_path.decode(),
                request.headers.get("Authorization"),
            )
        )
        return httpx.Response(200, json=replies[len(requests) - 1])

    monkeypatch.setattr(
        httpx.AsyncHTTPTransport, "handle_async_request", handle
    )
    (backend,) = external_parsers(
        _settings(
            mineru_enabled=True,
            mineru_base_url=f"https://mineru.invalid{prefix}{selector}",
        )
    )
    raw = RawItem(
        filename="sample.pdf", content=b"sample", media_type="application/pdf"
    )
    parsed = await backend.parse_remote(raw, timeout_s=2)
    assert parsed.blocks[0].locator.page == 1
    assert requests == [
        ("POST", f"{prefix}/tasks{selector}", expected),
        ("GET", f"{prefix}/tasks/sample-task{selector}", expected),
        ("GET", f"{prefix}/tasks/sample-task/result{selector}", expected),
    ]


def test_connecting_mineru_puts_pdf_on_the_accept_list() -> None:
    """验证接入 MinerU 后能力面声明支持 PDF 上传。"""
    off = capability_of(_settings())
    on = capability_of(
        _wired(),
        installed=Installed(external_parsers=external_parsers(_wired())),
    )
    assert ".pdf" not in off.accepted_suffixes
    assert ".pdf" in on.accepted_suffixes
    assert on.parsing.external_backends == [MINERU_KIND]
    assert on.parsing.reason == ""


class _Store:
    """模拟用于验证后缀放行的对象存储。"""

    async def presign_post(self, key: str, **rest: object) -> object:
        """在进入凭证签发步骤时抛错以确认校验已放行。

        Args: key, rest。
        """
        del rest
        raise AssertionError(f"校验已放行，走到签凭证了：{key}")


async def test_the_upload_check_refuses_pdf_until_mineru_is_connected() -> None:
    """验证未接入 MinerU 时上传校验拒绝 PDF 文件。"""
    with pytest.raises(UnsupportedRawItem, match=r"图纸\.pdf"):
        await presign_upload(
            _Store(),  # pyright: ignore[reportArgumentType]
            __import__("uuid").uuid4(),
            UploadTicketIn(filename="图纸.pdf", size_bytes=1024),
            (),
        )


async def test_the_upload_check_lets_pdf_through_once_connected() -> None:
    """验证接入 MinerU 后上传校验允许 PDF 文件通过。"""
    with pytest.raises(AssertionError, match="校验已放行"):
        await presign_upload(
            _Store(),  # pyright: ignore[reportArgumentType]
            __import__("uuid").uuid4(),
            UploadTicketIn(filename="图纸.pdf", size_bytes=1024),
            external_parsers(_wired()),
        )


@pytest.mark.parametrize("is_enabled", [True, False])
def test_catalog_overrides_env(is_enabled: bool) -> None:
    """验证模型目录配置覆盖环境变量中的 MinerU 设置。

    Args: is_enabled。
    """
    endpoint = "https://mineru.invalid/mineru/deployments/example"
    catalog = ModelCatalog.from_wire(
        {
            "providers": [
                {
                    "name": "解析",
                    "kind": "mineru",
                    "id": "p",
                    "base_url": endpoint,
                    "api_key": PLACEHOLDER,
                    "is_enabled": is_enabled,
                    "models": [{"name": "pipeline", "kind": "parser"}],
                    "options": {
                        "lang": "en",
                        "table_enabled": False,
                        "formula_enabled": False,
                    },
                }
            ],
            "assignments": [
                {
                    "purpose": "knowledge.parse",
                    "provider_id": "p",
                    "model_name": "pipeline",
                }
            ],
        }
    )
    parsers = external_parsers(_wired(), catalog)
    if not is_enabled:
        assert parsers == ()
        return
    (parser,) = parsers
    assert isinstance(parser, MineruBackend)
    assert parser.base_url == endpoint
    assert parser.api_key == SecretStr(PLACEHOLDER)
    assert (parser.lang, parser.formula_enabled, parser.table_enabled) == (
        "en",
        False,
        False,
    )
