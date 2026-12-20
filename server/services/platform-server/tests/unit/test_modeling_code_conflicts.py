"""验证建模流水线与绑定编码唯一约束冲突映射为业务冲突异常。"""

import uuid
from dataclasses import dataclass
from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.errors import (
    BindingCodeTaken,
    PipelineCodeTaken,
)
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelingPipeline,
)
from platform_server.apps.modeling.schemas import PipelineCreateIn
from platform_server.apps.modeling.services import (
    binding_service,
    pipeline_service,
)
from platform_server.apps.modeling.services.binding_service import BindingDraft
from platform_server.apps.modeling.services.pipeline_service import Actor
from unit.modeling_fakes import linear_graph

ACTOR = Actor("user", "用户")  # 测试操作者


PIPELINE_UNIQUE = "uq_modeling_pipelines_code"  # 流水线编码唯一约束名
BINDING_UNIQUE = "uq_modeling_bindings_fx_code"  # 绑定编码唯一约束名
BINDING_FOREIGN_KEY = "fk_modeling_bindings_model_version_id"  # 绑定版本外键名
NAME_CHECK = "ck_modeling_pipelines_name_nonempty"  # 流水线名称非空约束名


class DriverError(Exception):
    """携带约束名称的驱动层异常替身。"""

    def __init__(self, constraint_name: str) -> None:
        """初始化异常并记录约束名。Args: constraint_name。"""
        super().__init__("constraint violated")
        self.constraint_name = constraint_name


def integrity_error(constraint: str) -> IntegrityError:
    """构造带约束名的数据库完整性错误。Args: constraint。"""
    wrapper = Exception("constraint violated")
    wrapper.__cause__ = DriverError(constraint)
    return IntegrityError("INSERT", {}, wrapper)


@dataclass
class RacedSession:
    """模拟刷新阶段触发约束冲突的异步会话替身。"""

    constraint: str

    def add(self, _row: object) -> None:
        """接收待写入记录且不做持久化。Args: _row。"""
        return None  # noqa: RET501

    async def flush(self) -> None:
        """触发预设的约束完整性错误。"""
        raise integrity_error(self.constraint)


async def _nothing(*_args: object, **_kwargs: object) -> None:
    """占位的空异步查询替身。Args: _args, _kwargs。"""
    return None  # noqa: RET501


async def create_pipeline_hitting(
    monkeypatch: pytest.MonkeyPatch, constraint: str
) -> None:
    """执行触发指定约束冲突的流水线创建流程。Args: monkeypatch, constraint。"""
    monkeypatch.setattr(pipeline_service.pipeline_crud, "get_by_code", _nothing)
    await pipeline_service.create_pipeline(
        cast("AsyncSession", RacedSession(constraint)),
        payload=PipelineCreateIn(
            code="q4", name="第四季度", graph=linear_graph()
        ),
        actor=ACTOR,
    )


async def create_binding_hitting(
    monkeypatch: pytest.MonkeyPatch, constraint: str
) -> None:
    """执行触发指定约束冲突的绑定创建流程。Args: monkeypatch, constraint。"""
    version = SimpleNamespace(
        id=uuid.uuid4(),
        task="regression",
        servable=True,
        signature_json={"inputs": [{"key": "x"}]},
        feature_keys=["x"],
    )

    async def active(*_args: object) -> object:
        """返回预设的可用模型版本。Args: _args。"""
        return version

    async def params(*_args: object) -> tuple[str, ...]:
        """返回预设的模型参数名元组。Args: _args。"""
        return ("a",)

    monkeypatch.setattr(binding_service.binding_crud, "get_by_code", _nothing)
    monkeypatch.setattr(binding_service, "require_active_version", active)
    monkeypatch.setattr(binding_service, "_column_params", params)
    await binding_service.create_binding(
        cast("AsyncSession", RacedSession(constraint)),
        draft=BindingDraft(fx_code="FX", model_version_id=version.id),
        actor=ACTOR,
    )


async def test_a_raced_pipeline_code_is_a_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证流水线编码冲突映射为 PipelineCodeTaken。Args: monkeypatch。"""
    with pytest.raises(PipelineCodeTaken):
        await create_pipeline_hitting(monkeypatch, PIPELINE_UNIQUE)


async def test_a_raced_binding_code_is_a_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证绑定编码唯一约束冲突映射为 BindingCodeTaken。Args: monkeypatch。"""
    with pytest.raises(BindingCodeTaken):
        await create_binding_hitting(monkeypatch, BINDING_UNIQUE)


async def test_another_pipeline_constraint_is_not_called_a_taken_code(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非编码唯一约束冲突原样上抛。Args: monkeypatch。"""
    with pytest.raises(IntegrityError):
        await create_pipeline_hitting(monkeypatch, NAME_CHECK)


async def test_a_foreign_key_violation_is_not_called_a_taken_binding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证绑定外键约束冲突原样上抛。Args: monkeypatch。"""
    with pytest.raises(IntegrityError):
        await create_binding_hitting(monkeypatch, BINDING_FOREIGN_KEY)


@pytest.mark.parametrize(
    ("model", "constraint"),
    [(ModelingPipeline, PIPELINE_UNIQUE), (ModelingBinding, BINDING_UNIQUE)],
)
def test_the_named_constraints_exist_on_the_models(
    model: type[ModelingPipeline | ModelingBinding], constraint: str
) -> None:
    """验证映射所依赖的约束名在 ORM 模型上真实存在。Args: model, constraint。"""
    names = {item.name for item in model.__table__.constraints}
    assert constraint in names
