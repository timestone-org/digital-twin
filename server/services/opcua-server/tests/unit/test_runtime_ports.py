"""验证端口池分配器的预留、幂等复用、归还及池外/冲突拒绝契约。"""

from uuid import uuid4

import pytest

from opcua_server.apps.instance.errors import PortPoolExhausted
from opcua_server.apps.instance.runtime.ports import PortAllocator


def test_reserve_honours_free_port_within_pool() -> None:
    """验证池内空闲端口可被指定实例成功预留。"""
    allocator = PortAllocator((4840, 4841, 4842))
    assert allocator.reserve(uuid4(), 4842) == 4842


def test_reserve_is_idempotent_for_the_same_instance() -> None:
    """验证同一实例重复预留返回原端口。"""
    allocator = PortAllocator((4840, 4841))
    instance_id = uuid4()
    first = allocator.reserve(instance_id, 4840)
    assert allocator.reserve(instance_id, 4840) == first
    assert allocator.reserve(instance_id, 4841) == first


def test_port_outside_the_pool_is_rejected() -> None:
    """验证池外端口被拒绝并抛出异常。"""
    allocator = PortAllocator((4840, 4841))
    with pytest.raises(PortPoolExhausted):
        allocator.reserve(uuid4(), 5000)


def test_port_held_by_another_instance_is_rejected() -> None:
    """验证已被其他实例占用的端口被拒绝。"""
    allocator = PortAllocator((4840, 4841))
    allocator.reserve(uuid4(), 4840)
    with pytest.raises(PortPoolExhausted):
        allocator.reserve(uuid4(), 4840)


def test_released_port_returns_to_the_pool() -> None:
    """验证释放的端口重新回到池中可供其他实例预留。"""
    allocator = PortAllocator((4840,))
    first = uuid4()
    allocator.reserve(first, 4840)
    allocator.release(first)
    assert allocator.reserve(uuid4(), 4840) == 4840


def test_releasing_an_unknown_instance_is_a_no_op() -> None:
    """验证释放未知实例端口不产生副作用。"""
    allocator = PortAllocator((4840,))
    holder = uuid4()
    allocator.reserve(holder, 4840)
    allocator.release(uuid4())
    with pytest.raises(PortPoolExhausted):
        allocator.reserve(uuid4(), 4840)


def test_pool_is_sorted_and_deduplicated() -> None:
    """验证端口池对外展示按升序排列且已去重。"""
    allocator = PortAllocator((4842, 4840, 4840, 4841))
    assert allocator.pool == (4840, 4841, 4842)


def test_contains_reports_pool_membership() -> None:
    """验证成员查询准确判断端口是否属于池范围。"""
    allocator = PortAllocator((4840, 4841))
    assert allocator.contains(4840)
    assert not allocator.contains(4900)
