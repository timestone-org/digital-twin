"""模板快照、实例参数原子性与第三方权限的真实数据库契约。"""

import copy
import uuid

import httpx
import pytest
from conftest import SignHeaders
from pydantic import JsonValue, TypeAdapter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from integration.modeling_helpers import (
    PIPELINES,
    code_of,
    data_of,
    linear_graph,
)
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
    ModelingTemplate,
)

TEMPLATES = "/api/v1/platform/modeling-templates"  # 建模模板接口路径
INSTANCES = "/api/v1/platform/modeling-instances"  # 建模实例接口路径
_OBJECT = TypeAdapter(dict[str, JsonValue])  # 响应字典校验适配器


async def make_template(client: httpx.AsyncClient) -> dict[str, JsonValue]:
    """创建并发布测试用建模模板。Args: client。"""
    pipeline = await client.post(
        PIPELINES,
        json={
            "code": "template-test",
            "name": "能耗模板设计",
            "graph": linear_graph("energy-data"),
        },
    )
    assert pipeline.status_code == 201
    response = await client.post(
        TEMPLATES,
        json={"pipeline_id": data_of(pipeline)["id"], "name": "能耗模板"},
    )
    assert response.status_code == 201
    return _OBJECT.validate_python(data_of(response))


async def make_instance(client: httpx.AsyncClient) -> dict[str, JsonValue]:
    """基于新建模板创建测试用建模实例。Args: client。"""
    template = await make_template(client)
    response = await client.post(
        INSTANCES,
        json={
            "template_id": template["id"],
            "code": "energy-k1",
            "name": "一号机能耗模型",
        },
    )
    assert response.status_code == 201
    return _OBJECT.validate_python(data_of(response))


