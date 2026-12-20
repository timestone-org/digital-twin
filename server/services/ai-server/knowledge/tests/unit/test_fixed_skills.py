"""验证知识库固定技能目录加载、权限过滤与角色隔离契约。"""

from pathlib import Path

from knowledge_server.apps.chat.schemas.advance import ChatAdvanceIn
from knowledge_server.apps.chat.services import advance_service as service
from knowledge_server.apps.chat.services.scope import ALL_BASES
from knowledge_server.apps.chat.skills import default_catalog, load_catalog
from knowledge_server.container import _build_skills
from knowledge_server.settings import ROLE_WORKER, Settings


def test_chat_contract_has_no_page_context() -> None:
    """验证对话请求契约不包含页面上下文且提示词包含固定技能。"""
    assert set(ChatAdvanceIn.model_fields) == {
        "user_text",
        "tool_results",
        "client_tools",
        "reasoning_effort",
    }
    messages = service.assemble(
        payload=service.AdvanceInput(user_text="查手册"),
        rows=[],
        summary=None,
        scope=ALL_BASES,
    )
    assert "knowledge-retrieval" in str(messages[0].content)
    assert "knowledge-live-data" in str(messages[0].content)
    assert "knowledge-flowchart" in str(messages[0].content)
    assert "knowledge-data-analysis" in str(messages[0].content)
    assert "当前页面" not in str(messages)


def test_copied_standard_skill_needs_only_a_directory(tmp_path: Path) -> None:
    """验证标准技能目录只需放置技能描述文件即可被加载。

    Args: tmp_path。
    """
    directory = tmp_path / "copied-guide"
    directory.mkdir()
    (directory / "SKILL.md").write_text(
        "---\nname: copied-guide\ndescription: Read equipment manuals.\n---\n"
        "Use real search results and preserve citations.\n",
        encoding="utf-8",
    )
    catalog = load_catalog(tmp_path)
    assert catalog.routes == ()
    assert {
        skill.name
        for skill in catalog.select(codes=frozenset({"knowledge:use"}))
    } == {
        "copied-guide",
        "knowledge-retrieval",
        "knowledge-live-data",
        "knowledge-flowchart",
        "knowledge-data-analysis",
    }


def test_catalog_filters_skills_by_permissions() -> None:
    """验证技能目录按权限编码过滤可见技能集合。"""
    catalog = default_catalog()
    assert catalog.select(codes=frozenset()) == ()
    assert len(catalog.select(codes=frozenset({"knowledge:use"}))) == 4


def test_worker_does_not_load_chat_skill_files(tmp_path: Path) -> None:
    """验证工作进程角色不加载对话技能目录。

    Args: tmp_path。
    """
    settings = Settings.model_construct(
        app_role=ROLE_WORKER, skills_directory=tmp_path / "absent"
    )
    assert _build_skills(settings) is None
