"""定义参考附件解析接口的请求与响应模型。"""

from pydantic import Field

from ai_assistant.apps.chat.schemas.common import InputModel, OutputModel

MAX_FILENAME = 255  # 附件文件名最大长度
MAX_CONTENT_CHARS = 2_800_000  # 附件编码内容最大字符数


class AttachmentParseIn(InputModel):
    """待解析参考附件的请求载荷。"""

    filename: str = Field(min_length=1, max_length=MAX_FILENAME)
    content_base64: str = Field(min_length=1, max_length=MAX_CONTENT_CHARS)


class AttachmentParseOut(OutputModel):
    """参考附件解析后的文本内容与摘要结果。"""

    is_truncated: bool
    text: str
    summary: str
