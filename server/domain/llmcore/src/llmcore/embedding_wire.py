"""按向量空间标识批量嵌入的请求与响应。"""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat

Signature = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Text = Annotated[str, Field(min_length=1, max_length=16384)]
Vector = Annotated[list[FiniteFloat], Field(min_length=1, max_length=16384)]


class Space(BaseModel):
    """仅公开不可逆的空间指纹。"""

    model_config = ConfigDict(extra="forbid", strict=True)
    signature: Signature


class EmbeddingRequest(Space):
    texts: list[Text] = Field(min_length=1, max_length=32)


class EmbeddingResult(Space):
    vectors: list[Vector] = Field(min_length=1, max_length=32)
