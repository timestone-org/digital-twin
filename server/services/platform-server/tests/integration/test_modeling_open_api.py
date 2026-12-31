"""账号身份调用模型，验证真实预测、拒绝路径、配额与调用记录。"""

import uuid
from typing import Any

import httpx
import pytest
from conftest import SignHeaders
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.dataset_helpers import TABLES, create_column
from integration.modeling_helpers import (
    ENERGY,
    HTTP_CREATED,
    HTTP_NO_CONTENT,
    HTTP_OK,
    LOAD,
    TEMPERATURE,
    code_of,
    create_pipeline,
    data_of,
    edge,
    linear_graph,
    node,
)
from integration.test_modeling_api import _run_pipeline, _seed_ledger
from integration.test_modeling_formula_seam import _trained_version
from lib.cache import Cache
from lib.testing import InMemoryCache
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.modeling.models import (
    ModelingCallLog,
    ModelingModelVersion,
)

pytestmark = pytest.mark.requires_postgres

DEPLOYMENTS = "/api/v1/platform/modeling-deployments"  # 部署管理接口路径
OPEN = "/api/v1/platform/open-models"  # 开放模型调用接口路径

HTTP_BAD_REQUEST = 400  # 参数错误状态码
HTTP_UNAUTHORIZED = 401  # 未认证状态码
HTTP_FORBIDDEN = 403  # 无权限或已停用状态码
HTTP_NOT_FOUND = 404  # 资源不存在状态码

UNAUTHENTICATED = 40100  # 未认证业务错误码
DEPLOYMENT_DISABLED = 41419  # 部署已停用业务错误码
PREDICT_REQUEST_INVALID = 41423  # 预测入参非法业务错误码

SAMPLE_TEMPERATURE = 25.0  # 预测样例温度输入
SAMPLE_LOAD = 430.0  # 预测样例负荷输入
EXPECTED = 2.0 * SAMPLE_TEMPERATURE + 3.0 * SAMPLE_LOAD + 5.0  # 预期预测结果
FAR_OUTSIDE = 9999.0  # 远超训练区间的测试温度


async def _served(
    client: httpx.AsyncClient,
    session: AsyncSession,
    sessions: MakerSessions,
    code: str,
) -> tuple[dict[str, Any], dict[str, str]]:
    """训练并部署模型，返回部署与边缘账号身份。

    Args: client, session, sessions, code。
    """
    version = await _trained_version(client, session, sessions, code)
    created = await client.post(
        DEPLOYMENTS,
        json={
            "code": code,
            "model_version_id": version["id"],
            "name": f"{code} 服务",
        },
    )
    assert created.status_code == HTTP_CREATED, created.text
    deployment = dict(data_of(created))
    assert (
        created.headers.get("Location") == f"{DEPLOYMENTS}/{deployment['id']}"
    )
    return deployment, dict(client.headers)


def _rows(temperature: float = SAMPLE_TEMPERATURE) -> dict[str, Any]:
    """构造单行预测请求体。Args: temperature。"""
    return {"rows": [{TEMPERATURE: temperature, LOAD: SAMPLE_LOAD}]}


