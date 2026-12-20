"""提供从对象存储读取用户上传原件的知识来源实现。"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from knowledge_server.apps.knowledge.errors import SourceReadFailed
from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.sources.ports import (
    DiscoveredPage,
    SourceUnavailable,
)
from lib.objectstore import ObjectNotFound, ObjectStore, ObjectStoreError

UPLOAD_KIND = "upload"  # 上传来源类型标识

_SCHEMA: Mapping[str, Any] = {  # 上传来源配置校验结构
    "type": "object",
    "properties": {},
    "additionalProperties": False,
}


@dataclass(frozen=True)
class UploadSource:
    """从对象存储读取上传原件的知识来源。"""

    store: ObjectStore
    kind: str = UPLOAD_KIND

    def config_schema(self) -> Mapping[str, Any]:
        """返回上传来源的空配置校验结构。"""
        return _SCHEMA

    async def discover(
        self, config: Mapping[str, Any], cursor: str | None
    ) -> DiscoveredPage:
        """始终返回空分页，上传条目不由拉取发现。

        Args: config, cursor。
        """
        del config, cursor
        return DiscoveredPage(items=(), cursor=None)

    async def fetch(self, config: Mapping[str, Any], ref: str) -> RawItem:
        """按对象键读取原件字节及元数据。

        Args: config, ref。
        """
        del config
        try:
            stat = await self.store.stat(ref)
            content = await self.store.get_bytes(ref)
        except ObjectNotFound as error:
            raise FileNotFoundError(f"原件已不在对象存储里：{ref}") from error
        except ObjectStoreError as error:
            if error.is_retryable:
                raise SourceUnavailable("对象存储暂时不可用") from error
            raise SourceReadFailed(
                "无法读取原件，请检查对象存储配置或权限后重新解析"
            ) from error
        return RawItem(
            filename=ref.rsplit("/", 1)[-1],
            media_type="" if stat is None else stat.content_type,
            content=content,
        )
