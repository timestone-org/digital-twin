"""提供知识来源的注册装配与按标识查找能力。"""

from collections.abc import Mapping
from dataclasses import dataclass, field

import httpx

from knowledge_server.apps.knowledge.services.sources.platform_source import (
    PlatformSource,
)
from knowledge_server.apps.knowledge.services.sources.ports import (
    IdentityRefresher,
    KnowledgeSource,
)
from knowledge_server.apps.knowledge.services.sources.upload import (
    UploadSource,
)
from lib.objectstore import ObjectStore


class UnknownSource(LookupError):
    """表示注册表中不存在指定的来源标识。"""


class DuplicateSource(RuntimeError):
    """表示来源注册表中存在重复的来源标识。"""


def _no_headers() -> Mapping[str, str]:
    """返回空的身份头映射。"""
    return {}


@dataclass(frozen=True)
class SourceDeps:
    """封装装配来源注册表所需的外部依赖。"""

    store: ObjectStore
    platform: httpx.AsyncClient | None = None
    headers: Mapping[str, str] = field(default_factory=_no_headers)
    identity: IdentityRefresher | None = None


def build_sources(deps: SourceDeps) -> tuple[KnowledgeSource, ...]:
    """按注册顺序装配当前可用的知识来源实例。

    Args: deps。
    """
    made: list[KnowledgeSource] = [UploadSource(store=deps.store)]
    if deps.platform is not None:
        made.append(
            PlatformSource(
                client=deps.platform,
                headers=deps.headers,
                identity=deps.identity,
            )
        )
    return tuple(made)


def source_for(
    kind: str, sources: tuple[KnowledgeSource, ...]
) -> KnowledgeSource:
    """按标识查找对应的知识来源，未找到时抛出异常。

    Args: kind, sources。
    """
    for one in sources:
        if one.kind == kind:
            return one
    raise UnknownSource(
        f"没有叫 {kind} 的来源。这套部署接了："
        f"{'、'.join(one.kind for one in sources)}"
    )


def source_kinds(sources: tuple[KnowledgeSource, ...]) -> tuple[str, ...]:
    """按注册顺序返回来源标识并检查重名。

    Args: sources。
    """
    names = tuple(one.kind for one in sources)
    if len(set(names)) != len(names):
        raise DuplicateSource(f"来源 kind 撞名了：{names}")
    return names
