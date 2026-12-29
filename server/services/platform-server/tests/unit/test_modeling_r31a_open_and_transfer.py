"""验证 R31a 开放推理单趟执行、规则计算单次解析与版本统一加载契约。"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.errors import (
    DeploymentDisabled,
    DeploymentNotFound,
    DeploymentUnservable,
    ModelVersionNotFound,
    PredictRequestInvalid,
)
from platform_server.apps.modeling.models import (
    ModelingDeployment,
    ModelingModelVersion,
    ModelingRuleVersion,
    ModelVersion,
)
from platform_server.apps.modeling.operators import (
    EnergyRules,
    OperatorError,
    energy_rule_calculation,
    registry,
)
from platform_server.apps.modeling.operators.anomaly import TASK_ANOMALY
from platform_server.apps.modeling.operators.energy_rule_math import (
    number_of as real_number_of,
)
from platform_server.apps.modeling.schemas import OpenModelPredictIn
from platform_server.apps.modeling.schemas.calculation import (
    OpenModelCalculateIn,
)
from platform_server.apps.modeling.schemas.detection import OpenModelDetectIn
from platform_server.apps.modeling.services import (
    calculation,
    deployment_service,
    deployment_version_change,
    detection,
    open_model_service,
)
from platform_server.apps.modeling.services.artifact_store import (
    ArtifactRejected,
)
from platform_server.apps.modeling.services.open_model_service import (
    OpenModelDeps,
    ResolvedCall,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.serving import (
    SERVING_FORMAT_VERSION,
)

NOW = datetime(2026, 12, 29, 3, 0, tzinfo=UTC)  # 固定测试时间戳
ACTOR = Actor(
    user_id="user-r31a", name="R31a测试", source_ip="127.0.0.1"
)  # 测试操作主体


class _DirectInference:
    """支持预设预测结果与同步规则计算的测试推理替身。"""

    def __init__(
        self,
        predictions: list[float | None] | None = None,
        *,
        error: Exception | None = None,
    ) -> None:
        """初始化预设预测结果或异常。Args: predictions, error。"""
        self._predictions = predictions if predictions is not None else [0.2]
        self._error = error
        self.seen_requests: list[Any] = []

    async def predict(
        self, request: Any, _identity: object, _store: object
    ) -> list[float | None]:
        """记录预测请求并返回预设分数或抛出预设异常。

        Args: request, _identity, _store。
        """
        self.seen_requests.append(request)
        if self._error is not None:
            raise self._error
        return list(self._predictions)

    async def calculate(self, task: Callable[[], Any]) -> Any:
        """直接执行规则计算回调并在返回异常时抛出。Args: task。"""
        outcome = task()
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


class _StubSession:
    """记录精确表主键查询并返回预设实体的会话替身。"""

    def __init__(
        self, store: dict[tuple[type[object], uuid.UUID], object] | None = None
    ) -> None:
        """初始化预设实体存储与查询日志。Args: store。"""
        self.store = store or {}
        self.get_calls: list[tuple[type[object], uuid.UUID]] = []

    async def get(
        self, entity: type[object], ident: uuid.UUID, **kwargs: object
    ) -> object | None:
        """记录精确表查询并返回对应对象。Args: entity, ident, kwargs。"""
        del kwargs
        self.get_calls.append((entity, ident))
        return self.store.get((entity, ident))


def _deps(inference: _DirectInference) -> OpenModelDeps:
    """用给定推理替身构造开放模型依赖对象。Args: inference。"""
    return cast(
        "OpenModelDeps",
        type("Deps", (), {"inference": inference, "store": None})(),
    )


def _detect_in(rows: list[dict[str, Any]]) -> OpenModelDetectIn:
    """构造异常检测请求模型。Args: rows。"""
    return OpenModelDetectIn.model_validate({"rows": rows})


def _calc_in(rows: list[dict[str, Any]]) -> OpenModelCalculateIn:
    """构造规则计算请求模型。Args: rows。"""
    return OpenModelCalculateIn.model_validate({"rows": rows})


def _predict_in(rows: list[dict[str, Any]]) -> OpenModelPredictIn:
    """构造通用预测请求模型。Args: rows。"""
    return OpenModelPredictIn.model_validate({"rows": rows})


def _fail_async(label: str) -> Callable[..., Any]:
    """构造调用即失败的异步断言桩。Args: label。"""

    async def fail(*args: object, **kwargs: object) -> object:
        """断言该异步路径不应被触发。Args: args, kwargs。"""
        del args, kwargs
        raise AssertionError(f"unexpected call: {label}")

    return fail


def _fail_sync(label: str) -> Callable[..., Any]:
    """构造调用即失败的同步断言桩。Args: label。"""

    def fail(*args: object, **kwargs: object) -> object:
        """断言该同步路径不应被触发。Args: args, kwargs。"""
        del args, kwargs
        raise AssertionError(f"unexpected call: {label}")

    return fail


def _make_version(
    *,
    task: str = "regression",
    signature: dict[str, object] | None = None,
    serving: dict[str, object] | None = None,
    is_servable: bool = True,
) -> ModelVersion:
    """构造测试用模型版本或规则版本 ORM 实例。

    Args: task, signature, serving, is_servable。
    """
    is_rule = task == "rule_calculation"
    fields: dict[str, Any] = {
        "id": uuid.uuid4(),
        "pipeline_id": uuid.uuid4(),
        "run_id": uuid.uuid4(),
        "version": 1,
        "name": "版本-1",
        "algo": "energy_rules" if is_rule else "linear_regression",
        "task": task,
        "servable": is_servable,
        "serving_channel": "json",
        "unservable_reason": None if is_servable else "版本已停用",
        "serving_json": serving or {},
        "feature_keys": ["能耗", "产量"] if is_rule else ["温度"],
        "signature_json": signature
        or {"inputs": [{"key": "温度", "dtype": "number"}]},
        "target_key": None if is_rule or task == TASK_ANOMALY else "目标",
        "metrics_json": {},
        "fingerprint_json": {},
        "description": None,
        "folder_id": None,
        "archived_at": None,
        "created_by": ACTOR.user_id,
        "created_by_name": ACTOR.name,
        "created_at": NOW,
    }
    return (ModelingRuleVersion if is_rule else ModelingModelVersion)(**fields)


def _make_deployment(
    version: ModelVersion,
    *,
    max_rows_per_call: int = 10,
    is_enabled: bool = True,
    code: str = "dep-r31a",
) -> ModelingDeployment:
    """构造指向指定版本的部署 ORM 实例。

    Args: version, max_rows_per_call, is_enabled, code。
    """
    is_rule = isinstance(version, ModelingRuleVersion)
    return ModelingDeployment(
        id=uuid.uuid4(),
        code=code,
        revision=2,
        model_version_id=None if is_rule else version.id,
        rule_version_id=version.id if is_rule else None,
        name="对外服务",
        description="说明",
        is_enabled=is_enabled,
        max_rows_per_call=max_rows_per_call,
        rate_limit_per_minute=60,
        created_by=None,
        created_by_name=ACTOR.name,
        created_at=NOW,
        updated_at=NOW,
    )


def _make_resolved(
    version: ModelVersion, *, max_rows_per_call: int = 10
) -> ResolvedCall:
    """构造已解析调用上下文。Args: version, max_rows_per_call。"""
    deployment = _make_deployment(version, max_rows_per_call=max_rows_per_call)
    return ResolvedCall(
        deployment=deployment, version=version, user_id=uuid.uuid4()
    )


def _rule_serving(kind: str = "unit_consumption") -> dict[str, object]:
    """构造单步骤能源规则可服务表示。Args: kind。"""
    operator, _ = registry.build("energy_rules", {"kind": kind})
    assert isinstance(operator, EnergyRules)
    columns = operator.input_columns()
    return {
        "format_version": SERVING_FORMAT_VERSION,
        "task": "rule_calculation",
        "entry_columns": [{"key": key, "dtype": "number"} for key in columns],
        "steps": [
            {
                "operator": "energy_rules",
                "config": {"kind": kind},
                "fitted": operator.dump_fitted(),
                "expected_input_columns": list(columns),
            }
        ],
    }


def _capture_call_logs(
    monkeypatch: pytest.MonkeyPatch,
) -> list[tuple[int, int, int | None]]:
    """拦截调用日志记录并返回 (row_count, status, error_code) 列表。

    Args: monkeypatch。
    """
    logs: list[tuple[int, int, int | None]] = []

    async def record(
        _deps: OpenModelDeps,
        resolved: ResolvedCall,
        _started: float,
        status: int,
        error_code: int | None,
    ) -> None:
        """收集调用记录字段。

        Args: _deps, resolved, _started, status, error_code。
        """
        logs.append((resolved.row_count, status, error_code))

    monkeypatch.setattr(open_model_service, "record_call", record)
    return logs


def _nonnegative(value: Any, key: str) -> Any:
    """在计数测试桩中复现非负规则约束。Args: value, key。"""
    if value < 0:
        raise OperatorError(f"指标「{key}」不能为负值")
    return value


async def test_detect_single_pass_scores_without_predict_and_keeps_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证异常检测单趟进入共享评分且保留行数上限、时间戳与有限性守卫。

    Args: monkeypatch。
    """
    logs = _capture_call_logs(monkeypatch)
    monkeypatch.setattr(
        open_model_service, "predict", _fail_async("open_model_service.predict")
    )
    monkeypatch.setattr(
        open_model_service,
        "_as_args",
        _fail_sync("open_model_service._as_args"),
    )
    entry_calls = 0
    original_entry_of = open_model_service.entry_of

    def counting_entry_of(version: ModelVersion) -> list[dict[str, object]]:
        """统计签名解析次数。Args: version。"""
        nonlocal entry_calls
        entry_calls += 1
        return original_entry_of(version)

    monkeypatch.setattr(open_model_service, "entry_of", counting_entry_of)
    version = _make_version(
        task=TASK_ANOMALY,
        signature={
            "inputs": [
                {
                    "key": "温度",
                    "dtype": "number",
                    "training_stats": {"min": 10.0, "max": 30.0},
                },
                {"key": "模式", "dtype": "string"},
                {"key": "启停", "dtype": "bool"},
            ]
        },
    )
    resolved = _make_resolved(version, max_rows_per_call=2)
    inference = _DirectInference([0.4, 1.5])
    deps = _deps(inference)
    sample = {"温度": 20.0, "模式": "A", "启停": True}

    out = await detection.detect(
        deps=deps,
        resolved=resolved,
        payload=_detect_in(
            [
                {
                    "温度": 20,
                    "模式": "自动",
                    "启停": True,
                    "__ts__": "2026-11-04T08:00:00+08:00",
                },
                {"温度": 45.0, "模式": "手动", "启停": False},
            ]
        ),
    )
    assert entry_calls == 1
    assert [item.is_anomaly for item in out.results] == [False, True]
    assert [(item.row, item.column) for item in out.warnings] == [(1, "温度")]
    assert inference.seen_requests[0].rows == [
        ([20.0, "自动", True], datetime(2026, 11, 4, tzinfo=UTC)),
        ([45.0, "手动", False], None),
    ]
    assert logs[-1] == (2, 200, None)

    with pytest.raises(PredictRequestInvalid, match="一次最多算 2 行"):
        await detection.detect(
            deps=deps, resolved=resolved, payload=_detect_in([sample] * 3)
        )
    assert logs[-1] == (3, 400, 41423)

    with pytest.raises(PredictRequestInvalid, match="带时区"):
        await detection.detect(
            deps=deps,
            resolved=resolved,
            payload=_detect_in([{**sample, "__ts__": "2026-11-04T08:00:00"}]),
        )
    assert logs[-1] == (1, 400, 41423)

    for bad_score in (float("inf"), float("nan")):
        with pytest.raises(PredictRequestInvalid, match="超出了数值范围"):
            await detection.detect(
                deps=_deps(_DirectInference([bad_score])),
                resolved=resolved,
                payload=_detect_in([sample]),
            )
        assert logs[-1] == (1, 400, 41423)

    with pytest.raises(DeploymentUnservable, match="未产生有效异常分数"):
        await detection.detect(
            deps=_deps(_DirectInference([None])),
            resolved=resolved,
            payload=_detect_in([sample]),
        )
    assert logs[-1] == (1, 410, 41420)


