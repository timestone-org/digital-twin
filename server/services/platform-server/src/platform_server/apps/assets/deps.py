"""提供素材业务域的 FastAPI 依赖注入项。"""

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit
from lib.stream import StreamGroup, StreamLike
from platform_server.apps.assets.services.compress_queue import (
    CompressMessage,
    dispatch_compression,
)
from platform_server.apps.assets.services.replacement import Sessions
from platform_server.container import Container
from platform_server.deps import (
    get_caller,
    get_container,
    get_object_store,
    get_session,
    get_stream,
    require,
)

__all__ = [
    "CompressDispatcher",
    "get_caller",
    "get_compress_dispatcher",
    "get_container",
    "get_object_store",
    "get_session",
    "require",
]


@dataclass(frozen=True)
class CompressDispatcher:
    """模型压缩任务派发器。"""

    stream: StreamLike
    target: StreamGroup

    def after_commit(
        self, session: AsyncSession, message: CompressMessage
    ) -> None:
        """登记事务提交后的压缩任务派发。

        Args: session, message。
        """
        after_commit(session, lambda: self.dispatch(message))

    async def dispatch(self, message: CompressMessage) -> None:
        """立即派发一次模型压缩任务。

        Args: message。
        """
        await dispatch_compression(
            self.stream, target=self.target, message=message
        )


def get_compress_dispatcher(
    container: Annotated[Container, Depends(get_container)],
    stream: Annotated[StreamLike, Depends(get_stream)],
) -> CompressDispatcher:
    """构建模型压缩任务派发器依赖。

    Args: container, stream。
    """
    settings = container.settings
    return CompressDispatcher(
        stream=stream,
        target=StreamGroup(
            stream=settings.assetcompress_stream,
            group=settings.assetcompress_group,
            consumer=settings.app_instance,
        ),
    )


def get_asset_sessions(
    container: Annotated[Container, Depends(get_container)],
) -> Sessions:
    """获取模型替换使用的会话工厂。Args: container。"""
    return container.database


def get_asset_public_base(
    container: Annotated[Container, Depends(get_container)],
) -> str:
    """获取浏览器可访问的对象存储地址前缀。Args: container。"""
    return container.settings.objectstore_public_base


def get_effect_plugin_esm_enabled(
    container: Annotated[Container, Depends(get_container)],
) -> bool:
    """获取是否启用 ESM 脚本类特效插件的配置。Args: container。"""
    return container.settings.effect_plugin_esm_enabled
