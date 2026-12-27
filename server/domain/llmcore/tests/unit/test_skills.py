"""验证技能包加载、路由匹配、权限筛选与受限资源读取契约。"""

import json
from pathlib import Path
from typing import Any

import pytest
from langchain_core.messages import ToolMessage

from llmcore.skills import load_catalog
from llmcore.skills.access import resource_answer
from llmcore.skills.context import restored_from_messages, restored_messages
from llmcore.skills.loader import MAX_SKILL_CHARS, read_skill, read_text
from llmcore.skills.manifest import SkillInstructionsMissing, SkillManifest
from llmcore.skills.routing import compile_path, page_path
from llmcore.skills.tools import METADATA_SPECS
from llmcore.testing import asks
from llmcore.tools.execution import ToolExecutionError, ToolExecutor


def _package(root: Path) -> Path:
    """在临时目录中构造最小可用技能包及配置。

    Args: root。
    """
    directory = root / "library" / "test-skill"
    (directory / "references").mkdir(parents=True)
    (directory / "SKILL.md").write_text(
        "---\nname: test-skill\ndescription: Read the guide for this task.\n"
        "metadata:\n  author: example\n---\n\n"
        "Read references/guide.md before changing the result.\n"
    )
    (directory / "references/guide.md").write_text("one\ntwo\nthree\n")
    (root / "integrations.json").write_text(
        json.dumps(
            [
                {
                    "name": "test-skill",
                    "title": "Test",
                    "surface_kinds": ["chat"],
                    "required_codes": ["use"],
                }
            ]
        )
    )
    (root / "routes.json").write_text(
        json.dumps(
            {
                "routes": [
                    {
                        "paths": ["/docs/:id", "/help/**"],
                        "skills": ["test-skill"],
                    }
                ]
            }
        )
    )
    return directory


async def _unused(_name: str, _arguments: dict[str, Any]) -> object:
    """占位业务工具执行函数，断言不会被调用。

    Args: _name, _arguments。
    """
    raise AssertionError("metadata must not execute a business tool")


def test_hosts_supply_paths_prefixes_and_permission_scope(
    tmp_path: Path,
) -> None:
    """验证目录按路径前缀、路由模式与权限码筛选技能。

    Args: tmp_path。
    """
    _package(tmp_path)
    catalog = load_catalog(tmp_path, path_prefix="/app")
    for path in ("/app/docs/one?token=private", "/help/one/two"):
        assert [
            one.name for one in catalog.select("chat", path, frozenset({"use"}))
        ] == ["test-skill"]
        assert catalog.select("chat", path, frozenset()) == ()
    assert catalog.select("chat", "/docs/one/extra") == ()
    assert catalog.select("chat")[0].name == "test-skill"
    assert catalog.find("missing") is None


@pytest.mark.parametrize(
    "entry",
    [
        "not frontmatter",
        "---\nname: other\ndescription: test\n---\nbody",
        "---\nname: test-skill\n---\nbody",
        "---\nname: test-skill\ndescription: test\n---\n",
    ],
)
def test_invalid_packages_fail_before_requests(
    tmp_path: Path, entry: str
) -> None:
    """验证非法技能包定义在加载阶段即失败。

    Args: tmp_path, entry。
    """
    directory = _package(tmp_path)
    (directory / "SKILL.md").write_text(entry)
    with pytest.raises(ValueError, match=r"frontmatter|一致|元数据|正文"):
        load_catalog(tmp_path)


async def test_metadata_execution_reads_full_skills_and_bounded_resources(
    tmp_path: Path,
) -> None:
    """验证元数据工具支持加载技能、按界读取资源并拒绝越界路径。

    Args: tmp_path。
    """
    directory = _package(tmp_path)
    (directory / ".env").write_text("TEST_ONLY=private")
    skills = load_catalog(tmp_path).skills
    executor = ToolExecutor(
        METADATA_SPECS, skills, _unused, max_skill_chars=1000
    )
    loaded = await executor("skills.load", {"name": "test-skill"})
    assert loaded["resources"] == ["references/guide.md"]
    resource = await executor(
        "skills.read_resource",
        {"name": "test-skill", "path": "references/guide.md", "limit": 2},
    )
    assert (resource["content"], resource["next_line"]) == ("one\ntwo", 3)
    described = await executor("tools.describe", {"name": "skills.load"})
    assert described["input_schema"]["required"] == ["name"]
    with pytest.raises(ToolExecutionError, match="不存在"):
        await executor(
            "skills.read_resource", {"name": "test-skill", "path": "../.env"}
        )


