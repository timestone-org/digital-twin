"""验证 DOCX 转 PDF 预处理的隔离边界、安全校验与异常清理契约。"""

import asyncio
import os
import sys
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from docx import Document
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import parse_xml

from knowledge_server.apps.knowledge.errors import IngestFailed
from knowledge_server.apps.knowledge.services import (
    docx_preview,
    ingest_pipeline,
)
from knowledge_server.apps.knowledge.services.docx_preview import (
    LibreOfficeDocxPreviewer,
    PreviewArtifact,
    PreviewRenderFailed,
    build_previewer,
    generate_preview,
)
from knowledge_server.apps.knowledge.services.embedding import NullEmbedder
from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.parsing.ooxml_guard import (
    ALLOWED_ZIP_METHODS,
    is_zip_stream_complete,
)
from knowledge_server.apps.knowledge.services.sources import (
    UPLOAD_KIND,
    preview_key,
)
from lib.testing import FakeObjectStore

BASE = uuid.UUID("00000000-0000-7000-8000-000000000001")  # 测试知识库标识
DOC = uuid.UUID("00000000-0000-7000-8000-000000000002")  # 测试文档标识
PDF = b"%PDF-1.7\nshape-preview"  # 测试用 PDF 样本字节


class _Process:
    """模拟异步子进程对象的测试替身。"""

    def __init__(
        self, *, is_hanging: bool = False, returncode: int = 0
    ) -> None:
        """初始化模拟子进程的退出码与挂起行为。

        Args: is_hanging, returncode。
        """
        self.returncode: int | None = None if is_hanging else returncode
        self.is_hanging = is_hanging
        self.was_killed = False
        self.started = asyncio.Event()
        self.pid = 0

    async def communicate(self) -> tuple[bytes, bytes]:
        """标记进程已启动并模拟输出或持续挂起。"""
        self.started.set()
        if self.is_hanging:
            await asyncio.Future[None]()
        return (b"", b"")

    def kill(self) -> None:
        """标记模拟子进程已被终止。"""
        self.was_killed = True
        self.returncode = -9

    async def wait(self) -> int:
        """返回模拟子进程的退出码。"""
        return self.returncode or 0


def _killpg_of(process: _Process) -> object:
    """构造将终止信号转交给模拟子进程的函数。

    Args: process。
    """

    def killpg(pgid: int, sig: int) -> None:
        """模拟终止进程组并调用替身的 kill。

        Args: pgid, sig。
        """
        del pgid, sig
        process.kill()

    return killpg


def _docx(*, has_macro: bool = False) -> bytes:
    """构造包含图形与外部关系的测试 DOCX 字节。

    Args: has_macro。
    """
    document = Document()
    document.add_paragraph("REAL-CONVERSION-SENTINEL")
    paragraph = document.add_paragraph()
    paragraph._p.append(
        parse_xml(
            """<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:v="urn:schemas-microsoft-com:vml"><w:pict><v:rect id="shape1"
 style="width:240pt;height:120pt" fillcolor="#ff0000" strokecolor="#000000">
 <v:textbox><w:txbxContent><w:p><w:r><w:t>SHAPE-SENTINEL</w:t></w:r></w:p>
 </w:txbxContent></v:textbox></v:rect></w:pict></w:r>"""
        )
    )
    document.part.relate_to(
        "http://169.254.169.254/latest/meta-data",
        RELATIONSHIP_TYPE.HYPERLINK,
        is_external=True,
    )
    target = BytesIO()
    document.save(target)
    if has_macro:
        with zipfile.ZipFile(target, "a") as made:
            made.writestr("word/vbaProject.bin", b"macro")
    return target.getvalue()


def _raw(name: str = "手册.docx", *, has_macro: bool = False) -> RawItem:
    """构造测试用原始文档输入对象。

    Args: name, has_macro。
    """
    return RawItem(
        filename=name, media_type="", content=_docx(has_macro=has_macro)
    )


