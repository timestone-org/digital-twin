"""提供工具列表查询的分页参数解析、窗口切片与元信息描述能力。"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

DEFAULT_LIMIT = 20  # 默认单页条数
MAX_LIMIT = 20  # 最大单页条数


@dataclass(frozen=True)
class ToolPage:
    """表示单页工具结果的查询窗口。"""

    page: int = 1
    limit: int = DEFAULT_LIMIT

    @property
    def offset(self) -> int:
        """计算当前页的起始偏移量。"""
        return (self.page - 1) * self.limit

    @classmethod
    def parse(cls, arguments: Mapping[str, object]) -> "ToolPage":
        """校验并解析分页参数。Args: arguments。"""
        page = arguments.get("page", 1)
        limit = arguments.get("limit", DEFAULT_LIMIT)
        if type(page) is not int or page < 1:
            raise ValueError("page 必须是大于等于 1 的整数")
        if type(limit) is not int or not 1 <= limit <= MAX_LIMIT:
            raise ValueError(f"limit 必须是 1 到 {MAX_LIMIT} 的整数")
        return cls(page=page, limit=limit)

    def metadata(
        self, *, has_more: bool, total: int | None = None
    ) -> dict[str, object]:
        """生成分页元信息字典。Args: has_more, total。"""
        return {
            "page": self.page,
            "limit": self.limit,
            "total": total,
            "has_more": has_more,
            "next_page": self.page + 1 if has_more else None,
        }

    def select[T](self, rows: Sequence[T]) -> list[T]:
        """按当前分页窗口截取结果列表。Args: rows。"""
        return list(rows[self.offset : self.offset + self.limit])

    def describe(self, total: int) -> dict[str, object]:
        """依据总条数生成分页描述信息。Args: total。"""
        return self.metadata(
            has_more=self.offset + self.limit < total, total=total
        )


def page_properties() -> dict[str, object]:
    """返回分页参数的 JSON Schema 属性定义。"""
    return {
        "page": {
            "type": "integer",
            "minimum": 1,
            "default": 1,
            "description": (
                "页码，首次为1；继续查询时使用next_page，" "保持筛选与limit不变"
            ),
        },
        "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": MAX_LIMIT,
            "default": DEFAULT_LIMIT,
            "description": "单次返回条数，默认20，最多20",
        },
    }
