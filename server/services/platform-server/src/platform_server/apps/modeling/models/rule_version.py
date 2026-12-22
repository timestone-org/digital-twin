"""规则版本模型定义，独立于训练模型版本存储。"""

from sqlalchemy import (
    CheckConstraint,
    ForeignKeyConstraint,
    Index,
    UniqueConstraint,
)

from lib.db import DialectSql
from platform_server.apps.modeling.models.base import Base
from platform_server.apps.modeling.models.model_version import (
    ModelVersionFields,
)


class ModelingRuleVersion(ModelVersionFields, Base):
    """一次规则验证运行发布的不可变计算内容。"""

    __tablename__ = "modeling_rule_versions"
    __table_args__ = (
        ForeignKeyConstraint(
            ["pipeline_id"],
            ["platform.modeling_pipelines.id"],
            name="fk_modeling_rule_versions_pipeline_id",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["run_id"],
            ["platform.modeling_runs.id"],
            name="fk_modeling_rule_versions_run_id",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["folder_id"],
            ["platform.modeling_version_folders.id"],
            name="fk_modeling_rule_versions_folder_id",
            ondelete="SET NULL",
        ),
        Index("ix_modeling_rule_versions_folder_id", "folder_id"),
        UniqueConstraint("run_id"),
        UniqueConstraint("pipeline_id", "version"),
        CheckConstraint("version >= 1", name="version_positive"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint("algo = 'energy_rules'", name="algo_known"),
        CheckConstraint("task = 'rule_calculation'", name="task_known"),
        CheckConstraint("target_key IS NULL", name="target_is_null"),
        CheckConstraint(
            "serving_channel = 'json'", name="serving_channel_known"
        ),
        CheckConstraint(
            "servable OR unservable_reason IS NOT NULL",
            name="unservable_has_reason",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(feature_keys) = 'array'",
                mysql="JSON_TYPE(feature_keys) = 'ARRAY'",
            ),
            name="feature_keys_are_an_array",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(serving_json) = 'object'",
                mysql="JSON_TYPE(serving_json) = 'OBJECT'",
            ),
            name="serving_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(signature_json) = 'object'",
                mysql="JSON_TYPE(signature_json) = 'OBJECT'",
            ),
            name="signature_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(metrics_json) = 'object'",
                mysql="JSON_TYPE(metrics_json) = 'OBJECT'",
            ),
            name="metrics_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(fingerprint_json) = 'object'",
                mysql="JSON_TYPE(fingerprint_json) = 'OBJECT'",
            ),
            name="fingerprint_is_an_object",
        ),
        Index(
            "ix_modeling_rule_versions_archive_created",
            "archived_at",
            "created_at",
            "id",
        ),
    )
