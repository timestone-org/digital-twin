"""限时渲染大屏预览并输出截图、交互步骤、3D 诊断与视觉回归对比。"""

import asyncio
import base64
import contextlib
import json
import os
import signal
from collections.abc import Mapping
from copy import deepcopy
from pathlib import Path
from typing import Any, Literal, cast
from uuid import UUID

from pydantic import Field, JsonValue, field_validator

from platform_server.apps.dashboard.services.node_edits import EditBatch
from platform_server.apps.mcp.candidates import FullCandidate
from platform_server.apps.mcp.gateway import Arguments

View = Literal["720p", "1080p", "4k", "design"]
PreviewStepAction = Literal[
    "click_node",
    "select_value",
    "press_escape",
    "close_modal",
]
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


class PreviewInteractionStep(Arguments):
    """隔离预览浏览器内执行的单个只读交互步骤（DT-13）。"""

    action: PreviewStepAction = Field(
        description=(
            "仅允许只读交互：click_node / select_value / "
            "press_escape / close_modal。"
        )
    )
    node_id: UUID | None = Field(
        default=None, strict=False, description="目标节点 UUID。"
    )
    value: str | None = Field(
        default=None, max_length=200, description="页签或选项选中值。"
    )


class Twin3dPreviewOptions(Arguments):
    """受控测试模型 3D 预览镜头、动画时刻与特效选项（DT-15）。"""

    node_id: UUID | None = Field(
        default=None, strict=False, description="可选指定 3D 节点 UUID。"
    )
    camera_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        description="指定预览激活的预设相机视点 ID。",
    )
    should_allow_model_assets: bool = Field(
        default=False,
        alias="allow_model_assets",
        description=(
            "是否显式放行同源 /oss/models、/oss/textures 受控测试模型资源"
            "（默认关闭，保持严格隔离）。"
        ),
    )
    animation_time_s: float | None = Field(
        default=None,
        ge=0.0,
        le=3600.0,
        description="可选固定动画采样时刻（秒），用于降低视觉回归噪声。",
    )
    effect_states: dict[str, JsonValue] | None = Field(
        default=None,
        description="可选模型特效模拟变量值映射（变量 key -> 值）。",
    )


