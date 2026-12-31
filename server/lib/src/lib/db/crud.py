"""提供不自动提交事务的通用数据访问基类。"""

import uuid
from collections.abc import Sequence
from typing import Any

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import DeclarativeBase

from lib.errors.base import FieldError, ValidationFailed


class CrudBase[ModelT: DeclarativeBase]:
    """提供单个模型的通用增删改查数据访问能力。"""

    def __init__(self, model: type[ModelT]) -> None:
        """初始化数据访问对象。

        Args: model（目标模型类型）。
        """
        self.model = model

    async def get(
        self, session: AsyncSession, entity_id: uuid.UUID
    ) -> ModelT | None:
        """按主键查询单条记录。

        Args: session, entity_id。
        """
        return await session.get(self.model, entity_id)

    async def list_page(
        self,
        session: AsyncSession,
        *,
        statement: Select[tuple[ModelT]],
        offset: int,
        limit: int,
    ) -> tuple[list[ModelT], int]:
        """按查询语句分页获取记录与总数。

        Args: session, statement, offset, limit。
        """
        total = await self.count(session, statement=statement)
        rows = await session.execute(statement.offset(offset).limit(limit))
        return list(rows.scalars().all()), total

    async def count(
        self, session: AsyncSession, *, statement: Select[tuple[ModelT]]
    ) -> int:
        """按查询语句统计匹配记录总数。

        Args: session, statement。
        """
        has_group_by = bool(getattr(statement, "_group_by_clauses", ()))
        is_distinct = bool(getattr(statement, "_distinct", False))
        if not has_group_by and not is_distinct:
            direct = (
                statement.with_only_columns(
                    func.count(), maintain_column_froms=True
                )
                .order_by(None)
                .options()
            )
            result = await session.execute(direct)
            return int(result.scalar_one())
        subquery = statement.order_by(None).subquery()
        result = await session.execute(
            select(func.count()).select_from(subquery)
        )
        return int(result.scalar_one())

    def add(self, session: AsyncSession, entity: ModelT) -> ModelT:
        """将新实体加入当前会话。

        Args: session, entity。
        """
        session.add(entity)
        return entity

    async def delete(self, session: AsyncSession, entity: ModelT) -> None:
        """从当前会话中删除指定实体。

        Args: session, entity。
        """
        await session.delete(entity)

    @staticmethod
    def apply_changes(entity: ModelT, changes: dict[str, Any]) -> ModelT:
        """按给定键值映射更新实体属性。

        Args: entity, changes。
        """
        for key, value in changes.items():
            setattr(entity, key, value)
        return entity

    @staticmethod
    def order_by_whitelist(
        statement: Select[tuple[ModelT]],
        *,
        sort: str | None,
        allowed: dict[str, Any],
        default: Sequence[Any],
    ) -> Select[tuple[ModelT]]:
        """按允许字段白名单为查询附加排序条件。

        Args: statement, sort（排序字段串）, allowed, default。
        """
        if not sort:
            return statement.order_by(*default)
        columns: list[Any] = []
        for raw in sort.split(","):
            token = raw.strip()
            descending = token.startswith("-")
            name = token[1:] if descending else token
            column = allowed.get(name)
            if column is None:
                raise ValidationFailed(
                    "不支持按该字段排序",
                    details=(
                        FieldError(
                            field="sort",
                            code="unsupported_sort_field",
                            message=f"不支持的排序字段：{name}",
                        ),
                    ),
                )
            columns.append(column.desc() if descending else column.asc())
        return statement.order_by(*columns)
