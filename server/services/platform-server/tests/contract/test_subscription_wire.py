"""验证订阅表名、列名与数据库模式在平台与实时枢纽间一致。"""

from pathlib import Path

from platform_server.apps.dashboard.services.viewers import (
    ID_COLUMN,
    SUBSCRIPTION_SCHEMA,
    SUBSCRIPTION_TABLE,
    TOPIC_COLUMN,
)

ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录
# 实时枢纽源码目录
HUB = ROOT / "server" / "services" / "realtime-hub" / "src" / "realtime_hub"
# 订阅表模型定义文件
SUBSCRIPTION_MODEL = HUB / "apps" / "channel" / "models" / "subscription.py"
HUB_SETTINGS = HUB / "settings.py"  # 枢纽配置文件
# 共享数据库混入定义文件
LIB_DB_MIXINS = ROOT / "server" / "lib" / "src" / "lib" / "db" / "mixins.py"


def test_the_subscription_table_is_the_one_the_hub_writes() -> None:
    """验证订阅表名与实时枢纽模型声明一致。"""
    declared = SUBSCRIPTION_MODEL.read_text(encoding="utf-8")
    assert '__tablename__ = "subscription"' in declared
    assert f"{SUBSCRIPTION_SCHEMA}.subscription" == SUBSCRIPTION_TABLE


def test_the_columns_we_read_are_the_ones_the_hub_declares() -> None:
    """验证读取的订阅主题列与主键列均与枢纽声明一致。"""
    declared = SUBSCRIPTION_MODEL.read_text(encoding="utf-8")
    assert f"{TOPIC_COLUMN}: Mapped" in declared
    assert "UuidPrimaryKeyMixin" in declared
    mixins = LIB_DB_MIXINS.read_text(encoding="utf-8")
    assert f"{ID_COLUMN}: Mapped" in mixins


def test_the_subscription_schema_is_the_one_the_hub_migrates() -> None:
    """验证订阅表所属数据库模式与枢纽配置一致。"""
    assert f'DB_SCHEMA = "{SUBSCRIPTION_SCHEMA}"' in HUB_SETTINGS.read_text(
        encoding="utf-8"
    )
