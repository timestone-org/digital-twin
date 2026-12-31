"""校验原生有限值策略仅覆盖自定义命名空间的可写浮点 Value 属性。"""

from dataclasses import replace

import pytest
from asyncua import ua
from asyncua.crypto.permission_rules import User, UserRole

from opcua_server.apps.instance.runtime.native_values import NativeValuePolicy


class AttributeReader:
    """模拟节点属性读取结果。"""

    def __init__(self) -> None:
        """初始化默认可写 Double 节点属性表。"""
        self.attributes = {
            ua.AttributeIds.DataType: ua.DataValue(
                ua.Variant(
                    ua.NodeId(ua.ObjectIds.Double), ua.VariantType.NodeId
                )
            ),
            ua.AttributeIds.AccessLevel: ua.DataValue(
                ua.Variant(3, ua.VariantType.Byte)
            ),
            ua.AttributeIds.UserAccessLevel: ua.DataValue(
                ua.Variant(3, ua.VariantType.Byte)
            ),
        }

    def read(
        self, _node_id: ua.NodeId, attribute: ua.AttributeIds
    ) -> ua.DataValue:
        """按属性标识返回预设属性值。Args: _node_id, attribute。"""
        return self.attributes[attribute]


def _item(value: object = float("nan")) -> ua.WriteValue:
    """构造自定义命名空间 Double 值写入请求。Args: value。"""
    return ua.WriteValue(
        NodeId_=ua.NodeId("value", 2),
        AttributeId=ua.AttributeIds.Value,
        Value=ua.DataValue(ua.Variant(value, ua.VariantType.Double)),
    )


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_writable_custom_nonfinite_value_is_rejected(value: float) -> None:
    """验证可写自定义浮点节点拒绝非有限数值。Args: value。"""
    policy = NativeValuePolicy(AttributeReader().read)
    result = policy.rejection(_item(value), User(role=UserRole.Anonymous))
    assert result is not None
    assert result.value == ua.StatusCodes.BadOutOfRange


def test_finite_value_is_delegated_to_upstream() -> None:
    """验证有限浮点写入请求交由上游策略处理。"""
    policy = NativeValuePolicy(AttributeReader().read)
    assert policy.rejection(_item(7.5), User(role=UserRole.Anonymous)) is None


@pytest.mark.parametrize(
    "attribute", [ua.AttributeIds.AccessLevel, ua.AttributeIds.UserAccessLevel]
)
@pytest.mark.parametrize(
    "value",
    [
        ua.DataValue(ua.Variant(1, ua.VariantType.Byte)),
        ua.DataValue(
            StatusCode_=ua.StatusCode(ua.StatusCodes.BadAttributeIdInvalid)
        ),
        ua.DataValue(Value=None),
        ua.DataValue(StatusCode_=None),
    ],
)
def test_permission_failures_are_left_to_upstream(
    attribute: ua.AttributeIds, value: ua.DataValue
) -> None:
    """验证权限属性异常或不可写时交由上游处理。Args: attribute, value。"""
    reader = AttributeReader()
    reader.attributes[attribute] = value
    policy = NativeValuePolicy(reader.read)
    assert policy.rejection(_item(), User(role=UserRole.Anonymous)) is None


def test_admin_retains_upstream_access_privileges() -> None:
    """验证管理员角色仍受非有限值拒绝策略约束。"""
    reader = AttributeReader()
    reader.attributes[ua.AttributeIds.AccessLevel] = ua.DataValue(
        ua.Variant(1, ua.VariantType.Byte)
    )
    policy = NativeValuePolicy(reader.read)
    result = policy.rejection(_item(), User(role=UserRole.Admin))
    assert result is not None
    assert result.value == ua.StatusCodes.BadOutOfRange


@pytest.mark.parametrize(
    ("node_id", "attribute"),
    [
        (ua.NodeId("value", 0), ua.AttributeIds.Value),
        (ua.NodeId("value", 2), ua.AttributeIds.Description),
    ],
)
def test_standard_namespace_and_non_value_attributes_are_delegated(
    node_id: ua.NodeId, attribute: ua.AttributeIds
) -> None:
    """验证标准命名空间及非 Value 属性写入交由上游处理。

    Args: node_id, attribute。
    """
    item = replace(_item(), NodeId_=node_id, AttributeId=attribute)
    assert (
        NativeValuePolicy(AttributeReader().read).rejection(item, None) is None
    )


@pytest.mark.parametrize(
    "value",
    [
        ua.DataValue(
            StatusCode_=ua.StatusCode(ua.StatusCodes.BadNodeIdUnknown)
        ),
        ua.DataValue(Value=None),
        ua.DataValue(ua.Variant("invalid")),
        ua.DataValue(ua.Variant(ua.NodeId(10, 2), ua.VariantType.NodeId)),
        ua.DataValue(
            ua.Variant(ua.NodeId(ua.ObjectIds.String), ua.VariantType.NodeId)
        ),
    ],
)
def test_unknown_nodes_and_other_data_types_are_delegated(
    value: ua.DataValue,
) -> None:
    """验证未知节点或非浮点数据类型写入交由上游处理。Args: value。"""
    reader = AttributeReader()
    reader.attributes[ua.AttributeIds.DataType] = value
    assert NativeValuePolicy(reader.read).rejection(_item(), None) is None


def test_bad_status_value_is_ignored_by_the_upstream_policy() -> None:
    """验证携带错误状态码的写入请求交由上游处理。"""
    item = _item()
    item = replace(
        item,
        Value=replace(
            item.Value, StatusCode_=ua.StatusCode(ua.StatusCodes.BadNoData)
        ),
    )
    assert (
        NativeValuePolicy(AttributeReader().read).rejection(item, None) is None
    )


def test_variant_type_mismatch_is_delegated_to_upstream() -> None:
    """验证 Variant 类型不匹配时交由上游处理。"""
    item = replace(
        _item(),
        Value=ua.DataValue(ua.Variant(float("nan"), ua.VariantType.Float)),
    )
    assert (
        NativeValuePolicy(AttributeReader().read).rejection(item, None) is None
    )