async def test_publishing_records_the_authenticated_account(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证发布模板时记录当前认证账号及审计信息。

    Args: app_client, db_session。
    """
    assert "X-Auth-Sig-V2" in app_client.headers
    actor = app_client.headers["X-Auth-User-Id"]
    published = await make_template(app_client)
    identity = uuid.UUID(str(published["id"]))
    row = await db_session.get(ModelingTemplate, identity)
    audit = await db_session.scalar(
        select(ModelingConfigurationAudit).where(
            ModelingConfigurationAudit.target_id == identity,
            ModelingConfigurationAudit.action == "template_published",
        )
    )
    assert row is not None
    assert audit is not None
    assert row.created_by == audit.actor_id == actor
    assert row.created_by_name == "测试员"


async def test_deleting_a_template_keeps_its_workflows_and_audits_once(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证删除模板保留工作流且仅记录一次审计。

    Args: app_client, db_session, sign。
    """
    template = await make_template(app_client)
    url = f"{TEMPLATES}/{template['id']}"
    workflow = await app_client.post(
        f"{url}:create-workflow",
        json={"code": "from-template", "name": "普通工作流副本"},
    )
    assert workflow.status_code == 201
    denied = await app_client.delete(url, headers=sign(("modeling:view",)))
    assert denied.status_code == 403

    for _ in range(2):
        deleted = await app_client.delete(url)
        assert deleted.status_code == 204
        assert deleted.content == b""

    assert (await app_client.get(url)).status_code == 404
    assert data_of(await app_client.get(TEMPLATES))["total"] == 0
    assert (
        await app_client.get(f"{PIPELINES}/{template['pipeline_id']}")
    ).status_code == 200
    assert (
        await app_client.get(f"{PIPELINES}/{data_of(workflow)['id']}")
    ).status_code == 200
    template_id = uuid.UUID(str(template["id"]))
    audits = await db_session.scalars(
        select(ModelingConfigurationAudit).where(
            ModelingConfigurationAudit.target_id == template_id,
            ModelingConfigurationAudit.action == "template_deleted",
        )
    )
    assert audits.one().actor_id == app_client.headers["X-Auth-User-Id"]


async def test_deleting_a_template_with_a_legacy_instance_is_rejected(
    app_client: httpx.AsyncClient,
) -> None:
    """验证存在关联实例时拒绝删除模板。Args: app_client。"""
    instance = await make_instance(app_client)
    url = f"{TEMPLATES}/{instance['template_id']}"
    denied = await app_client.delete(url)
    assert denied.status_code == 409
    assert code_of(denied) == 41470
    assert (await app_client.get(url)).status_code == 200
    instance_url = f"{INSTANCES}/{instance['id']}/configuration"
    assert (await app_client.get(instance_url)).status_code == 200


async def test_template_snapshot_survives_design_edits(app_client):
    """验证源工作流修改不影响已发布模板快照。Args: app_client。"""
    template = await make_template(app_client)
    await app_client.patch(
        f"{PIPELINES}/{template['pipeline_id']}",
        json={"graph": linear_graph("changed-data")},
    )
    response = await app_client.get(
        f"{TEMPLATES}/{template['id']}/configuration"
    )
    assert response.status_code == 200
    assert (
        data_of(response)["configuration"]["nodes"]["s"]["table_code"]
        == "energy-data"
    )
    assert len(data_of(response)["nodes"]) == 6
    assert data_of(response)["json_schema"]["additionalProperties"] is False


async def test_all_configuration_is_atomic_and_revision_protected(app_client):
    """验证实例配置全量更新的原子性与修订号保护。Args: app_client。"""
    instance = await make_instance(app_client)
    url = f"{INSTANCES}/{instance['id']}/configuration"
    configuration = data_of(await app_client.get(url))["configuration"]
    configuration["nodes"]["s"]["table_code"] = "another-data"
    response = await app_client.put(
        url, json={"expected_revision": 1, "configuration": configuration}
    )
    assert response.status_code == 200
    assert data_of(response)["revision"] == 2
    stale = await app_client.put(
        url, json={"expected_revision": 1, "configuration": configuration}
    )
    assert stale.status_code == 409
    invalid = copy.deepcopy(configuration)
    invalid["nodes"]["unknown"] = {}
    rejected = await app_client.put(
        url, json={"expected_revision": 2, "configuration": invalid}
    )
    assert rejected.status_code == 400
    persisted = data_of(await app_client.get(url))
    assert persisted["configuration"] == configuration


async def test_disabled_template_blocks_new_instances(app_client):
    """验证禁用后的模板拒绝创建新实例。Args: app_client。"""
    template = await make_template(app_client)
    disabled = await app_client.patch(
        f"{TEMPLATES}/{template['id']}", json={"is_enabled": False}
    )
    assert disabled.status_code == 200
    response = await app_client.post(
        INSTANCES,
        json={
            "template_id": template["id"],
            "code": "disabled",
            "name": "禁用模板",
        },
    )
    assert response.status_code == 409


async def test_third_party_can_instantiate_without_template_design(
    app_client, sign: SignHeaders
):
    """验证无模板设计权限方仍可基于模板创建实例。Args: app_client, sign。"""
    template = await make_template(app_client)
    headers = sign(("modeling:view", "modeling:run"))
    created = await app_client.post(
        INSTANCES,
        headers=headers,
        json={
            "template_id": template["id"],
            "code": "partner",
            "name": "第三方模型",
        },
    )
    assert created.status_code == 201
    refused = await app_client.post(
        TEMPLATES,
        headers=headers,
        json={"pipeline_id": template["pipeline_id"], "name": "不能设计"},
    )
    assert refused.status_code == 403


@pytest.mark.parametrize("suffix", ["", "/configuration"])
async def test_instance_read_requires_permission(
    app_client, sign: SignHeaders, suffix
):
    """验证读取实例详情与配置需要对应权限。Args: app_client, sign, suffix。"""
    instance = await make_instance(app_client)
    response = await app_client.get(
        f"{INSTANCES}/{instance['id']}{suffix}", headers=sign(())
    )
    assert response.status_code == 403


async def test_instances_keep_independent_parameters_and_design_is_not_editable(
    app_client,
):
    """验证实例间参数相互独立且禁止直接编辑拓扑。Args: app_client。"""
    first = await make_instance(app_client)
    second = data_of(
        await app_client.post(
            INSTANCES,
            json={
                "template_id": first["template_id"],
                "code": "energy-k2",
                "name": "二号机",
            },
        )
    )
    url = f"{INSTANCES}/{first['id']}/configuration"
    config = data_of(await app_client.get(url))["configuration"]
    config["nodes"]["s"]["table_code"] = "k1-only"
    assert (
        await app_client.put(
            url, json={"expected_revision": 1, "configuration": config}
        )
    ).status_code == 200
    other = data_of(
        await app_client.get(f"{INSTANCES}/{second['id']}/configuration")
    )
    assert other["configuration"]["nodes"]["s"]["table_code"] == "energy-data"
    assert (
        await app_client.patch(
            f"{PIPELINES}/{first['id']}", json={"graph": linear_graph("bypass")}
        )
    ).status_code == 409
    listed = data_of(
        await app_client.get(PIPELINES, params={"include_instances": "false"})
    )
    assert [row["code"] for row in listed["items"]] == ["template-test"]


async def test_template_versions_and_creation_are_idempotent(app_client):
    """验证模板发布递增版本号且支持幂等重试。Args: app_client。"""
    template = await make_template(app_client)
    payload = {"pipeline_id": template["pipeline_id"], "name": "新版"}
    headers = {"Idempotency-Key": "template-publication-once"}
    first = await app_client.post(TEMPLATES, json=payload, headers=headers)
    replay = await app_client.post(TEMPLATES, json=payload, headers=headers)
    assert first.status_code == replay.status_code == 201
    assert data_of(first)["version"] == 2
    assert data_of(first)["id"] == data_of(replay)["id"]
    assert first.headers["location"].endswith(data_of(first)["id"])


async def test_training_is_idempotent_and_locks_configuration(app_client):
    """验证实例训练幂等发起并在运行期间锁定配置。Args: app_client。"""
    instance = await make_instance(app_client)
    url = f"{INSTANCES}/{instance['id']}:train"
    headers = {"Idempotency-Key": "train-once"}
    first = await app_client.post(url, json={"trigger": "api"}, headers=headers)
    replay = await app_client.post(
        url, json={"trigger": "api"}, headers=headers
    )
    assert first.status_code == replay.status_code == 202
    assert data_of(first)["id"] == data_of(replay)["id"]
    assert (
        await app_client.post(url, json={"trigger": "api"})
    ).status_code == 409
    config_url = f"{INSTANCES}/{instance['id']}/configuration"
    configuration = data_of(await app_client.get(config_url))["configuration"]
    assert (
        await app_client.put(
            config_url,
            json={"expected_revision": 1, "configuration": configuration},
        )
    ).status_code == 409


@pytest.mark.parametrize("change", ["missing", "bad_config", "extra_config"])
async def test_invalid_configuration_never_changes_revision(app_client, change):
    """验证非法实例配置更新被拒绝且不递增修订号。Args: app_client, change。"""
    instance = await make_instance(app_client)
    url = f"{INSTANCES}/{instance['id']}/configuration"
    config = data_of(await app_client.get(url))["configuration"]
    if change == "missing":
        del config["nodes"]["s"]
    elif change == "bad_config":
        config["nodes"]["p"]["test_ratio"] = 5
    else:
        config["nodes"]["m"]["not_a_parameter"] = "ignored?"
    response = await app_client.put(
        url, json={"expected_revision": 1, "configuration": config}
    )
    assert response.status_code == 400
    assert (
        data_of(await app_client.get(f"{INSTANCES}/{instance['id']}"))[
            "revision"
        ]
        == 1
    )


async def test_lists_and_configuration_snapshot_include_matching_identity(
    app_client,
):
    """验证列表检索与配置快照返回匹配的标识信息。Args: app_client。"""
    instance = await make_instance(app_client)
    templates = data_of(
        await app_client.get(TEMPLATES, params={"q": "能耗", "size": 1})
    )
    models = data_of(
        await app_client.get(INSTANCES, params={"q": "energy-k1", "size": 1})
    )
    assert templates["total"] == models["total"] == 1
    assert models["items"][0]["id"] == instance["id"]
    assert (
        data_of(await app_client.get(f"{TEMPLATES}/{instance['template_id']}"))[
            "version"
        ]
        == 1
    )
    snapshot = data_of(
        await app_client.get(f"{INSTANCES}/{instance['id']}/configuration")
    )
    assert snapshot["instance"]["revision"] == 1
    assert snapshot["instance"]["name"] == "一号机能耗模型"
    assert (
        snapshot["configuration"]["nodes"]["s"]["table_code"] == "energy-data"
    )
    combined = data_of(await app_client.get(PIPELINES))
    assert instance["id"] in {row["id"] for row in combined["items"]}


async def test_instance_list_allows_omitted_search_with_page_controls(
    app_client: httpx.AsyncClient,
) -> None:
    """验证实例列表省略搜索词时按分页参数正常返回。Args: app_client。"""
    instance = await make_instance(app_client)
    response = await app_client.get(INSTANCES, params={"page": 1, "size": 20})
    assert response.status_code == 200
    listed = data_of(response)
    assert (listed["page"], listed["size"], listed["total"]) == (1, 20, 1)
    assert [item["id"] for item in listed["items"]] == [instance["id"]]


@pytest.mark.parametrize("keyword", ["", "   "])
async def test_instance_list_treats_empty_search_as_unfiltered(
    app_client: httpx.AsyncClient,
    keyword: str,
) -> None:
    """验证空或纯空白搜索词按无筛选处理。Args: app_client, keyword。"""
    instance = await make_instance(app_client)
    response = await app_client.get(
        INSTANCES, params={"page": 1, "size": 20, "q": keyword}
    )
    assert response.status_code == 200
    listed = data_of(response)
    assert (listed["page"], listed["size"], listed["total"]) == (1, 20, 1)
    assert [item["id"] for item in listed["items"]] == [instance["id"]]


@pytest.mark.parametrize("path", [TEMPLATES, INSTANCES])
async def test_missing_resources_fail_explicitly(app_client, path):
    """验证访问不存在的模板或实例返回未找到错误。Args: app_client, path。"""
    absent = "00000000-0000-4000-8000-000000000123"
    assert (await app_client.get(f"{path}/{absent}")).status_code == 404
    assert (
        await app_client.get(f"{path}/{absent}/configuration")
    ).status_code == 404


async def test_empty_design_cannot_be_published(app_client):
    """验证空工作流设计禁止发布为模板。Args: app_client。"""
    pipeline = data_of(
        await app_client.post(
            PIPELINES, json={"code": "empty-design", "name": "未完成"}
        )
    )
    response = await app_client.post(
        TEMPLATES, json={"pipeline_id": pipeline["id"], "name": "未完成"}
    )
    assert response.status_code == 400
    assert data_of(await app_client.get(TEMPLATES))["total"] == 0
