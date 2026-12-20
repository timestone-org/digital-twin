"""完整编排的素材种子等待 MinIO 完成建桶。"""

import unittest
from pathlib import Path
from typing import TypedDict

import yaml

# 主编排配置文件路径
COMPOSE = Path(__file__).resolve().parents[3] / "docker/compose.yml"


class Migration(TypedDict):
    """迁移作业的 Compose 依赖。"""

    depends_on: dict[str, dict[str, str]]


class Compose(TypedDict):
    """待检查的服务配置。"""

    services: dict[str, Migration]


class ComposeAssetInitializationTests(unittest.TestCase):
    """验证编排中迁移作业等待对象存储建桶完成的依赖契约。"""

    def test_migration_waits_for_the_asset_bucket(self) -> None:
        """验证数据库迁移作业等待 MinIO 建桶作业成功完成后启动。"""
        configuration: Compose = yaml.safe_load(
            COMPOSE.read_text(encoding="utf-8")
        )
        migration = configuration["services"]["database-migrate"]
        assert (
            migration["depends_on"]["minio-init"]["condition"]
            == "service_completed_successfully"
        )
