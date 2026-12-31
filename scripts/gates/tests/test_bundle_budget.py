"""构建产物部署路径、首屏包体预算及缺失资源诊断的契约测试。"""

import gzip
from hashlib import shake_256
from pathlib import Path

import check_bundle_budget as gate
import pytest

import _report


@pytest.fixture
def dist(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """在临时目录提供与生产产物一致的布局。

    Args: tmp_path, monkeypatch。
    """
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    monkeypatch.setattr(gate, "DIST", root)
    monkeypatch.setattr(gate, "INDEX", root / "index.html")
    monkeypatch.setattr(_report, "ROOT", tmp_path)
    return root


def _index(dist: Path, html: str) -> None:
    """写入构建入口。Args: dist, html。"""
    (dist / "index.html").write_text(html, encoding="utf-8")


def _gate() -> int:
    """执行生产命令使用的检查集合。"""
    return gate.main("首屏包体检查", gate.CHECKS)


def test_counts_local_entry_preload_and_styles_in_deployed_html(
    dist: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """验证部署 HTML 中的入口、预加载与样式资源计入首屏预算。

    Args: dist, capsys。
    """
    contents = {
        "entry.js": shake_256(b"entry").digest(8 * 1024),
        "shared.js": shake_256(b"shared").digest(16 * 1024),
        "theme.css": shake_256(b"style").digest(6 * 1024),
    }
    for name, data in contents.items():
        (dist / "assets" / name).write_bytes(data)
    _index(
        dist,
        '<script type="module" src="/ai/assets/entry.js"></script>'
        '<link href="/ai/assets/shared.js?build=v1" rel="modulepreload">'
        '<link rel="stylesheet" href="/ai/assets/theme.css#style">',
    )
    expected_js = (
        sum(
            len(gzip.compress(contents[name]))
            for name in ("entry.js", "shared.js")
        )
        / 1024
    )
    expected_css = len(gzip.compress(contents["theme.css"])) / 1024

    assert _gate() == 0
    assert (
        f"首屏 JS {expected_js:.1f} KB / 300 KB，"
        f"CSS {expected_css:.1f} KB / 100 KB"
    ) in capsys.readouterr().out


@pytest.mark.parametrize(
    ("href", "size_kb", "kind"),
    [("entry.js", 320, "JS"), ("theme.css", 110, "CSS")],
)
def test_rejects_oversized_asset_under_deployment_base(
    dist: Path,
    capsys: pytest.CaptureFixture[str],
    href: str,
    size_kb: int,
    kind: str,
) -> None:
    """验证部署路径下超预算的静态资源会被阻断。

    Args: dist, capsys, href, size_kb, kind。
    """
    (dist / "assets" / "entry.js").write_text("void 0", encoding="utf-8")
    (dist / "assets" / "theme.css").touch()
    (dist / "assets" / href).write_bytes(
        shake_256(b"bundle").digest(size_kb * 1024)
    )
    _index(
        dist,
        '<script src="/ai/assets/entry.js"></script>'
        '<link rel="stylesheet" href="/ai/assets/theme.css">',
    )

    assert _gate() != 0
    assert f"首屏 {kind} 超出预算" in capsys.readouterr().err


@pytest.mark.parametrize(
    "reference",
    [
        '<script src="/ai/assets/missing.js"></script>',
        '<link rel="modulepreload" href="/ai/assets/missing.js">',
        '<link rel="stylesheet" href="/ai/assets/missing.js">',
    ],
    ids=("script", "preload", "stylesheet"),
)
def test_rejects_missing_referenced_local_asset(
    dist: Path, capsys: pytest.CaptureFixture[str], reference: str
) -> None:
    """验证被 HTML 引用的缺失本地资源会触发失败。

    Args: dist, capsys, reference。
    """
    (dist / "assets" / "entry.js").touch()
    _index(dist, '<script src="/assets/entry.js"></script>' + reference)

    assert _gate() != 0
    assert "assets/missing.js" in capsys.readouterr().err


def test_existing_preload_does_not_replace_local_entry(
    dist: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """验证仅存在预加载资源时不能替代首屏入口脚本。

    Args: dist, capsys。
    """
    (dist / "assets" / "shared.js").touch()
    _index(dist, '<link rel="modulepreload" href="./assets/shared.js">')

    assert _gate() != 0
    assert "缺少首屏入口脚本" in capsys.readouterr().err


def test_accepts_root_and_relative_paths_with_external_references(
    dist: Path,
) -> None:
    """验证根路径、相对路径及外部引用并存时可通过检查。

    Args: dist。
    """
    for name in ("entry.js", "shared.js", "theme.css"):
        (dist / "assets" / name).touch()
    _index(
        dist,
        '<script src="/assets/entry.js"></script>'
        '<link rel="modulepreload" href="./assets/shared.js">'
        '<link rel="stylesheet" href="assets/theme.css">'
        '<link rel="preload" href="/unrelated.woff2" as="font">'
        '<script src="https://cdn.example.test/browser.js"></script>'
        '<link rel="stylesheet" href="//cdn.example.test/theme.css">',
    )

    assert _gate() == 0


@pytest.mark.usefixtures("dist")
def test_missing_html_fails(capsys: pytest.CaptureFixture[str]) -> None:
    """验证缺少入口 HTML 产物时会报错退出。

    Args: capsys。
    """
    assert _gate() != 0
    assert "缺少构建产物" in capsys.readouterr().err
