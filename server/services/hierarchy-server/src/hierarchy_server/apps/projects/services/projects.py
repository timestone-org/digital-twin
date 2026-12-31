"""提供层级图项目的业务操作、版本控制与历史恢复能力。"""

import base64
import hashlib
from dataclasses import dataclass
from uuid import UUID, uuid5

from pydantic import JsonValue
from sqlalchemy.ext.asyncio import AsyncSession

from hierarchy_server.apps.projects.crud import projects as crud
from hierarchy_server.apps.projects.errors import (
    ProjectMissing,
    RevisionConflict,
)
from hierarchy_server.apps.projects.models.projects import Project
from hierarchy_server.apps.projects.schemas.graph import HierarchyDocument
from hierarchy_server.apps.projects.schemas.projects import (
    MAX_REVISION,
    HierarchyHistory,
    HierarchyPage,
    HierarchyProject,
    HierarchyRestore,
    HierarchySave,
    HierarchySummary,
    HierarchyVersion,
)
from lib.db import Database
from lib.errors import ValidationFailed
from lib.idempotency import IdempotencyStore, normalize_idempotency_key
from lib.utils.ids import uuid7

# 幂等创建命名空间
CREATE_NAMESPACE: UUID = UUID("9bb998de-9c15-5e9e-85c5-0082658bfcca")


def _document_digest(document: HierarchyDocument) -> str:
    """计算层级图文档内容的摘要值。Args: document。"""
    return hashlib.sha256(
        document.model_dump_json(by_alias=True).encode()
    ).hexdigest()


def meter_count(document: HierarchyDocument) -> int:
    """统计文档中计量节点的数量。Args: document。"""
    return sum(node.kind == "meter" for node in document.nodes)


def present(project: Project) -> HierarchyProject:
    """将项目记录转换为详情响应模型。Args: project。"""
    return HierarchyProject(
        id=project.id,
        title=project.title,
        revision=project.revision,
        node_count=project.node_count,
        updated_at=project.updated_at,
        document=HierarchyDocument.model_validate(project.document),
    )


def summary(project: Project) -> HierarchySummary:
    """将项目记录转换为列表摘要模型。Args: project。"""
    return HierarchySummary(
        id=project.id,
        title=project.title,
        revision=project.revision,
        node_count=project.node_count,
        updated_at=project.updated_at,
    )


def decode_cursor(cursor: str | None) -> int | None:
    """解析并校验历史版本游标。Args: cursor。"""
    if cursor is None:
        return None
    try:
        prefix, revision = (
            base64.b64decode(cursor, validate=True).decode("ascii").split(":")
        )
        if prefix == "revision" and 0 < int(revision) <= MAX_REVISION:
            return int(revision)
    except (ValueError, UnicodeError):
        pass
    raise ValidationFailed("历史游标无效")


async def require_project(
    session: AsyncSession, owner: UUID, project_id: UUID
) -> Project:
    """查询指定账号拥有的项目，不存在时抛出异常。

    Args: session, owner, project_id。
    """
    project = await crud.find_project(session, owner, project_id)
    if project is None:
        raise ProjectMissing("项目不存在或不可访问")
    return project


async def ensure_project_exists(
    session: AsyncSession, owner: UUID, project_id: UUID
) -> None:
    """确认指定账号拥有该项目，不存在时抛出异常。

    Args: session, owner, project_id。
    """
    if not await crud.project_exists(session, owner, project_id):
        raise ProjectMissing("项目不存在或不可访问")


