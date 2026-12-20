"""公式端点集成测试。

验证函数目录、公式校验与公式试算端点的业务响应、输入边界及权限控制。
"""

from typing import Any

import httpx
import pytest
from conftest import SignHeaders

from integration.dataset_helpers import (
    TABLES,
    create_column,
    create_table,
    data_of,
)
from platform_server.apps.dataset.catalog import DATASET_MANAGE, DATASET_VIEW

pytestmark = pytest.mark.requires_postgres

HTTP_OK = 200  # 成功状态码
HTTP_FORBIDDEN = 403  # 权限不足状态码
HTTP_NOT_FOUND = 404  # 资源不存在状态码
HTTP_INVALID = 400  # 请求无效状态码
MAX_FORMULA_LENGTH = 2_000  # 公式长度上限


def functions_url(table_id: str) -> str:
    """构造公式函数目录端点地址。Args: table_id。"""
    return f"{TABLES}/{table_id}/formula-functions"


def validate_url(table_id: str) -> str:
    """构造公式校验端点地址。Args: table_id。"""
    return f"{TABLES}/{table_id}/formula:validate"


def preview_url(table_id: str) -> str:
    """构造公式试算端点地址。Args: table_id。"""
    return f"{TABLES}/{table_id}/formula:preview"


async def a_table_with_two_input_columns(
    client: httpx.AsyncClient,
) -> dict[str, Any]:
    """创建带进水与出水两列人工录入的台账。Args: client。"""
    table = await create_table(client)
    await create_column(client, table["id"], key="进水", name="进水量")
    await create_column(client, table["id"], key="出水", name="出水量")
    return table


async def validate(
    client: httpx.AsyncClient, table_id: str, **body: Any
) -> dict[str, Any]:
    """调用公式校验端点并返回响应数据。Args: client, table_id, body。"""
    response = await client.post(validate_url(table_id), json=body)
    assert response.status_code == HTTP_OK, response.text
    return data_of(response)


async def preview(
    client: httpx.AsyncClient, table_id: str, **body: Any
) -> dict[str, Any]:
    """调用公式试算端点并返回响应数据。Args: client, table_id, body。"""
    response = await client.post(preview_url(table_id), json=body)
    assert response.status_code == HTTP_OK, response.text
    return data_of(response)


async def test_the_catalog_lists_functions_columns_and_tables(
    app_client: httpx.AsyncClient,
) -> None:
    """验证函数目录返回函数、当前列、其他台账与库公式清单。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)
    other = await create_table(app_client, code="other", name="另一张")

    catalog = data_of(await app_client.get(functions_url(table["id"])))

    assert {item["name"] for item in catalog["functions"]} >= {"SUM_ALL", "LN"}
    assert [item["key"] for item in catalog["columns"]] == ["进水", "出水"]
    assert [item["code"] for item in catalog["tables"]] == [other["code"]]
    assert isinstance(catalog["library"], list)


async def test_the_catalog_never_hand_writes_a_function_arity(
    app_client: httpx.AsyncClient,
) -> None:
    """验证函数目录返回准确的参数个数上下界。Args: app_client。"""
    table = await create_table(app_client)

    catalog = data_of(await app_client.get(functions_url(table["id"])))

    by_name = {item["name"]: item for item in catalog["functions"]}
    assert (by_name["ROUND"]["min_args"], by_name["ROUND"]["max_args"]) == (
        1,
        2,
    )
    assert by_name["SUM"]["max_args"] is None


async def test_the_catalog_ships_the_categories_and_the_rules(
    app_client: httpx.AsyncClient,
) -> None:
    """验证函数目录包含分类、规则、窗口单位与运算符说明。Args: app_client。"""
    table = await create_table(app_client)

    catalog = data_of(await app_client.get(functions_url(table["id"])))

    assert {item["value"] for item in catalog["categories"]} >= {"math"}
    assert any("ISBLANK" in rule for rule in catalog["rules"])
    assert {item["value"] for item in catalog["window_units"]} >= {"15m"}
    assert {item["value"] for item in catalog["operators"]} >= {"%"}


async def test_the_catalog_of_an_unknown_table_is_a_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在台账的函数目录返回未找到。Args: app_client。"""
    response = await app_client.get(
        functions_url("3fa85f64-5717-4562-b3fc-2c963f66afa6")
    )

    assert response.status_code == HTTP_NOT_FOUND


