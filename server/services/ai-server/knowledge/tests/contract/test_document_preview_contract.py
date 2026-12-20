"""验证文档预览接口的二进制媒体类型契约。"""

import json
from pathlib import Path

DOCX_MEDIA_TYPE = (  # DOCX 媒体类型
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)


def test_preview_declares_pdf_and_docx_binary_responses() -> None:
    """验证预览接口在 OpenAPI 中声明 PDF 与 DOCX 二进制响应。"""
    schema = json.loads(
        (Path(__file__).parents[2] / "openapi.json").read_text(encoding="utf-8")
    )
    content = schema["paths"][
        "/api/v1/knowledge/documents/{document_id}/preview"
    ]["get"]["responses"]["200"]["content"]

    assert set(content) == {"application/pdf", DOCX_MEDIA_TYPE}
    assert all(
        one["schema"] == {"format": "binary", "type": "string"}
        for one in content.values()
    )
