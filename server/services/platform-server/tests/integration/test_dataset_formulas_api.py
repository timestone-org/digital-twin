"""验证公式库增删改查、引用反查及停用与删除保护契约。

停用或删除被引用的库公式返回冲突并说明影响（docs/DATASET_DESIGN.md §5.11）。
"""

from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
from conftest import SignHeaders
from sqlalchemy.ext.asyncio import AsyncSession

from integration.dataset_helpers import (
    HTTP_BAD_REQUEST,
    HTTP_CONFLICT,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_NOT_FOUND,
    HTTP_OK,
    create_column,
    create_table,
    data_of,
)
from platform_server.apps.dataset.builtin_formulas import BUILTIN_FORMULAS
from platform_server.apps.dataset.catalog import FORMULA_MANAGE, FORMULA_VIEW
from platform_server.apps.dataset.crud import formula_crud
from platform_server.apps.dataset.formula import EMPTY_LIBRARY
from platform_server.apps.dataset.models import DatasetFormula
from platform_server.apps.dataset.services import library_service
from platform_server.apps.dataset.services.formula_library import (
    params_to_json,
    seed_builtin_formulas,
)

pytestmark = pytest.mark.requires_postgres

FORMULAS = "/api/v1/platform/formulas"  # 公式库接口根路径
HTTP_FORBIDDEN = 403  # 权限不足状态码


def formula_url(formula_id: str) -> str:
    """返回指定库公式的接口路径。Args: formula_id。"""
    return f"{FORMULAS}/{formula_id}"


def formula_body(**overrides: Any) -> dict[str, Any]:
    """构造最小可用的库公式请求体。Args: overrides。"""
    body: dict[str, Any] = {
        "code": "净值",
        "name": "两列之差",
        "expression": "{被减数} - {减数}",
        "params": [{"name": "被减数"}, {"name": "减数"}],
    }
    body.update(overrides)
    return body


async def create_formula(
    client: httpx.AsyncClient, **overrides: Any
) -> dict[str, Any]:
    """创建库公式并返回响应数据。Args: client, overrides。"""
    response = await client.post(FORMULAS, json=formula_body(**overrides))
    assert response.status_code == HTTP_CREATED, response.text
    return data_of(response)


async def a_table_using(
    client: httpx.AsyncClient, formula: str, **table: Any
) -> dict[str, Any]:
    """创建包含两列录入与一列库公式调用的测试台账。

    Args: client, formula, table。
    """
    created = await create_table(client, **table)
    await create_column(client, created["id"], key="进水", name="进水量")
    await create_column(client, created["id"], key="出水", name="出水量")
    await create_column(
        client,
        created["id"],
        key="净水",
        name="净水量",
        source="formula",
        formula=formula,
    )
    return created


async def a_stored_preset(session: AsyncSession) -> DatasetFormula:
    """准备一条已修改且处于停用状态的预置公式记录。Args: session。"""
    preset = BUILTIN_FORMULAS[0]
    row = await formula_crud.get_by_code(session, preset.code)
    if row is None:
        row = DatasetFormula(
            code=preset.code,
            category="custom",
            params_json=[],
            description=None,
            is_builtin=True,
        )
        session.add(row)
    row.name = "被改过的名字"
    row.expression = "1 + 1"
    row.params_json = []
    row.is_builtin = True
    row.is_enabled = False
    await session.flush()
    return row


async def test_a_new_formula_comes_back_with_its_signature(
    app_client: httpx.AsyncClient,
) -> None:
    """验证新建公式返回签名、来源标记与定位头。Args: app_client。"""
    response = await app_client.post(FORMULAS, json=formula_body())

    assert response.status_code == HTTP_CREATED, response.text
    created = data_of(response)
    assert created["signature"] == "@净值(被减数, 减数)"
    assert created["is_builtin"] is False
    assert created["is_enabled"] is True
    assert response.headers["Location"].endswith(created["id"])


async def test_the_same_code_cannot_be_taken_twice(
    app_client: httpx.AsyncClient,
) -> None:
    """验证重复编码创建库公式返回冲突。Args: app_client。"""
    await create_formula(app_client)

    response = await app_client.post(FORMULAS, json=formula_body())

    assert response.status_code == HTTP_CONFLICT