@dataclass(frozen=True)
class ProjectService:
    """提供层级图项目的增删改查、历史查询与版本恢复服务。"""

    database: Database
    idempotency: IdempotencyStore

    async def list(
        self, owner: UUID, query: str, window: tuple[int, int]
    ) -> HierarchyPage:
        """分页查询当前账号的层级图项目。

        Args: owner, query, window（页码, 页大小）。
        """
        async with self.database.session() as session:
            projects, total = await crud.list_projects(
                session, owner, query, window
            )
            return HierarchyPage(
                items=[summary(project) for project in projects],
                total=total,
                page=window[0],
                size=window[1],
            )

    async def get(self, owner: UUID, project_id: UUID) -> HierarchyProject:
        """查询指定层级图项目详情。Args: owner, project_id。"""
        async with self.database.session() as session:
            return present(await require_project(session, owner, project_id))

    async def create(
        self, owner: UUID, document: HierarchyDocument, key: str | None
    ) -> HierarchyProject:
        """幂等创建层级图项目并校验同键请求一致性。

        Args: owner, document, key。
        """
        cleaned_key = normalize_idempotency_key(key)
        digest = _document_digest(document)
        executed = False

        async def action() -> HierarchyProject:
            """执行单次项目创建操作。"""
            nonlocal executed
            executed = True
            return await self._create(
                owner, document, cleaned_key, digest=digest
            )

        project = await self.idempotency.run_once(
            endpoint="projects.create",
            key=cleaned_key,
            caller=owner,
            model=HierarchyProject,
            action=action,
        )
        if (
            cleaned_key is not None
            and not executed
            and _document_digest(project.document) != digest
        ):
            raise RevisionConflict("同一个幂等键不能用于不同的项目内容")
        return project

    async def _create(
        self,
        owner: UUID,
        document: HierarchyDocument,
        key: str | None,
        *,
        digest: str,
    ) -> HierarchyProject:
        """持久化新项目并返回初始快照。Args: owner, document, key, digest。"""
        project_id = (
            uuid7()
            if key is None
            else uuid5(CREATE_NAMESPACE, f"{owner}:{key}")
        )
        nodes = meter_count(document)
        async with self.database.session() as session:
            inserted = await crud.insert_project(
                session,
                {
                    "id": project_id,
                    "owner_id": owner,
                    "title": document.title,
                    "revision": 1,
                    "node_count": nodes,
                    "document": document.model_dump(mode="json", by_alias=True),
                    "creation_hash": digest,
                },
            )
            project = await require_project(session, owner, project_id)
            if project.creation_hash != digest:
                raise RevisionConflict("同一个幂等键不能用于不同的项目内容")
            if inserted:
                await crud.append_version(session, project)
            return HierarchyProject(
                id=project.id,
                title=document.title,
                revision=1,
                node_count=nodes,
                updated_at=project.created_at,
                document=document,
            )

    async def save(
        self, owner: UUID, project_id: UUID, change: HierarchySave
    ) -> HierarchyProject:
        """按版本号保存层级图项目。Args: owner, project_id, change。"""
        async with self.database.session() as session:
            return await self._replace(
                session, owner, project_id, change.revision, change.document
            )

    async def _replace(
        self,
        session: AsyncSession,
        owner: UUID,
        project_id: UUID,
        revision: int,
        document: HierarchyDocument,
    ) -> HierarchyProject:
        """按版本号条件更新项目并记录历史版本。

        Args: session, owner, project_id, revision, document。
        """
        next_revision = revision + 1
        nodes = meter_count(document)
        dumped: dict[str, JsonValue] = document.model_dump(
            mode="json", by_alias=True
        )
        updated_at = await crud.replace_project(
            session,
            owner,
            project_id,
            revision,
            {
                "title": document.title,
                "document": dumped,
                "revision": next_revision,
                "node_count": nodes,
            },
        )
        if updated_at is None:
            await ensure_project_exists(session, owner, project_id)
            raise RevisionConflict(
                "项目已在其他窗口更新，请保留草稿并重新打开项目"
            )
        await crud.append_version_snapshot(
            session,
            project_id=project_id,
            revision=next_revision,
            document=dumped,
        )
        return HierarchyProject(
            id=project_id,
            title=document.title,
            revision=next_revision,
            node_count=nodes,
            updated_at=updated_at,
            document=document,
        )

    async def delete(self, owner: UUID, project_id: UUID) -> None:
        """删除指定账号拥有的层级图项目。Args: owner, project_id。"""
        async with self.database.session() as session:
            await crud.remove_project(session, owner, project_id)

    async def history(
        self, owner: UUID, project_id: UUID, cursor: str | None, limit: int
    ) -> HierarchyHistory:
        """按版本号倒序分页查询历史版本。

        Args: owner, project_id, cursor, limit。
        """
        before = decode_cursor(cursor)
        async with self.database.session() as session:
            await ensure_project_exists(session, owner, project_id)
            versions = await crud.list_versions(
                session, project_id, before, limit
            )
            more = len(versions) > limit
            items = [
                HierarchyVersion(
                    revision=version.revision, created_at=version.created_at
                )
                for version in versions[:limit]
            ]
            token = (
                base64.b64encode(
                    f"revision:{items[-1].revision}".encode()
                ).decode()
                if more
                else None
            )
            return HierarchyHistory(items=items, next=token, has_more=more)

    async def restore(
        self, owner: UUID, project_id: UUID, change: HierarchyRestore
    ) -> HierarchyProject:
        """将项目恢复至指定历史版本并生成新版本。

        Args: owner, project_id, change。
        """
        async with self.database.session() as session:
            await ensure_project_exists(session, owner, project_id)
            version = await crud.find_version(
                session, project_id, change.target_revision
            )
            if version is None:
                raise ProjectMissing("该历史版本已不存在")
            document = HierarchyDocument.model_validate(version.document)
            return await self._replace(
                session, owner, project_id, change.revision, document
            )
