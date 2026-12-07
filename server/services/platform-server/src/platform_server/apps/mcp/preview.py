"""限时运行大屏截图子进程，浏览器只接收当前文档和静态资源地址。"""

import asyncio
import base64
import json
import os
import signal
from pathlib import Path
from typing import Literal
from uuid import UUID

from pydantic import Field, JsonValue

from platform_server.apps.dashboard.services.node_edits import EditBatch
from platform_server.apps.mcp.gateway import Arguments

View = Literal["720p", "1080p", "4k", "design"]
_VIEWPORTS = {"720p": (1280, 720), "1080p": (1920, 1080), "4k": (3840, 2160)}
_RENDER_BUDGET = 17
_BROWSER_ENV = (
    "PATH",
    "HOME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "LANG",
    "SystemRoot",
    "LOCALAPPDATA",
    "USERPROFILE",
    "PLAYWRIGHT_BROWSERS_PATH",
    "PLATFORM_MCP_CHROMIUM",
)


class Overlap(Arguments):
    covered: UUID = Field(strict=False)
    covering: UUID = Field(strict=False)


class Preview(Arguments):
    changes: EditBatch | None = Field(
        None,
        description="仅在内存预演，与 design.apply_node_edits 使用同一请求体。",
    )
    focus_node_id: UUID | None = Field(
        None, strict=False, description="按运行时 DOM 截取该节点的可见区域。"
    )
    should_diagnose: bool = Field(
        default=False,
        alias="diagnostics",
        description="检查画面越界、疑似遮挡、文本溢出和素材加载。",
    )
    should_probe_bindings: bool = Field(
        default=False,
        alias="probe_bindings",
        description="需选定节点。按当前账号读侧权限核对点位最近归档样本或台账最新值。",
    )
    intentional_overlaps: list[Overlap] = Field(
        default_factory=list[Overlap], max_length=200
    )
    dashboard_id: UUID = Field(strict=False)
    viewport: View = Field(
        default="1080p",
        description="design 按设计宽高截取纯画布，最大 3840×2160。",
    )


def _script() -> Path:
    installed = Path("/app/nodetools/render-dashboard.mjs")
    source = (
        Path(__file__).resolve().parents[4] / "nodetools/render-dashboard.mjs"
    )
    return installed if installed.is_file() else source


async def render(
    document: dict[str, JsonValue],
    view: View,
    edge: str,
    options: Preview | None = None,
) -> list[dict[str, object]]:
    """将当前版本转为 MCP 图像内容。Args: document, view, edge。"""
    width, height = _dimensions(document, view)
    payload = json.dumps(
        {
            "document": document,
            "width": width,
            "height": height,
            "edge": edge,
            "stageOnly": view == "design",
            "inspect": (
                options.model_dump(
                    mode="json",
                    by_alias=True,
                    include={
                        "focus_node_id",
                        "should_diagnose",
                        "intentional_overlaps",
                    },
                )
                if options
                else None
            ),
        }
    ).encode()
    output = await _browser(payload)
    return _image_result(output, options, _caption(document, width, height))


def _image_result(
    output: bytes, options: Preview | None, label: str
) -> list[dict[str, object]]:
    diagnostics: dict[str, object] = {}
    if options:
        packet = json.loads(output)
        if packet.get("error"):
            raise ValueError(str(packet["error"]))
        png = base64.b64decode(packet["png"], validate=True)
        diagnostics = packet["visual"]
    else:
        png = output
    if not png.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("浏览器未返回 PNG")
    if options and options.changes:
        label = (
            f"未保存候选，基础版本 {options.changes.expected_version}。" + label
        )
    content: list[dict[str, object]] = [
        {"type": "text", "text": label},
        {
            "type": "image",
            "mimeType": "image/png",
            "data": base64.b64encode(png).decode("ascii"),
        },
    ]
    if options:
        if isinstance(diagnostics.get("clip"), dict):
            content[0]["text"] = (
                label + " 已按目标可见边界裁切；像素尺寸见 visual.clip。"
            )
        content.append(
            {
                "type": "text",
                "text": json.dumps(diagnostics, ensure_ascii=False),
            }
        )
    return content


async def _browser(payload: bytes) -> bytes:
    process = await asyncio.create_subprocess_exec(
        "node",
        str(await asyncio.to_thread(_script)),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        env={k: os.environ[k] for k in _BROWSER_ENV if k in os.environ},
        start_new_session=os.name == "posix",
    )
    try:
        async with asyncio.timeout(_RENDER_BUDGET):
            png, _ = await process.communicate(payload)
    finally:
        if process.returncode is None:
            if os.name == "posix":
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
            await process.wait()
    if process.returncode != 0:
        raise ValueError("预览渲染失败，请检查 Chromium 和前端静态资源")
    return png


def _dimensions(document: dict[str, JsonValue], view: View) -> tuple[int, int]:
    """设计尺寸按比例限制像素预算。Args: document, view。"""
    if view != "design":
        return _VIEWPORTS[view]
    width = document.get("design_width")
    height = document.get("design_height")
    if (
        not isinstance(width, int)
        or not isinstance(height, int)
        or min(width, height) < 1
    ):
        raise ValueError("大屏设计尺寸无效")
    max_width, max_height = _VIEWPORTS["4k"]
    scale = min(1.0, max_width / width, max_height / height)
    return max(1, round(width * scale)), max(1, round(height * scale))


def _caption(document: dict[str, JsonValue], width: int, height: int) -> str:
    """说明版本、画面限制与可访问的页面。Args: document, width, height。"""
    label = (
        f"已保存版本 {document.get('row_version')} · {width}×{height}。"
        "静态配置预览：实时值、台账查询、三维模型及站外资源未加载。"
    )
    if dashboard_id := document.get("id"):
        url = f"/ai/dashboards/{dashboard_id}"
        label += f" 查看 {url} ，编辑 {url}/edit 。"
    return label
