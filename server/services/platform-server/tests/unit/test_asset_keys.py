"""验证素材对象键规则、类型白名单、引用编解码与模型档位口径。"""

import uuid

import pytest

from platform_server.apps.assets import keys, variants
from platform_server.apps.assets.kinds import ASSET_KINDS, kinds, spec_of
from platform_server.apps.assets.refs import asset_ref, parse_asset_ref

ASSET_ID = uuid.UUID("0192f0aa-0000-7000-8000-000000000001")  # 测试素材 ID


def test_every_registered_kind_has_a_spec() -> None:
    """验证每个已注册素材类型都有对应规格。"""
    assert [spec_of(kind) is not None for kind in kinds()] == [True] * len(
        ASSET_KINDS
    )


def test_every_registered_kind_has_an_object_key() -> None:
    """验证每个已注册素材类型生成互不冲突的对象键。"""
    built = [keys.object_key(kind, ASSET_ID) for kind in kinds()]
    assert len(set(built)) == len(built)


def test_a_model_lives_under_its_own_prefix() -> None:
    """验证模型对象键位于自身专属前缀下。"""
    assert keys.model_key(ASSET_ID).startswith(keys.model_prefix(ASSET_ID))


def test_deleting_a_model_targets_the_whole_prefix() -> None:
    """验证删除模型时清理范围覆盖整个模型前缀。"""
    assert keys.owned_prefix("model", ASSET_ID) == keys.model_prefix(ASSET_ID)


def test_deleting_a_flat_kind_targets_the_object_itself() -> None:
    """验证删除单对象类型时仅定位对象自身键。"""
    assert keys.owned_prefix("image", ASSET_ID) == keys.image_key(ASSET_ID)


def test_the_staging_key_carries_the_kind() -> None:
    """验证暂存对象键包含素材类型段。"""
    assert keys.staging_key("model", ASSET_ID) == f"staging/model/{ASSET_ID}"


def test_staging_is_never_publicly_readable() -> None:
    """验证暂存前缀不被判定为公开可读。"""
    assert keys.is_public(keys.staging_key("model", ASSET_ID)) is False


@pytest.mark.parametrize("kind", ASSET_KINDS)
def test_every_finalized_kind_is_publicly_readable(kind: str) -> None:
    """验证所有正式素材类型的对象键均公开可读。

    Args: kind。
    """
    assert keys.is_public(keys.object_key(kind, ASSET_ID)) is True


def test_a_reference_round_trips() -> None:
    """验证素材引用字符串可往返解析为原素材 ID。"""
    assert parse_asset_ref(asset_ref(ASSET_ID)) == ASSET_ID


def test_a_reference_without_the_prefix_is_rejected() -> None:
    """验证缺少前缀的素材 ID 不被识别为引用。"""
    assert parse_asset_ref(str(ASSET_ID)) is None


def test_a_reference_with_a_broken_uuid_is_rejected() -> None:
    """验证 UUID 非法的素材引用解析失败。"""
    assert parse_asset_ref("asset:not-a-uuid") is None


def test_a_url_is_never_mistaken_for_a_reference() -> None:
    """验证外部 URL 不会被误判为素材引用。"""
    assert parse_asset_ref("https://cdn.example.com/a.glb") is None


def test_a_model_accepts_both_gltf_packagings() -> None:
    """验证模型类型接受 glb 与 gltf 两种媒体类型。"""
    spec = spec_of("model")
    assert spec is not None
    assert spec.accepts("model/gltf-binary") is True
    assert spec.accepts("model/gltf+json") is True


def test_a_model_accepts_the_typeless_fallback() -> None:
    """验证模型类型接受通用二进制流作为兜底媒体类型。"""
    spec = spec_of("model")
    assert spec is not None
    assert spec.accepts("application/octet-stream") is True


def test_an_icon_does_not_accept_a_model() -> None:
    """验证图标类型拒绝模型媒体类型。"""
    spec = spec_of("icon")
    assert spec is not None
    assert spec.accepts("model/gltf-binary") is False


def test_the_icon_budget_is_far_below_the_model_budget() -> None:
    """验证图标体积上限低于模型体积上限。"""
    icon = spec_of("icon")
    model = spec_of("model")
    assert icon is not None
    assert model is not None
    assert icon.max_bytes < model.max_bytes


def test_an_unregistered_kind_has_no_spec() -> None:
    """验证未注册的素材类型返回空规格。"""
    assert spec_of("video") is None


@pytest.mark.parametrize(
    ("variant", "expected"),
    [
        ("original", f"models/{ASSET_ID}/original"),
        ("high", f"models/{ASSET_ID}/high"),
        ("medium", f"models/{ASSET_ID}/medium"),
        ("low", f"models/{ASSET_ID}/low"),
    ],
)
def test_every_variant_lands_under_the_model_prefix(
    variant: str, expected: str
) -> None:
    """验证所有模型档位对象键均位于模型前缀下。

    Args: variant, expected。
    """
    assert keys.model_variant_key(ASSET_ID, variant) == expected


def test_the_original_variant_is_the_plain_model_key() -> None:
    """验证原件档位对应基础模型对象键。"""
    assert keys.model_variant_key(ASSET_ID, "original") == keys.model_key(
        ASSET_ID
    )


def test_deleting_an_asset_sweeps_every_variant() -> None:
    """验证模型删除前缀覆盖原件及全部派生档位。"""
    prefix = keys.owned_prefix("model", ASSET_ID)

    for variant in ("original", "high", "medium", "low"):
        assert keys.model_variant_key(ASSET_ID, variant).startswith(prefix)


def test_the_variant_catalog_matches_the_derived_list() -> None:
    """验证档位规格目录与派生档位列表保持一致。"""
    assert set(variants.derived()) == {"high", "medium", "low"}
    assert all(
        variants.spec_of(name) is not None for name in variants.derived()
    )
    assert variants.spec_of("original") is None
    assert variants.spec_of("nope") is None


def test_every_known_variant_includes_the_original() -> None:
    """验证已知档位判定包含原件并拒绝未知档位。"""
    assert variants.is_known("original")
    assert not variants.is_known("ultra")
