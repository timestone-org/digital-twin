"""在迁移之后补种内置素材、预设公式与内置特效插件，见 docker/README.md。"""

import asyncio
from pathlib import Path

from lib.config import load_settings_or_exit
from lib.db import Database
from lib.logging import configure_logging, get_logger
from lib.objectstore import create_object_store
from platform_server.apps.assets.services.builtin_assets import (
    seed_builtin_assets,
)
from platform_server.apps.assets.services.builtin_plugins import (
    seed_builtin_effect_plugins,
)
from platform_server.apps.dataset.builtin_formulas import BUILTIN_FORMULAS
from platform_server.apps.dataset.services.formula_library import (
    seed_builtin_formulas,
)
from platform_server.settings import DB_SCHEMA, Settings

_logger = get_logger("platform.seed")


async def run(settings: Settings) -> None:
    """执行一次种子同步。

    Args: settings。
    """
    database = Database(
        dsn=settings.dsn(),
        search_path=settings.db_schema,
        schema_translate_map=settings.db_schema_translate_map((DB_SCHEMA,)),
    )
    try:
        assets_added = await seed_builtin_assets(
            database,
            create_object_store(settings),
            Path(__file__).parent.parent / "seed-assets",
        )
        async with database.session() as session:
            added = await seed_builtin_formulas(session)
            plugins_added = await seed_builtin_effect_plugins(session)
        _logger.info(
            "seed_completed",
            "内置素材、预设公式与内置特效插件同步完成",
            presets=len(BUILTIN_FORMULAS),
            added=added,
            assets_added=assets_added,
            plugins_added=plugins_added,
        )
    finally:
        await database.dispose()


def main() -> None:
    """种子入口。"""
    settings = load_settings_or_exit(Settings)
    configure_logging(
        service=settings.app_name,
        role="seed",
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    asyncio.run(run(settings))


if __name__ == "__main__":
    main()
