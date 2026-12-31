"""关机事件批次、分片、事件事实、人工排除、预测留存与补全任务表。"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "ac_shutdown_events_20261221"
down_revision = "ac_startup_predictions_20261216"
branch_labels = None
depends_on = None

_DISPATCH_PRIOR = "'training', 'shard'"
_DISPATCH_EXTENDED = "'training', 'shard', 'shutdown_shard'"
_SHUTDOWN_OUTCOMES = (
    "'data_gap', 'pre_noncompliant', 'restarted', "
    "'timeout', 'unassessed', 'usable'"
)


def _timestamps() -> tuple[sa.Column[object], ...]:
    ts_now = sa.func.now()
    return (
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


def _batch_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_hvac_ac_shutdown_batches"),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_ac_shutdown_batches_room_id",
        ),
        sa.CheckConstraint(
            "status IN ('failed', 'ready', 'running')",
            name="ck_hvac_ac_shutdown_batches_status_known",
        ),
        sa.CheckConstraint(
            "window_start < window_end",
            name="ck_hvac_ac_shutdown_batches_window_ordered",
        ),
        sa.CheckConstraint(
            "shard_total >= 0 AND shard_done BETWEEN 0 AND shard_total",
            name="ck_hvac_ac_shutdown_batches_shards_within_total",
        ),
        sa.CheckConstraint(
            "episode_count >= 0",
            name="ck_hvac_ac_shutdown_batches_episode_count_nonnegative",
        ),
        sa.CheckConstraint(
            "status <> 'ready' OR shard_done = shard_total",
            name="ck_hvac_ac_shutdown_batches_ready_is_complete",
        ),
        sa.CheckConstraint(
            "NOT is_current OR status = 'ready'",
            name="ck_hvac_ac_shutdown_batches_current_is_ready",
        ),
        sa.CheckConstraint(
            "unmatched_exclusion_count >= 0",
            name="ck_hvac_ac_shutdown_batches_unmatched_excl_nonneg",
        ),
    )


def _batch_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    zero = sa.text("0")
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("room_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("params_fingerprint", sa.Text(), nullable=False),
        sa.Column(
            "configuration_snapshot",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
        sa.Column("logic_version", sa.Integer(), nullable=False),
        sa.Column("window_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("window_end", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column(
            "is_current",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
        sa.Column(
            "shard_total", sa.Integer(), server_default=zero, nullable=False
        ),
        sa.Column(
            "shard_done", sa.Integer(), server_default=zero, nullable=False
        ),
        sa.Column(
            "episode_count", sa.Integer(), server_default=zero, nullable=False
        ),
        sa.Column(
            "unmatched_exclusion_count",
            sa.Integer(),
            server_default=zero,
            nullable=False,
        ),
        *_timestamps(),
        *_batch_constraints(),
    )


def _shard_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("month", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        *_timestamps(),
        sa.PrimaryKeyConstraint("id", name="pk_hvac_ac_shutdown_shards"),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["platform.hvac_ac_shutdown_batches.id"],
            ondelete="CASCADE",
            name="fk_hvac_ac_shutdown_shards_batch_id",
        ),
        sa.UniqueConstraint(
            "batch_id",
            "month",
            name="uq_hvac_ac_shutdown_shards_batch_month",
        ),
        sa.CheckConstraint(
            "status IN ('done', 'failed', 'pending', 'skipped')",
            name="ck_hvac_ac_shutdown_shards_status_known",
        ),
        sa.CheckConstraint(
            "month ~ '^[0-9]{4}-[0-9]{2}$'",
            name="ck_hvac_ac_shutdown_shards_month_shaped",
        ),
        sa.CheckConstraint(
            "error IS NULL OR length(error) BETWEEN 1 AND 500",
            name="ck_hvac_ac_shutdown_shards_error_sized",
        ),
    )


def _episode_core_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_hvac_ac_shutdown_episodes"),
        sa.ForeignKeyConstraint(
            ["batch_id"],
            ["platform.hvac_ac_shutdown_batches.id"],
            ondelete="CASCADE",
            name="fk_hvac_ac_shutdown_episodes_batch_id",
        ),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_ac_shutdown_episodes_room_id",
        ),
        sa.UniqueConstraint(
            "batch_id",
            "started_at",
            name="uq_hvac_ac_shutdown_episodes_batch_started",
        ),
        sa.CheckConstraint(
            f"outcome IN ({_SHUTDOWN_OUTCOMES})",
            name="ck_hvac_ac_shutdown_episodes_outcome_known",
        ),
        sa.CheckConstraint(
            "cardinality(running_set) > 0",
            name="ck_hvac_ac_shutdown_episodes_running_set_nonempty",
        ),
        sa.CheckConstraint(
            "(outcome = 'usable') = (lost_at IS NOT NULL)",
            name="ck_hvac_ac_shutdown_episodes_loss_matches_outcome",
        ),
        sa.CheckConstraint(
            "(lost_at IS NULL) = (loss_minutes IS NULL)",
            name="ck_hvac_ac_shutdown_episodes_loss_min_matches_at",
        ),
    )


def _episode_pred_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.CheckConstraint(
            "loss_minutes IS NULL OR loss_minutes >= 0",
            name="ck_hvac_ac_shutdown_episodes_loss_nonnegative",
        ),
        sa.CheckConstraint(
            "hold_minutes IS NULL OR hold_minutes >= 0",
            name="ck_hvac_ac_shutdown_episodes_hold_nonnegative",
        ),
        sa.CheckConstraint(
            "(temp_slope_5m IS NULL) = (humidity_slope_5m IS NULL)",
            name="ck_hvac_ac_shutdown_episodes_trend_pair",
        ),
        sa.CheckConstraint(
            "predicted_loss_minutes IS NULL OR predicted_loss_minutes >= 0",
            name="ck_hvac_ac_shutdown_episodes_predicted_nonneg",
        ),
        sa.CheckConstraint(
            "prediction_source IS NULL "
            "OR prediction_source IN ('backfilled', 'recorded')",
            name="ck_hvac_ac_shutdown_episodes_pred_source_known",
        ),
        sa.CheckConstraint(
            "(predicted_loss_minutes IS NULL) = (prediction_source IS NULL)",
            name="ck_hvac_ac_shutdown_episodes_pred_pair",
        ),
        sa.CheckConstraint(
            "predicted_loss_minutes IS NULL "
            "OR predicted_model_version_id IS NOT NULL",
            name="ck_hvac_ac_shutdown_episodes_pred_version",
        ),
    )


def _episode_constraints() -> tuple[sa.Constraint, ...]:
    return (*_episode_core_constraints(), *_episode_pred_constraints())


def _episode_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("room_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("running_set", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column("lost_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("loss_minutes", sa.Integer(), nullable=True),
        sa.Column("hold_minutes", sa.Integer(), nullable=True),
        sa.Column("outcome", sa.Text(), nullable=False),
        sa.Column(
            "readings", postgresql.JSONB(astext_type=sa.Text()), nullable=False
        ),
        sa.Column("temp_slope_5m", sa.Float(), nullable=True),
        sa.Column("humidity_slope_5m", sa.Float(), nullable=True),
        sa.Column("predicted_loss_minutes", sa.Float(), nullable=True),
        sa.Column(
            "predicted_model_id", postgresql.UUID(as_uuid=True), nullable=True
        ),
        sa.Column(
            "predicted_model_version_id",
            postgresql.UUID(as_uuid=True),
            nullable=True,
        ),
        sa.Column("prediction_source", sa.Text(), nullable=True),
        *_timestamps(),
        *_episode_constraints(),
    )


def _exclusion_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("room_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("excluded_by", sa.Text(), nullable=False),
        *_timestamps(),
        sa.PrimaryKeyConstraint("id", name="pk_hvac_ac_shutdown_exclusions"),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_ac_shutdown_exclusions_room_id",
        ),
        sa.UniqueConstraint(
            "room_id",
            "started_at",
            name="uq_hvac_ac_shutdown_exclusions_room_started",
        ),
        sa.CheckConstraint(
            "length(reason) BETWEEN 1 AND 500",
            name="ck_hvac_ac_shutdown_exclusions_reason_sized",
        ),
        sa.CheckConstraint(
            "length(excluded_by) BETWEEN 1 AND 128",
            name="ck_hvac_ac_shutdown_exclusions_excluded_by_sized",
        ),
    )


def _prediction_columns() -> tuple[sa.Column[object] | sa.Constraint, ...]:
    return (
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("room_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("running_set", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column("predicted_loss_minutes", sa.Float(), nullable=False),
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
        *_timestamps(),
        sa.PrimaryKeyConstraint("id", name="pk_hvac_ac_shutdown_predictions"),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_ac_shutdown_predictions_room_id",
        ),
        sa.UniqueConstraint(
            "room_id",
            "started_at",
            "running_set",
            name="uq_hvac_ac_shutdown_predictions_key",
        ),
        sa.CheckConstraint(
            "cardinality(running_set) > 0",
            name="ck_hvac_ac_shutdown_predictions_running_set_nonempty",
        ),
        sa.CheckConstraint(
            "predicted_loss_minutes >= 0",
            name="ck_hvac_ac_shutdown_predictions_pred_nonnegative",
        ),
        sa.CheckConstraint(
            "prediction_source IN ('backfilled', 'recorded')",
            name="ck_hvac_ac_shutdown_predictions_source_known",
        ),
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
        sa.PrimaryKeyConstraint(
            "id", name="pk_hvac_room_shutdown_model_history"
        ),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_room_shutdown_model_history_room_id",
        ),
    )


def _backfill_constraints() -> tuple[sa.Constraint, ...]:
    return (
        sa.PrimaryKeyConstraint("id", name="pk_hvac_shutdown_pred_backfills"),
        sa.ForeignKeyConstraint(
            ["room_id"],
            ["platform.hvac_rooms.id"],
            name="fk_hvac_shutdown_pred_backfills_room_id",
        ),
        sa.CheckConstraint(
            "status IN ('failed', 'queued', 'running', 'succeeded')",
            name="ck_hvac_shutdown_pred_backfills_status_known",
        ),
        sa.CheckConstraint(
            "total_count >= 0 AND processed_count >= 0 "
            "AND predicted_count >= 0 AND unavailable_count >= 0 "
            "AND skipped_count >= 0",
            name="ck_hvac_shutdown_pred_backfills_counts_nonnegative",
        ),
        sa.CheckConstraint(
            "status <> 'failed' OR error IS NOT NULL",
            name="ck_hvac_shutdown_pred_backfills_failed_has_error",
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
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("requested_by", sa.Text(), nullable=False),
        sa.Column("traceparent", sa.Text(), nullable=True),
        sa.Column("lease_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        *_timestamps(),
        *_backfill_constraints(),
    )


def _replace_dispatch_check(kinds: str) -> None:
    current = "ck_hvac_dispatches_kind_known"
    candidate = f"{current}_next"
    op.execute(
        f"ALTER TABLE platform.hvac_dispatches ADD CONSTRAINT {candidate} "
        f"CHECK (kind IN ({kinds})) NOT VALID"
    )
    op.execute(
        f"ALTER TABLE platform.hvac_dispatches VALIDATE CONSTRAINT {candidate}"
    )
    op.execute(
        f"ALTER TABLE platform.hvac_dispatches DROP CONSTRAINT {current}"
    )
    op.execute(
        f"ALTER TABLE platform.hvac_dispatches "
        f"RENAME CONSTRAINT {candidate} TO {current}"
    )


def _create_indexes() -> None:
    op.create_index(
        "uq_hvac_ac_shutdown_batches_room_current",
        "hvac_ac_shutdown_batches",
        ["room_id"],
        unique=True,
        postgresql_where=sa.text("is_current"),
        schema="platform",
    )
    op.create_index(
        "ix_hvac_ac_shutdown_batches_room_id",
        "hvac_ac_shutdown_batches",
        ["room_id"],
        schema="platform",
    )
    op.create_index(
        "ix_hvac_ac_shutdown_episodes_room_id",
        "hvac_ac_shutdown_episodes",
        ["room_id"],
        schema="platform",
    )
    op.create_index(
        "ix_hvac_room_shutdown_history_room_eff",
        "hvac_room_shutdown_model_history",
        ["room_id", "effective_at", "id"],
        schema="platform",
    )
    op.create_index(
        "uq_hvac_shutdown_pred_backfills_room_active",
        "hvac_shutdown_pred_backfills",
        ["room_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        schema="platform",
    )
    op.create_index(
        "ix_hvac_shutdown_pred_backfills_room_created",
        "hvac_shutdown_pred_backfills",
        ["room_id", "created_at"],
        schema="platform",
    )
    op.create_index(
        "ix_hvac_shutdown_pred_backfills_pending",
        "hvac_shutdown_pred_backfills",
        ["status", "lease_until", "created_at"],
        postgresql_where=sa.text("status IN ('queued', 'running')"),
        schema="platform",
    )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    _replace_dispatch_check(_DISPATCH_EXTENDED)
    op.create_table(
        "hvac_ac_shutdown_batches", *_batch_columns(), schema="platform"
    )
    op.create_table(
        "hvac_ac_shutdown_shards", *_shard_columns(), schema="platform"
    )
    op.create_table(
        "hvac_ac_shutdown_episodes", *_episode_columns(), schema="platform"
    )
    op.create_table(
        "hvac_ac_shutdown_exclusions", *_exclusion_columns(), schema="platform"
    )
    op.create_table(
        "hvac_ac_shutdown_predictions",
        *_prediction_columns(),
        schema="platform",
    )
    op.create_table(
        "hvac_room_shutdown_model_history",
        *_history_columns(),
        schema="platform",
    )
    op.create_table(
        "hvac_shutdown_pred_backfills",
        *_backfill_columns(),
        schema="platform",
    )
    _create_indexes()


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '60s'")
    for table in (
        "hvac_shutdown_pred_backfills",
        "hvac_room_shutdown_model_history",
        "hvac_ac_shutdown_predictions",
        "hvac_ac_shutdown_exclusions",
        "hvac_ac_shutdown_episodes",
        "hvac_ac_shutdown_shards",
        "hvac_ac_shutdown_batches",
    ):
        op.drop_table(table, schema="platform")
    _replace_dispatch_check(_DISPATCH_PRIOR)