async def test_skill_activation_cannot_silently_truncate_its_instructions(
    tmp_path: Path,
) -> None:
    """验证技能正文超出上下文预算时明确报错而非静默截断。

    Args: tmp_path。
    """
    _package(tmp_path)
    executor = ToolExecutor(
        METADATA_SPECS,
        load_catalog(tmp_path).skills,
        _unused,
        max_skill_chars=20,
    )
    with pytest.raises(ToolExecutionError, match="上下文预算"):
        await executor("skills.load", {"name": "test-skill"})


async def test_resource_limit_keeps_complete_lines_and_reports_continuation(
    tmp_path: Path,
) -> None:
    """验证资源读取按完整行截断并准确报告续读行号。

    Args: tmp_path。
    """
    _package(tmp_path)
    skills = load_catalog(tmp_path).skills
    result = await resource_answer(
        skills,
        {"name": "test-skill", "path": "references/guide.md"},
        max_chars=5,
    )
    assert (result["content"], result["has_more"], result["next_line"]) == (
        "one",
        True,
        2,
    )
    with pytest.raises(ValueError, match="单行"):
        await resource_answer(
            skills,
            {"name": "test-skill", "path": "references/guide.md"},
            max_chars=2,
        )


def test_restoration_uses_the_actual_visible_messages_after_character_fitting(
    tmp_path: Path,
) -> None:
    """验证技能恢复依据裁剪后的可见消息集合并受预算约束。

    Args: tmp_path。
    """
    _package(tmp_path)
    skills = load_catalog(tmp_path).skills
    messages = [
        asks("skills.load", "load", name="test-skill"),
        ToolMessage(
            content='{"ok":true,"instructions":"loaded"}', tool_call_id="load"
        ),
    ]
    assert restored_from_messages(messages, messages, skills) == []
    restored = restored_from_messages(messages, [], skills)
    assert "Read references/guide.md" in str(restored[0].content)
    bounded = restored_from_messages(messages, [], skills, max_chars=1)
    assert "skills.load" in str(bounded[0].content)
    assert "Read references/guide.md" not in str(bounded[0].content)


async def test_dynamic_budget_pages_complete_json_without_losing_lines(
    tmp_path: Path,
) -> None:
    """验证动态预算分页输出完整 JSON 且连续翻页不漏行。

    Args: tmp_path。
    """
    directory = _package(tmp_path)
    lines = [f"line {n}: " + "内容" * 30 for n in range(20)]
    (directory / "references/guide.md").write_text("\n".join(lines))
    executor = ToolExecutor(
        METADATA_SPECS, load_catalog(tmp_path).skills, _unused
    )
    received: list[str] = []
    start = 1
    while True:
        raw = await executor.run_with_budget(
            "skills.read_resource",
            {
                "name": "test-skill",
                "path": "references/guide.md",
                "start_line": start,
            },
            450,
        )
        assert len(raw) <= 450
        page = json.loads(raw)
        received.extend(page["content"].splitlines())
        assert page["end_line"] == len(received)
        if not page["has_more"]:
            assert page["next_line"] is None
            break
        assert page["next_line"] > start
        start = page["next_line"]
    assert received == lines
    with pytest.raises(ToolExecutionError, match="context_budget_exceeded"):
        await executor.run_with_budget(
            "skills.load", {"name": "test-skill"}, 100
        )
    with pytest.raises(ToolExecutionError, match="context_budget_exceeded"):
        await executor.run_with_budget(
            "tools.describe", {"name": "skills.load"}, 100
        )
    loaded = await executor.run_with_budget(
        "skills.load", {"name": "test-skill"}, 2000
    )
    assert json.loads(loaded)["name"] == "test-skill"
    described = await executor.run_with_budget(
        "tools.describe", {"name": "skills.load"}, 2000
    )
    assert json.loads(described)["name"] == "skills.load"
    (directory / "references/empty.md").write_text("")
    empty_skills = load_catalog(tmp_path).skills
    empty_executor = ToolExecutor(METADATA_SPECS, empty_skills, _unused)
    unbounded = await empty_executor("skills.load", {"name": "test-skill"})
    assert unbounded["name"] == "test-skill"
    empty_raw = await empty_executor.run_with_budget(
        "skills.read_resource",
        {"name": "test-skill", "path": "references/empty.md"},
        500,
    )
    assert json.loads(empty_raw)["content"] == ""
    with pytest.raises(ToolExecutionError, match="context_budget_exceeded"):
        await empty_executor.run_with_budget(
            "skills.read_resource",
            {"name": "test-skill", "path": "references/empty.md"},
            10,
        )
    empty_direct = await resource_answer(
        empty_skills,
        {"name": "test-skill", "path": "references/empty.md"},
    )
    assert empty_direct["content"] == ""
    with pytest.raises(ValueError, match="本次预算不足"):
        await resource_answer(
            load_catalog(tmp_path).skills,
            {"name": "test-skill", "path": "references/guide.md"},
            max_output_chars=10,
        )


