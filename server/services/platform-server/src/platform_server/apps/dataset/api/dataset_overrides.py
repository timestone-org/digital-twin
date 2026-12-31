"""提供台账记录人工修正的写入、单行撤销与按列批量撤销接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.web import ApiResponse, ok
from platform_server.apps.dataset.deps import (
    get_override_writer,
    get_record_locator,
    get_session,
)
from platform_server.apps.dataset.schemas import (
    OverrideBulkClearIn,
    OverrideBulkClearOut,
    OverrideClearIn,
    OverrideWriteIn,
    OverrideWriteOut,
)
from platform_server.apps.dataset.services import (
    RecordLocator,
    RecordWriter,
    record_overrides,
)
from platform_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/dataset-tables", tags=["dataset-override"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
WriteDep = Annotated[RecordWriter, Depends(get_override_writer)]
LocatorDep = Annotated[RecordLocator, Depends(get_record_locator)]


@router.put(
    "/{table_id}/records/{row_id}/overrides",
    response_model=ApiResponse[OverrideWriteOut],
    summary="写人工修正",
)
async def put_overrides(
    payload: OverrideWriteIn,
    session: SessionDep,
    locator: LocatorDep,
    writer: WriteDep,
) -> ApiResponse[OverrideWriteOut]:
    """写入或清除指定台账记录的人工修正值。

    Args: payload, session, locator, writer。
    """
    saved = await record_overrides.write_overrides(
        session, writer, locator=locator, payload=payload
    )
    return ok(saved, message=_written_message(saved))


@router.delete(
    "/{table_id}/records/{row_id}/overrides",
    response_model=ApiResponse[OverrideWriteOut],
    summary="撤销一行的人工修正",
)
async def delete_overrides(
    session: SessionDep,
    locator: LocatorDep,
    writer: WriteDep,
    payload: OverrideClearIn | None = None,
) -> ApiResponse[OverrideWriteOut]:
    """撤销指定台账记录的人工修正值。

    Args: session, locator, writer, payload。
    """
    saved = await record_overrides.clear_overrides(
        session, writer, locator=locator, payload=payload
    )
    return ok(saved, message=_cleared_message(len(saved.cleared)))


@router.post(
    "/{table_id}/overrides:clear",
    response_model=ApiResponse[OverrideBulkClearOut],
    summary="按列批量撤销人工修正",
)
async def clear_overrides(
    table_id: uuid.UUID,
    payload: OverrideBulkClearIn,
    session: SessionDep,
    writer: WriteDep,
) -> ApiResponse[OverrideBulkClearOut]:
    """按时间范围与列批量撤销人工修正值。

    Args: table_id, payload, session, writer。
    """
    outcome = await record_overrides.clear_overrides_in_range(
        session, writer, table_id=table_id, payload=payload
    )
    return ok(outcome, message=_bulk_message(outcome))


def _written_message(saved: OverrideWriteOut) -> str:
    """生成人工修正写入结果的提示文案。

    Args: saved。
    """
    written = len(saved.record.overrides or {})
    text = f"已修正 {written} 格"
    if saved.cleared:
        text += f"，撤销 {len(saved.cleared)} 格"
    return text


def _cleared_message(count: int) -> str:
    """生成单行人工修正撤销结果的提示文案。

    Args: count。
    """
    return f"已撤销 {count} 格人工修正" if count else "该行没有人工修正"


def _bulk_message(outcome: OverrideBulkClearOut) -> str:
    """生成批量撤销人工修正结果的提示文案。

    Args: outcome。
    """
    text = (
        f"已撤销 {outcome.cleared_rows} 行、{outcome.cleared_cells} 格人工修正"
    )
    if outcome.recomputed:
        text += f"，重算 {outcome.recomputed} 行"
    if outcome.is_truncated:
        text += "；待撤销的行数触顶，请缩小时间范围后再撤一次"
    return text
