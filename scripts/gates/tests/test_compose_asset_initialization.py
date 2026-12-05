"""完整编排的素材种子等待 MinIO 完成建桶。"""

import unittest
from pathlib import Path
from typing import TypedDict

import yaml

COMPOSE = Path(__file__).resolve().parents[3] / "docker/compose.yml"


class Migration(TypedDict):
    """迁移作业的 Compose 依赖。"""

    depends_on: dict[str, dict[str, str]]


class Compose(TypedDict):
    """待检查的服务配置。"""

    services: dict[str, Migration]


class ComposeAssetInitializationTests(unittest.TestCase):
    def test_migration_waits_for_the_asset_bucket(self) -> None:
        configuration: Compose = yaml.safe_load(
            COMPOSE.read_text(encoding="utf-8")
        )
        migration = configuration["services"]["database-migrate"]
        assert (
            migration["depends_on"]["minio-init"]["condition"]
            == "service_completed_successfully"
        )
