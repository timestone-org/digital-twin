"""验证 `lanes_of` 完整透传容器中的各能力通道。"""

from dataclasses import dataclass

from knowledge_server.apps.knowledge.services.assembly import lanes_of


@dataclass(frozen=True)
class _Source:
    """仅提供能力通道字段的模拟容器。"""

    settings: object
    schema: object
    embedder: object
    answerer: object
    reranker: object


def test_lanes_of_carries_every_lane() -> None:
    """验证 `lanes_of` 逐字段保留传入的全部通道对象。"""
    source = _Source(
        settings=object(),
        schema=object(),
        embedder=object(),
        answerer=object(),
        reranker=object(),
    )

    made = lanes_of(source)  # pyright: ignore[reportArgumentType]

    assert made.settings is source.settings
    assert made.facts is source.schema
    assert made.embedder is source.embedder
    assert made.answerer is source.answerer
    assert made.reranker is source.reranker
