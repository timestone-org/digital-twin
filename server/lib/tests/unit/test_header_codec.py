"""验证签名头编解码契约：空集编码、Unicode 安全编码及非法输入拒绝。"""

from dataclasses import replace

import pytest

from lib.auth import header_codec as codec


def test_empty_permission_set_encodes_to_non_empty_string() -> None:
    """验证空权限集合会被编码为非空字符串。"""
    assert codec.encode_permissions([]) == "W10"


def test_permission_roundtrip_is_order_independent() -> None:
    """验证权限编码解码往返与输入顺序无关并自动去重。"""
    encoded = codec.encode_permissions(["b:x", "a:y", "b:x"])
    assert codec.decode_permissions(encoded) == frozenset({"a:y", "b:x"})


def test_encoded_permissions_use_only_url_safe_alphabet() -> None:
    """验证编码后的权限串仅包含 URL 安全字符。"""
    encoded = codec.encode_permissions(["中文:码", "a/b+c=d"])
    assert set(encoded) <= set(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ" "abcdefghijklmnopqrstuvwxyz0123456789-_"
    )


@pytest.mark.parametrize(
    "raw",
    ["", None, "!!!not-base64!!!", "eyJhIjoxfQ", "W251bGxd"],
    ids=["empty", "none", "not-base64", "not-a-list", "list-of-null"],
)
def test_malformed_permission_header_yields_empty_set(
    raw: str | None,
) -> None:
    """验证非法权限头输入会被解码为空权限集合。Args: raw。"""
    assert codec.decode_permissions(raw) == frozenset()


def test_ascii_identity_encoding_is_identity() -> None:
    """验证纯 ASCII 身份字段编码后保持不变。"""
    assert codec.encode_identity("admin") == "admin"


def test_non_ascii_identity_survives_latin1_header_encoding() -> None:
    """验证非 ASCII 身份字段可安全通过 latin-1 头编码并无损还原。"""
    encoded = codec.encode_identity("张三")
    assert encoded == "%E5%BC%A0%E4%B8%89"
    encoded.encode("latin-1")
    assert codec.decode_identity(encoded) == "张三"


def context(**overrides: str | int) -> codec.SignedContext:
    """构造测试用签名上下文并允许覆盖字段。Args: overrides。"""
    fields: dict[str, str | int] = {
        "user_id": "u1",
        "role": "admin",
        "permissions_b64": "W10",
        "expires_at": 2000,
    }
    fields.update(overrides)
    return codec.SignedContext(**fields)  # type: ignore[arg-type]  # 测试夹具按名传值，类型由 SignedContext 自己收敛


def test_signature_verifies_only_with_matching_fields() -> None:
    """验证签名仅在字段完全一致时通过校验。"""
    signed = context(permissions_b64=codec.encode_permissions(["a"]))
    signature = codec.sign_context("secret", signed)
    assert codec.verify_context("secret", signed, signature=signature, now=1000)
    tampered = context(
        permissions_b64=codec.encode_permissions(["a"]), role="viewer"
    )
    assert not codec.verify_context(
        "secret", tampered, signature=signature, now=1000
    )


def test_expired_signature_is_rejected() -> None:
    """验证已过期的上下文签名会被拒绝。"""
    signed = context()
    signature = codec.sign_context("secret", signed)
    assert not codec.verify_context(
        "secret", signed, signature=signature, now=2000
    )


def test_missing_secret_or_signature_fails_closed() -> None:
    """验证缺少密钥或签名时校验直接失败。"""
    signed = context()
    assert not codec.verify_context("", signed, signature="x", now=1)
    assert not codec.verify_context("s", signed, signature="", now=1)


def test_named_signature_binds_all_legitimate_account_claims() -> None:
    """验证带用户名签名绑定全部账号声明且区别于无名签名。"""
    account = codec.SignedContext(
        user_id="00000000-0000-7000-8000-000000000001",
        role=codec.encode_identity("读者"),
        permissions_b64=codec.encode_permissions(["assets:view"]),
        expires_at=1999999999,
    )
    username = codec.encode_identity("本地验收员")
    before = codec.sign_named_context("unit-test", account, username)
    claims = [
        (
            replace(account, user_id="00000000-0000-7000-8000-000000000002"),
            username,
        ),
        (replace(account, role=codec.encode_identity("维护员")), username),
        (
            replace(account, permissions_b64=codec.encode_permissions([])),
            username,
        ),
        (replace(account, expires_at=account.expires_at + 1), username),
        (account, codec.encode_identity("本地新名字")),
    ]
    assert (
        len(
            {
                before,
                *(
                    codec.sign_named_context("unit-test", updated, name)
                    for updated, name in claims
                ),
            }
        )
        == len(claims) + 1
    )
    assert codec.sign_named_context("unit-test", account, username) == before
    assert before != codec.sign_context("unit-test", account)


def test_named_claim_verification_accepts_only_its_matching_serialization() -> (
    None
):
    """验证带用户名签名校验仅接受完全匹配的密钥、用户名与签名。"""
    account = context()
    first = codec.encode_identity("第一名")
    second = codec.encode_identity("第二名")
    proof = codec.sign_named_context("local-key", account, first)
    assert codec.verify_named_context("local-key", account, first, proof)
    assert not codec.verify_named_context("local-key", account, second, proof)
    assert not codec.verify_named_context("", account, first, proof)
    assert not codec.verify_named_context("local-key", account, "", proof)
    assert not codec.verify_named_context("local-key", account, first, "")
    assert not codec.verify_named_context("local-key", account, first, "合成")
