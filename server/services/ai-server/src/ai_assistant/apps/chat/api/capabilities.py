"""提供助手当前可用能力与模型配置的探测接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends

from ai_assistant.apps.chat.catalog import ASSISTANT_USE
from ai_assistant.apps.chat.schemas.capability import (
    CapabilityOut,
    ModelProfileOut,
)
from ai_assistant.apps.chat.services import model_profiles, skill_catalog
from ai_assistant.apps.chat.services.perception import accepted_suffixes
from ai_assistant.apps.chat.skills import SkillCatalog
from ai_assistant.container import Container
from ai_assistant.deps import get_container, require
from ai_assistant.llm.registry import ModelRegistry
from ai_assistant.settings import API_PREFIX
from lib.auth import CallerContext
from lib.web import ApiResponse, ok

router = APIRouter(prefix=f"{API_PREFIX}/capabilities", tags=["capability"])

ContainerDep = Annotated[Container, Depends(get_container)]
UseDep = Annotated[CallerContext, Depends(require(ASSISTANT_USE))]


@router.get("", response_model=ApiResponse[CapabilityOut], summary="助手能力")
async def read_capabilities(
    container: ContainerDep, _caller: UseDep
) -> ApiResponse[CapabilityOut]:
    """查询助手当前可用模型、默认配置与已安装技能。

    Args: container, _caller。
    """
    return ok(
        capability_of(
            container.models,
            await model_profiles.profiles_of(
                container.models, container.logins
            ),
            container.settings.codex_reasoning_effort,
            container.skills,
        )
    )


def capability_of(
    models: ModelRegistry,
    profiles: list[ModelProfileOut],
    default_effort: str,
    skills: SkillCatalog | None = None,
) -> CapabilityOut:
    """将模型档位与技能目录组装为能力响应对象。

    Args: models, profiles, default_effort, skills。
    """
    ready = [one.id for one in profiles if one.is_ready]
    default_model_id = model_profiles.default_id_of(models, profiles)
    return CapabilityOut(
        is_model_enabled=bool(ready),
        skills=skill_catalog(skills),
        models=profiles,
        default_model_id=default_model_id,
        default_effort=models.default_effort_of(
            default_model_id, default_effort
        ),
        attachment_suffixes=list(accepted_suffixes()),
    )