async def test_an_account_gets_the_hand_computed_answer(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证账号调用模型返回预期预测值。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, caller_headers = await _served(
        app_client, db_session, worker_sessions, "openone"
    )
    response = await app_client.post(
        f"{OPEN}/{deployment['code']}:predict",
        json=_rows(),
        headers=caller_headers,
    )
    assert response.status_code == HTTP_OK, response.text
    answer = data_of(response)
    assert answer["predictions"][0] == pytest.approx(EXPECTED, rel=1e-6)
    assert answer["model"]["code"] == deployment["code"]


CATEGORY = "duty_mode"  # 文本类别特征列名
CATEGORY_EFFECT = 90.0  # 文本类别对目标值的偏移量
TEXT_MODEL = "open-text"  # 文本特征测试模型编码


async def _train_text_model(
    client: httpx.AsyncClient, session: AsyncSession, sessions: MakerSessions
) -> str:
    """训练含文本类别特征的模型并返回版本标识。

    Args: client, session, sessions。
    """
    table_id = await _seed_ledger(client, session, TEXT_MODEL)
    await create_column(
        client, table_id, key=CATEGORY, name="工况", data_type="string"
    )
    records = await session.scalars(
        select(DatasetRecord)
        .where(DatasetRecord.table_id == uuid.UUID(table_id))
        .order_by(DatasetRecord.ts)
    )
    for index, record in enumerate(records):
        target = record.values_json[ENERGY]
        assert isinstance(target, (int, float))
        record.values_json = {
            **record.values_json,
            CATEGORY: "生产" if index % 2 else "待机",
            ENERGY: target + (CATEGORY_EFFECT if index % 2 else 0),
        }
    await session.commit()

    graph = linear_graph(TEXT_MODEL)
    graph["nodes"][0]["config"]["columns"].append(CATEGORY)
    graph["nodes"].insert(1, node("category", "one_hot", columns=[CATEGORY]))
    graph["edges"][:1] = [
        edge("source-category", "s", "frame", "category", "frame"),
        edge("category-fill", "category", "frame", "f", "frame"),
    ]
    pipeline = await create_pipeline(client, TEXT_MODEL, graph)
    run = await _run_pipeline(client, sessions, pipeline["id"])
    assert run["status"] == "succeeded"
    return str(run["published_version_id"])


async def test_prediction_uses_the_frozen_text_categories(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证预测复用冻结的文本类别集合并拒绝非法入参。

    Args: app_client, db_session, worker_sessions。
    """
    version = await _train_text_model(app_client, db_session, worker_sessions)
    created = await app_client.post(
        DEPLOYMENTS,
        json={
            "code": TEXT_MODEL,
            "name": "工况模型",
            "model_version_id": version,
        },
    )
    assert created.status_code == HTTP_CREATED, created.text
    signature = await app_client.get(f"{OPEN}/{TEXT_MODEL}")
    assert signature.status_code == HTTP_OK
    inputs = data_of(signature)["inputs"]
    assert {item["key"]: item["dtype"] for item in inputs}[CATEGORY] == "string"

    url = f"{OPEN}/{TEXT_MODEL}:predict"
    row = {TEMPERATURE: SAMPLE_TEMPERATURE, LOAD: SAMPLE_LOAD}
    response = await app_client.post(
        url,
        json={
            "rows": [
                {**row, CATEGORY: category}
                for category in ("生产", "待机", "新工况", 0, " 生产 ", None)
            ]
        },
    )
    assert response.status_code == HTTP_OK, response.text
    scores = data_of(response)["predictions"]
    assert scores[:2] == pytest.approx([EXPECTED + CATEGORY_EFFECT, EXPECTED])
    assert scores[2] == pytest.approx(scores[3])
    assert scores[2] == pytest.approx(scores[4])
    assert scores[2] != pytest.approx(scores[0])
    assert scores[5] is None

    for invalid in (row, {**row, CATEGORY: "生产", LOAD: "430"}):
        refused = await app_client.post(url, json={"rows": [invalid]})
        assert refused.status_code == HTTP_BAD_REQUEST
        assert code_of(refused) == PREDICT_REQUEST_INVALID


async def test_the_signature_comes_back_without_training_stats(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证对外模型签名不暴露训练统计信息。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, caller_headers = await _served(
        app_client, db_session, worker_sessions, "opentwo"
    )
    response = await app_client.get(
        f"{OPEN}/{deployment['code']}", headers=caller_headers
    )
    assert response.status_code == HTTP_OK, response.text
    inputs = data_of(response)["inputs"]
    assert inputs
    assert all("training_stats" not in item for item in inputs)


async def test_data_period_is_persisted_and_stays_frozen_after_source_changes(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据周期持久化且不受后续数据源变更影响。

    Args: app_client, db_session, worker_sessions, monkeypatch。
    """
    table_id = await _seed_ledger(app_client, db_session, "energy_period")
    configured = await app_client.patch(
        f"{TABLES}/{table_id}",
        json={"collect_mode": "aggregate", "collect_interval_ms": 3_600_000},
    )
    assert configured.status_code == HTTP_OK, configured.text
    graph = linear_graph("energy_period")
    graph["nodes"][0]["config"]["row_source"] = "collect"
    pipeline = await create_pipeline(app_client, "period", graph)
    run = await _run_pipeline(app_client, worker_sessions, pipeline["id"])
    version_id = uuid.UUID(run["published_version_id"])
    version = await db_session.get(ModelingModelVersion, version_id)
    assert version is not None
    expected = {
        "kind": "fixed",
        "interval_ms": 3_600_000,
        "calendar_unit": None,
        "timezone": None,
    }
    assert version.signature_json["data_period"] == expected
    deployed = await app_client.post(
        DEPLOYMENTS,
        json={
            "code": "period",
            "name": "周期模型",
            "model_version_id": str(version_id),
        },
    )
    assert deployed.status_code == HTTP_CREATED, deployed.text
    changed = await app_client.patch(
        f"{TABLES}/{table_id}", json={"collect_interval_ms": 7_200_000}
    )
    assert changed.status_code == HTTP_OK, changed.text
    quota = InMemoryCache()
    with monkeypatch.context() as scope:
        scope.setattr(Cache, "incr_in_window", quota.incr_in_window)
        response = await app_client.get(f"{OPEN}/period")
    assert response.status_code == HTTP_OK, response.text
    assert data_of(response)["data_period"] == expected
    refreshed = await app_client.get(
        f"/api/v1/platform/modeling-model-versions/{version_id}"
    )
    assert refreshed.status_code == HTTP_OK, refreshed.text
    assert data_of(refreshed)["signature"]["data_period"] == expected


async def test_legacy_model_returns_an_unknown_data_period(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证缺失周期元数据的旧模型返回空数据周期。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, _ = await _served(
        app_client, db_session, worker_sessions, "legacy-period"
    )
    version = await db_session.get(
        ModelingModelVersion, uuid.UUID(deployment["model_version_id"])
    )
    assert version is not None
    version.signature_json = {
        key: value
        for key, value in version.signature_json.items()
        if key != "data_period"
    }
    await db_session.commit()
    response = await app_client.get(f"{OPEN}/{deployment['code']}")
    assert response.status_code == HTTP_OK, response.text
    assert data_of(response)["data_period"] is None


@pytest.mark.parametrize("suffix", ["", ":predict", ":detect", ":calculate"])
async def test_all_model_calls_reject_untrusted_identity(
    app_client: httpx.AsyncClient, suffix: str
) -> None:
    """验证开放模型全部端点拒绝不可信身份。Args: app_client, suffix。"""
    response = await app_client.request(
        "POST" if suffix else "GET",
        f"{OPEN}/unknown{suffix}",
        json=_rows() if suffix else None,
        headers={"X-Auth-Sig": "", "X-Api-Key": "dtmk_legacy-key"},
    )
    assert response.status_code == HTTP_UNAUTHORIZED
    assert code_of(response) == UNAUTHENTICATED


@pytest.mark.parametrize("suffix", ["", ":predict", ":detect", ":calculate"])
async def test_model_calls_need_account_permission(
    app_client: httpx.AsyncClient, sign: SignHeaders, suffix: str
) -> None:
    """验证开放模型端点校验账号访问权限。Args: app_client, sign, suffix。"""
    response = await app_client.request(
        "POST" if suffix else "GET",
        f"{OPEN}/unknown{suffix}",
        json=_rows() if suffix else None,
        headers=sign(codes=("ac:view",)),
    )
    assert response.status_code == HTTP_FORBIDDEN


async def test_deployment_key_issuance_is_retired(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证部署级密钥签发接口已下线。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, _ = await _served(
        app_client, db_session, worker_sessions, "retired-keys"
    )
    response = await app_client.post(
        f"{DEPLOYMENTS}/{deployment['id']}/api-keys", json={"name": "不再签发"}
    )
    assert response.status_code == 410
    assert code_of(response) == 41430
    assert "用户 APIKey" in response.json()["message"]
    assert (
        data_of(
            await app_client.get(f"{DEPLOYMENTS}/{deployment['id']}/api-keys")
        )
        == []
    )


async def test_a_disabled_deployment_says_so_instead_of_answering(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证停用部署后预测返回 403 与停用错误码。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, caller_headers = await _served(
        app_client, db_session, worker_sessions, "opensix"
    )
    patched = await app_client.patch(
        f"{DEPLOYMENTS}/{deployment['id']}", json={"is_enabled": False}
    )
    assert patched.status_code == HTTP_OK, patched.text
    response = await app_client.post(
        f"{OPEN}/{deployment['code']}:predict",
        json=_rows(),
        headers=caller_headers,
    )
    assert response.status_code == HTTP_FORBIDDEN
    assert code_of(response) == DEPLOYMENT_DISABLED


async def test_too_many_rows_are_refused_with_the_limit_spelled_out(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证超出单次行数上限时拒绝并提示上限。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, caller_headers = await _served(
        app_client, db_session, worker_sessions, "openseven"
    )
    await app_client.patch(
        f"{DEPLOYMENTS}/{deployment['id']}", json={"max_rows_per_call": 2}
    )
    response = await app_client.post(
        f"{OPEN}/{deployment['code']}:predict",
        json={"rows": [{TEMPERATURE: 20.0, LOAD: 400.0}] * 3},
        headers=caller_headers,
    )
    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == PREDICT_REQUEST_INVALID
    assert "2 行" in response.json()["message"]


async def test_a_value_outside_the_training_range_is_flagged(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证超范围输入返回警告但不泄露范围边界，且拒绝非法类型。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, caller_headers = await _served(
        app_client, db_session, worker_sessions, "openeight"
    )
    response = await app_client.post(
        f"{OPEN}/{deployment['code']}:predict",
        json=_rows(FAR_OUTSIDE),
        headers=caller_headers,
    )
    assert response.status_code == HTTP_OK, response.text
    answer = data_of(response)
    assert answer["predictions"][0] is not None
    kinds = [item["kind"] for item in answer["warnings"]]
    assert "out_of_training_range" in kinds
    assert {item["row"] for item in answer["warnings"]} == {0}
    assert str(FAR_OUTSIDE) not in response.text

    invalid = await app_client.post(
        f"{OPEN}/{deployment['code']}:predict",
        json={"rows": [{TEMPERATURE: "合成无效温度", LOAD: 400.0}]},
        headers=caller_headers,
    )
    assert invalid.status_code == HTTP_BAD_REQUEST
    assert "第 1 行" in invalid.json()["message"]


async def test_an_unknown_code_is_a_plain_not_found(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未知部署编码返回 404。Args: app_client。"""
    response = await app_client.post(
        f"{OPEN}/there-is-no-such-thing:predict",
        json=_rows(),
        headers={"X-Api-Key": "dtmk_whatever-this-is-not-real"},
    )
    assert response.status_code == HTTP_NOT_FOUND


async def test_a_deployment_can_be_taken_down(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证删除部署后对应调用入口返回 404。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, caller_headers = await _served(
        app_client, db_session, worker_sessions, "openten"
    )
    removed = await app_client.delete(f"{DEPLOYMENTS}/{deployment['id']}")
    assert removed.status_code == HTTP_NO_CONTENT, removed.text
    response = await app_client.post(
        f"{OPEN}/{deployment['code']}:predict",
        json=_rows(),
        headers=caller_headers,
    )
    assert response.status_code == HTTP_NOT_FOUND


async def test_a_successful_call_lands_in_the_stats(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证成功调用写入统计且不泄露业务入参。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, caller_headers = await _served(
        app_client, db_session, worker_sessions, "openeleven"
    )
    await app_client.post(
        f"{OPEN}/{deployment['code']}:predict",
        json=_rows(),
        headers=caller_headers,
    )
    response = await app_client.get(
        f"{DEPLOYMENTS}/{deployment['id']}/call-stats"
    )
    assert response.status_code == HTTP_OK, response.text
    stats = data_of(response)
    assert stats[0]["total"] == 1
    assert stats[0]["failed"] == 0
    assert str(SAMPLE_LOAD) not in response.text


async def test_account_calls_do_not_reference_deployment_keys(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证账号调用日志记录调用账号与链路标识且无部署密钥引用。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, _ = await _served(
        app_client, db_session, worker_sessions, "call-owner"
    )
    response = await app_client.post(
        f"{OPEN}/{deployment['code']}:predict", json=_rows()
    )
    assert response.status_code == HTTP_OK
    rows = list((await db_session.scalars(select(ModelingCallLog))).all())
    assert len(rows) == 1
    assert rows[0].api_key_id is None
    assert rows[0].account_user_id == uuid.UUID(
        app_client.headers["x-auth-user-id"]
    )
    assert rows[0].trace_id == response.json()["trace_id"]


async def test_quota_is_independent_for_each_account_and_deployment(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
    sign: SignHeaders,
) -> None:
    """验证调用限流配额按账号与部署维度独立计数。

    Args: app_client, db_session, worker_sessions, sign。
    """
    deployment, _ = await _served(
        app_client, db_session, worker_sessions, "quota-one"
    )
    await app_client.patch(
        f"{DEPLOYMENTS}/{deployment['id']}", json={"rate_limit_per_minute": 1}
    )
    second, _ = await _served(
        app_client, db_session, worker_sessions, "quota-two"
    )
    await app_client.patch(
        f"{DEPLOYMENTS}/{second['id']}", json={"rate_limit_per_minute": 1}
    )
    url = f"{OPEN}/{deployment['code']}:predict"
    assert (await app_client.post(url, json=_rows())).status_code == HTTP_OK
    limited = await app_client.post(url, json=_rows())
    assert limited.status_code == 429
    assert limited.headers["retry-after"] == "60"
    assert limited.json()["code"] == 40002
    assert limited.json()["trace_id"]
    other = sign(codes=("modeling:view",))
    assert (
        await app_client.post(url, json=_rows(), headers=other)
    ).status_code == HTTP_OK
    assert (
        await app_client.post(f"{OPEN}/quota-two:predict", json=_rows())
    ).status_code == HTTP_OK