async def test_a_body_that_hard_codes_a_ledger_column_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证引用未声明形参的公式体被拒绝。Args: app_client。"""
    response = await app_client.post(
        FORMULAS,
        json=formula_body(expression="{产量} * 2", params=[]),
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert "未声明的形参" in response.json()["message"]


async def test_a_window_parameter_without_a_default_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证缺少默认值的窗口参数被拒绝并明确提示。Args: app_client。"""
    response = await app_client.post(
        FORMULAS,
        json=formula_body(
            code="窗口均值",
            expression="AVG_OVER({值}, {窗口})",
            params=[
                {"name": "值"},
                {"name": "窗口", "kind": "value", "label": "时间窗"},
            ],
        ),
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert "还没有默认值" in response.json()["message"]


async def test_the_list_and_the_detail_agree(
    app_client: httpx.AsyncClient,
) -> None:
    """验证公式列表查询与详情接口返回一致。Args: app_client。"""
    created = await create_formula(app_client)

    listed = data_of(await app_client.get(FORMULAS, params={"q": "净值"}))
    detail = data_of(await app_client.get(formula_url(created["id"])))

    assert [item["id"] for item in listed] == [created["id"]]
    assert detail["expression"] == "{被减数} - {减数}"


async def test_an_unknown_formula_is_a_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证查询不存在的公式返回未找到状态码。Args: app_client。"""
    response = await app_client.get(
        formula_url("3fa85f64-5717-4562-b3fc-2c963f66afa6")
    )

    assert response.status_code == HTTP_NOT_FOUND


async def test_a_column_can_actually_call_the_library_formula(
    app_client: httpx.AsyncClient,
) -> None:
    """验证台账列调用库公式后正确解析同行依赖。Args: app_client。"""
    await create_formula(app_client)

    table = await a_table_using(app_client, "@净值({进水}, {出水})")
    detail = data_of(
        await app_client.get(f"/api/v1/platform/dataset-tables/{table['id']}")
    )

    net = next(item for item in detail["columns"] if item["key"] == "净水")
    assert net["formula_deps"]["same_row"] == ["出水", "进水"]


async def test_the_insert_panel_lists_the_library(
    app_client: httpx.AsyncClient,
) -> None:
    """验证函数目录包含已启用的库公式。Args: app_client。"""
    created = await create_formula(app_client)
    table = await create_table(app_client)

    catalog = data_of(
        await app_client.get(
            f"/api/v1/platform/dataset-tables/{table['id']}/formula-functions"
        )
    )

    assert created["code"] in catalog["library"]


async def test_a_disabled_formula_is_gone_from_the_insert_panel(
    app_client: httpx.AsyncClient,
) -> None:
    """验证停用的库公式不再出现在函数目录中。Args: app_client。"""
    created = await create_formula(app_client)
    await app_client.patch(
        formula_url(created["id"]), json={"is_enabled": False}
    )
    table = await create_table(app_client)

    catalog = data_of(
        await app_client.get(
            f"/api/v1/platform/dataset-tables/{table['id']}/formula-functions"
        )
    )

    assert created["code"] not in catalog["library"]


async def test_a_disabled_formula_says_disabled_when_a_column_uses_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证列引用已停用公式时返回明确停用提示。Args: app_client。"""
    created = await create_formula(app_client)
    await app_client.patch(
        formula_url(created["id"]), json={"is_enabled": False}
    )
    table = await create_table(app_client)
    await create_column(app_client, table["id"], key="进水", name="进水量")
    await create_column(app_client, table["id"], key="出水", name="出水量")

    response = await app_client.post(
        f"/api/v1/platform/dataset-tables/{table['id']}/columns",
        json={
            "key": "净水",
            "name": "净水量",
            "source": "formula",
            "formula": "@净值({进水}, {出水})",
        },
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert "已停用" in response.json()["message"]


async def test_disabling_a_referenced_formula_names_the_table_and_the_damage(
    app_client: httpx.AsyncClient,
) -> None:
    """验证停用仍被引用的公式返回冲突并指出受影响台账。Args: app_client。"""
    created = await create_formula(app_client)
    await a_table_using(app_client, "@净值({进水}, {出水})", name="班次台账")

    response = await app_client.patch(
        formula_url(created["id"]), json={"is_enabled": False}
    )

    assert response.status_code == HTTP_CONFLICT
    message = response.json()["message"]
    assert "班次台账" in message
    assert "数据录入" in message


async def test_disabling_an_unused_formula_is_fine(
    app_client: httpx.AsyncClient,
) -> None:
    """验证停用未被任何列引用的库公式允许成功。Args: app_client。"""
    created = await create_formula(app_client)

    response = await app_client.patch(
        formula_url(created["id"]), json={"is_enabled": False}
    )

    assert response.status_code == HTTP_OK
    assert data_of(response)["is_enabled"] is False


async def test_renaming_a_used_formula_does_not_talk_about_recomputing(
    app_client: httpx.AsyncClient,
) -> None:
    """验证仅修改被引用公式名称时不提示重算。Args: app_client。"""
    created = await create_formula(app_client)
    await a_table_using(app_client, "@净值({进水}, {出水})")

    response = await app_client.patch(
        formula_url(created["id"]), json={"name": "净水量差"}
    )

    assert response.status_code == HTTP_OK
    assert "重算" not in response.json()["message"]


async def test_changing_the_body_of_a_used_formula_asks_for_a_recompute(
    app_client: httpx.AsyncClient,
) -> None:
    """验证修改被引用公式表达式时提示重算并返回引用列表。Args: app_client。"""
    created = await create_formula(app_client)
    await a_table_using(app_client, "@净值({进水}, {出水})")

    response = await app_client.patch(
        formula_url(created["id"]),
        json={"expression": "({被减数} - {减数}) * 2"},
    )

    assert response.status_code == HTTP_OK
    assert "重算" in response.json()["message"]
    assert len(data_of(response)["usages"]) == 1


async def test_the_usages_endpoint_names_the_column_that_calls_it(
    app_client: httpx.AsyncClient,
) -> None:
    """验证引用反查接口返回直接调用的台账与列信息。Args: app_client。"""
    created = await create_formula(app_client)
    table = await a_table_using(app_client, "@净值({进水}, {出水})")

    usages = data_of(
        await app_client.get(f"{formula_url(created['id'])}/usages")
    )

    assert [item["column_key"] for item in usages] == ["净水"]
    assert usages[0]["table_id"] == table["id"]
    assert usages[0]["is_direct"] is True


async def test_an_indirect_reference_still_counts_as_a_usage(
    app_client: httpx.AsyncClient,
) -> None:
    """验证嵌套公式形成的间接引用也被反查记录。Args: app_client。"""
    inner = await create_formula(app_client)
    await create_formula(
        app_client,
        code="翻倍净值",
        name="两列之差的两倍",
        expression="@净值({甲}, {乙}) * 2",
        params=[{"name": "甲"}, {"name": "乙"}],
    )
    await a_table_using(app_client, "@翻倍净值({进水}, {出水})")

    usages = data_of(await app_client.get(f"{formula_url(inner['id'])}/usages"))

    assert [item["column_key"] for item in usages] == ["净水"]
    assert usages[0]["is_direct"] is False


async def test_deleting_an_unused_formula_works(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除未被使用的库公式后查询返回未找到。Args: app_client。"""
    created = await create_formula(app_client)

    response = await app_client.delete(formula_url(created["id"]))

    assert response.status_code == HTTP_NO_CONTENT
    detail = await app_client.get(formula_url(created["id"]))
    assert detail.status_code == HTTP_NOT_FOUND


async def test_deleting_a_formula_a_column_uses_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除被台账列引用的公式返回冲突且不误导停用。Args: app_client。"""
    created = await create_formula(app_client)
    await a_table_using(app_client, "@净值({进水}, {出水})", name="班次台账")

    response = await app_client.delete(formula_url(created["id"]))

    assert response.status_code == HTTP_CONFLICT
    assert "班次台账" in response.json()["message"]
    assert "停用" not in response.json()["message"]


async def test_deleting_a_formula_only_another_formula_calls_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证删除仅被其他公式引用的库公式同样返回冲突。Args: app_client。"""
    inner = await create_formula(app_client)
    await create_formula(
        app_client,
        code="翻倍净值",
        name="两列之差的两倍",
        expression="@净值({甲}, {乙}) * 2",
        params=[{"name": "甲"}, {"name": "乙"}],
    )

    response = await app_client.delete(formula_url(inner["id"]))

    assert response.status_code == HTTP_CONFLICT
    assert "翻倍净值" in response.json()["message"]


async def test_a_disabled_formula_can_still_not_be_deleted_while_used(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证停用状态下的被引用公式依然禁止删除。Args: app_client, db_session。"""
    created = await create_formula(app_client)
    await a_table_using(app_client, "@净值({进水}, {出水})")
    row = await db_session.get(DatasetFormula, created["id"])
    assert row is not None
    row.is_enabled = False
    await db_session.flush()

    response = await app_client.delete(formula_url(created["id"]))

    assert response.status_code == HTTP_CONFLICT


async def test_a_preset_cannot_be_deleted(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证出厂预置公式禁止删除。Args: app_client, db_session。"""
    row = await a_stored_preset(db_session)

    response = await app_client.delete(formula_url(str(row.id)))

    assert response.status_code == HTTP_BAD_REQUEST
    assert "停用" in response.json()["message"]


async def test_restoring_a_preset_brings_back_the_factory_semantics(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证恢复预置公式后还原出厂名称、表达式与参数。

    Args: app_client, db_session。
    """
    preset = BUILTIN_FORMULAS[0]
    row = await a_stored_preset(db_session)

    restored = data_of(
        await app_client.post(f"{formula_url(str(row.id))}:restore")
    )

    assert restored["expression"] == preset.expression
    assert restored["name"] == preset.name
    assert restored["params"] == params_to_json(preset.params)


async def test_restoring_a_preset_leaves_the_switch_alone(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证恢复预置公式时不改变其启用开关状态。Args: app_client, db_session。"""
    row = await a_stored_preset(db_session)

    restored = data_of(
        await app_client.post(f"{formula_url(str(row.id))}:restore")
    )

    assert restored["is_enabled"] is False


async def test_restoring_a_hand_made_formula_is_refused(
    app_client: httpx.AsyncClient,
) -> None:
    """验证对自定义公式执行恢复预置操作会被拒绝。Args: app_client。"""
    created = await create_formula(app_client)

    response = await app_client.post(f"{formula_url(created['id'])}:restore")

    assert response.status_code == HTTP_BAD_REQUEST
    assert "出厂口径" in response.json()["message"]


async def test_reading_the_library_needs_the_view_code(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证读取公式库缺少查看权限码时返回无权限。Args: app_client, sign。"""
    response = await app_client.get(FORMULAS, headers=sign([FORMULA_MANAGE]))

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_dataset_manage_code_alone_cannot_write_the_library(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有查看权限码时无法写入公式库。Args: app_client, sign。"""
    response = await app_client.post(
        FORMULAS, json=formula_body(), headers=sign([FORMULA_VIEW])
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_seeding_fills_the_gaps_and_is_repeatable(
    db_session: AsyncSession,
) -> None:
    """验证预置公式播种可重复执行且补齐全部默认项。Args: db_session。"""
    await seed_builtin_formulas(db_session)

    again = await seed_builtin_formulas(db_session)

    stored = {row.code for row in await formula_crud.list_all(db_session)}
    assert again == 0
    assert stored >= {entry.code for entry in BUILTIN_FORMULAS}


async def test_seeding_never_overwrites_a_preset_someone_edited(
    db_session: AsyncSession,
) -> None:
    """验证预置公式播种仅补缺且不覆盖人工修改与停用状态。Args: db_session。"""
    row = await a_stored_preset(db_session)
    stored = await formula_crud.list_all(db_session)
    present = {entry.code for entry in stored}
    missing = {entry.code for entry in BUILTIN_FORMULAS} - present

    added = await seed_builtin_formulas(db_session)

    assert added == len(missing)
    assert row.code in present
    assert (row.expression, row.is_enabled) == ("1 + 1", False)


async def test_an_underscore_in_the_search_is_a_literal_not_a_wildcard(
    app_client: httpx.AsyncClient,
) -> None:
    """验证搜索关键词中的下划线按字面字符匹配。Args: app_client。"""
    wanted = await create_formula(app_client, code="zz_q", name="下划线")
    await create_formula(app_client, code="zzxq", name="无下划线")

    listed = data_of(await app_client.get(FORMULAS, params={"q": "z_q"}))

    assert [item["id"] for item in listed] == [wanted["id"]]


async def test_a_misspelt_parameter_field_is_refused_not_ignored(
    app_client: httpx.AsyncClient,
) -> None:
    """验证参数对象存在未知字段时返回请求错误。Args: app_client。"""
    response = await app_client.post(
        FORMULAS,
        json=formula_body(
            expression="{被减数} - {减数}",
            params=[
                {"name": "被减数"},
                {"name": "减数", "knd": "value", "defualt": 1},
            ],
        ),
    )

    assert response.status_code == HTTP_BAD_REQUEST


async def test_a_code_taken_by_a_concurrent_create_is_still_a_conflict(
    app_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证并发创建重复编码时返回冲突而非服务端错误。

    Args: app_client, monkeypatch。
    """
    await create_formula(app_client)
    monkeypatch.setattr(
        library_service, "load_library", AsyncMock(return_value=EMPTY_LIBRARY)
    )

    response = await app_client.post(FORMULAS, json=formula_body())

    assert response.status_code == HTTP_CONFLICT