async def test_a_shape_docx_becomes_a_sanitized_pdf(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证转换流程会剥离外链关系并隔离敏感环境变量。

    Args: monkeypatch。
    """
    captured: dict[str, object] = {}

    async def launch(*command: str, **options: object) -> _Process:
        """断言输入已净化并写入模拟 PDF 产物。

        Args: *command, **options。
        """
        captured["command"] = command
        captured["env"] = options.get("env")
        source = Path(command[-1])
        output_dir = Path(command[command.index("--outdir") + 1])
        with zipfile.ZipFile(source) as opened:
            rels = opened.read("word/_rels/document.xml.rels")
            body = opened.read("word/document.xml")
        assert b'TargetMode="External"' not in rels
        assert b"xmlns:ns0" not in rels
        assert b"SHAPE-SENTINEL" in body
        (output_dir / "document.pdf").write_bytes(PDF)
        return _Process()

    monkeypatch.setattr(
        docx_preview.shutil, "which", lambda _one: "/bin/soffice"
    )
    monkeypatch.setattr(docx_preview.asyncio, "create_subprocess_exec", launch)
    monkeypatch.setenv("KNOWLEDGE_OBJECTSTORE_SECRET_KEY", "must-not-leak")

    made = await LibreOfficeDocxPreviewer(
        executable="soffice", timeout_s=1
    ).render(_raw())

    assert made == PreviewArtifact(content=PDF)
    command = captured["command"]
    assert isinstance(command, tuple)
    assert "--safe-mode" in command
    assert any(
        str(one).startswith("-env:UserInstallation=file:") for one in command
    )
    environment = captured["env"]
    assert isinstance(environment, dict)
    assert "KNOWLEDGE_OBJECTSTORE_SECRET_KEY" not in environment


async def test_non_docx_never_starts_libreoffice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非 DOCX 文档不会启动转换子进程。

    Args: monkeypatch。
    """

    async def forbidden(*_args: object, **_kwargs: object) -> _Process:
        """断言不应启动子进程。

        Args: *_args, **_kwargs。
        """
        raise AssertionError("不该启动子进程")

    monkeypatch.setattr(
        docx_preview.asyncio, "create_subprocess_exec", forbidden
    )
    made = await LibreOfficeDocxPreviewer(
        executable="soffice", timeout_s=1
    ).render(_raw("手册.md"))
    assert made is None


async def test_a_macro_disguised_as_docx_is_not_opened(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证包含宏项目的 DOCX 会在启动转换前被拒绝。

    Args: monkeypatch。
    """

    async def forbidden(*_args: object, **_kwargs: object) -> _Process:
        """断言不应启动子进程。

        Args: *_args, **_kwargs。
        """
        raise AssertionError("不该启动子进程")

    monkeypatch.setattr(
        docx_preview.asyncio, "create_subprocess_exec", forbidden
    )
    with pytest.raises(PreviewRenderFailed, match="宏"):
        await LibreOfficeDocxPreviewer(
            executable="soffice", timeout_s=1
        ).render(_raw(has_macro=True))


@pytest.mark.parametrize(
    "output",
    [b"not a pdf", PDF + b"x" * 100],
    ids=["wrong-type", "too-large"],
)
async def test_invalid_converter_output_is_rejected(
    monkeypatch: pytest.MonkeyPatch, output: bytes
) -> None:
    """验证格式非法或体积超限的转换产物会被拒绝。

    Args: monkeypatch, output。
    """

    async def launch(*command: str, **_options: object) -> _Process:
        """向输出目录写入预设的异常产物。

        Args: *command, **_options。
        """
        output_dir = Path(command[command.index("--outdir") + 1])
        (output_dir / "document.pdf").write_bytes(output)
        return _Process()

    monkeypatch.setattr(
        docx_preview.shutil, "which", lambda _one: "/bin/soffice"
    )
    monkeypatch.setattr(docx_preview.asyncio, "create_subprocess_exec", launch)
    with pytest.raises(PreviewRenderFailed):
        await LibreOfficeDocxPreviewer(
            executable="soffice", timeout_s=1, max_output_bytes=len(PDF)
        ).render(_raw())


@pytest.mark.parametrize(
    "content",
    [
        b"<!DOCTYPE Relationships><Relationships/>",
        "<!DOCTYPE Relationships><Relationships/>".encode("utf-16"),
        "<!DOCTYPE Relationships><Relationships/>".encode("utf-16-le"),
        "<!DOCTYPE Relationships><Relationships/>".encode("utf-16-be"),
    ],
    ids=["utf-8", "utf-16-bom", "utf-16-le", "utf-16-be"],
)
def test_relationship_dtd_is_rejected_in_every_supported_encoding(
    content: bytes,
) -> None:
    """验证各种编码下含 DTD 声明的关系表均会被拒绝。

    Args: content。
    """
    with pytest.raises(PreviewRenderFailed, match="不安全"):
        docx_preview._safe_relationships(content)


def test_an_oversized_relationship_part_is_rejected_before_parsing() -> None:
    """验证超大关系表会在解析前被拒绝。"""
    content = b" " * (docx_preview.MAX_RELATIONSHIP_BYTES + 1)
    with pytest.raises(PreviewRenderFailed, match="过大"):
        docx_preview._safe_relationships(content)


@pytest.mark.parametrize(
    "content",
    [b"\xff", b"<Relationships>"],
    ids=["bad-encoding", "bad-xml"],
)
def test_malformed_relationship_xml_is_rejected(content: bytes) -> None:
    """验证编码错误或格式损坏的关系表 XML 会被拒绝。

    Args: content。
    """
    with pytest.raises(PreviewRenderFailed, match="关系表"):
        docx_preview._safe_relationships(content)


async def test_a_file_that_is_not_a_zip_is_rejected() -> None:
    """验证非压缩结构的伪 DOCX 文件会被拒绝。"""
    with pytest.raises(PreviewRenderFailed, match="压缩结构"):
        await LibreOfficeDocxPreviewer(
            executable="soffice", timeout_s=1
        ).render(RawItem(filename="fake.docx", media_type="", content=b"no"))


async def test_a_success_exit_without_a_pdf_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证子进程正常退出但未产出 PDF 时会抛出异常。

    Args: monkeypatch。
    """

    async def launch(*_args: object, **_options: object) -> _Process:
        """返回不产出文件的正常模拟进程。

        Args: *_args, **_options。
        """
        return _Process()

    monkeypatch.setattr(
        docx_preview.shutil, "which", lambda _one: "/bin/soffice"
    )
    monkeypatch.setattr(docx_preview.asyncio, "create_subprocess_exec", launch)
    with pytest.raises(PreviewRenderFailed, match="没有产出"):
        await LibreOfficeDocxPreviewer(
            executable="soffice", timeout_s=1
        ).render(_raw())


async def test_a_nonzero_libreoffice_exit_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证转换子进程非零退出时会抛出渲染失败异常。

    Args: monkeypatch。
    """

    async def launch(*_args: object, **_options: object) -> _Process:
        """返回非零退出码的模拟进程。

        Args: *_args, **_options。
        """
        return _Process(returncode=1)

    monkeypatch.setattr(
        docx_preview.shutil, "which", lambda _one: "/bin/soffice"
    )
    monkeypatch.setattr(docx_preview.asyncio, "create_subprocess_exec", launch)
    with pytest.raises(PreviewRenderFailed, match="无法转换"):
        await LibreOfficeDocxPreviewer(
            executable="soffice", timeout_s=1
        ).render(_raw())


async def test_a_hung_converter_is_killed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证转换超时时会终止子进程并抛出异常。

    Args: monkeypatch。
    """
    process = _Process(is_hanging=True)

    async def launch(*_args: object, **_options: object) -> _Process:
        """返回持续挂起的模拟进程。

        Args: *_args, **_options。
        """
        return process

    monkeypatch.setattr(
        docx_preview.shutil, "which", lambda _one: "/bin/soffice"
    )
    monkeypatch.setattr(docx_preview.os, "killpg", _killpg_of(process))
    monkeypatch.setattr(docx_preview.asyncio, "create_subprocess_exec", launch)
    with pytest.raises(PreviewRenderFailed, match="超时"):
        await LibreOfficeDocxPreviewer(
            executable="soffice", timeout_s=0.01
        ).render(_raw())
    assert process.was_killed is True


async def test_cancelling_conversion_kills_the_child_process(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证取消转换任务时会终止关联子进程。

    Args: monkeypatch。
    """
    process = _Process(is_hanging=True)

    async def launch(*_args: object, **_options: object) -> _Process:
        """返回持续挂起的模拟进程。

        Args: *_args, **_options。
        """
        return process

    monkeypatch.setattr(
        docx_preview.shutil, "which", lambda _one: "/bin/soffice"
    )
    monkeypatch.setattr(docx_preview.os, "killpg", _killpg_of(process))
    monkeypatch.setattr(docx_preview.asyncio, "create_subprocess_exec", launch)
    task = asyncio.create_task(
        LibreOfficeDocxPreviewer(executable="soffice", timeout_s=30).render(
            _raw()
        )
    )
    await process.started.wait()

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert process.was_killed is True


@dataclass(frozen=True)
class _Previewer:
    """模拟预览派生渲染器的测试替身。"""

    is_failing: bool = False
    is_empty: bool = False

    async def probe(self) -> None:
        """空探测实现。"""
        return None  # noqa: RET501

    async def render(self, raw: RawItem) -> PreviewArtifact | None:
        """按预设开关返回失败、空结果或测试 PDF 产物。

        Args: raw。
        """
        del raw
        if self.is_failing:
            raise PreviewRenderFailed("坏了")
        if self.is_empty:
            return None
        return PreviewArtifact(PDF)


async def test_generated_pdf_uses_the_document_private_prefix() -> None:
    """验证生成的 PDF 写入文档私有对象键。"""
    store = FakeObjectStore()
    assert await generate_preview(_Previewer(), store, (BASE, DOC), _raw())
    assert store.objects[preview_key(BASE, DOC)] == (PDF, "application/pdf")


async def test_preview_failure_does_not_fail_document_ingest() -> None:
    """验证预览渲染失败不会中断文档入库且不写入对象。"""
    store = FakeObjectStore()
    made = await generate_preview(
        _Previewer(is_failing=True), store, (BASE, DOC), _raw()
    )
    assert made is False
    assert store.objects == {}


async def test_absent_previewer_or_irrelevant_format_writes_nothing() -> None:
    """验证未配置派生器或格式不匹配时不写入任何对象。"""
    store = FakeObjectStore()
    assert not await generate_preview(None, store, (BASE, DOC), _raw())
    assert not await generate_preview(
        _Previewer(is_empty=True), store, (BASE, DOC), _raw("手册.md")
    )
    assert store.objects == {}


async def test_enabled_previewer_requires_an_installed_command(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证启用预览器时探测缺少可执行命令会抛出异常。

    Args: monkeypatch。
    """
    monkeypatch.setattr(docx_preview.shutil, "which", lambda _one: None)
    with pytest.raises(PreviewRenderFailed, match="找不到 LibreOffice"):
        await LibreOfficeDocxPreviewer(
            executable="missing", timeout_s=1
        ).probe()


def test_the_feature_switch_controls_previewer_assembly() -> None:
    """验证功能开关决定是否装配预览派生器实例。"""
    assert build_previewer(False, "soffice", 30) is None
    assert isinstance(
        build_previewer(True, "soffice", 30), LibreOfficeDocxPreviewer
    )


async def _converter_pid(marker: Path) -> int:
    """等转换子进程的 PID 文件就绪。

    Args: marker。
    """
    while True:
        try:
            return int(await asyncio.to_thread(marker.read_text))
        except FileNotFoundError:
            await asyncio.sleep(0.01)


def _converter_exited(pid: int) -> bool:
    """区分仍在执行的进程和待回收的僵尸进程。

    Args: pid。
    """
    try:
        if sys.platform == "linux":
            state = Path(f"/proc/{pid}/stat").read_text().rpartition(") ")[2]
            return state.startswith("Z ")
        os.kill(pid, 0)
    except (FileNotFoundError, ProcessLookupError):
        return True
    return False


async def _wait_for_converter_exit(pid: int) -> None:
    """等转换子进程停止执行。

    Args: pid。
    """
    while True:
        if await asyncio.to_thread(_converter_exited, pid):
            return
        await asyncio.sleep(0.01)


@pytest.mark.parametrize(
    "should_cancel", [False, True], ids=["timeout", "cancel"]
)
async def test_interrupted_conversion_stops_the_converter_process_group(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, should_cancel: bool
) -> None:
    """验证超时或取消转换时会终止整个子进程组。

    Args: tmp_path, monkeypatch, should_cancel。
    """
    launcher = tmp_path / "soffice"
    launcher.write_text(
        '#!/bin/sh\nsleep 30 &\necho $! > "$HOME/child.tmp"\n'
        'mv "$HOME/child.tmp" "$HOME/child.pid"\nwait\n'
    )
    launcher.chmod(0o755)
    output = tmp_path / "out"
    output.mkdir()
    deadline = asyncio.timeout(None)
    waiting = asyncio.Event()

    def start_deadline(_delay_s: float) -> asyncio.Timeout:
        """通知测试已进入超时等待并返回可控超时对象。

        Args: _delay_s。
        """
        waiting.set()
        return deadline

    monkeypatch.setattr(docx_preview.asyncio, "timeout", start_deadline)
    task = asyncio.create_task(
        docx_preview._run_libreoffice(
            str(launcher), tmp_path / "a.docx", output, 30
        )
    )

    try:
        child = await asyncio.wait_for(
            _converter_pid(output / "child.pid"), timeout=10
        )
        await asyncio.wait_for(waiting.wait(), timeout=2)
        assert not await asyncio.to_thread(_converter_exited, child)
        if should_cancel:
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            deadline.reschedule(asyncio.get_running_loop().time())
            with pytest.raises(PreviewRenderFailed, match="超时"):
                await task
        await asyncio.wait_for(_wait_for_converter_exit(child), timeout=2)
    finally:
        if not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


def test_shared_zip_stream_completeness_guard_and_methods() -> None:
    """验证共享 ZIP 压缩方法白名单与流完整性校验辅助函数。"""
    assert (
        frozenset({zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED})
        == ALLOWED_ZIP_METHODS
    )
    assert is_zip_stream_complete(SimpleNamespace()) is True
    assert (
        is_zip_stream_complete(
            SimpleNamespace(
                _decompressor=SimpleNamespace(eof=True, unconsumed_tail=b"")
            )
        )
        is True
    )
    assert (
        is_zip_stream_complete(
            SimpleNamespace(
                _decompressor=SimpleNamespace(eof=False, unconsumed_tail=b"")
            )
        )
        is False
    )
    assert (
        is_zip_stream_complete(
            SimpleNamespace(
                _decompressor=SimpleNamespace(eof=True, unconsumed_tail=b"x")
            )
        )
        is False
    )


async def test_ingest_parses_before_rendering_docx_preview(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证摄取管线先解析文档再派生预览，损坏文件不触发预览且不留孤儿产物。

    Args: monkeypatch。
    """
    rendered = 0

    class _CountingPreviewer:
        """统计渲染次数的模拟预览派生器。"""

        async def probe(self) -> None:
            """执行空环境探测。"""

        async def render(self, _raw: RawItem) -> PreviewArtifact | None:
            """累加调用次数并返回固定 PDF 样本。Args: _raw。"""
            nonlocal rendered
            rendered += 1
            return PreviewArtifact(PDF)

    class _UploadStub:
        """返回损坏 DOCX 字节的模拟上传来源。"""

        kind = UPLOAD_KIND

        async def discover(self, _config: object, _cursor: object) -> object:
            """未使用的发现接口。Args: _config, _cursor。"""
            raise NotImplementedError

        async def fetch(self, _config: object, _ref: str) -> RawItem:
            """返回不可解析的伪 DOCX 原件。Args: _config, _ref。"""
            return RawItem(
                filename="broken.docx", media_type="", content=b"not-a-zip"
            )

    pending = ingest_pipeline._Pending(
        document_id=DOC,
        base_id=BASE,
        source_id=uuid.uuid4(),
        external_ref="broken.docx",
        object_key="k",
        generation=None,
        saved_chunk_count=0,
    )

    async def _claimed(*_args: object) -> ingest_pipeline._Pending:
        """返回待摄取文档摘要。Args: _args。"""
        return pending

    async def _source(*_args: object, **_kwargs: object) -> SimpleNamespace:
        """返回上传类型来源记录。Args: _args, _kwargs。"""
        return SimpleNamespace(kind=UPLOAD_KIND, config_json={})

    @asynccontextmanager
    async def _sessions() -> Any:
        """产出空模拟会话。"""
        yield SimpleNamespace()

    monkeypatch.setattr(ingest_pipeline, "_claimed", _claimed)
    monkeypatch.setattr(ingest_pipeline.crud.source, "get_source", _source)

    store = FakeObjectStore()
    with ThreadPoolExecutor(max_workers=1) as pool:
        deps = ingest_pipeline.IngestDeps(
            sources=(cast(Any, _UploadStub()),),
            embedder=NullEmbedder(can_embed=True),
            pool=pool,
            store=store,
            parse_timeout_s=10.0,
            previewer=_CountingPreviewer(),
        )
        with pytest.raises(IngestFailed):
            await ingest_pipeline.ingest(cast(Any, _sessions), deps, DOC)

    assert rendered == 0
    assert store.objects == {}

    events: list[str] = []

    class _ValidUploadStub(_UploadStub):
        """返回合法 DOCX 原件并记录阶段顺序的模拟来源。"""

        async def fetch(self, _config: object, _ref: str) -> RawItem:
            """返回有效测试 DOCX 原件。Args: _config, _ref。"""
            return _raw("valid.docx")

    class _OrderedPreviewer(_CountingPreviewer):
        """记录预览触发顺序的模拟派生器。"""

        async def render(self, raw: RawItem) -> PreviewArtifact | None:
            """记录预览阶段并返回测试 PDF。Args: raw。"""
            events.append("preview")
            return await super().render(raw)

    original_parse = ingest_pipeline._parsed

    async def _recording_parse(
        current_deps: ingest_pipeline.IngestDeps, raw: RawItem
    ) -> Any:
        """记录解析阶段并调用目标解析函数。Args: current_deps, raw。"""
        events.append("parse")
        return await original_parse(current_deps, raw)

    async def _stop_after_preview(*_args: object) -> bool:
        """在预览后模拟文档已被接管以提前结束流程。Args: _args。"""
        return False

    monkeypatch.setattr(ingest_pipeline, "_parsed", _recording_parse)
    monkeypatch.setattr(
        ingest_pipeline.crud.document,
        "mark_ingest_status",
        _stop_after_preview,
    )
    with ThreadPoolExecutor(max_workers=1) as pool:
        valid_deps = ingest_pipeline.IngestDeps(
            sources=(cast(Any, _ValidUploadStub()),),
            embedder=NullEmbedder(can_embed=True),
            pool=pool,
            store=store,
            parse_timeout_s=10.0,
            previewer=_OrderedPreviewer(),
        )
        outcome = await ingest_pipeline.ingest(
            cast(Any, _sessions), valid_deps, DOC
        )
    assert outcome == "skipped"
    assert events == ["parse", "preview"]
    assert store.objects[preview_key(BASE, DOC)] == (PDF, "application/pdf")
