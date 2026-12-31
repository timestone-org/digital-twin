"""定义按向量空间标识批量嵌入的协议载荷模型。"""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat

Signature = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Text = Annotated[str, Field(min_length=1, max_length=16384)]
Vector = Annotated[list[FiniteFloat], Field(min_length=1, max_length=16384)]


class _Signed(BaseModel):
    """带空间签名指纹的载荷基类。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    signature: Signature


class Space(_Signed):
    """嵌入空间指纹及非敏感展示元信息。"""

    purpose: str | None = None
    provider_name: str | None = None
    model_name: str | None = None
    dimensions: int | None = None
    is_fallback: bool = False


class EmbeddingRequest(_Signed):
    """批量嵌入请求载荷。"""

    texts: list[Text] = Field(min_length=1, max_length=32)


class EmbeddingResult(_Signed):
    """批量嵌入响应载荷。"""

    vectors: list[Vector] = Field(min_length=1, max_length=32)
