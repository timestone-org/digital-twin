"""开机事件预测列、自然键预测留存、房间生效模型时间线与历史预测补全任务表。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "ac_startup_predictions_20261216"
down_revision = "s7_collect_protocol_20261218"
branch_labels = None
depends_on = None

_EPISODE_CHECKS = (
    (
        "ck_hvac_ac_startup_episodes_predicted_nonnegative",
        "predicted_duration_minutes IS NULL OR predicted_duration_minutes >= 0",
    ),
    (
        "ck_hvac_ac_startup_episodes_pred_source_known",
        "prediction_source IS NULL "
        "OR prediction_source IN ('backfilled', 'recorded')",
    ),
    (
        "ck_hvac_ac_startup_episodes_pred_pair",
        "(predicted_duration_minutes IS NULL) = (prediction_source IS NULL)",
    ),
    (
        "ck_hvac_ac_startup_episodes_pred_version",
        "predicted_duration_minutes IS NULL "
        "OR predicted_model_version_id IS NOT NULL",
    ),
)


def _prediction_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_hvac_ac_startup_predictions"),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_ac_startup_predictions_room_id",
        ),
        sa.UniqueConstraint(
            "room_id",
            "started_at",
            "running_set",
            name="uq_hvac_ac_startup_predictions_key",
        ),
        sa.CheckConstraint(
            "cardinality(running_set) > 0",
            name="ck_hvac_ac_startup_predictions_running_set_nonempty",
        ),
        sa.CheckConstraint(
            "predicted_duration_minutes >= 0",
            name="ck_hvac_ac_startup_predictions_pred_nonnegative",
        ),
        sa.CheckConstraint(
            "prediction_source IN ('backfilled', 'recorded')",
            name="ck_hvac_ac_startup_predictions_source_known",
        ),
    )


def _prediction_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    ts_now = sa.func.now()
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("room_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("running_set", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column("predicted_duration_minutes", sa.Float(), nullable=False),
        sa.Column(
            "predicted_model_id", postgresql.UUID(as_uuid=True), nullable=True
        ),
        sa.Column(
            "predicted_model_version_id",
            postgresql.UUID(as_uuid=True),
            nullable=False,
        ),
        sa.Column("prediction_source", sa.Text(), nullable=False),
        sa.Column("predicted_at", sa.DateTime(timezone=True), nullable=False),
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
        *_prediction_constraints(),
    )


def _history_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("room_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("effective_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("model_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "bindings_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column("updated_by", sa.Text(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name="pk_hvac_room_model_history"),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_room_model_history_room_id",
        ),
    )


def _backfill_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_hvac_startup_pred_backfills"),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_startup_pred_backfills_room_id",
        ),
        sa.CheckConstraint(
            "status IN ('failed', 'queued', 'running', 'succeeded')",
            name="ck_hvac_startup_pred_backfills_status_known",
        ),
        sa.CheckConstraint(
            "total_count >= 0 AND processed_count >= 0 "
            "AND predicted_count >= 0 AND unavailable_count >= 0 "
            "AND skipped_count >= 0",
            name="ck_hvac_startup_pred_backfills_counts_nonnegative",
        ),
        sa.CheckConstraint(
            "status <> 'failed' OR error IS NOT NULL",
            name="ck_hvac_startup_pred_backfills_failed_has_error",
        ),
    )


def _backfill_meta_columns() -> tuple[sa.Column[object], ...]:
    ts_now = sa.func.now()
    return (
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("requested_by", sa.Text(), nullable=False),
        sa.Column("traceparent", sa.Text(), nullable=True),
        sa.Column("lease_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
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


def _backfill_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    zero = sa.text("0")
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("room_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "status",
            sa.Text(),
            server_default=sa.text("'queued'"),
            nullable=False,
        ),
        sa.Column(
            "should_recompute_backfilled",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column(
            "total_count", sa.Integer(), server_default=zero, nullable=False
        ),
        sa.Column(
            "processed_count", sa.Integer(), server_default=zero, nullable=False
        ),
        sa.Column(
            "predicted_count", sa.Integer(), server_default=zero, nullable=False
        ),
        sa.Column(
            "unavailable_count",
            sa.Integer(),
            server_default=zero,
            nullable=False,
        ),
        sa.Column(
            "skipped_count", sa.Integer(), server_default=zero, nullable=False
        ),
        *_backfill_meta_columns(),
        *_backfill_constraints(),
    )


def _add_episode_columns() -> None:
    op.add_column(
        "hvac_ac_startup_episodes",
        sa.Column("predicted_duration_minutes", sa.Float(), nullable=True),
        schema="platform",
    )
    op.add_column(
        "hvac_ac_startup_episodes",
        sa.Column(
            "predicted_model_id", postgresql.UUID(as_uuid=True), nullable=True
        ),
        schema="platform",
    )
    op.add_column(
        "hvac_ac_startup_episodes",
        sa.Column(
            "predicted_model_version_id",
            postgresql.UUID(as_uuid=True),
            nullable=True,
        ),
        schema="platform",
    )
    op.add_column(
        "hvac_ac_startup_episodes",
        sa.Column("prediction_source", sa.Text(), nullable=True),
        schema="platform",
    )
    for name, expr in _EPISODE_CHECKS:
        op.execute(
            f"ALTER TABLE platform.hvac_ac_startup_episodes "
            f"ADD CONSTRAINT {name} CHECK ({expr}) NOT VALID"
        )
        op.execute(
            f"ALTER TABLE platform.hvac_ac_startup_episodes "
            f"VALIDATE CONSTRAINT {name}"
        )


def _create_backfill_indexes() -> None:
    op.create_index(
        "uq_hvac_startup_pred_backfills_room_active",
        "hvac_startup_pred_backfills",
        ["room_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        schema="platform",
    )
    op.create_index(
        "ix_hvac_startup_pred_backfills_room_created",
        "hvac_startup_pred_backfills",
        ["room_id", "created_at"],
        schema="platform",
    )
    op.create_index(
        "ix_hvac_startup_pred_backfills_pending",
        "hvac_startup_pred_backfills",
        ["status", "lease_until", "created_at"],
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        schema="platform",
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    _add_episode_columns()
    op.create_table(
        "hvac_ac_startup_predictions",
        *_prediction_columns(),
        schema="platform",
    )
    op.create_table(
        "hvac_room_model_history",
        *_history_columns(),
        schema="platform",
    )
    op.create_index(
        "ix_hvac_room_model_history_room_effective",
        "hvac_room_model_history",
        ["room_id", "effective_at", "id"],
        schema="platform",
    )
    op.create_table(
        "hvac_startup_pred_backfills",
        *_backfill_columns(),
        schema="platform",
    )
    _create_backfill_indexes()


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    op.drop_table("hvac_startup_pred_backfills", schema="platform")
    op.drop_table("hvac_room_model_history", schema="platform")
    op.drop_table("hvac_ac_startup_predictions", schema="platform")
    for name, _ in reversed(_EPISODE_CHECKS):
        op.drop_constraint(
            name,
            "hvac_ac_startup_episodes",
            type_="check",
            schema="platform",
        )
    for column in (
        "prediction_source",
        "predicted_model_version_id",
        "predicted_model_id",
        "predicted_duration_minutes",
    ):
        op.drop_column("hvac_ac_startup_episodes", column, schema="platform")