async def test_a_good_formula_comes_back_with_its_dependencies_and_reading(
    app_client: httpx.AsyncClient,
) -> None:
    """验证合法公式校验返回依赖清单与可读表达式。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await validate(
        app_client, table["id"], formula="{进水} - {出水}", column_key="净水"
    )

    assert result["is_ok"] is True
    assert result["error"] is None
    assert result["deps"]["same_row"] == ["出水", "进水"]
    assert result["deps"]["referenced_keys"] == ["出水", "进水"]
    assert result["notation_text"] == "进水量 − 出水量"
    assert result["notation"]["t"] == "bin"


async def test_a_syntax_error_is_reported_inside_a_successful_response(
    app_client: httpx.AsyncClient,
) -> None:
    """验证语法错误通过成功响应体内的校验失败状态返回。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await validate(app_client, table["id"], formula="{进水} +")

    assert result["is_ok"] is False
    assert "语法错误" in result["error"]
    assert result["notation"] is None


async def test_an_unknown_column_is_reported_the_same_way(
    app_client: httpx.AsyncClient,
) -> None:
    """验证引用不存在列时返回校验失败说明。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await validate(app_client, table["id"], formula="{没这列} + 1")

    assert result["is_ok"] is False
    assert "引用了不存在的列" in result["error"]


async def test_an_unknown_table_code_is_reported_the_same_way(
    app_client: httpx.AsyncClient,
) -> None:
    """验证引用不存在台账编码时返回校验失败说明。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await validate(app_client, table["id"], formula="{nope.x} + 1")

    assert result["is_ok"] is False
    assert "引用了不存在的台账：nope" in result["error"]


async def test_the_column_being_edited_may_reference_itself_by_key(
    app_client: httpx.AsyncClient,
) -> None:
    """验证编辑中的列允许通过窗口函数引用自身键。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await validate(
        app_client,
        table["id"],
        formula="SUM_OVER({累计}, '1y')",
        column_key="累计",
    )

    assert result["is_ok"] is True


async def test_a_column_referencing_itself_in_the_same_row_is_a_cycle(
    app_client: httpx.AsyncClient,
) -> None:
    """验证同行自引用会被校验为循环引用。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await validate(
        app_client, table["id"], formula="{净水} + 1", column_key="净水"
    )

    assert result["is_ok"] is False
    assert "循环引用：净水" in result["error"]


async def test_a_cycle_against_a_saved_column_is_reported(
    app_client: httpx.AsyncClient,
) -> None:
    """验证与已保存列形成循环依赖时会被拦截。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)
    await create_column(
        app_client,
        table["id"],
        key="乙",
        name="乙",
        source="formula",
        formula="{进水} + 1",
    )
    await create_column(
        app_client,
        table["id"],
        key="甲",
        name="甲",
        source="formula",
        formula="{乙} + 1",
    )

    result = await validate(
        app_client, table["id"], formula="{甲} + 1", column_key="乙"
    )

    assert result["is_ok"] is False
    assert "循环引用" in result["error"]


async def test_a_window_cycle_is_caught_by_the_interactive_check_too(
    app_client: httpx.AsyncClient,
) -> None:
    """验证时间窗口函数形成的循环引用同样会被交互式校验捕获。

    Args: app_client。
    """
    table = await a_table_with_two_input_columns(app_client)
    await create_column(
        app_client,
        table["id"],
        key="乙",
        name="乙",
        source="formula",
        formula="{进水} + 1",
    )
    await create_column(
        app_client,
        table["id"],
        key="甲",
        name="甲",
        source="formula",
        formula="SUM_OVER({乙}, '1h')",
    )

    result = await validate(
        app_client,
        table["id"],
        formula="SUM_OVER({甲}, '1h')",
        column_key="乙",
    )

    assert result["is_ok"] is False
    assert "循环引用" in result["error"]


async def test_without_a_column_key_no_cycle_check_runs(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未提供列键时不执行循环依赖检测。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await validate(app_client, table["id"], formula="{进水} + 1")

    assert result["is_ok"] is True


async def test_an_oversized_formula_is_rejected_at_the_boundary(
    app_client: httpx.AsyncClient,
) -> None:
    """验证超长公式在请求边界被拒绝。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.post(
        validate_url(table["id"]),
        json={"formula": "1+" * MAX_FORMULA_LENGTH + "1"},
    )

    assert response.status_code == HTTP_INVALID


