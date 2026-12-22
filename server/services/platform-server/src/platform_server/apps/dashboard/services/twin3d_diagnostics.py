"""提供与前端 @dt/twin-config 同口径的 3D 孪生子文档语义诊断（DT-15）。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, cast

from platform_server.apps.dashboard.schemas.twin3d_ops import Twin3dIssueOut

_MAX_ASSEMBLY_DEPTH = 4  # 部件父子装配建议最大深度
_MIN_FLOW_STOPS = 2  # 能量流有效锚点最少数量
_MIN_ROAM_STOPS = 2  # 漫游轨迹可用视点最少数量
_RANGE_PANEL_KINDS = frozenset({"bar", "gauge"})  # 需要量程区间的面板字段类型
_ENTITY_ID_SECTIONS = (  # 需检查重复 id 的 3D 顶层实体节
    "parts",
    "anchors",
    "cameras",
    "panels",
    "arrows",
    "flows",
)


def _dict_items(raw: object) -> list[dict[str, Any]]:
    """从未知 JSON 字段安全提取字典条目列表。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [
        cast(dict[str, Any], item)
        for item in cast(list[object], raw)
        if isinstance(item, dict)
    ]


def _dict_of(raw: object) -> dict[str, Any]:
    """将未知 JSON 字段安全规整为字典。Args: raw。"""
    return cast(dict[str, Any], raw) if isinstance(raw, dict) else {}


def _str_list(raw: object) -> list[str]:
    """将未知 JSON 字段安全规整为字符串列表。Args: raw。"""
    if not isinstance(raw, list):
        return []
    return [item for item in cast(list[object], raw) if isinstance(item, str)]


def _duplicate_ids(
    section: str, items: Sequence[Mapping[str, Any]], *, id_key: str = "id"
) -> list[Twin3dIssueOut]:
    """检测单个实体列表中的重复标识。Args: section, items, id_key。"""
    seen: set[str] = set()
    issues: list[Twin3dIssueOut] = []
    for index, item in enumerate(items):
        eid = str(item.get(id_key) or "")
        if not eid:
            continue
        if eid in seen:
            issues.append(
                Twin3dIssueOut(
                    kind="duplicate-id",
                    entity_id=eid,
                    path=f"{section}[{index}].{id_key}",
                    detail=f"标识 {eid} 重复出现，实时值绑定与重排会产生歧义",
                )
            )
        seen.add(eid)
    return issues


def _duplicate_field_keys(twin: Mapping[str, Any]) -> list[Twin3dIssueOut]:
    """检测信息牌字段与部件详情字段内的重复 key。Args: twin。"""
    issues: list[Twin3dIssueOut] = []
    for index, panel in enumerate(_dict_items(twin.get("panels"))):
        pid = str(panel.get("id") or "")
        _collect_dup_keys(
            _dict_items(panel.get("fields")),
            pid,
            f"panels[{index}].fields",
            issues,
        )
    for index, part in enumerate(_dict_items(twin.get("parts"))):
        pid = str(part.get("id") or "")
        detail = _dict_of(part.get("detail"))
        _collect_dup_keys(
            _dict_items(detail.get("fields")),
            pid,
            f"parts[{index}].detail.fields",
            issues,
        )
    return issues


def _collect_dup_keys(
    fields: Sequence[Mapping[str, Any]],
    entity_id: str,
    path_prefix: str,
    issues: list[Twin3dIssueOut],
) -> None:
    """在单组字段列表中收集重复的字段 key。

    Args: fields, entity_id, path_prefix, issues。
    """
    seen: set[str] = set()
    for slot_index, fld in enumerate(fields):
        fkey = str(fld.get("key") or "")
        if not fkey:
            continue
        if fkey in seen:
            issues.append(
                Twin3dIssueOut(
                    kind="duplicate-field-key",
                    entity_id=entity_id,
                    path=f"{path_prefix}[{slot_index}].key",
                    detail=f"字段 key「{fkey}」重复，两个字段会共享同一读数",
                )
            )
        seen.add(fkey)


