"""空调预测到分析模型固定版本的绑定。"""

import uuid

from sqlalchemy import ForeignKey, LargeBinary, Text, Uuid
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from platform_server.apps.hvac.models.base import Base


class AcWorkflowBinding(Base):
    """同一空调模型、用途、机组只有一个版本，空机组表示房间。"""

    __tablename__ = "hvac_workflow_bindings"

    model_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        primary_key=True,
    )
    kind: Mapped[str] = mapped_column(Text, primary_key=True)
    serial: Mapped[str] = mapped_column(Text, primary_key=True)
    model_version_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    updated_by: Mapped[str] = mapped_column(Text, nullable=False)


class AcWorkflowCombinationBinding(Base):
    """同一空调模型、用途、精确组合的固定版本。"""

    __tablename__ = "hvac_workflow_combination_bindings"

    model_id: Mapped[uuid.UUID] = mapped_column(
        Uuid,
        ForeignKey("platform.hvac_ac_models.id", ondelete="CASCADE"),
        primary_key=True,
    )
    kind: Mapped[str] = mapped_column(Text, primary_key=True)
    scope_digest: Mapped[bytes] = mapped_column(
        LargeBinary(32), primary_key=True
    )
    running_set: Mapped[tuple[str, ...]] = mapped_column(
        ARRAY(Text, as_tuple=True), nullable=False
    )
    model_version_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    updated_by: Mapped[str] = mapped_column(Text, nullable=False)
