"""验证令牌包与密文之间的往返编解码及过期判定契约。"""

import datetime as dt

from ai_server.apps.llm_providers.services.tokens import TokenBundle
from lib.crypto import SecretCipher

CIPHER = SecretCipher("t" * 32, label="test")  # 测试主加密器
OTHER = SecretCipher("z" * 32, label="test")  # 另一密钥加密器


def _bundle(**overrides: object) -> TokenBundle:
    """构造测试用令牌包。

    Args: overrides。
    """
    base: dict[str, object] = {
        "access_token": "at-1",
        "refresh_token": "rt-1",
        "expires_at": dt.datetime.now(dt.UTC) + dt.timedelta(hours=1),
        "id_token": "id-1",
        "account_id": "acc-1",
        "plan_type": "plus",
    }
    base.update(overrides)
    return TokenBundle(
        **base
    )  # pyright: ignore[reportArgumentType]  # 理由：用例造件按名传参


def test_a_bundle_survives_a_round_trip() -> None:
    """验证令牌包加密后解密能完整还原字段。"""
    back = TokenBundle.from_cipher_text(
        _bundle().to_cipher_text(CIPHER), CIPHER
    )
    assert back is not None
    assert back.access_token == "at-1"
    assert back.refresh_token == "rt-1"
    assert back.plan_type == "plus"


def test_the_cipher_text_carries_no_token_in_the_clear() -> None:
    """验证密文不包含明文访问令牌。"""
    assert "at-1" not in _bundle().to_cipher_text(CIPHER)


def test_a_bundle_from_another_key_reads_as_absent() -> None:
    """验证使用不同密钥加密的密文解出为 None。"""
    assert (
        TokenBundle.from_cipher_text(_bundle().to_cipher_text(OTHER), CIPHER)
        is None
    )


def test_a_garbled_cipher_text_reads_as_absent() -> None:
    """验证非法密文解出为 None。"""
    assert TokenBundle.from_cipher_text("不是密文", CIPHER) is None


def test_a_bundle_missing_a_token_reads_as_absent() -> None:
    """验证缺少必需令牌字段的密文解出为 None。"""
    text = CIPHER.encrypt('{"access_token": "at-1"}')
    assert TokenBundle.from_cipher_text(text, CIPHER) is None


def test_a_token_within_the_skew_counts_as_stale() -> None:
    """验证处于提前量窗口内的令牌被判定为过期。"""
    soon = _bundle(expires_at=dt.datetime.now(dt.UTC) + dt.timedelta(minutes=2))
    assert soon.is_stale(skew_s=300)
    assert not soon.is_stale(skew_s=0)


def test_a_fresh_token_is_not_stale() -> None:
    """验证有效期充足的令牌不被判定为过期。"""
    assert not _bundle().is_stale(skew_s=300)


def test_a_cipher_text_that_is_not_json_reads_as_absent() -> None:
    """验证解密后非 JSON 的内容解出为 None。"""
    assert (
        TokenBundle.from_cipher_text(CIPHER.encrypt("不是 JSON"), CIPHER)
        is None
    )


def test_a_cipher_text_holding_a_list_reads_as_absent() -> None:
    """验证解密后为 JSON 列表的内容解出为 None。"""
    assert (
        TokenBundle.from_cipher_text(CIPHER.encrypt("[1, 2]"), CIPHER) is None
    )
