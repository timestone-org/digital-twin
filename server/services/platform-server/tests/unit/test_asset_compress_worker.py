"""验证模型压缩编排、幂等性、版本隔离与子进程回收契约。"""

import asyncio
import os
import sys
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import Database
from lib.stream import StreamGroup
from lib.testing import FakeObjectStore
from platform_server import worker
from platform_server.apps.assets import keys
from platform_server.apps.assets.services import compress_worker
from platform_server.apps.assets.services.compress_runtime import (
    CompressorRuntime,
)
from unit.wiring_fakes import build_container as build_wiring_container
from unit.wiring_fakes import build_settings as build_wiring_settings

ASSET_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000001")  # 测试素材 ID
TARGET = StreamGroup(stream="s", group="g", consumer="c")  # 测试消费组
GLB = b"glTF-ish bytes"  # 测试模型字节内容


@dataclass
class FakeDatabase:
    """仅提供会话上下文的数据库替身。"""

    opened: int = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """打开并记录一次数据库会话。"""
        self.opened += 1
        yield cast(AsyncSession, object())


@dataclass
class FakeRow:
    """模型压缩档位记录替身。"""

    variant: str
    status: str


@dataclass
class FakeAsset:
    """模型素材记录替身。"""

    kind: str = "model"
    content_revision: uuid.UUID | None = None


@dataclass
class Recorder:
    """记录压缩就绪与失败写入结果的替身。"""

    ready: list[tuple[str, int]] = field(default_factory=list[tuple[str, int]])
    failed: list[tuple[str, str]] = field(default_factory=list[tuple[str, str]])


def install_fakes(
    monkeypatch: pytest.MonkeyPatch,
    *,
    asset: FakeAsset | None,
    rows: list[FakeRow],
) -> Recorder:
    """替换数据访问函数并返回写入记录器。Args: monkeypatch, asset, rows。"""
    recorder = Recorder()

    async def get(_session: Any, _asset_id: uuid.UUID) -> FakeAsset | None:
        """返回预设素材记录。Args: _session, _asset_id。"""
        return asset

    async def list_for_asset(
        _session: Any, _asset_id: uuid.UUID
    ) -> list[FakeRow]:
        """返回预设档位列表。Args: _session, _asset_id。"""
        return rows

    async def mark_ready(
        _session: Any, _asset_id: uuid.UUID, variant: str, result: Any
    ) -> None:
        """记录档位就绪结果。Args: _session, _asset_id, variant, result。"""
        recorder.ready.append((variant, result.size_bytes))

    async def mark_failed(
        _session: Any, _asset_id: uuid.UUID, variant: str, reason: str
    ) -> None:
        """记录档位失败原因。Args: _session, _asset_id, variant, reason。"""
        recorder.failed.append((variant, reason))

    async def locked(
        _session: Any, _asset_id: uuid.UUID, revision: uuid.UUID | None
    ) -> bool:
        """校验素材版本号是否一致。Args: _session, _asset_id, revision。"""
        return asset is not None and asset.content_revision == revision

    monkeypatch.setattr(compress_worker, "lock_revision", locked)
    monkeypatch.setattr(compress_worker.crud, "get", get)
    monkeypatch.setattr(
        compress_worker.crud.asset_variant, "list_for_asset", list_for_asset
    )
    monkeypatch.setattr(
        compress_worker.crud.asset_variant, "mark_ready", mark_ready
    )
    monkeypatch.setattr(
        compress_worker.crud.asset_variant, "mark_failed", mark_failed
    )
    return recorder


def build(store: FakeObjectStore) -> compress_worker.ModelCompressor:
    """构造使用测试存储与替身数据库的压缩器。Args: store。"""
    return compress_worker.ModelCompressor(
        database=cast(Database, FakeDatabase()),
        store=cast(Any, store),
        options=compress_worker.CompressOptions(
            target=TARGET, script=Path("/nope.mjs"), node="node"
        ),
    )


async def store_with_original() -> FakeObjectStore:
    """构造已写入原始模型文件的对象存储替身。"""
    store = FakeObjectStore()
    await store.put_bytes(
        keys.model_key(ASSET_ID), GLB, content_type="model/gltf-binary"
    )
    return store


def fake_compressor(
    monkeypatch: pytest.MonkeyPatch, *, fails: set[str] | None = None
) -> None:
    """替换压缩执行器为可控替身。Args: monkeypatch, fails。"""
    broken = fails or set()

    async def run(
        *, script: Path, node: str, source: Path, output: Path, ratio: float
    ) -> None:
        """按档位写出模拟产物或抛异常。

        Args: script, node, source, output, ratio。
        """
        del script, node, source
        if output.stem in broken:
            raise RuntimeError(f"{output.stem} 压不动")
        await asyncio.to_thread(output.write_bytes, b"x" * int(100 * ratio))

    monkeypatch.setattr(compress_worker, "run_compressor", run)


