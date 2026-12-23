"""验证 Milvus 适配器、DSN 解析、过滤转义、Schema 规格与错误分类契约。"""

from __future__ import annotations

from collections.abc import Mapping

import pytest

from lib.db import (
    MILVUS_CAPABILITIES,
    MilvusAdapter,
    MilvusCollectionSpec,
    MilvusError,
    MilvusErrorKind,
    MilvusFieldSpec,
    MilvusIndexSpec,
    PoolProfile,
    VectorEndpoint,
    build_milvus_rest_url,
    classify_milvus_error,
    get_vector_adapter,
    is_collection_not_found,
    is_data_error,
    is_database_not_found,
    milvus_eq_filter,
    milvus_in_filter,
    parse_milvus_dsn,
    quote_milvus_str,
    resolve_vector_adapter,
    validate_milvus_ident,
)


def test_milvus_adapter_url_drivers_and_connect_args() -> None:
    """验证 MilvusAdapter 驱动映射、凭据转义、IPv6 与连接池参数计算。"""
    adapter = MilvusAdapter()
    assert adapter.name == "milvus"
    assert adapter.backend_names == ("milvus", "milvus+http", "milvus+https")
    assert adapter.default_port == 19530
    assert adapter.capabilities == MILVUS_CAPABILITIES
    assert adapter.has_sqlalchemy_engine is False
    assert get_vector_adapter("milvus").name == "milvus"
    assert resolve_vector_adapter("milvus://u:p@h:19530/db").name == "milvus"

    for driver_name in (None, "", "http", "rest", "milvus+http"):
        url = adapter.build_async_url(
            VectorEndpoint(
                host="mv.internal",
                port=19530,
                user="u@1",
                password="p/s:1",
                database="vec_db",
                driver=driver_name,
                options=(("timeout", "5"),),
            )
        )
        assert (
            url
            == "milvus+http://u%401:p%2Fs%3A1@mv.internal:19530/vec_db?timeout=5"
        )

    for tls_driver in ("https", "tls", "milvus+https"):
        tls_url = adapter.build_async_url(
            VectorEndpoint("mv.internal", 19530, "", "", "", driver=tls_driver)
        )
        assert tls_url == "milvus+https://mv.internal:19530"

    ipv6_url = adapter.build_async_url(
        VectorEndpoint("::1", 19530, "root", "pw", "db")
    )
    assert ipv6_url == "milvus+http://root:pw@[::1]:19530/db"

    with pytest.raises(ValueError, match="不支持的 Milvus 驱动"):
        adapter.build_async_url(
            VectorEndpoint("h", 19530, "u", "p", "db", driver="grpc")
        )

    assert adapter.build_connect_args(
        PoolProfile(
            pool_size=4,
            max_overflow=2,
            connect_timeout_s=3.5,
            statement_timeout_ms=500,
        ),
        search_path="ignored",
    ) == {
        "connect_timeout_s": 3.5,
        "request_timeout_s": 1.0,
        "max_connections": 6,
    }
    assert (
        adapter.session_init_statements(PoolProfile(), search_path=None) == ()
    )


