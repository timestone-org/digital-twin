"""导出 knowledge-server 的 OpenAPI 契约与来源试读前端类型。"""

import json
import sys
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, SecretStr

from knowledge_server.app import build_app
from knowledge_server.settings import Settings

OUTPUT = Path(__file__).resolve().parent.parent / "openapi.json"  # 导出路径
PREVIEW_TYPES = (  # 来源试读前端类型输出路径
    OUTPUT.parents[4] / "web/packages/contracts/src/knowledgeSourcePreview.ts"
)
PREVIEW_SHAPES = (  # 需导出的来源试读形状名
    "PlatformSourceConfig",
    "PlatformSourcePreviewSample",
    "PlatformSourcePreview",
)

_PLACEHOLDER = "openapi-export"  # 导出期占位配置值
_PLACEHOLDER_SECRET = SecretStr("x" * 32)  # 导出期占位密钥


def _export_settings() -> Settings:
    """构造仅用于导出 OpenAPI 的占位配置对象。"""
    return Settings(
        postgres_host=_PLACEHOLDER,
        postgres_user=_PLACEHOLDER,
        postgres_password=SecretStr(_PLACEHOLDER),
        postgres_db=_PLACEHOLDER,
        redis_host=_PLACEHOLDER,
        objectstore_endpoint="http://openapi-export:9000",
        objectstore_bucket=_PLACEHOLDER,
        objectstore_access_key=SecretStr(_PLACEHOLDER),
        objectstore_secret_key=_PLACEHOLDER_SECRET,
        edge_signing_secret=_PLACEHOLDER_SECRET,
        edge_service_key=_PLACEHOLDER_SECRET,
    )


def build_schema() -> dict[str, Any]:
    """构造应用并返回其 OpenAPI 文档。"""
    return build_app(_export_settings()).openapi()


def render(schema: dict[str, Any]) -> str:
    """将 OpenAPI 文档序列化为稳定排序文本。

    Args: schema。
    """
    body = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True)
    return f"{body}\n"


class _Field(BaseModel):
    """表示来源试读 OpenAPI 字段定义。"""

    kind: Literal["string", "boolean", "null"] | None = Field(
        default=None, alias="type"
    )
    ref: str | None = Field(default=None, alias="$ref")
    variants: list["_Field"] = Field(
        default_factory=list["_Field"], alias="anyOf"
    )

    def typescript(self) -> str:
        """将字段定义转换为对应的 TypeScript 类型文本。"""
        if self.kind is not None:
            return self.kind
        if self.ref is not None:
            return self.ref.rsplit("/", 1)[-1]
        if self.variants:
            return " | ".join(variant.typescript() for variant in self.variants)
        raise ValueError("来源试读形状含未覆盖的类型")


class _Shape(BaseModel):
    """表示来源试读 OpenAPI 对象形状定义。"""

    properties: dict[str, _Field]
    required: list[str]


def _render_preview(schema: dict[str, Any]) -> str:
    """根据 OpenAPI 文档生成来源试读的前端类型定义。

    Args: schema。
    """
    source = schema["components"]["schemas"]
    parts = ["/** @fileoverview 由知识库 OpenAPI 生成的平台来源试读契约。 */"]
    for name in PREVIEW_SHAPES:
        shape = _Shape.model_validate(source[name])
        fields = [
            f"  {key}{'' if key in shape.required else '?'}: "
            f"{field.typescript()}"
            for key, field in sorted(shape.properties.items())
        ]
        parts.append("\n".join([f"export interface {name} {{", *fields, "}"]))
    return "\n\n".join(parts) + "\n"


def main() -> None:
    """写出契约文件或在检查模式下比对一致性。"""
    schema = build_schema()
    files = {OUTPUT: render(schema), PREVIEW_TYPES: _render_preview(schema)}
    if "--check" in sys.argv:
        for path, text in files.items():
            if not path.is_file() or path.read_text(encoding="utf-8") != text:
                sys.stderr.write(
                    f"openapi.json 与代码不一致，请重新导出 {path.name}\n"
                )
                raise SystemExit(1)
        sys.stdout.write("openapi.json 一致\n")
        return
    for path, text in files.items():
        path.write_text(text, encoding="utf-8")
        sys.stdout.write(f"已写出 {path}\n")


if __name__ == "__main__":
    main()
