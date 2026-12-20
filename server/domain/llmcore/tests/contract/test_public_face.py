"""验证对外再导出面完整性、适配器协议契约及无厂商耦合约束。"""

import llmcore
from llmcore.codex.adapter import CodexOAuthAdapter
from llmcore.openai_compat import OpenAiCompatAdapter
from llmcore.openai_embedding import OpenAiCompatEmbeddingAdapter
from llmcore.ports import EmbeddingAdapter, ModelAdapter
from llmcore.rerank import DynamicRerankAdapter, Reranker

REQUIRED = (  # 必须再导出的公开符号
    "CATALOG_PATH",
    "CODEX_LEASE_PATH",
    "PROVIDER_KIND_CODEX_OAUTH",
    "PROVIDER_KIND_OPENAI_COMPAT",
    "CodexOAuthAdapter",
    "CodexRewire",
    "CodexTokenClient",
    "CredentialNotConnected",
    "CatalogCache",
    "CatalogClient",
    "CatalogSource",
    "ChatEndpoint",
    "DeltaChannel",
    "DeltaSink",
    "DynamicEmbeddingAdapter",
    "DynamicRerankAdapter",
    "EmbeddingAdapter",
    "ModelCatalog",
    "EmbeddingEndpoint",
    "RerankEndpoint",
    "RerankScore",
    "RerankUnavailable",
    "Reranker",
    "RERANK_DIALECTS",
    "OPTION_RERANK_DIALECT",
    "classified_status",
    "ModelAdapter",
    "ModelChoice",
    "ModelDisabled",
    "ModelKind",
    "ModelProfile",
    "ModelRejected",
    "ModelSource",
    "ModelUnavailable",
    "OpenAiCompatAdapter",
    "OpenAiCompatEmbeddingAdapter",
    "ReasoningChatOpenAI",
    "StoredTokenProvider",
    "TokenSource",
    "build_codex_model",
    "build_openai_embedding",
    "classified",
    "reason_of",
)


def test_the_public_face_exports_everything_consumers_need() -> None:
    """验证对外再导出列表包含全部必需符号。"""
    missing = [name for name in REQUIRED if name not in llmcore.__all__]
    assert missing == []


def test_everything_in_all_is_actually_importable() -> None:
    """验证对外再导出列表中的每个符号均可访问。"""
    missing = [name for name in llmcore.__all__ if not hasattr(llmcore, name)]
    assert missing == []


def test_the_chat_adapter_satisfies_the_protocol() -> None:
    """验证通用对话适配器满足模型适配器协议。"""
    assert isinstance(
        OpenAiCompatAdapter(resolve=lambda _kind: None, label="", models=()),
        ModelAdapter,
    )


def test_the_codex_adapter_satisfies_the_protocol() -> None:
    """验证订阅账号适配器满足模型适配器协议。"""
    made = CodexOAuthAdapter(
        id="p1",
        label="订阅账号",
        models=("gpt-5",),
        default_effort="medium",
        timeout_s=1.0,
        tokens=_NoTokens(),
        originator="tests",
    )
    assert isinstance(made, ModelAdapter)


class _NoTokens:
    """提供不被实际调用的占位令牌来源。"""

    async def usable(self, provider: str) -> object:
        """拒绝任何令牌获取调用。

        Args: provider。
        """
        raise AssertionError(provider)


def test_the_embedding_adapter_satisfies_the_protocol() -> None:
    """验证通用嵌入适配器满足嵌入适配器协议。"""
    made = OpenAiCompatEmbeddingAdapter(
        client=None,  # pyright: ignore[reportArgumentType]
        model="m",
        dimensions=1,
    )
    assert isinstance(made, EmbeddingAdapter)


def test_the_rerank_adapter_satisfies_the_protocol() -> None:
    """验证动态重排适配器满足重排器协议。"""
    made = DynamicRerankAdapter(resolve=lambda: None)
    assert isinstance(made, Reranker)


_DIALECT_FILES = (  # 允许出现协议方言名的文件
    "rerank/jina.py",
    "rerank/dashscope.py",
    "rerank/registry.py",
    "rerank/__init__.py",
)


def test_this_package_names_no_vendor() -> None:
    """验证领域包源码不包含受禁厂商名称。"""
    root = __import__("pathlib").Path(llmcore.__file__).parent
    banned = ("dashscope", "aliyun", "百炼", "azure")
    hits = [
        f"{path.relative_to(root)}:{word}"
        for path in root.rglob("*.py")
        if path.relative_to(root).as_posix() not in _DIALECT_FILES
        for word in banned
        if word in path.read_text(encoding="utf-8").lower()
    ]
    assert hits == []


def test_no_dialect_file_hardcodes_an_endpoint() -> None:
    """验证方言文件不硬编码任何端点地址。"""
    root = __import__("pathlib").Path(llmcore.__file__).parent
    hits = [
        one
        for one in _DIALECT_FILES
        if "://" in (root / one).read_text(encoding="utf-8")
    ]
    assert hits == []
