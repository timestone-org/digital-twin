"""限时渲染大屏预览并输出截图与诊断结果。"""

import asyncio
import base64
import contextlib
import json
import os
import signal
from pathlib import Path
from typing import Literal
from uuid import UUID

from pydantic import Field, JsonValue, field_validator

from platform_server.apps.dashboard.services.node_edits import EditBatch
from platform_server.apps.mcp.candidates import FullCandidate
from platform_server.apps.mcp.gateway import Arguments

View = Literal["720p", "1080p", "4k", "design"]
# 预设预览视口尺寸
_VIEWPORTS = {"720p": (1280, 720), "1080p": (1920, 1080), "4k": (3840, 2160)}
RENDER_BUDGET = 17  # 单次预览渲染超时秒数
MAX_SAMPLE_VALUES = 500  # 模拟点位读数数量上限
_BROWSER_ENV = (  # 传递给渲染环境的环境变量名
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
    """表示已知合理的节点叠放关系对。"""

    covered: UUID = Field(strict=False, description="被遮挡节点的 UUID。")
    covering: UUID = Field(strict=False, description="覆盖在上方的节点 UUID。")


class Preview(Arguments):
    """表示大屏预览渲染与诊断的请求参数。"""

    changes: EditBatch | None = Field(
        None,
        description=(
            "可选未保存补丁，仅在内存预演，不写入大屏；"
            "结构同 design.apply_node_edits"
            "（expected_version + edits[]）。"
        ),
    )
    candidate: FullCandidate | None = Field(
        None,
        description=(
            "可选全量候选画面补丁，一次预演新增/删除节点、移动与配置修改、"
            "改绑、theme_json 主题与 chrome_json 联动规则，仅内存渲染不落库。"
        ),
    )
    focus_node_id: UUID | None = Field(
        None,
        strict=False,
        description=(
            "按运行时 DOM 裁切该节点可见区域；" "probe_bindings=true 时必填。"
        ),
    )
    focus_entity_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        description=(
            "可选：按 2D 孪生内部设备 ID 裁切画面并聚焦该设备的内部视觉诊断。"
        ),
    )
    should_diagnose: bool = Field(
        default=False,
        alias="diagnostics",
        description=(
            "是否输出越界、疑似遮挡、文本溢出、素材故障及 2D 模块内部"
            "文本重叠/裁字/越界/重复设备诊断 JSON。"
        ),
    )
    should_probe_bindings: bool = Field(
        default=False,
        alias="probe_bindings",
        description=(
            "需配合 focus_node_id。按当前账号读权限分页或按实体/槽位过滤"
            "核对绑定样本状态（点位取最近归档，台账走批量最新值）。"
        ),
    )
    probe_offset: int = Field(
        default=0,
        ge=0,
        le=10000,
        description="可选：probe_bindings=true 时的分页起始偏移量（默认 0）。",
    )
    probe_limit: int = Field(
        default=8,
        ge=1,
        le=50,
        description=(
            "可选：probe_bindings=true 时单次最多核对的绑定条数"
            "（1..50，默认 8）。"
        ),
    )
    probe_entity_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        description=(
            "可选：probe_bindings=true 时按实体或槽位标识过滤"
            "（如 b1 或 b1::pressure）。"
        ),
    )
    probe_field_key: str | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        description=(
            "可选：probe_bindings=true 时按绑定槽键或其前缀过滤"
            "（如 nodeValues[0].value 或 nodeValues）。"
        ),
    )
    intentional_overlaps: list[Overlap] = Field(
        default_factory=list[Overlap],
        max_length=200,
        description="已确认合理叠放的节点对，用于在 diagnostics 中排除误报。",
    )
    sample_values: dict[str, JsonValue] | None = Field(
        default=None,
        description=(
            "可选模拟点位读数映射（node_key -> 值，最多 500 项），"
            "仅在隔离预览浏览器中注入以验证开关量颜色与阈值展示，"
            "不连接现场采集也不持久化。"
        ),
    )
    dashboard_id: UUID = Field(
        strict=False, description="要渲染预览的大屏 UUID（含未发布草稿）。"
    )
    viewport: View = Field(
        default="1080p",
        description=(
            "渲染视口：720p(1280×720)、1080p(1920×1080)、4k(3840×2160)，"
            "或 design 按大屏设计宽高比截取纯画布（上限 3840×2160）。"
        ),
    )

    @field_validator("sample_values")
    @classmethod
    def check_sample_values(
        cls, value: dict[str, JsonValue] | None
    ) -> dict[str, JsonValue] | None:
        """校验模拟点位读数的数量与键名合法性。Args: value。"""
        if value is None:
            return None
        if len(value) > MAX_SAMPLE_VALUES:
            raise ValueError(f"sample_values 最多提供 {MAX_SAMPLE_VALUES} 项")
        if any(not key.strip() for key in value):
            raise ValueError("sample_values 的点位键不能为空")
        return value


def _script() -> Path:
    """解析大屏预览渲染脚本的路径。"""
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
    """将当前版本转为 MCP 图像内容。

    Args: document, view, edge, options。
    """
    width, height = _dimensions(document, view)
    payload = json.dumps(
        {
            "document": document,
            "width": width,
            "height": height,
            "edge": edge,
            "stageOnly": view == "design",
            "sampleValues": (
                options.sample_values
                if options and options.sample_values
                else None
            ),
            "inspect": (
                options.model_dump(
                    mode="json",
                    by_alias=True,
                    include={
                        "focus_node_id",
                        "focus_entity_id",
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
    has_samples = bool(options and options.sample_values)
    return _image_result(
        output,
        options,
        _caption(document, width, height, has_samples=has_samples),
    )


def _image_result(
    output: bytes, options: Preview | None, label: str
) -> list[dict[str, object]]:
    """校验渲染输出并组装 MCP 图像响应内容。Args: output, options, label。"""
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
    if options is not None:
        if options.candidate is not None:
            label = (
                f"未保存候选，基础版本 {options.candidate.expected_version}。"
                + label
            )
        elif options.changes is not None:
            label = (
                f"未保存候选，基础版本 {options.changes.expected_version}。"
                + label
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


_KILL_GRACE_S = 5.0  # 终止渲染进程后的等待秒数


async def _browser(payload: bytes) -> bytes:
    """在限时隔离环境中执行预览渲染并返回原始输出。Args: payload。"""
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
        async with asyncio.timeout(RENDER_BUDGET):
            png, _ = await process.communicate(payload)
    finally:
        if process.returncode is None:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                if os.name == "posix":
                    os.killpg(process.pid, signal.SIGKILL)
                else:
                    process.kill()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(process.wait(), _KILL_GRACE_S)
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


def _caption(
    document: dict[str, JsonValue],
    width: int,
    height: int,
    *,
    has_samples: bool = False,
) -> str:
    """说明版本、画面限制与可访问的页面。

    Args: document, width, height, has_samples。
    """
    mode_note = (
        "含模拟点位样本预览（未连接实时流）；"
        "台账查询、三维模型及站外资源未加载。"
        if has_samples
        else "静态配置预览：实时值、台账查询、三维模型及站外资源未加载。"
    )
    version = document.get("row_version")
    label = f"已保存版本 {version} · {width}×{height}。{mode_note}"
    if dashboard_id := document.get("id"):
        url = f"/ai/dashboards/{dashboard_id}"
        label += f" 查看 {url} ，编辑 {url}/edit 。"
    return label
