"""提供公式函数目录查询、公式校验与试算接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dataset.catalog import DATASET_MANAGE, DATASET_VIEW
from platform_server.apps.dataset.deps import get_session, require
from platform_server.apps.dataset.schemas import (
    FormulaFunctionsOut,
    FormulaPreviewIn,
    FormulaPreviewOut,
    FormulaValidateIn,
    FormulaValidateOut,
)
from platform_server.apps.dataset.services import formula_service
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables", tags=["dataset-formula"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(DATASET_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(DATASET_MANAGE))]


@router.get(
    "/{table_id}/formula-functions",
    response_model=ApiResponse[FormulaFunctionsOut],
    summary="公式函数目录",
)
async def list_formula_functions(
    table_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[FormulaFunctionsOut]:
    """查询公式函数目录及指定台账可引用的列、表与库公式。

    Args: table_id, session, _viewer。
    """
    return ok(await formula_service.get_functions(session, table_id=table_id))


@router.post(
    "/{table_id}/formula:validate",
    response_model=ApiResponse[FormulaValidateOut],
    summary="校验公式",
)
async def validate_formula(
    table_id: uuid.UUID,
    payload: FormulaValidateIn,
    session: SessionDep,
    _manager: ManageDep,
) -> ApiResponse[FormulaValidateOut]:
    """校验公式并返回校验结果。

    Args: table_id, payload, session, _manager。
    """
    return ok(
        await formula_service.validate_formula(
            session, table_id=table_id, payload=payload
        )
    )


@router.post(
    "/{table_id}/formula:preview",
    response_model=ApiResponse[FormulaPreviewOut],
    summary="试算公式",
)
async def preview_formula(
    table_id: uuid.UUID,
    payload: FormulaPreviewIn,
    session: SessionDep,
    _manager: ManageDep,
) -> ApiResponse[FormulaPreviewOut]:
    """使用给定样例值试算公式并返回计算结果。

    Args: table_id, payload, session, _manager。
    """
    return ok(
        await formula_service.preview_formula(
            session, table_id=table_id, payload=payload
        )
    )
