"""定义会话级知识库检索范围的解析、校验与越界判定能力。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.chat.errors import ChatScopeBaseUnknown
from knowledge_server.apps.knowledge.services import library_service


class BaseOutOfScope(LookupError):
    """表示访问的知识库不在当前会话允许的检索范围内。"""


@dataclass(frozen=True)
class ScopeBase:
    """表示会话检索范围中的单个知识库项。"""

    base_id: uuid.UUID
    # 知识库名称，不存在时为空串
    name: str
    # 标记知识库是否已不存在
    is_missing: bool


@dataclass(frozen=True)
class BaseScope:
    """表示当前会话允许检索的知识库范围。"""

    bases: tuple[ScopeBase, ...] | None

    def ids(self) -> tuple[uuid.UUID, ...] | None:
        """返回范围内的知识库 ID 元组，不限范围时返回 None。"""
        if self.bases is None:
            return None
        return tuple(one.base_id for one in self.bases)

    def allows(self, base_id: uuid.UUID) -> bool:
        """判断指定知识库是否在当前会话范围内。

        Args: base_id。
        """
        return self.bases is None or any(
            one.base_id == base_id for one in self.bases
        )

    def require(self, base_id: uuid.UUID) -> None:
        """要求指定知识库处于当前范围内，否则抛出越界异常。

        Args: base_id。
        """
        if self.allows(base_id):
            return
        raise BaseOutOfScope(
            "这次对话的范围里没有这个库；先调 kb.list_bases 看范围内有哪几个，"
            "要换库得让用户在输入框上方改范围"
        )


ALL_BASES = BaseScope(bases=None)  # 不限定知识库的默认范围


async def resolve(
    session: AsyncSession, base_ids: Sequence[uuid.UUID] | None
) -> BaseScope:
    """将单个会话的知识库 ID 列表解析为范围对象。

    Args: session, base_ids。
    """
    made = await resolve_many(session, [base_ids])
    return made[0]


async def resolve_many(
    session: AsyncSession,
    listed: Sequence[Sequence[uuid.UUID] | None],
) -> list[BaseScope]:
    """批量解析多个会话的知识库范围对象。

    Args: session, listed。
    """
    wanted = {one for ids in listed if ids is not None for one in ids}
    names = await library_service.base_names(session, sorted(wanted))
    return [_scope_of(ids, names) for ids in listed]


def _scope_of(
    base_ids: Sequence[uuid.UUID] | None, names: dict[uuid.UUID, str]
) -> BaseScope:
    """根据知识库名称映射构造范围对象。

    Args: base_ids, names。
    """
    if base_ids is None:
        return ALL_BASES
    return BaseScope(
        bases=tuple(
            ScopeBase(
                base_id=one,
                name=names.get(one, ""),
                is_missing=one not in names,
            )
            for one in base_ids
        )
    )


async def checked(
    session: AsyncSession, base_ids: Sequence[uuid.UUID]
) -> tuple[list[uuid.UUID], BaseScope]:
    """对输入的知识库 ID 列表去重、校验全部存在并返回解析后的范围。

    Args: session, base_ids。
    """
    wanted = list(dict.fromkeys(base_ids))
    names = await library_service.base_names(session, wanted)
    unknown = [one for one in wanted if one not in names]
    if unknown:
        listed = "、".join(str(one) for one in unknown)
        raise ChatScopeBaseUnknown(f"这几个知识库不存在：{listed}")
    return wanted, _scope_of(wanted, names)