async def test_a_trial_run_bounds_how_many_sample_values_it_accepts(
    app_client: httpx.AsyncClient,
) -> None:
    """验证试算请求限制示例值字典数量上限。Args: app_client。"""
    table = await create_table(app_client)

    response = await app_client.post(
        preview_url(table["id"]),
        json={
            "formula": "1",
            "values": {str(index): index for index in range(500)},
        },
    )

    assert response.status_code == HTTP_INVALID


async def test_a_trial_run_computes_from_the_values_it_is_given(
    app_client: httpx.AsyncClient,
) -> None:
    """验证试算按传入示例值返回正确计算结果。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await preview(
        app_client,
        table["id"],
        formula="{进水} - {出水}",
        values={"进水": 10, "出水": 4},
    )

    assert result["is_ok"] is True
    assert result["value"] == 6
    assert result["missing"] == []


async def test_a_trial_run_names_the_column_that_made_the_answer_blank(
    app_client: httpx.AsyncClient,
) -> None:
    """验证减法试算缺值时返回缺失列且不建议改用求和。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await preview(
        app_client,
        table["id"],
        formula="{进水} - {出水}",
        values={"进水": 10},
    )

    assert result["value"] is None
    assert result["missing"] == ["出水"]
    assert result["should_suggest_sum"] is False


async def test_a_pure_addition_offers_the_skip_missing_alternative(
    app_client: httpx.AsyncClient,
) -> None:
    """验证纯加法试算缺值时会提示可改用跳过空值的求和方式。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await preview(
        app_client,
        table["id"],
        formula="{进水} + {出水}",
        values={"进水": 10},
    )

    assert result["value"] is None
    assert result["should_suggest_sum"] is True


async def test_a_trial_run_says_which_history_it_could_not_read(
    app_client: httpx.AsyncClient,
) -> None:
    """验证试算会明确列出未读取的历史引用表达式。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await preview(
        app_client,
        table["id"],
        formula="PREV({进水}) + SUM_OVER({进水}, '1h') + SUM_ALL({进水})",
        values={"进水": 10},
    )

    assert result["value"] is None
    assert result["history_refs"] == [
        "PREV({进水})",
        "SUM_ALL({进水})",
        "SUM_OVER({进水}, '1h')",
    ]


async def test_a_trial_run_reports_a_type_mismatch_without_failing_the_call(
    app_client: httpx.AsyncClient,
) -> None:
    """验证试算遇到类型不匹配时在响应体内返回错误说明。Args: app_client。"""
    table = await a_table_with_two_input_columns(app_client)

    result = await preview(
        app_client,
        table["id"],
        formula="{进水} - 1",
        values={"进水": "停机"},
    )

    assert result["is_ok"] is False
    assert "非数字值" in result["error"]


async def test_reading_the_catalog_needs_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证读取函数目录需要查看权限。Args: app_client, sign。"""
    table = await create_table(app_client)

    response = await app_client.get(
        functions_url(table["id"]), headers=sign([DATASET_MANAGE])
    )

    assert response.status_code == HTTP_FORBIDDEN


@pytest.mark.parametrize("action", ["formula:validate", "formula:preview"])
async def test_the_view_code_alone_cannot_validate_or_preview(
    app_client: httpx.AsyncClient, sign: SignHeaders, action: str
) -> None:
    """验证仅持有查看权限不能调用校验或试算端点。

    Args: app_client, sign, action。
    """
    table = await create_table(app_client)

    response = await app_client.post(
        f"{TABLES}/{table['id']}/{action}",
        json={"formula": "1"},
        headers=sign([DATASET_VIEW]),
    )

    assert response.status_code == HTTP_FORBIDDEN