def test_parse_dsn_rest_url_and_filter_quoting() -> None:
    """验证 DSN 解析、无凭据 REST URL 拼接、标识符校验与过滤表达式转义。"""
    parsed = parse_milvus_dsn(
        "milvus+https://u%401:p%3A2@mv.internal:29530/vec_prod"
    )
    assert parsed.scheme == "https"
    assert parsed.host == "mv.internal"
    assert parsed.port == 29530
    assert parsed.username == "u@1"
    assert parsed.password == "p:2"
    assert parsed.database == "vec_prod"
    assert parsed.base_url == "https://mv.internal:29530"
    assert parsed.token == "u@1:p:2"

    token_only = parse_milvus_dsn("http://:secret-tok@[::1]/")
    assert token_only.port == 19530
    assert token_only.base_url == "http://[::1]:19530"
    assert token_only.token == "secret-tok"
    assert token_only.database == ""

    no_auth = parse_milvus_dsn("milvus://localhost/default")
    assert no_auth.token == ""
    assert (
        build_milvus_rest_url(
            "milvus+http://root:top-secret@localhost:19530/db",
            "/v2/vectordb/collections/list",
        )
        == "http://localhost:19530/v2/vectordb/collections/list"
    )

    for bad_dsn, expected_match in (
        ("ftp://localhost:19530/db", "协议"),
        ("milvus+http://:19530/db", "主机名"),
        ("milvus+http://localhost:abc/db", "端口格式"),
        ("milvus+http://localhost:0/db", "端口超出范围"),
        ("milvus+http://localhost:19530/a/b", "斜杠"),
        ("milvus+http://localhost:19530/bad-db", "非法的 Milvus 标识符"),
    ):
        with pytest.raises(ValueError, match=expected_match):
            parse_milvus_dsn(bad_dsn)

    assert validate_milvus_ident("valid_Name_1") == "valid_Name_1"
    for bad_ident in ("", "1abc", "bad-name", "a" * 256):
        with pytest.raises(ValueError, match="非法的 Milvus 标识符"):
            validate_milvus_ident(bad_ident)

    assert quote_milvus_str('a\\b"c\nd\re\tf') == '"a\\\\b\\"c\\nd\\re\\tf"'
    with pytest.raises(ValueError, match="空字节"):
        quote_milvus_str("bad\x00value")

    assert milvus_eq_filter("tag", 'x"y') == 'tag == "x\\"y"'
    assert milvus_eq_filter("ordinal", 7) == "ordinal == 7"
    assert milvus_eq_filter("is_ready", True) == "is_ready == true"
    assert milvus_eq_filter("is_ready", False) == "is_ready == false"
    assert milvus_in_filter("tag", ["a", 'b"c']) == 'tag in ["a", "b\\"c"]'
    assert milvus_in_filter("ordinal", [1, 2]) == "ordinal in [1, 2]"
    with pytest.raises(ValueError, match="不能为空"):
        milvus_in_filter("tag", [])
    with pytest.raises(TypeError, match="布尔值"):
        milvus_in_filter("tag", [True])


def test_schema_index_and_collection_spec_validation() -> None:
    """验证字段、索引与集合规格构造时的全部不变量校验。"""
    pk_field = MilvusFieldSpec("pk", "VarChar", is_primary=True, max_length=16)
    vec_field = MilvusFieldSpec("vec", "FloatVector", dim=4)
    spec = MilvusCollectionSpec(
        "valid_col",
        (pk_field, vec_field),
        (MilvusIndexSpec("vec", "idx_vec", "FLAT", "COSINE"),),
    )
    assert spec.primary_key_field == "pk"

    with pytest.raises(ValueError, match="max_length"):
        MilvusFieldSpec("name", "VarChar")
    with pytest.raises(ValueError, match="max_length"):
        MilvusFieldSpec("name", "VarChar", max_length=0)
    with pytest.raises(ValueError, match="维度"):
        MilvusFieldSpec("vec", "FloatVector", dim=0)
    with pytest.raises(ValueError, match="维度"):
        MilvusFieldSpec("vec", "FloatVector", dim=32769)
    with pytest.raises(ValueError, match="不能作为主键"):
        MilvusFieldSpec("vec", "FloatVector", is_primary=True, dim=4)
    with pytest.raises(ValueError, match="不允许可空"):
        MilvusFieldSpec(
            "pk", "VarChar", is_primary=True, max_length=16, is_nullable=True
        )
    with pytest.raises(ValueError, match="INVERTED"):
        MilvusIndexSpec("tag", "idx_t", "INVERTED", metric_type="COSINE")
    with pytest.raises(ValueError, match="metric_type"):
        MilvusIndexSpec("vec", "idx_v", "HNSW")

    with pytest.raises(ValueError, match="至少需要定义一个字段"):
        MilvusCollectionSpec("empty_col", (), ())
    with pytest.raises(ValueError, match="重复字段"):
        MilvusCollectionSpec("dup_col", (pk_field, pk_field), ())
    with pytest.raises(ValueError, match="只能定义一个主键"):
        MilvusCollectionSpec("no_pk", (vec_field,), ())
    with pytest.raises(ValueError, match="未知字段"):
        MilvusCollectionSpec(
            "bad_idx",
            (pk_field, vec_field),
            (MilvusIndexSpec("missing", "idx_m", "INVERTED"),),
        )
    with pytest.raises(ValueError, match="重复索引名"):
        MilvusCollectionSpec(
            "dup_idx",
            (pk_field, vec_field),
            (
                MilvusIndexSpec("vec", "same_name", "FLAT", "IP"),
                MilvusIndexSpec("pk", "same_name", "INVERTED"),
            ),
        )