def _check_part_hierarchy(
    parts: Sequence[Mapping[str, Any]],
    camera_ids: set[str],
    panel_ids: set[str],
) -> list[Twin3dIssueOut]:
    """检查部件上级引用悬空、成环、过深及点击视点与染色档位问题。

    Args: parts, camera_ids, panel_ids。
    """
    issues: list[Twin3dIssueOut] = []
    parent_map = {
        str(part.get("id") or ""): str(part.get("parentId") or "")
        for part in parts
        if part.get("id")
    }
    for index, part in enumerate(parts):
        pid = str(part.get("id") or "")
        parent_id = str(part.get("parentId") or "")
        if parent_id and parent_id not in parent_map:
            issues.append(
                Twin3dIssueOut(
                    kind="dangling-part-parent",
                    entity_id=pid,
                    path=f"parts[{index}].parentId",
                    detail=f"找不到上级部件 {parent_id}",
                )
            )
        elif parent_id:
            _check_parent_chain(pid, index, parent_map, issues)
        _check_part_refs_and_tint(
            part, pid, index, camera_ids, panel_ids, issues
        )
    return issues


def _check_parent_chain(
    part_id: str,
    index: int,
    parent_map: Mapping[str, str],
    issues: list[Twin3dIssueOut],
) -> None:
    """沿部件上级链检查循环引用与装配层级深度。

    Args: part_id, index, parent_map, issues。
    """
    visited: set[str] = {part_id}
    current = parent_map.get(part_id, "")
    depth = 0
    while current:
        if current in visited:
            issues.append(
                Twin3dIssueOut(
                    kind="part-parent-cycle",
                    entity_id=part_id,
                    path=f"parts[{index}].parentId",
                    detail="部件上级指向自身或构成循环引用",
                )
            )
            return
        visited.add(current)
        depth += 1
        current = parent_map.get(current, "")
    if depth > _MAX_ASSEMBLY_DEPTH:
        issues.append(
            Twin3dIssueOut(
                kind="part-parent-too-deep",
                entity_id=part_id,
                path=f"parts[{index}].parentId",
                detail=f"部件装配深度为 {depth} 层，超过建议上限",
            )
        )


def _check_part_refs_and_tint(
    part: Mapping[str, Any],
    part_id: str,
    index: int,
    camera_ids: set[str],
    panel_ids: set[str],
    issues: list[Twin3dIssueOut],
) -> None:
    """检查单个部件的视点引用、详情外观引用与分档染色合法性。

    Args: part, part_id, index, camera_ids, panel_ids, issues。
    """
    click = _dict_of(part.get("click"))
    cam_id = str(click.get("cameraId") or "")
    if (
        click.get("viewSource") == "camera"
        and cam_id
        and cam_id not in camera_ids
    ):
        issues.append(
            Twin3dIssueOut(
                kind="dangling-part-camera",
                entity_id=part_id,
                path=f"parts[{index}].click.cameraId",
                detail=f"找不到预设视点 {cam_id}",
            )
        )
    detail = _dict_of(part.get("detail"))
    style_panel_id = str(detail.get("stylePanelId") or "")
    if (
        not detail.get("tableLayout")
        and style_panel_id
        and style_panel_id not in panel_ids
    ):
        issues.append(
            Twin3dIssueOut(
                kind="dangling-panel-style",
                entity_id=part_id,
                path=f"parts[{index}].detail.stylePanelId",
                detail=f"外观来源信息牌 {style_panel_id} 已不存在",
            )
        )
    tint = _dict_of(part.get("tint"))
    if tint.get("mode") == "stops":
        stops = _dict_items(tint.get("stops"))
        if not stops:
            issues.append(
                Twin3dIssueOut(
                    kind="tint-no-stops",
                    entity_id=part_id,
                    path=f"parts[{index}].tint.stops",
                    detail="分档染色未配置任何档位",
                )
            )
        for slot_index, stop in enumerate(stops):
            low = stop.get("from")
            high = stop.get("to")
            if (
                stop.get("match") == "range"
                and isinstance(low, (int, float))
                and isinstance(high, (int, float))
                and low >= high
            ):
                issues.append(
                    Twin3dIssueOut(
                        kind="tint-empty-range",
                        entity_id=part_id,
                        path=f"parts[{index}].tint.stops[{slot_index}]",
                        detail=f"染色区间 [{low}, {high}) 为空",
                    )
                )


