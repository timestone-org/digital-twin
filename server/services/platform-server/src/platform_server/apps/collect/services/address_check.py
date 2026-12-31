"""提供点位寻址串的现场校验与拒收错误汇总能力。"""

import uuid
from collections.abc import Sequence

from collectwire import (
    REASON_COLLECTOR_UNREACHABLE,
    REASON_SOURCE_OFFLINE,
    REASON_UNKNOWN_ACTION,
)
from lib.errors.base import FieldError
from platform_server.apps.collect.errors import PointInvalid
from platform_server.apps.collect.schemas import (
    CHECK_PASSED,
    CHECK_REJECTED,
    CHECK_UNVERIFIED,
    AddressCheckOut,
)
from platform_server.apps.collect.services.command_bus import (
    REASON_NO_REPLY,
    AddressVerdict,
    CommandBus,
)

UNVERIFIED_DETAIL = "采集侧未返回有效的校验结论"  # 默认未校验提示文案
_REASON_DETAILS = {  # 校验失败原因到提示文案映射
    REASON_UNKNOWN_ACTION: "采集侧暂不支持寻址串校验",
    REASON_SOURCE_OFFLINE: "数据源当前没有活会话",
    REASON_COLLECTOR_UNREACHABLE: "采集侧暂时联系不上",
    REASON_NO_REPLY: "采集侧未答复",
}


async def check_addresses(
    bus: CommandBus, *, source_id: uuid.UUID, addresses: Sequence[str]
) -> list[AddressCheckOut]:
    """让现场校验一批寻址串，逐条给结论。

    Args: bus, source_id, addresses。
    """
    unique = list(dict.fromkeys(addresses))
    result = await bus.verify_addresses(source_id, unique)
    if result.reason is not None:
        detail = _REASON_DETAILS.get(result.reason, UNVERIFIED_DETAIL)
        return [_unverified(address, detail) for address in unique]
    answered = {item.address: item for item in result.verdicts}
    return [_checked(address, answered.get(address)) for address in unique]


def raise_if_rejected(
    checks: Sequence[AddressCheckOut], *, field_of: dict[str, str]
) -> None:
    """有被现场明确拒掉的寻址串时抛出参数校验错误。

    Args: checks, field_of。
    """
    rejected = [item for item in checks if item.status == CHECK_REJECTED]
    if not rejected:
        return
    raise PointInvalid(
        "有寻址串在现场校验时被拒绝",
        details=tuple(
            FieldError(
                field=field_of.get(item.address, "address"),
                code="address_rejected",
                message=item.detail or "现场不认识这个寻址串",
            )
            for item in rejected
        ),
    )


def _unverified(
    address: str, detail: str = UNVERIFIED_DETAIL
) -> AddressCheckOut:
    """构造未校验状态的寻址串结果。Args: address, detail。"""
    return AddressCheckOut(
        address=address,
        status=CHECK_UNVERIFIED,
        detail=f"{detail}，这条寻址串还没有被现场确认",
    )


def _checked(address: str, verdict: AddressVerdict | None) -> AddressCheckOut:
    """一条寻址串的结论；应答里没提到它就算没校过。

    Args: address, verdict。
    """
    if verdict is None:
        return _unverified(address)
    return AddressCheckOut(
        address=address,
        status=CHECK_PASSED if verdict.is_valid else CHECK_REJECTED,
        detail=verdict.detail,
    )