class Preview(Arguments):
    """表示大屏预览渲染、隔离交互、受控 3D 预览与视觉对比请求参数。"""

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
    interactions: list[PreviewInteractionStep] | None = Field(
        default=None,
        max_length=20,
        description="可选：隔离环境内顺序执行的只读交互验证步骤（DT-13）。",
    )
    should_capture_step_screenshots: bool = Field(
        default=False,
        alias="capture_step_screenshots",
        description="执行 interactions 时是否逐步骤采集 PNG 截图。",
    )
    twin3d: Twin3dPreviewOptions | None = Field(
        default=None,
        description=(
            "可选：受控 3D 测试模型相机、动画时刻与特效预览选项（DT-15）。"
        ),
    )
    fixed_clock_iso: str | None = Field(
        default=None,
        min_length=10,
        max_length=40,
        description=(
            "可选固定 UTC 时钟（ISO8601），降低动态视觉回归噪声（DT-16）。"
        ),
    )
    compare_snapshot_id: UUID | None = Field(
        default=None,
        strict=False,
        description=(
            "可选基线快照 UUID，输出与当前目标画面的像素回归对比（DT-16）。"
        ),
    )
    compare_viewports: list[View] | None = Field(
        default=None,
        max_length=3,
        description=(
            "可选：配合 compare_snapshot_id 指定多档对比视口"
            "（720p/1080p/4k）。"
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


def _resolved_camera_id(camera: Mapping[str, Any], index: int) -> str:
    """按前端视点归一化口径解析相机条目的有效标识。

    Args: camera, index。
    """
    raw_id = camera.get("id")
    cleaned = raw_id.strip() if isinstance(raw_id, str) else ""
    return cleaned or f"camera-{index}"


def _override_twin3d_camera(twin: dict[str, Any], camera_id: str) -> None:
    """通过切换相机默认标记在内存 3D 配置中激活指定预览视点。

    Args: twin, camera_id。
    """
    target = camera_id.strip()
    if not target:
        return
    raw_cameras = twin.get("cameras")
    if not isinstance(raw_cameras, list):
        return
    entries: list[tuple[dict[str, Any], str]] = []
    for index, raw_camera in enumerate(cast(list[object], raw_cameras)):
        if isinstance(raw_camera, dict):
            camera = cast(dict[str, Any], raw_camera)
            entries.append((camera, _resolved_camera_id(camera, index)))
    if not any(resolved_id == target for _, resolved_id in entries):
        return
    for camera, resolved_id in entries:
        camera["isDefault"] = resolved_id == target


def _override_twin3d_effects(
    twin: dict[str, Any], effect_states: dict[str, JsonValue]
) -> None:
    """将模拟模型特效变量覆盖到内存 3D 配置节点上。

    Args: twin, effect_states。
    """
    model = twin.setdefault("model", {})
    if not isinstance(model, dict):
        return
    effect = cast(dict[str, Any], model).setdefault("effect", {})
    if not isinstance(effect, dict):
        return
    variables = cast(dict[str, Any], effect).get("variables")
    if not isinstance(variables, list):
        return
    for raw_var in cast(list[object], variables):
        if not isinstance(raw_var, dict):
            continue
        var = cast(dict[str, Any], raw_var)
        vkey = str(var.get("key") or "")
        if vkey in effect_states:
            var["mode"] = "static"
            var["staticValue"] = effect_states[vkey]


def apply_twin3d_preview_overrides(
    document: dict[str, JsonValue], twin3d: Twin3dPreviewOptions | None
) -> dict[str, JsonValue]:
    """在内存文档副本上应用 3D 预览相机与模拟特效变量，不修改持久数据。

    Args: document, twin3d。
    """
    if twin3d is None:
        return document
    copied = deepcopy(document)
    raw_nodes = copied.get("nodes")
    if not isinstance(raw_nodes, list):
        return copied
    target_id = str(twin3d.node_id) if twin3d.node_id is not None else None
    for raw_node in cast(list[object], raw_nodes):
        if not isinstance(raw_node, dict):
            continue
        node = cast(dict[str, Any], raw_node)
        if node.get("module_type") != "twin-view":
            continue
        if target_id is not None and str(node.get("id") or "") != target_id:
            continue
        config = node.get("config_json")
        raw_twin = (
            cast(dict[str, Any], config).get("twin")
            if isinstance(config, dict)
            else None
        )
        if not isinstance(raw_twin, dict):
            continue
        twin = cast(dict[str, Any], raw_twin)
        if twin3d.camera_id:
            _override_twin3d_camera(twin, twin3d.camera_id)
        if twin3d.effect_states:
            _override_twin3d_effects(twin, twin3d.effect_states)
    return copied


async def render(
    document: dict[str, JsonValue],
    view: View,
    edge: str,
    options: Preview | None = None,
) -> list[dict[str, object]]:
    """将当前版本转为 MCP 图像内容与扩展诊断载荷。

    Args: document, view, edge, options。
    """
    width, height = _dimensions(document, view)
    effective_doc = apply_twin3d_preview_overrides(
        document, options.twin3d if options else None
    )
    payload = json.dumps(
        {
            "document": effective_doc,
            "width": width,
            "height": height,
            "edge": edge,
            "stageOnly": view == "design",
            "fixedClockIso": options.fixed_clock_iso if options else None,
            "sampleValues": (
                options.sample_values
                if options and options.sample_values
                else None
            ),
            "interactions": (
                [step.model_dump(mode="json") for step in options.interactions]
                if options and options.interactions
                else None
            ),
            "captureInteractionScreenshots": bool(
                options and options.should_capture_step_screenshots
            ),
            "twin3d": (
                options.twin3d.model_dump(mode="json", by_alias=True)
                if options and options.twin3d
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
    allow_models = bool(
        options and options.twin3d and options.twin3d.should_allow_model_assets
    )
    return _image_result(
        output,
        options,
        _caption(
            document,
            width,
            height,
            has_samples=has_samples,
            has_model_assets=allow_models,
        ),
    )


def _image_result(
    output: bytes, options: Preview | None, label: str
) -> list[dict[str, object]]:
    """校验渲染输出并组装 MCP 图像与诊断响应内容。

    Args: output, options, label。
    """
    packet = json.loads(output)
    if not isinstance(packet, dict):
        raise ValueError("浏览器未返回有效渲染结果")
    typed = cast(dict[str, Any], packet)
    if typed.get("error"):
        raise ValueError(str(typed["error"]))
    raw_png = typed.get("png")
    if not isinstance(raw_png, str):
        raise ValueError("浏览器未返回 PNG")
    png = base64.b64decode(raw_png, validate=True)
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
    if options is not None:
        raw_visual = typed.get("visual")
        diagnostics: dict[str, object] = (
            dict(cast(dict[str, object], raw_visual))
            if isinstance(raw_visual, dict)
            else {}
        )
        if isinstance(diagnostics.get("clip"), dict):
            content[0]["text"] = (
                label + " 已按目标可见边界裁切；像素尺寸见 visual.clip。"
            )
        if isinstance(typed.get("interactions"), list):
            diagnostics["interactions"] = typed["interactions"]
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
    has_model_assets: bool = False,
) -> str:
    """说明来源、基础版本、画面限制与可访问的页面。

    Args: document, width, height, has_samples, has_model_assets。
    """
    model_note = (
        "已显式放行同源受控测试 3D 模型资源"
        if has_model_assets
        else "三维模型未加载"
    )
    mode_note = (
        f"含模拟点位样本预览（未连接实时流）；台账查询、{model_note}且站外资源未加载。"
        if has_samples
        else f"静态配置预览：实时值、台账查询、{model_note}且站外资源未加载。"
    )
    version = document.get("row_version")
    label = (
        f"来源 saved_document · 基础版本 {version} · {width}×{height}。"
        f"{mode_note}"
    )
    if dashboard_id := document.get("id"):
        url = f"/ai/dashboards/{dashboard_id}"
        label += f" 查看 {url} ，编辑 {url}/edit 。"
    return label
