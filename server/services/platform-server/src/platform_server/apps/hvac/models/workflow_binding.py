"""空调预测到分析模型固定版本的绑定。"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, LargeBinary, Text
from sqlalchemy.dialects import mysql as mysql_dialect
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.schema import conv

from lib.db import portable_array, portable_key_string, portable_uuid
from platform_server.apps.hvac.models.base import Base

# 允许绑定的预测用途取值约束
_KIND_CHECK = "kind IN ('hvac_startup', 'hvac_shutdown', 'hvac_shutdown_loss')"


class AcWorkflowBinding(Base):
    """同一空调模型、用途、机组只有一个版本，空机组表示房间。"""

    __tablename__ = "hvac_workflow_bindings"
    __table_args__ = (CheckConstraint(_KIND_CHECK, name="kind"),)

    model_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        primary_key=True,
    )
    kind: Mapped[str] = mapped_column(portable_key_string(32), primary_key=True)
    serial: Mapped[str] = mapped_column(
        portable_key_string(128), primary_key=True
    )
    model_version_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    updated_by: Mapped[str] = mapped_column(Text, nullable=False)


class AcWorkflowCombinationBinding(Base):
    """同一空调模型、用途、精确组合的固定版本。"""

    __tablename__ = "hvac_workflow_combination_bindings"
    __table_args__ = (
        CheckConstraint(_KIND_CHECK, name=conv("ck_hvac_workflow_combos_kind")),
    )

    model_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        primary_key=True,
    )
    kind: Mapped[str] = mapped_column(portable_key_string(32), primary_key=True)
    scope_digest: Mapped[bytes] = mapped_column(
        LargeBinary(32)
        .with_variant(mysql_dialect.VARBINARY(32), "mysql")
        .with_variant(mysql_dialect.VARBINARY(32), "mariadb"),
        primary_key=True,
    )
    running_set: Mapped[tuple[str, ...]] = mapped_column(
        portable_array(Text, is_frozen=True), nullable=False
    )
    model_version_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(), nullable=False
    )
    updated_by: Mapped[str] = mapped_column(Text, nullable=False)
