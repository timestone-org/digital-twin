"""全量结果导出 CSV 格式、行数上限与对象存储写入测试。"""

from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from lib.objectstore import ObjectStoreError
from lib.testing import FakeObjectStore
from platform_server.apps.modeling.operators import Frame, FrameColumn
from platform_server.apps.modeling.services import frame_export
from platform_server.apps.modeling.services.run_pool import NodePool

TEMPERATURE = "温度"  # 温度测试列名
LOAD = "负荷"  # 负荷测试列名
STEP_MS = 3_600_000  # 时间索引步长毫秒数


def _frame(rows: int, *, has_index: bool = True) -> Frame:
    """构造指定行数的导出测试数据帧。Args: rows, has_index。"""
    return Frame(
        columns=(
            FrameColumn(key=TEMPERATURE, name=TEMPERATURE, dtype="number"),
            FrameColumn(key=LOAD, name=LOAD, dtype="number"),
        ),
        rows=tuple((20.0 + index, 400.0 + index) for index in range(rows)),
        index=(
            tuple(index * STEP_MS for index in range(rows))
            if has_index
            else None
        ),
    )


def test_the_moment_is_the_first_column(tmp_path: Path) -> None:
    """验证带索引的数据帧编码为 CSV 文件时首列为时刻列。Args: tmp_path。"""
    target = tmp_path / "with_index.csv"
    frame_export._encode_file(target, _frame(2))
    head = target.read_text(encoding="utf-8").splitlines()[0]
    assert head.split(",") == [frame_export.INDEX_HEADER, TEMPERATURE, LOAD]


def test_a_frame_without_an_index_has_no_moment_column(tmp_path: Path) -> None:
    """验证无索引的数据帧编码为 CSV 文件时不包含时刻列。Args: tmp_path。"""
    target = tmp_path / "without_index.csv"
    frame_export._encode_file(target, _frame(2, has_index=False))
    head = target.read_text(encoding="utf-8").splitlines()[0]
    assert head.split(",") == [TEMPERATURE, LOAD]


def test_every_row_comes_out(tmp_path: Path) -> None:
    """验证未超上限的数据帧导出完整表头与全部数据行。Args: tmp_path。"""
    target = tmp_path / "full.csv"
    kept, size = frame_export._encode_file(target, _frame(50))
    assert kept == 50
    assert size == target.stat().st_size
    assert len(target.read_text(encoding="utf-8").splitlines()) == 51


async def test_an_oversized_frame_is_cut_and_says_so(
    pool: NodePool,
) -> None:
    """验证超出上限的数据帧按上限截断并标记截断状态。Args: pool。"""
    store = FakeObjectStore()
    frame = _frame(frame_export.MAX_EXPORT_ROWS + 5)
    written = await frame_export.write_all(
        store, "run-cut", "node-1", {"frame": frame}, pool=pool
    )
    assert written["frame"]["row_count"] == frame_export.MAX_EXPORT_ROWS
    assert written["frame"]["is_truncated"] is True


@pytest.fixture
def pool() -> Iterator[NodePool]:
    """提供单线程节点执行池测试夹具并在结束后关闭。"""
    opened = NodePool(factory=lambda: ThreadPoolExecutor(max_workers=1))
    try:
        yield opened
    finally:
        opened.shutdown()


async def test_uploads_the_encoded_file_and_cleans_it(
    pool: NodePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证导出文件上传至对象存储并清理临时文件。

    Args: pool, monkeypatch。
    """
    store = FakeObjectStore()
    upload = store.upload_from
    paths: list[Path] = []

    async def capture(key: str, path: Path, *, content_type: str) -> None:
        """记录临时文件路径并透传上传操作。Args: key, path, content_type。"""
        paths.append(path)
        await upload(key, path, content_type=content_type)

    monkeypatch.setattr(store, "upload_from", capture)
    frame = _frame(3)
    written = await frame_export.write_all(
        store, "run-1", "node-1", {"frame": frame}, pool=pool
    )
    [path] = paths
    assert not path.exists()
    key = frame_export.frame_key("run-1", "node-1", "frame")
    expected = (
        f"{frame_export.INDEX_HEADER},{TEMPERATURE},{LOAD}\r\n"
        f"0,20.0,400.0\r\n"
        f"{STEP_MS},21.0,401.0\r\n"
        f"{2 * STEP_MS},22.0,402.0\r\n"
    ).encode()
    assert await store.get_bytes(key) == expected
    assert written["frame"] == {
        "object_key": key,
        "row_count": 3,
        "size_bytes": len(expected),
        "is_truncated": False,
    }


async def test_writing_lands_under_the_run_prefix(pool: NodePool) -> None:
    """验证导出的对象键位于所属运行前缀下。Args: pool。"""
    store = FakeObjectStore()
    written = await frame_export.write_all(
        store, "run-1", "node-1", {"frame": _frame(3)}, pool=pool
    )
    assert written["frame"]["object_key"].startswith("modeling/runs/run-1/")
    assert set(store.objects) == {
        frame_export.frame_key("run-1", "node-1", "frame")
    }


async def test_nothing_is_written_without_a_store() -> None:
    """验证未配置对象存储时不执行写入并返回空字典。"""
    assert (
        await frame_export.write_all(
            None, "run-1", "n", {"frame": _frame(1)}, pool=None
        )
        == {}
    )


async def test_a_storage_hiccup_does_not_lose_the_other_ports(
    pool: NodePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证单端口写入失败不影响其余端口导出。

    Args: pool, monkeypatch。
    """
    store = FakeObjectStore()
    upload = store.upload_from
    paths: list[Path] = []

    async def reject_test(key: str, path: Path, *, content_type: str) -> None:
        """模拟测试集端口写入失败并透传其余上传。

        Args: key, path, content_type。
        """
        paths.append(path)
        if key.endswith(".test.csv"):
            raise ObjectStoreError("暂不可写")
        await upload(key, path, content_type=content_type)

    monkeypatch.setattr(store, "upload_from", reject_test)
    written = await frame_export.write_all(
        store,
        "run-2",
        "node-1",
        {"train": _frame(2), "test": _frame(2)},
        pool=pool,
    )
    assert list(written) == ["train"]
    assert len(paths) == 2
    assert all(not path.exists() for path in paths)