async def test_copied_resources_cannot_escape_or_reveal_hidden_files(
    tmp_path: Path,
) -> None:
    """验证拒绝通过符号链接访问技能目录外的资源文件。

    Args: tmp_path。
    """
    directory = _package(tmp_path)
    executor = ToolExecutor(
        METADATA_SPECS, load_catalog(tmp_path).skills, _unused
    )
    outside = tmp_path / "outside.txt"
    outside.write_text("private")
    guide = directory / "references/guide.md"
    guide.unlink()
    guide.symlink_to(outside)
    with pytest.raises(ToolExecutionError, match="目录内"):
        await executor(
            "skills.read_resource",
            {"name": "test-skill", "path": "references/guide.md"},
        )
    with pytest.raises(ValueError, match="符号链接"):
        load_catalog(tmp_path)


@pytest.mark.parametrize(
    "path",
    ["https://example.com/x", "//example.com", "relative", "/bad/../path"],
)
def test_untrusted_page_paths_never_select_a_skill(
    tmp_path: Path, path: str
) -> None:
    """验证不可信的页面路径不会匹配到任何技能。

    Args: tmp_path, path。
    """
    _package(tmp_path)
    assert load_catalog(tmp_path).select("chat", path) == ()


async def test_invalid_metadata_calls_report_recovery(
    tmp_path: Path,
) -> None:
    """验证非法元数据工具调用返回结构化错误码与后续建议。

    Args: tmp_path。
    """
    directory = _package(tmp_path)
    executor = ToolExecutor(
        METADATA_SPECS, load_catalog(tmp_path).skills, _unused
    )
    for name, args, code in [
        ("not.offered", {}, "tool_unavailable"),
        ("skills.load", {}, "invalid_arguments"),
        ("skills.load", {"name": "absent"}, "invalid_arguments"),
        ("tools.describe", {"name": "absent"}, "invalid_arguments"),
        (
            "skills.read_resource",
            {
                "name": "test-skill",
                "path": "references/guide.md",
                "start_line": 99,
            },
            "invalid_arguments",
        ),
    ]:
        with pytest.raises(ToolExecutionError) as error:
            await executor(name, args)
        body = json.loads(str(error.value))
        assert body["code"] == code
        assert body["execution"] == "not_started"
        assert body["next_action"]
    (directory / "references/guide.md").write_bytes(b"\xff")
    with pytest.raises(ToolExecutionError, match="invalid_arguments"):
        await executor(
            "skills.read_resource",
            {"name": "test-skill", "path": "references/guide.md"},
        )


def test_fixed_host_catalog_does_not_require_route_configuration(
    tmp_path: Path,
) -> None:
    """验证关闭路由加载时无需路由配置文件即可装配技能目录。

    Args: tmp_path。
    """
    _package(tmp_path)
    (tmp_path / "routes.json").unlink()
    catalog = load_catalog(tmp_path, should_include_routes=False)
    assert catalog.routes == ()
    assert catalog.select(codes=frozenset()) == ()
    assert [one.name for one in catalog.select(codes=frozenset({"use"}))] == [
        "test-skill"
    ]
    assert catalog.select("different-surface", codes=frozenset({"use"})) == ()


