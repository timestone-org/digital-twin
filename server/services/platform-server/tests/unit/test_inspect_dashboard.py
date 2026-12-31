"""验证 DT-03 内部文本重叠、裁字、越界、重复设备检测与合法底图叠放区分。"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

_INSPECT_SCRIPT = (
    Path(__file__).resolve().parents[2] / "nodetools" / "inspect-dashboard.mjs"
)  # 视觉诊断脚本路径


def _run_inspect(payload: dict[str, object]) -> dict[str, Any]:
    """在 Node 进程中构造受控 DOM 矩形环境并执行 inspect 函数。

    Args: payload。
    """
    runner = r"""
import { inspect } from %SCRIPT%;
import { text } from 'node:stream/consumers';

const spec = JSON.parse(await text(process.stdin));

function makeRect(r) {
  return {
    left: r.x,
    top: r.y,
    right: r.x + r.w,
    bottom: r.y + r.h,
    width: r.w,
    height: r.h,
    x: r.x,
    y: r.y,
  };
}

class FakeHTMLElement {
  constructor(def, parent = null) {
    this.tagName = (def.tag || 'DIV').toUpperCase();
    this.dataset = { ...(def.dataset || {}) };
    this.attrs = { ...(def.attrs || {}) };
    this.classes = new Set(def.classes || []);
    this.styleMap = {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      overflowX: 'visible',
      overflowY: 'visible',
      ...(def.css || {}),
    };
    this._rect = makeRect(def.rect || { x: 0, y: 0, w: 0, h: 0 });
    this._textRect = def.textRect ? makeRect(def.textRect) : this._rect;
    this.scrollWidth = def.scrollWidth ?? this._rect.width;
    this.clientWidth = def.clientWidth ?? this._rect.width;
    this.scrollHeight = def.scrollHeight ?? this._rect.height;
    this.clientHeight = def.clientHeight ?? this._rect.height;
    this._ownText = def.text || '';
    this.parentElement = parent;
    this.children = (def.children || []).map(c =>
      c.isSvg ? new FakeSVGElement(c, this) : new FakeHTMLElement(c, this)
    );
  }
  get textContent() {
    return this._ownText + this.children.map(c => c.textContent).join('');
  }
  getBoundingClientRect() {
    return this._rect;
  }
  getAttribute(name) {
    if (name in this.attrs) return this.attrs[name];
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      return this.dataset[camel] ?? null;
    }
    return null;
  }
  matches(sel) {
    if (sel === '*') return true;
    if (sel === '.t2-stage') return this.classes.has('t2-stage');
    if (sel === '[data-test="public-stage"]') {
      return this.getAttribute('data-test') === 'public-stage';
    }
    if (sel === '[data-dashboard-node-id]') {
      return Boolean(this.dataset.dashboardNodeId);
    }
    if (sel === '[data-test="node"][data-id]') {
      return (
        this.getAttribute('data-test') === 'node' &&
        this.getAttribute('data-id') !== null
      );
    }
    if (sel === '[data-prim-id]') {
      return this.getAttribute('data-prim-id') !== null;
    }
    return false;
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.matches(sel)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

class FakeImage extends FakeHTMLElement {}
class FakeSVGElement extends FakeHTMLElement {}

globalThis.HTMLElement = FakeHTMLElement;
globalThis.HTMLImageElement = FakeImage;
globalThis.SVGElement = FakeSVGElement;
globalThis.innerWidth = spec.viewport?.w ?? 1920;
globalThis.innerHeight = spec.viewport?.h ?? 1080;
globalThis.getComputedStyle = el => el.styleMap;

const root = new FakeHTMLElement(spec.stage);
globalThis.document = {
  querySelector: sel => (root.matches(sel) ? root : root.querySelector(sel)),
  elementFromPoint: () => null,
  createRange: () => {
    let target = null;
    return {
      selectNodeContents: el => { target = el; },
      getBoundingClientRect: () => target._textRect,
    };
  },
};

const result = inspect(spec.input);
process.stdout.write(JSON.stringify(result));
""".replace("%SCRIPT%", json.dumps(_INSPECT_SCRIPT.as_uri()))
    node_bin = shutil.which("node")
    assert node_bin is not None
    completed = subprocess.run(  # noqa: S603
        [node_bin, "--input-type=module", "-e", runner],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(completed.stdout)


def _stage_with_devices(
    devices: list[dict[str, Any]],
    *,
    viewport_w: int = 1920,
    viewport_h: int = 1080,
) -> dict[str, Any]:
    """构造包含单个 2D 孪生模块的测试舞台结构。

    Args: devices, viewport_w, viewport_h。
    """
    return {
        "attrs": {"data-test": "public-stage"},
        "rect": {"x": 0, "y": 0, "w": viewport_w, "h": viewport_h},
        "children": [
            {
                "dataset": {"dashboardNodeId": "mod-twin2d"},
                "rect": {
                    "x": 20,
                    "y": 20,
                    "w": viewport_w - 40,
                    "h": viewport_h - 40,
                },
                "children": [
                    {
                        "classes": ["t2-stage"],
                        "rect": {
                            "x": 20,
                            "y": 20,
                            "w": viewport_w - 40,
                            "h": viewport_h - 40,
                        },
                        "children": devices,
                    }
                ],
            }
        ],
    }


@pytest.mark.parametrize(
    ("vw", "vh"),
    [(1280, 720), (1920, 1080), (3840, 2160)],
    ids=["720p", "1080p", "4k"],
)
def test_dt03_detects_overlapping_labels_and_clears_when_restored(
    vw: int, vh: int
) -> None:
    """验证三档视口下重叠文本均报错、恢复布局且含底图/装饰层时零误报。

    Args: vw, vh。
    """
    overlapping_device = {
        "attrs": {
            "data-test": "node",
            "data-id": "b1",
            "data-status": "normal",
        },
        "rect": {"x": 100, "y": 100, "w": 220, "h": 140},
        "children": [
            {
                "attrs": {"data-prim-id": "p_bg_box"},
                "rect": {"x": 100, "y": 100, "w": 220, "h": 140},
                "text": "",
            },
            {
                "attrs": {"data-prim-id": "p_deco_svg"},
                "isSvg": True,
                "rect": {"x": 110, "y": 110, "w": 80, "h": 80},
                "text": "svg",
            },
            {
                "attrs": {"data-prim-id": "p_pressure_lbl"},
                "rect": {"x": 244, "y": 151, "w": 64, "h": 18},
                "text": "产汽压力",
            },
            {
                "attrs": {"data-prim-id": "p_flow_lbl"},
                "rect": {"x": 244, "y": 151, "w": 64, "h": 18},
                "text": "瞬时流量",
            },
        ],
    }
    res_bad = _run_inspect(
        {
            "viewport": {"w": vw, "h": vh},
            "stage": _stage_with_devices(
                [overlapping_device], viewport_w=vw, viewport_h=vh
            ),
            "input": {
                "diagnostics": True,
                "focus_node_id": None,
                "intentional_overlaps": [],
            },
        }
    )
    overlaps = [
        item
        for item in res_bad["issues"]
        if item["code"] == "internal_text_overlap"
    ]
    assert len(overlaps) == 1
    assert overlaps[0]["module_node_id"] == "mod-twin2d"
    assert overlaps[0]["device_id"] == "b1"
    assert {overlaps[0]["prim_id"], overlaps[0]["other_prim_id"]} == {
        "p_pressure_lbl",
        "p_flow_lbl",
    }
    assert overlaps[0]["overlap_px"] == {"width": 64, "height": 18}

    restored_device = json.loads(json.dumps(overlapping_device))
    restored_device["children"][3]["rect"]["y"] = 185
    res_ok = _run_inspect(
        {
            "viewport": {"w": vw, "h": vh},
            "stage": _stage_with_devices(
                [restored_device], viewport_w=vw, viewport_h=vh
            ),
            "input": {
                "diagnostics": True,
                "focus_node_id": None,
                "intentional_overlaps": [],
            },
        }
    )
    assert res_ok["issue_count"] == 0


def test_dt03_detects_label_value_overlap_clipping_bounds_and_duplicates() -> (
    None
):
    """验证标签数值交叠、裁字、设备与图元越界、重复设备及隐藏态豁免。"""
    devices = [
        {
            "attrs": {
                "data-test": "node",
                "data-id": "b1",
                "data-status": "normal",
            },
            "rect": {"x": 100, "y": 100, "w": 220, "h": 140},
            "children": [
                {
                    "attrs": {"data-prim-id": "p_lbl"},
                    "rect": {"x": 120, "y": 140, "w": 70, "h": 18},
                    "text": "产汽压力",
                },
                {
                    "attrs": {"data-prim-id": "p_val"},
                    "rect": {"x": 175, "y": 140, "w": 90, "h": 18},
                    "text": "12345.678 MPa",
                    "css": {"overflowX": "hidden"},
                    "scrollWidth": 130,
                    "clientWidth": 90,
                },
            ],
        },
        {
            "attrs": {
                "data-test": "node",
                "data-id": "b1",
                "data-status": "normal",
            },
            "rect": {"x": 1800, "y": 100, "w": 220, "h": 140},
            "children": [
                {
                    "attrs": {"data-prim-id": "p_long"},
                    "rect": {"x": 1880, "y": 150, "w": 120, "h": 18},
                    "textRect": {"x": 1880, "y": 150, "w": 180, "h": 18},
                    "text": "超长超出设备边界文本",
                }
            ],
        },
        {
            "attrs": {
                "data-test": "node",
                "data-id": "b_hidden",
                "data-status": "hidden",
            },
            "rect": {"x": 100, "y": 100, "w": 220, "h": 140},
            "children": [
                {
                    "attrs": {"data-prim-id": "p_h1"},
                    "rect": {"x": 120, "y": 140, "w": 70, "h": 18},
                    "text": "隐藏文本A",
                },
                {
                    "attrs": {"data-prim-id": "p_h2"},
                    "rect": {"x": 120, "y": 140, "w": 70, "h": 18},
                    "text": "隐藏文本B",
                },
            ],
        },
    ]
    report = _run_inspect(
        {
            "stage": _stage_with_devices(devices),
            "input": {
                "diagnostics": True,
                "focus_node_id": None,
                "intentional_overlaps": [],
            },
        }
    )
    codes = {item["code"] for item in report["issues"]}
    assert "internal_duplicate_device" in codes
    assert "internal_text_overlap" in codes
    assert "internal_text_overflow" in codes
    assert "internal_out_of_bounds" in codes
    assert "internal_prim_out_of_bounds" in codes
    assert all(item.get("device_id") != "b_hidden" for item in report["issues"])


def test_dt03_supports_focus_entity_crop_and_scoped_diagnostics() -> None:
    """验证支持按内部设备 ID 裁切画面并聚焦该设备的诊断结果。"""
    devices = [
        {
            "attrs": {
                "data-test": "node",
                "data-id": "b1",
                "data-status": "normal",
            },
            "rect": {"x": 100, "y": 120, "w": 200, "h": 130},
            "children": [
                {
                    "attrs": {"data-prim-id": "p1"},
                    "rect": {"x": 120, "y": 140, "w": 60, "h": 18},
                    "text": "标题1",
                }
            ],
        },
        {
            "attrs": {
                "data-test": "node",
                "data-id": "b2",
                "data-status": "normal",
            },
            "rect": {"x": 400, "y": 120, "w": 200, "h": 130},
            "children": [
                {
                    "attrs": {"data-prim-id": "p_a"},
                    "rect": {"x": 420, "y": 150, "w": 60, "h": 18},
                    "text": "甲",
                },
                {
                    "attrs": {"data-prim-id": "p_b"},
                    "rect": {"x": 420, "y": 150, "w": 60, "h": 18},
                    "text": "乙",
                },
            ],
        },
    ]
    res_b1 = _run_inspect(
        {
            "stage": _stage_with_devices(devices),
            "input": {
                "diagnostics": True,
                "focus_node_id": "mod-twin2d",
                "focus_entity_id": "b1",
                "intentional_overlaps": [],
            },
        }
    )
    assert res_b1["clip"] == {"x": 100, "y": 120, "width": 200, "height": 130}
    assert res_b1["issue_count"] == 0

    res_b2 = _run_inspect(
        {
            "stage": _stage_with_devices(devices),
            "input": {
                "diagnostics": True,
                "focus_node_id": "mod-twin2d",
                "focus_entity_id": "b2",
                "intentional_overlaps": [],
            },
        }
    )
    assert res_b2["clip"] == {"x": 400, "y": 120, "width": 200, "height": 130}
    assert res_b2["issue_count"] == 1
    assert res_b2["issues"][0]["device_id"] == "b2"