def _check_refs_and_flows(
    twin: Mapping[str, Any],
    camera_ids: set[str],
    anchor_ids: set[str],
    part_ids: set[str],
) -> list[Twin3dIssueOut]:
    """检查视点列表、锚点、信息牌、能量流与漫游轨迹中的失效引用。

    Args: twin, camera_ids, anchor_ids, part_ids。
    """
    issues: list[Twin3dIssueOut] = []
    viewpoints = _dict_of(twin.get("viewpoints"))
    for index, cam_id in enumerate(_str_list(viewpoints.get("items"))):
        if cam_id not in camera_ids:
            issues.append(
                Twin3dIssueOut(
                    kind="dangling-camera",
                    entity_id=cam_id,
                    path=f"viewpoints.items[{index}]",
                    detail=f"视点切换条找不到视点 {cam_id}",
                )
            )
    roam = _dict_of(twin.get("roamTour"))
    roam_items = _str_list(roam.get("items"))
    for index, cam_id in enumerate(roam_items):
        if cam_id not in camera_ids:
            issues.append(
                Twin3dIssueOut(
                    kind="dangling-camera",
                    entity_id=cam_id,
                    path=f"roamTour.items[{index}]",
                    detail=f"漫游轨迹找不到视点 {cam_id}",
                )
            )
    if (
        roam.get("enabled")
        and sum(cam_id in camera_ids for cam_id in roam_items) < _MIN_ROAM_STOPS
    ):
        issues.append(
            Twin3dIssueOut(
                kind="roam-too-short",
                entity_id="roamTour",
                path="roamTour.items",
                detail="已启用漫游但可用视点不足两个",
            )
        )
    for index, anchor in enumerate(_dict_items(twin.get("anchors"))):
        detail_part = str(anchor.get("detailPartId") or "")
        if detail_part and detail_part not in part_ids:
            issues.append(
                Twin3dIssueOut(
                    kind="dangling-anchor-detail",
                    entity_id=str(anchor.get("id") or ""),
                    path=f"anchors[{index}].detailPartId",
                    detail=f"锚点引用的详情部件 {detail_part} 已不存在",
                )
            )
    _check_panel_and_flow_issues(twin, camera_ids, anchor_ids, issues)
    return issues


def _check_panel_and_flow_issues(
    twin: Mapping[str, Any],
    camera_ids: set[str],
    anchor_ids: set[str],
    issues: list[Twin3dIssueOut],
) -> None:
    """检查信息牌锚点/视点/量程与能量流锚点路径问题。

    Args: twin, camera_ids, anchor_ids, issues。
    """
    for index, panel in enumerate(_dict_items(twin.get("panels"))):
        pid = str(panel.get("id") or "")
        anchor_id = str(panel.get("anchorId") or "")
        if anchor_id and anchor_id not in anchor_ids:
            issues.append(
                Twin3dIssueOut(
                    kind="dangling-anchor",
                    entity_id=pid,
                    path=f"panels[{index}].anchorId",
                    detail=f"信息牌找不到锚点 {anchor_id}",
                )
            )
        for cam_index, cam_id in enumerate(_str_list(panel.get("cameraIds"))):
            if cam_id not in camera_ids:
                issues.append(
                    Twin3dIssueOut(
                        kind="dangling-camera",
                        entity_id=pid,
                        path=f"panels[{index}].cameraIds[{cam_index}]",
                        detail=f"信息牌引用的视点 {cam_id} 已不存在",
                    )
                )
        for slot_index, fld in enumerate(_dict_items(panel.get("fields"))):
            low = fld.get("min")
            high = fld.get("max")
            if (
                str(fld.get("kind") or "") in _RANGE_PANEL_KINDS
                and isinstance(low, (int, float))
                and isinstance(high, (int, float))
                and high <= low
            ):
                issues.append(
                    Twin3dIssueOut(
                        kind="panel-empty-range",
                        entity_id=pid,
                        path=f"panels[{index}].fields[{slot_index}].max",
                        detail=f"信息牌量程上限 {high} 不大于下限 {low}",
                    )
                )
    for index, flow in enumerate(_dict_items(twin.get("flows"))):
        fid = str(flow.get("id") or "")
        stops = _str_list(flow.get("pathAnchors"))
        valid_stops = 0
        previous_stop: str | None = None
        for slot_index, aid in enumerate(stops):
            if aid not in anchor_ids:
                issues.append(
                    Twin3dIssueOut(
                        kind="dangling-anchor",
                        entity_id=fid,
                        path=f"flows[{index}].pathAnchors[{slot_index}]",
                        detail=f"能量流找不到锚点 {aid}",
                    )
                )
            elif aid != previous_stop:
                valid_stops += 1
                previous_stop = aid
        if valid_stops < _MIN_FLOW_STOPS:
            issues.append(
                Twin3dIssueOut(
                    kind="flow-too-short",
                    entity_id=fid,
                    path=f"flows[{index}].pathAnchors",
                    detail="能量流可解析路径点不足两个",
                )
            )


