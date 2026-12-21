"""内部接口端点：主题与匿名授权管理及消息推送。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Header

from lib.web import ApiResponse, ok
from realtime_hub.apps.channel.deps import get_container, require_service_key
from realtime_hub.apps.channel.schemas import (
    BatchPublishIn,
    BatchPublishOut,
    PublicGrantDeclareIn,
    PublicGrantListOut,
    PublicGrantRevokeOut,
    PublishIn,
    PublishOut,
    TopicDeclareIn,
    TopicListOut,
    TopicRevokeOut,
)
from realtime_hub.apps.channel.services.publisher import PublishEntry
from realtime_hub.container import Container
from realtime_hub.settings import INTERNAL_PREFIX

router = APIRouter(
    prefix=f"{INTERNAL_PREFIX}/realtime",
    tags=["internal"],
    dependencies=[Depends(require_service_key)],
    include_in_schema=False,
)

ContainerDep = Annotated[Container, Depends(get_container)]


@router.post("/topics", summary="登记主题")
async def declare_topic(
    payload: TopicDeclareIn, container: ContainerDep
) -> ApiResponse[TopicDeclareIn]:
    """登记主题及订阅所需权限码。Args: payload, container。"""
    await container.registry.declare(
        topic=payload.topic,
        required_code=payload.required_code,
        publisher=payload.publisher,
    )
    return ok(payload)


@router.get("/topics", summary="列出某个推送方的主题")
async def list_topics(
    publisher: str, container: ContainerDep
) -> ApiResponse[TopicListOut]:
    """列出指定推送方已登记的主题全集。Args: publisher, container。"""
    topics = await container.registry.topics_of(publisher)
    return ok(TopicListOut(publisher=publisher, topics=topics))


@router.post("/public-grants", summary="登记匿名授权")
async def declare_public_grant(
    payload: PublicGrantDeclareIn, container: ContainerDep
) -> ApiResponse[PublicGrantDeclareIn]:
    """登记票据指纹对应的主题匿名授权。Args: payload, container。"""
    await container.grants.declare(
        ticket_hash=payload.ticket_hash,
        topic=payload.topic,
        publisher=payload.publisher,
    )
    return ok(payload)


@router.get("/public-grants", summary="列出某个推送方的匿名授权")
async def list_public_grants(
    publisher: str, container: ContainerDep
) -> ApiResponse[PublicGrantListOut]:
    """列出指定推送方已登记的匿名授权指纹全集。Args: publisher, container。"""
    hashes = await container.grants.hashes_of(publisher)
    return ok(PublicGrantListOut(publisher=publisher, ticket_hashes=hashes))


@router.delete("/public-grants/{ticket_hash}", summary="注销匿名授权")
async def revoke_public_grant(
    ticket_hash: str, container: ContainerDep
) -> ApiResponse[PublicGrantRevokeOut]:
    """注销指定票据指纹的匿名授权。Args: ticket_hash, container。"""
    removed = await container.grants.revoke(ticket_hash=ticket_hash)
    return ok(PublicGrantRevokeOut(ticket_hash=ticket_hash, is_removed=removed))


@router.delete("/topics/{topic}", summary="注销主题")
async def revoke_topic(
    topic: str, container: ContainerDep
) -> ApiResponse[TopicRevokeOut]:
    """注销指定主题。Args: topic, container。"""
    removed = await container.registry.revoke(topic=topic)
    return ok(TopicRevokeOut(topic=topic, is_removed=removed))


@router.post("/publish", summary="推送")
async def publish(
    payload: PublishIn,
    container: ContainerDep,
    traceparent: Annotated[str | None, Header()] = None,
) -> ApiResponse[PublishOut]:
    """向指定主题推送消息并返回分配序号。

    Args: payload, container, traceparent。
    """
    seq = await container.publisher.publish(
        topic=payload.topic,
        items=payload.items,
        traceparent=traceparent,
        target_connections=payload.target_connections,
    )
    return ok(PublishOut(topic=payload.topic, seq=seq))


@router.post("/publish:batch", summary="批量推送")
async def publish_batch(
    payload: BatchPublishIn,
    container: ContainerDep,
    traceparent: Annotated[str | None, Header()] = None,
) -> ApiResponse[BatchPublishOut]:
    """批量向多个主题推送消息并返回各自序号。

    Args: payload, container, traceparent。
    """
    entries = [
        PublishEntry(
            topic=item.topic,
            items=item.items,
            target_connections=(
                tuple(item.target_connections)
                if item.target_connections
                else None
            ),
        )
        for item in payload.entries
    ]
    results = await container.publisher.publish_batch(
        entries, traceparent=traceparent
    )
    return ok(
        BatchPublishOut(
            results=[PublishOut(topic=topic, seq=seq) for topic, seq in results]
        )
    )
