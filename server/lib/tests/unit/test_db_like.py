"""LIKE/ILIKE 字面量转义单测。"""

import pytest
import sqlalchemy as sa
from sqlalchemy import Column, MetaData, String, Table, select

from lib.db import LIKE_ESCAPE, escape_like


def test_escape_like_escapes_backslash_and_wildcards() -> None:
    assert escape_like("plain-text") == "plain-text"
    assert escape_like(r"a\b%c_d") == r"a\\b\%c\_d"
    assert escape_like("%_\\") == r"\%\_\\"


def test_escape_like_supports_custom_escape_and_rejects_invalid() -> None:
    assert escape_like("50%!_ok", escape="!") == "50!%!! !_ok".replace(" ", "")
    for invalid in ("", "\\\\", "%", "_"):
        with pytest.raises(ValueError, match="LIKE 转义符必须为非通配符单字符"):
            escape_like("abc", escape=invalid)


def test_escape_like_matches_only_literal_rows_in_sql() -> None:
    metadata = MetaData()
    items = Table(
        "items",
        metadata,
        Column("name", String(64), nullable=False),
    )
    engine = sa.create_engine("sqlite:///:memory:")
    metadata.create_all(engine)
    rows = ["ac_01", "acX01", "100%", "1000", r"path\to\file", "pathXtoXfile"]
    with engine.begin() as connection:
        connection.execute(items.insert(), [{"name": name} for name in rows])
        for target in ("ac_01", "100%", r"path\to"):
            pattern = f"%{escape_like(target)}%"
            matched = (
                connection.execute(
                    select(items.c.name).where(
                        items.c.name.ilike(pattern, escape=LIKE_ESCAPE)
                    )
                )
                .scalars()
                .all()
            )
            expected = [
                name for name in rows if target.casefold() in name.casefold()
            ]
            assert matched == expected
