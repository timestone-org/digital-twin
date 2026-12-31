"""采集数据源增加西门子 S7 协议。

Revision ID: s7_collect_protocol_20261218
Revises: point_embed_purpose_20261218
"""

from collections.abc import Sequence

from alembic import op

revision: str = "s7_collect_protocol_20261218"
down_revision: str | None = "point_embed_purpose_20261218"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "platform.collect_sources"
CHECK_NAME = "ck_collect_sources_protocol_known"
NEXT_CHECK = "ck_collect_sources_protocol_next"


def _replace_protocol_check(values: str) -> None:
    """先验证新值域再替换旧约束，避免短时间无约束窗口。Args: values。"""
    op.execute(
        f"ALTER TABLE {TABLE} ADD CONSTRAINT {NEXT_CHECK} "
        f"CHECK (protocol IN ({values})) NOT VALID"
    )
    op.execute(f"ALTER TABLE {TABLE} VALIDATE CONSTRAINT {NEXT_CHECK}")
    op.execute(f"ALTER TABLE {TABLE} DROP CONSTRAINT {CHECK_NAME}")
    op.execute(
        f"ALTER TABLE {TABLE} RENAME CONSTRAINT {NEXT_CHECK} TO {CHECK_NAME}"
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    _replace_protocol_check("'http', 'modbus_tcp', 'opcua', 's7'")


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    # 存在 s7 数据源时 VALIDATE 会原子拒绝降级，防止静默破坏约束。
    _replace_protocol_check("'http', 'modbus_tcp', 'opcua'")
