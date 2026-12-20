"""校验大屏模板列表查询的列裁剪、分类筛选与稳定排序契约。"""

from platform_server.apps.dashboard.crud.template import template_crud

CATEGORY_CLAUSE = "dashboard_templates.category ="  # 分类筛选 SQL 片段


def compiled(*, category: str | None) -> str:
    """编译模板列表查询 SQL。

    Args: category。
    """
    return str(template_crud.build_query(category=category))


def test_the_list_query_never_selects_the_package_column() -> None:
    """验证列表查询不包含整屏包载荷列。"""
    assert "payload_json" not in compiled(category=None)


def test_the_list_query_still_selects_what_the_wall_shows() -> None:
    """验证列表查询包含模板名称和缩略图列。"""
    sql = compiled(category=None)
    assert "dashboard_templates.name" in sql
    assert "dashboard_templates.thumbnail" in sql


def test_no_category_means_no_filter() -> None:
    """验证未指定分类时不添加分类筛选条件。"""
    assert CATEGORY_CLAUSE not in compiled(category=None)


def test_a_category_becomes_an_equality_filter() -> None:
    """验证指定分类时添加等值筛选条件。"""
    assert CATEGORY_CLAUSE in compiled(category="光伏")


def test_the_newest_template_comes_first() -> None:
    """验证列表查询按创建时间倒序排列。"""
    assert "ORDER BY platform.dashboard_templates.created_at DESC" in compiled(
        category=None
    )


def test_the_order_breaks_ties_so_pages_do_not_overlap() -> None:
    """验证列表查询以 ID 倒序作为次级稳定排序条件。"""
    assert (
        compiled(category=None)
        .rstrip()
        .endswith("platform.dashboard_templates.id DESC")
    )