def _check_model_effect_issues(twin: Mapping[str, Any]) -> list[Twin3dIssueOut]:
    """检查模型特效启用状态、特效方案编号与变量键唯一性。Args: twin。"""
    model = _dict_of(twin.get("model"))
    asset = str(model.get("asset") or "")
    effect = _dict_of(model.get("effect"))
    enabled = bool(effect.get("enabled"))
    effect_id = str(effect.get("effectId") or "")
    variables = _dict_items(effect.get("variables"))
    issues: list[Twin3dIssueOut] = []
    if not asset and (enabled or effect_id or variables):
        issues.append(
            Twin3dIssueOut(
                kind="model-effect-orphan",
                entity_id="model",
                path="model.effect",
                detail="尚未选择三维模型，但保留了旧模型特效配置",
            )
        )
        return issues
    if enabled and not effect_id:
        issues.append(
            Twin3dIssueOut(
                kind="model-effect-missing-id",
                entity_id="model",
                path="model.effect.effectId",
                detail="已启用模型特效但尚未指定 effectId",
            )
        )
    if not effect_id and variables:
        issues.append(
            Twin3dIssueOut(
                kind="model-effect-orphan-vars",
                entity_id="model",
                path="model.effect.variables",
                detail=f"未选择特效方案但残留 {len(variables)} 条变量映射",
            )
        )
    seen: set[str] = set()
    for index, var in enumerate(variables):
        vkey = str(var.get("key") or "")
        if vkey and vkey in seen:
            issues.append(
                Twin3dIssueOut(
                    kind="model-effect-duplicate-var",
                    entity_id="model",
                    path=f"model.effect.variables[{index}].key",
                    detail=f"模型特效变量「{vkey}」重复",
                )
            )
        if vkey:
            seen.add(vkey)
    return issues


def collect_twin3d_issues(twin: Mapping[str, Any]) -> list[Twin3dIssueOut]:
    """汇总 3D 孪生子文档中的全部重复标识、失效引用与区间异常。Args: twin。"""
    parts = _dict_items(twin.get("parts"))
    cameras = _dict_items(twin.get("cameras"))
    anchors = _dict_items(twin.get("anchors"))
    panels = _dict_items(twin.get("panels"))
    camera_ids = {
        str(item.get("id") or "") for item in cameras if item.get("id")
    }
    anchor_ids = {
        str(item.get("id") or "") for item in anchors if item.get("id")
    }
    part_ids = {str(item.get("id") or "") for item in parts if item.get("id")}
    panel_ids = {str(item.get("id") or "") for item in panels if item.get("id")}
    issues: list[Twin3dIssueOut] = []
    for section in _ENTITY_ID_SECTIONS:
        issues.extend(_duplicate_ids(section, _dict_items(twin.get(section))))
    issues.extend(_duplicate_field_keys(twin))
    issues.extend(_check_refs_and_flows(twin, camera_ids, anchor_ids, part_ids))
    issues.extend(_check_part_hierarchy(parts, camera_ids, panel_ids))
    issues.extend(_check_model_effect_issues(twin))
    return issues