class _ReadTimeoutException(Exception):
    """用于验证超时异常类名归类的测试异常。"""


class _ConnectErrorException(Exception):
    """用于验证传输连接异常类名归类的测试异常。"""


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        (
            {"error": TimeoutError("late"), "is_write": False},
            (MilvusErrorKind.TIMEOUT, True),
        ),
        (
            {"error": _ReadTimeoutException("read"), "is_write": True},
            (MilvusErrorKind.TIMEOUT, False),
        ),
        ({"http_status": 504}, (MilvusErrorKind.TIMEOUT, True)),
        (
            {"vendor_code": 1800, "message": "Deadline Exceeded"},
            (MilvusErrorKind.TIMEOUT, True),
        ),
        (
            {"vendor_code": 1800, "message": "other error"},
            (MilvusErrorKind.UNKNOWN, False),
        ),
        ({"http_status": 401}, (MilvusErrorKind.AUTH, False)),
        ({"vendor_code": 2001}, (MilvusErrorKind.AUTH, False)),
        ({"message": "Permission Denied"}, (MilvusErrorKind.AUTH, False)),
        ({"vendor_code": 100}, (MilvusErrorKind.COLLECTION_NOT_FOUND, False)),
        (
            {"message": "can't find collection[x]"},
            (MilvusErrorKind.COLLECTION_NOT_FOUND, False),
        ),
        ({"vendor_code": 800}, (MilvusErrorKind.DATABASE_NOT_FOUND, False)),
        (
            {"message": "database does not exist"},
            (MilvusErrorKind.DATABASE_NOT_FOUND, False),
        ),
        ({"http_status": 422}, (MilvusErrorKind.DATA_ERROR, False)),
        ({"vendor_code": 1102}, (MilvusErrorKind.DATA_ERROR, False)),
        ({"error": ValueError("bad")}, (MilvusErrorKind.DATA_ERROR, False)),
        (
            {"message": "invalid dimension mismatch"},
            (MilvusErrorKind.DATA_ERROR, False),
        ),
        (
            {"error": OSError("refused"), "is_write": False},
            (MilvusErrorKind.CONNECTION, True),
        ),
        (
            {"error": _ConnectErrorException("down"), "is_write": True},
            (MilvusErrorKind.CONNECTION, False),
        ),
        (
            {"http_status": 503, "is_write": False},
            (MilvusErrorKind.CONNECTION, True),
        ),
        ({"message": "opaque"}, (MilvusErrorKind.UNKNOWN, False)),
    ],
)
def test_classify_milvus_error_and_predicates(
    kwargs: Mapping[str, object],
    expected: tuple[MilvusErrorKind, bool],
) -> None:
    """验证错误分类矩阵优先级、可重试语义与错误判定辅助函数。

    Args: kwargs, expected。
    """
    actual = classify_milvus_error(**kwargs)  # type: ignore[arg-type]  # 参数化测试透传
    assert actual == expected
    error = MilvusError(
        "failed",
        kind=actual[0],
        vendor_code=100,
        http_status=503,
        is_retryable=actual[1],
        context={"op": "unit"},
    )
    assert error.http_status == 503
    assert error.upstream_http_status == 503
    assert error.vendor_code == 100
    assert error.context["op"] == "unit"
    assert error.context["upstream_http_status"] == 503
    assert "http_status" not in error.context
    assert is_collection_not_found(error) is (
        actual[0] is MilvusErrorKind.COLLECTION_NOT_FOUND
    )
    assert is_database_not_found(error) is (
        actual[0] is MilvusErrorKind.DATABASE_NOT_FOUND
    )
    assert is_data_error(error) is (actual[0] is MilvusErrorKind.DATA_ERROR)
    assert error.is_connection_error is (
        actual[0] in (MilvusErrorKind.CONNECTION, MilvusErrorKind.TIMEOUT)
    )
    assert is_collection_not_found(RuntimeError("x")) is False
    assert is_database_not_found(RuntimeError("x")) is False
    assert is_data_error(RuntimeError("x")) is False