async def test_every_pending_variant_is_compressed_and_recorded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证所有待处理档位均被压缩并记录存储大小。Args: monkeypatch。"""
    rows = [FakeRow(name, "pending") for name in ("high", "medium", "low")]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    fake_compressor(monkeypatch)
    store = await store_with_original()

    await build(store).compress(ASSET_ID)

    assert sorted(name for name, _ in recorder.ready) == [
        "high",
        "low",
        "medium",
    ]
    assert dict(recorder.ready)["high"] == 100
    assert await store.stat(keys.model_variant_key(ASSET_ID, "low")) is not None


class StreamingOnlyStore(FakeObjectStore):
    """禁止整份字节读写以校验流式文件传输的存储替身。"""

    async def get_bytes(self, key: str) -> bytes:
        """拒绝整份读取字节。Args: key。"""
        raise AssertionError(f"原件整份读进了内存：{key}")

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        """拒绝整份写入字节。Args: key, data, content_type。"""
        del data, content_type
        raise AssertionError(f"产物整份读进了内存：{key}")


async def test_models_stream_through_files_instead_of_memory(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证模型压缩通过文件流读写而非整份载入内存。Args: monkeypatch。"""
    rows = [FakeRow(name, "pending") for name in ("high", "medium", "low")]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    fake_compressor(monkeypatch)
    store = StreamingOnlyStore()
    store.objects[keys.model_key(ASSET_ID)] = (GLB, "model/gltf-binary")

    await build(store).compress(ASSET_ID)

    assert recorder.failed == []
    assert len(recorder.ready) == 3


async def test_variants_already_ready_are_not_recompressed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证已就绪档位不会被重复压缩。Args: monkeypatch。"""
    rows = [
        FakeRow("high", "ready"),
        FakeRow("medium", "pending"),
        FakeRow("low", "ready"),
    ]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    fake_compressor(monkeypatch)

    await build(await store_with_original()).compress(ASSET_ID)

    assert [name for name, _ in recorder.ready] == ["medium"]


async def test_one_failing_variant_does_not_stop_the_others(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单个档位失败不影响其余档位继续压缩。Args: monkeypatch。"""
    rows = [FakeRow(name, "pending") for name in ("high", "medium", "low")]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    fake_compressor(monkeypatch, fails={"medium"})

    await build(await store_with_original()).compress(ASSET_ID)

    assert sorted(name for name, _ in recorder.ready) == ["high", "low"]
    assert recorder.failed[0][0] == "medium"
    assert "压不动" in recorder.failed[0][1]


