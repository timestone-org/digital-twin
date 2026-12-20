"""提供采集与归档运行参数的查询、更新与重置编排能力。"""

from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from platform_server.apps.runtime_params.services import (
    COLLECT_SCOPE,
    RuntimeParamOut,
    RuntimeParamWriteIn,
    param_service,
)
from platform_server.settings import Settings


async def read_items(
    session: AsyncSession, *, settings: Settings, section: str | None
) -> list[RuntimeParamOut]:
    """查询采集与归档运行参数列表。

    Args: session, settings, section。
    """
    return await param_service.read_items(
        session, settings=settings, section=section, scope=COLLECT_SCOPE
    )


async def write_section(
    session: AsyncSession,
    *,
    settings: Settings,
    section: str,
    payload: RuntimeParamWriteIn,
    caller: CallerContext,
) -> list[RuntimeParamOut]:
    """更新指定分组的运行参数并返回最新状态。

    Args: session, settings, section, payload, caller。
    """
    param_service.require_in_scope(section, COLLECT_SCOPE)
    state = await param_service.write_section(
        session,
        settings=settings,
        section=section,
        payload=payload,
        caller=caller,
    )
    await session.commit()
    return state


async def reset_section(
    session: AsyncSession, *, settings: Settings, section: str, actor: str
) -> list[RuntimeParamOut]:
    """重置指定分组的运行参数并返回最新状态。

    Args: session, settings, section, actor。
    """
    param_service.require_in_scope(section, COLLECT_SCOPE)
    state = await param_service.reset_section(
        session, settings=settings, section=section, actor=actor
    )
    await session.commit()
    return state