async def test_detect_and_score_rows_error_branches(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证异常检测的非法任务、空签名、额外字段、超界值与制品拒绝分支。

    Args: monkeypatch。
    """
    logs = _capture_call_logs(monkeypatch)
    deps = _deps(_DirectInference(error=ArtifactRejected("制品校验失败")))
    one_row = _detect_in([{"温度": 1.0}])

    with pytest.raises(PredictRequestInvalid, match="不是异常检测模型"):
        await detection.detect(
            deps=deps,
            resolved=_make_resolved(_make_version(task="regression")),
            payload=one_row,
        )
    assert logs[-1] == (1, 400, 41423)

    empty_sig = _make_resolved(
        _make_version(task=TASK_ANOMALY, signature={"inputs": []})
    )
    with pytest.raises(DeploymentUnservable, match="缺少输入签名"):
        await detection.detect(deps=deps, resolved=empty_sig, payload=one_row)
    assert logs[-1] == (1, 410, 41420)

    anomaly = _make_resolved(_make_version(task=TASK_ANOMALY))
    with pytest.raises(PredictRequestInvalid, match="签名之外的字段"):
        await detection.detect(
            deps=deps,
            resolved=anomaly,
            payload=_detect_in([{"温度": 1.0, "额外": 2.0}]),
        )
    with pytest.raises(PredictRequestInvalid, match="受支持的有限数值"):
        await detection.detect(
            deps=deps,
            resolved=anomaly,
            payload=_detect_in([{"温度": 10**400}]),
        )
    with pytest.raises(DeploymentUnservable, match="制品校验失败"):
        await detection.detect(deps=deps, resolved=anomaly, payload=one_row)
    assert logs[-1] == (1, 410, 41420)


async def test_predict_and_record_covers_typed_args_and_guards(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证通用预测移除冗余开关后仍保持类型校验、行数限额与失败记录。

    Args: monkeypatch。
    """
    logs = _capture_call_logs(monkeypatch)
    inference = _DirectInference([42.0])
    deps = _deps(inference)

    with pytest.raises(PredictRequestInvalid, match=":calculate"):
        await open_model_service.predict_and_record(
            deps=deps,
            resolved=_make_resolved(_make_version(task="rule_calculation")),
            payload=_predict_in([{"能耗": 1}]),
        )
    assert logs[-1] == (1, 400, 41423)

    version = _make_version(
        task="regression",
        signature={
            "inputs": [
                {"key": "类别", "dtype": "string", "is_required": True},
                {"key": "标志", "dtype": "bool"},
                {"key": "温度", "dtype": "number"},
            ]
        },
    )
    resolved = _make_resolved(version, max_rows_per_call=1)
    out = await open_model_service.predict_and_record(
        deps=deps,
        resolved=resolved,
        payload=_predict_in([{"类别": "A", "标志": None, "温度": 10}]),
    )
    assert out.predictions == [42.0]
    assert inference.seen_requests[0].rows == [(["A", None, 10.0], None)]
    assert logs[-1] == (1, 200, None)

    with pytest.raises(PredictRequestInvalid, match="一次最多算 1 行"):
        await open_model_service.predict_and_record(
            deps=deps,
            resolved=resolved,
            payload=_predict_in([{"类别": "A", "温度": 10}] * 2),
        )
    assert logs[-1] == (2, 400, 41423)

    with pytest.raises(PredictRequestInvalid, match="缺少「类别」"):
        await open_model_service.predict_and_record(
            deps=deps, resolved=resolved, payload=_predict_in([{"温度": 10}])
        )


async def test_calculate_parses_decimal_once_and_preserves_strict_rejections(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证规则计算跳过重复 Decimal 预解析并保持全部严格校验与错误映射。

    Args: monkeypatch。
    """
    logs = _capture_call_logs(monkeypatch)
    parse_calls = 0

    def counting_nonnegative(row: Any, key: str) -> Any:
        """统计底层十进制解析调用次数并校验非负。Args: row, key。"""
        nonlocal parse_calls
        parse_calls += 1
        return _nonnegative(real_number_of(row, key), key)

    monkeypatch.setattr(
        energy_rule_calculation, "nonnegative_of", counting_nonnegative
    )
    version = _make_version(
        task="rule_calculation",
        signature={
            "inputs": [
                {"key": "能耗", "dtype": "number"},
                {"key": "产量", "dtype": "number"},
            ]
        },
        serving=_rule_serving("unit_consumption"),
    )
    resolved = _make_resolved(version, max_rows_per_call=2)
    deps = _deps(_DirectInference())

    out = await calculation.calculate_and_record(
        deps=deps,
        resolved=resolved,
        payload=_calc_in(
            [{"能耗": "0.3", "产量": "0.1"}, {"能耗": 10, "产量": 2.5}]
        ),
    )
    assert parse_calls == 4
    assert [row["unit_consumption"] for row in out.results] == ["3", "4"]
    assert logs[-1] == (2, 200, None)

    invalid_rows: list[dict[str, Any]] = [
        {"能耗": " 2 ", "产量": "1"},
        {"能耗": "NaN", "产量": "1"},
        {"能耗": "Infinity", "产量": "1"},
        {"能耗": True, "产量": "1"},
        {"能耗": None, "产量": "1"},
        {"能耗": "1", "产量": "1", "多余": "1"},
        {"能耗": "1" * 129, "产量": "1"},
        {"能耗": 1e101, "产量": "1"},
        {"能耗": "1", "产量": "1e-100"},
        {"能耗": "-1", "产量": "1"},
        {"能耗": "1", "产量": "0"},
    ]
    for bad_row in invalid_rows:
        with pytest.raises(PredictRequestInvalid) as exc_info:
            await calculation.calculate_and_record(
                deps=deps, resolved=resolved, payload=_calc_in([bad_row])
            )
        assert (exc_info.value.http_status, exc_info.value.code) == (400, 41423)
        assert logs[-1] == (1, 400, 41423)

    with pytest.raises(PredictRequestInvalid, match="不是规则计算模型"):
        await calculation.calculate_and_record(
            deps=deps,
            resolved=_make_resolved(_make_version(task="regression")),
            payload=_calc_in([{"能耗": 1, "产量": 1}]),
        )
    with pytest.raises(PredictRequestInvalid, match="一次最多计算 2 行"):
        await calculation.calculate_and_record(
            deps=deps,
            resolved=resolved,
            payload=_calc_in([{"能耗": 1, "产量": 1}] * 3),
        )
    with pytest.raises(DeploymentUnservable, match="缺少输入签名"):
        await calculation.calculate_and_record(
            deps=deps,
            resolved=_make_resolved(
                _make_version(
                    task="rule_calculation",
                    signature={"inputs": []},
                    serving=_rule_serving("unit_consumption"),
                )
            ),
            payload=_calc_in([{"能耗": 1, "产量": 1}]),
        )


async def test_require_deployment_version_unifies_exact_table_lookup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证统一版本加载助手在对外解析与部署管理路径均只查精确版本表。

    Args: monkeypatch。
    """
    rule = _make_version(task="rule_calculation", is_servable=True)
    unservable = _make_version(task="regression", is_servable=False)
    rule_dep = _make_deployment(rule, code="rule-open")
    disabled_dep = _make_deployment(rule, is_enabled=False, code="disabled")
    unservable_dep = _make_deployment(unservable, code="unservable")
    stub = _StubSession(
        {
            (ModelingRuleVersion, rule.id): rule,
            (ModelingModelVersion, unservable.id): unservable,
        }
    )
    session = cast("AsyncSession", stub)

    assert (
        await deployment_service.require_deployment_version(session, rule_dep)
        is rule
    )
    assert (
        await deployment_version_change.require_deployment_version(
            session, rule_dep
        )
        is rule
    )
    assert stub.get_calls == [(ModelingRuleVersion, rule.id)] * 2

    stub.get_calls.clear()
    by_code = {
        rule_dep.code: rule_dep,
        disabled_dep.code: disabled_dep,
        unservable_dep.code: unservable_dep,
    }

    async def fake_by_code(
        _session: AsyncSession, code: str
    ) -> ModelingDeployment | None:
        """按部署编码返回预设部署对象。Args: _session, code。"""
        return by_code.get(code)

    monkeypatch.setattr(
        open_model_service.deployment_crud, "get_by_code", fake_by_code
    )
    user_id = uuid.uuid4()
    resolved = await open_model_service.resolve_call(
        session, code="rule-open", user_id=user_id
    )
    assert (resolved.deployment, resolved.version, resolved.user_id) == (
        rule_dep,
        rule,
        user_id,
    )
    assert stub.get_calls == [(ModelingRuleVersion, rule.id)]

    for code, expected in (
        ("missing", DeploymentNotFound),
        ("disabled", DeploymentDisabled),
        ("unservable", DeploymentUnservable),
    ):
        with pytest.raises(expected):
            await open_model_service.resolve_call(
                session, code=code, user_id=user_id
            )

    del stub.store[(ModelingRuleVersion, rule.id)]
    with pytest.raises(ModelVersionNotFound):
        await open_model_service.resolve_call(
            session, code="rule-open", user_id=user_id
        )
