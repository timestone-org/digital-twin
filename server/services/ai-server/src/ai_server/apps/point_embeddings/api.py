"""提供内部点位嵌入向量接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends

from ai_server.apps.point_embeddings.services import embed_texts, load_profile
from ai_server.catalog_container import Container
from ai_server.catalog_deps import get_container, require_service_key
from lib.errors import Conflict, DependencyUnavailable
from lib.web import ApiResponse, ok
from llmcore.embedding_wire import EmbeddingRequest, EmbeddingResult, Space

router = APIRouter(
    prefix="/internal/v1/ai/point-embeddings",
    dependencies=[Depends(require_service_key)],
    include_in_schema=False,
)
Owner = Annotated[Container, Depends(get_container)]


@router.get("")
async def read_space(owner: Owner) -> ApiResponse[Space | None]:
    """读取当前嵌入空间信息。Args: owner。"""
    profile = await load_profile(owner.database, owner.llm.cipher)
    if profile is None:
        return ok(None)
    return ok(
        Space(
            signature=profile.signature,
            purpose=profile.purpose,
            provider_name=profile.provider_name,
            model_name=profile.model_name,
            dimensions=profile.dimensions,
            is_fallback=profile.is_fallback,
        )
    )


@router.post(":embed")
async def embed(
    body: EmbeddingRequest, owner: Owner
) -> ApiResponse[EmbeddingResult]:
    """核验嵌入空间并生成文本向量。Args: body, owner。"""
    profile = await load_profile(owner.database, owner.llm.cipher)
    if profile is None or profile.signature != body.signature:
        raise Conflict("嵌入空间已变更")
    try:
        vectors = await embed_texts(profile, body.texts)
    except Exception as exc:
        raise DependencyUnavailable("点位嵌入暂不可用") from exc
    return ok(EmbeddingResult(signature=profile.signature, vectors=vectors))
