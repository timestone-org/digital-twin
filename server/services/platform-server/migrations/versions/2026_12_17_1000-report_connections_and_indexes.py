"""新增报告第三方 HTTP 连接表与最新生成记录查询索引。"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "report_conn_idx_20261217"
down_revision: str | None = "effect_plugins_20261216"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_AUTH_TYPES = "'none', 'bearer', 'api_key', 'basic', 'custom_headers'"
_INDEX_NAME = "ix_report_renders_template_status_created"


def _connection_columns() -> tuple[sa.Column[object], ...]:
    ts_now = sa.func.now()
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("base_url", sa.Text(), nullable=False),
        sa.Column(
            "auth_type", sa.Text(), server_default="none", nullable=False
        ),
        sa.Column("auth_header_name", sa.Text(), nullable=True),
        sa.Column("username", sa.Text(), nullable=True),
        sa.Column("credential_enc", sa.Text(), nullable=True),
        sa.Column(
            "headers_json",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "is_enabled", sa.Boolean(), server_default=sa.true(), nullable=False
        ),
        sa.Column(
            "row_version", sa.Integer(), server_default="1", nullable=False
        ),
        sa.Column("created_by", sa.Text(), server_default="", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=ts_now,
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=ts_now,
            nullable=False,
        ),
    )


def _connection_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_report_api_connections"),
        sa.UniqueConstraint("code", name="uq_report_api_connections_code"),
        sa.CheckConstraint(
            "length(name) > 0", name="ck_report_api_connections_name_nonempty"
        ),
        sa.CheckConstraint(
            f"auth_type IN ({_AUTH_TYPES})",
            name="ck_report_api_connections_auth_valid",
        ),
        sa.CheckConstraint(
            "row_version >= 1", name="ck_report_api_connections_version_pos"
        ),
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.create_table(
        "report_api_connections",
        *_connection_columns(),
        *_connection_constraints(),
        schema="platform",
    )
    with op.get_context().autocommit_block():
        op.drop_index(
            _INDEX_NAME,
            table_name="report_renders",
            schema="platform",
            if_exists=True,
            postgresql_concurrently=True,
        )
        op.create_index(
            _INDEX_NAME,
            "report_renders",
            ["template_id", "kind", "status", "created_at", "id"],
            schema="platform",
            postgresql_concurrently=True,
        )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    with op.get_context().autocommit_block():
        op.drop_index(
            _INDEX_NAME,
            table_name="report_renders",
            schema="platform",
            if_exists=True,
            postgresql_concurrently=True,
        )
    op.drop_table("report_api_connections", schema="platform")
