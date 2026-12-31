"""为建模编辑接口协商可选的 1.1 响应，不影响已部署模型的推理路由。"""

from collections.abc import AsyncIterator

from fastapi import Request, Response

from lib.web import ApiResponse, ok
from platform_server.apps.modeling.canvas_protocol import (
    canvas_format,
    omit_canvas_field,
    require_canvas,
)
from platform_server.apps.modeling.schemas.pipeline import PipelineOut
from platform_server.apps.modeling.schemas.run import RunOut
from platform_server.apps.modeling.services.graph_revision import (
    computation_key,
    draft_computation_key,
    revision_of,
)

CANVAS_HEADER = "X-Modeling-Canvas"  # 画布协议格式请求头


async def negotiate_canvas(
    request: Request, response: Response
) -> AsyncIterator[None]:
    """按请求协商画布线形和缓存。Args: request, response。"""
    response.headers.add_vary_header(CANVAS_HEADER)
    with canvas_format(request.headers.get(CANVAS_HEADER)):
        yield


def canvas_ok[T: (PipelineOut, RunOut)](record: T) -> ApiResponse[T]:
    """校验画布格式并封装响应结果。Args: record。"""
    require_canvas(record.graph.format_version)
    if not omit_canvas_field(None) and not record.computation_key:
        if isinstance(record, PipelineOut):
            record.computation_key = draft_computation_key(record.graph)
            if not record.graph_revision:
                record.graph_revision = revision_of(
                    record.graph.model_dump(mode="json")
                )
        else:
            record.computation_key = computation_key(record.graph)
    return ok(record)