async def test_a_missing_original_fails_every_variant(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证原件缺失时所有档位均标记为失败。Args: monkeypatch。"""
    rows = [FakeRow(name, "pending") for name in ("high", "medium", "low")]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    fake_compressor(monkeypatch)

    await build(FakeObjectStore()).compress(ASSET_ID)

    assert len(recorder.failed) == 3
    assert recorder.ready == []


async def test_a_deleted_asset_is_a_quiet_no_op(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证素材已删除时安静跳过不记录成功或失败。Args: monkeypatch。"""
    recorder = install_fakes(monkeypatch, asset=None, rows=[])
    fake_compressor(monkeypatch)

    await build(await store_with_original()).compress(ASSET_ID)

    assert recorder.ready == []
    assert recorder.failed == []


async def test_a_non_model_asset_is_a_quiet_no_op(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非模型素材安静跳过不执行压缩。Args: monkeypatch。"""
    recorder = install_fakes(
        monkeypatch, asset=FakeAsset(kind="image"), rows=[]
    )
    fake_compressor(monkeypatch)

    await build(await store_with_original()).compress(ASSET_ID)

    assert recorder.ready == []
    assert recorder.failed == []


def script_that(tmp_path: Path, body: str) -> Path:
    """生成用于测试的临时脚本文件。Args: tmp_path, body。"""
    path = tmp_path / "fake_tool.py"
    path.write_text(body, encoding="utf-8")
    return path


async def test_missing_node_identifies_configuration_for_every_variant(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证 Node 缺失时失败含配置提示。Args: tmp_path, monkeypatch。"""
    rows = [FakeRow(name, "pending") for name in ("high", "medium", "low")]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    compressor = compress_worker.ModelCompressor(
        database=cast(Database, FakeDatabase()),
        store=await store_with_original(),
        options=compress_worker.CompressOptions(
            target=TARGET,
            script=script_that(tmp_path, "pass"),
            node=str(tmp_path / "missing-node.exe"),
        ),
    )

    await compressor.compress(ASSET_ID)

    assert recorder.ready == []
    assert {name for name, _ in recorder.failed} == {"high", "medium", "low"}
    for _, reason in recorder.failed:
        assert "PLATFORM_ASSETCOMPRESS_NODE" in reason
        assert "NSSM" in reason


async def test_process_start_failure_keeps_node_configuration_context(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证进程启动失败保留配置提示。Args: tmp_path, monkeypatch。"""
    script = script_that(tmp_path, "pass")
    error = FileNotFoundError("[WinError 2] 系统找不到指定的文件。")
    monkeypatch.setattr(
        asyncio, "create_subprocess_exec", AsyncMock(side_effect=error)
    )

    with pytest.raises(
        RuntimeError, match="PLATFORM_ASSETCOMPRESS_NODE"
    ) as caught:
        await compress_worker.run_compressor(
            script=script,
            node=sys.executable,
            source=tmp_path / "in.glb",
            output=tmp_path / "out.glb",
            ratio=1.0,
        )

    assert "NSSM" in str(caught.value)
    assert "WinError 2" in str(caught.value)


async def test_spaces_and_non_ascii_paths_remain_separate_arguments(
    tmp_path: Path,
) -> None:
    """验证含空格与非 ASCII 路径作为独立参数正确传递。Args: tmp_path。"""
    root = tmp_path / "模型 & tools"
    root.mkdir()
    source = root / "原始 模型.glb"
    output = root / "高画质 模型.glb"
    source.write_bytes(GLB)
    script = script_that(
        root,
        "from pathlib import Path\nimport sys\n"
        "Path(sys.argv[2]).write_bytes(Path(sys.argv[1]).read_bytes())\n",
    )

    await compress_worker.run_compressor(
        script=script,
        node=sys.executable,
        source=source,
        output=output,
        ratio=1.0,
    )

    assert output.read_bytes() == GLB


async def test_a_non_zero_exit_carries_the_stderr_out(tmp_path: Path) -> None:
    """验证子进程非零退出时抛出包含错误输出的异常。Args: tmp_path。"""
    script = script_that(
        tmp_path,
        "import sys; sys.stderr.write('模型里没有网格\\n'); sys.exit(1)",
    )

    with pytest.raises(RuntimeError, match="模型里没有网格"):
        await compress_worker.run_compressor(
            script=script,
            node=sys.executable,
            source=tmp_path / "in.glb",
            output=tmp_path / "out.glb",
            ratio=1.0,
        )


async def test_a_silent_failure_still_reports_something(
    tmp_path: Path,
) -> None:
    """验证子进程无错误输出失败时仍抛出可读异常。Args: tmp_path。"""
    script = script_that(tmp_path, "import sys; sys.exit(3)")

    with pytest.raises(RuntimeError, match="压缩失败"):
        await compress_worker.run_compressor(
            script=script,
            node=sys.executable,
            source=tmp_path / "in.glb",
            output=tmp_path / "out.glb",
            ratio=1.0,
        )


async def test_a_hung_subprocess_is_killed_and_reaped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证超时子进程被终止并抛出超时异常。Args: tmp_path, monkeypatch。"""
    monkeypatch.setattr(compress_worker, "COMPRESS_TIMEOUT_S", 0.3)
    script = script_that(tmp_path, "import time; time.sleep(30)")

    with pytest.raises(RuntimeError, match="超时"):
        await compress_worker.run_compressor(
            script=script,
            node=sys.executable,
            source=tmp_path / "in.glb",
            output=tmp_path / "out.glb",
            ratio=1.0,
        )


def pid_in(path: Path) -> int | None:
    """从指定文件读取整数进程 ID。Args: path。"""
    text = path.read_text() if path.exists() else ""
    return int(text) if text else None


async def written_pid(path: Path) -> int:
    """轮询等待子进程写入其进程 ID。Args: path。"""
    for _ in range(1000):
        await asyncio.sleep(0.01)
        found = await asyncio.to_thread(pid_in, path)
        if found is not None:
            return found
    raise AssertionError("子进程没有起来")


async def test_a_cancelled_compression_takes_its_subprocess_down(
    tmp_path: Path,
) -> None:
    """验证取消压缩任务时同步终止对应子进程。Args: tmp_path。"""
    pid_file = tmp_path / "pid"
    script = script_that(
        tmp_path,
        "import os, pathlib, sys, time\n"
        f"pathlib.Path({str(pid_file)!r}).write_text(str(os.getpid()))\n"
        "time.sleep(30)\n",
    )
    running = asyncio.create_task(
        compress_worker.run_compressor(
            script=script,
            node=sys.executable,
            source=tmp_path / "in.glb",
            output=tmp_path / "out.glb",
            ratio=1.0,
        )
    )
    pid = await written_pid(pid_file)

    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running

    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)


async def test_late_compression_does_not_publish_into_a_replaced_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证旧版本压缩完成后不会覆盖已替换的新版本。Args: monkeypatch。"""
    asset = FakeAsset()
    recorder = install_fakes(monkeypatch, asset=asset, rows=[])
    store = await store_with_original()
    revision = uuid.UUID("0192f0aa-0000-7000-8000-000000000002")
    await store.put_bytes(
        keys.revision_key(ASSET_ID, revision),
        b"new",
        content_type="model/gltf-binary",
    )

    async def finish_old(
        *, script: Path, node: str, source: Path, output: Path, ratio: float
    ) -> None:
        """切换版本号并写出旧产物。

        Args: script, node, source, output, ratio。
        """
        del script, node, source, ratio
        asset.content_revision = revision
        await asyncio.to_thread(output.write_bytes, b"old compressed")

    monkeypatch.setattr(compress_worker, "run_compressor", finish_old)
    await build(store).compress(ASSET_ID)
    assert recorder.ready == []
    assert recorder.failed == []
    assert (
        await store.stat(keys.revision_key(ASSET_ID, revision, "high")) is None
    )
    assert (
        await store.get_bytes(keys.revision_key(ASSET_ID, revision)) == b"new"
    )


async def test_new_content_compression_reads_and_writes_its_own_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证新版本内容压缩仅读写对应版本路径。Args: monkeypatch。"""
    revision = uuid.UUID("0192f0aa-0000-7000-8000-000000000002")
    recorder = install_fakes(
        monkeypatch, asset=FakeAsset(content_revision=revision), rows=[]
    )
    fake_compressor(monkeypatch)
    store = FakeObjectStore()
    await store.put_bytes(
        keys.revision_key(ASSET_ID, revision),
        GLB,
        content_type="model/gltf-binary",
    )
    await build(store).compress(ASSET_ID)
    assert len(recorder.ready) == 3
    assert (
        await store.stat(keys.revision_key(ASSET_ID, revision, "high"))
        is not None
    )
    assert await store.stat(keys.model_variant_key(ASSET_ID, "high")) is None


async def test_gltf_json_original_is_saved_with_gltf_extension(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 glTF JSON 原件以 .gltf 扩展名交给压缩器。Args: monkeypatch。"""
    rows = [FakeRow("high", "pending")]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    seen_sources: list[str] = []

    async def capture_run(
        *, script: Path, node: str, source: Path, output: Path, ratio: float
    ) -> None:
        """记录源文件名并写出产物。

        Args: script, node, source, output, ratio。
        """
        del script, node, ratio
        seen_sources.append(source.name)
        assert await asyncio.to_thread(source.is_file)
        await asyncio.to_thread(output.write_bytes, b"glTF-out")

    monkeypatch.setattr(compress_worker, "run_compressor", capture_run)
    store = FakeObjectStore()
    await store.put_bytes(
        keys.model_key(ASSET_ID),
        b'{"asset":{"version":"2.0"}}',
        content_type="model/gltf+json",
    )

    await build(store).compress(ASSET_ID)

    assert seen_sources == ["original.gltf"] * 3
    assert sorted(name for name, _ in recorder.ready) == [
        "high",
        "low",
        "medium",
    ]


async def test_pre_resolved_runtime_skips_per_variant_probe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证注入已解析运行时后按档位压缩不再重复探测可执行文件。

    Args: tmp_path, monkeypatch。
    """
    rows = [FakeRow(name, "pending") for name in ("high", "medium", "low")]
    recorder = install_fakes(monkeypatch, asset=FakeAsset(), rows=rows)
    script = script_that(
        tmp_path,
        "from pathlib import Path\nimport sys\n"
        "Path(sys.argv[2]).write_bytes(b'ok')\n",
    )
    runtime = CompressorRuntime(node=sys.executable, script=script)

    def fail_probe(**_kwargs: object) -> CompressorRuntime:
        """若发生重复路径探测则立刻断言失败。Args: _kwargs。"""
        raise AssertionError("已注入 runtime 时不应重复调用 resolve_compressor")

    monkeypatch.setattr(compress_worker, "resolve_compressor", fail_probe)
    compressor = compress_worker.ModelCompressor(
        database=cast(Database, FakeDatabase()),
        store=await store_with_original(),
        options=compress_worker.CompressOptions(
            target=TARGET,
            script=runtime.script,
            node=runtime.node,
            runtime=runtime,
        ),
    )
    await compressor.compress(ASSET_ID)
    assert sorted(name for name, _ in recorder.ready) == [
        "high",
        "low",
        "medium",
    ]
    wired = worker.build_model_compressor(
        build_wiring_container([], settings=build_wiring_settings()),
        runtime,
    )
    assert wired._options.runtime == runtime