def test_skill_manifest_rejects_empty_instructions() -> None:
    """验证指令正文为空的技能清单会抛出缺失异常。"""
    empty = SkillManifest(
        name="empty-skill",
        title="Empty",
        summary="summary",
        surface_kinds=("chat",),
        body="",
    )
    with pytest.raises(SkillInstructionsMissing, match="缺少指令正文"):
        empty.instructions()


def test_skill_loader_enforces_file_size_body_length_and_presence(
    tmp_path: Path,
) -> None:
    """验证技能加载器校验文件大小、指令存在性与正文长度上限。

    Args: tmp_path。
    """
    oversized = tmp_path / "big.txt"
    oversized.write_text("a" * 20)
    with pytest.raises(ValueError, match="字节"):
        read_text(oversized, 10)

    missing_dir = tmp_path / "no-skill-md"
    missing_dir.mkdir()
    with pytest.raises(SkillInstructionsMissing, match="缺少本目录"):
        read_skill(missing_dir, None)

    long_dir = _package(tmp_path)
    (long_dir / "SKILL.md").write_text(
        "---\nname: test-skill\ndescription: desc\n---\n\n"
        + "x" * (MAX_SKILL_CHARS + 1)
    )
    with pytest.raises(ValueError, match="正文过长"):
        read_skill(long_dir, None)


def test_catalog_loader_rejects_missing_duplicate_symlink_and_unknown_routes(
    tmp_path: Path,
) -> None:
    """验证目录加载器拒绝缺失目录、符号链接、重复技能与未知路由引用。

    Args: tmp_path。
    """
    _package(tmp_path)
    (tmp_path / "library" / ".hidden").mkdir()
    (tmp_path / "library" / "notes.txt").write_text("ignore")
    assert load_catalog(tmp_path).find("test-skill") is not None

    with pytest.raises(ValueError, match="技能目录不存在"):
        load_catalog(tmp_path, extra_directory=tmp_path / "missing-extra")

    extra = tmp_path / "extra"
    extra.mkdir()
    link = extra / "linked"
    link.symlink_to(tmp_path / "library" / "test-skill")
    with pytest.raises(ValueError, match="符号链接"):
        load_catalog(tmp_path, extra_directory=extra)

    link.unlink()
    dup = extra / "test-skill"
    dup.mkdir()
    (dup / "SKILL.md").write_text(
        "---\nname: test-skill\ndescription: dup\n---\nbody\n"
    )
    with pytest.raises(ValueError, match="重复"):
        load_catalog(tmp_path, extra_directory=extra)

    (tmp_path / "routes.json").write_text(
        json.dumps({"routes": [{"paths": ["/a"], "skills": ["ghost"]}]})
    )
    with pytest.raises(ValueError, match="不存在的技能"):
        load_catalog(tmp_path)


def test_skill_routing_rejects_control_chars_and_malformed_wildcards() -> None:
    """验证路由工具拒绝控制字符与非法通配符模式。"""
    assert page_path("/bad\x01path") is None
    assert page_path("/app", prefix="/app") == "/"
    with pytest.raises(ValueError, match="无效"):
        compile_path("/docs?foo=1")
    with pytest.raises(ValueError, match="末尾"):
        compile_path("/docs/**/more")
    with pytest.raises(ValueError, match="片段无效"):
        compile_path("/docs/a*b")
    assert compile_path("/docs/*").fullmatch("/docs/item") is not None


def test_restoration_handles_yaml_receipts_and_ignores_invalid_receipts(
    tmp_path: Path,
) -> None:
    """验证技能恢复兼容 YAML 回执并忽略非法或孤儿回执。

    Args: tmp_path。
    """
    _package(tmp_path)
    skills = load_catalog(tmp_path).skills
    yaml_messages = [
        asks("other.tool", "c0", name="test-skill"),
        asks("skills.load", "c1", name="test-skill"),
        ToolMessage(
            content="ok: true\ninstructions: read guide\n", tool_call_id="c1"
        ),
        ToolMessage(content="not-json", tool_call_id="c2"),
        ToolMessage(content='["not-a-dict"]', tool_call_id="c3"),
        ToolMessage(
            content='{"ok":true,"instructions":"orphan"}',
            tool_call_id="unknown-id",
        ),
    ]
    restored = restored_from_messages(yaml_messages, [], skills)
    assert len(restored) == 1
    assert "Read references/guide.md" in str(restored[0].content)
    assert restored_messages([], [], skills) == []
