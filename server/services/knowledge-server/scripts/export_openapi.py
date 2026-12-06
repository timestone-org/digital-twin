"""导出 `openapi.json` 并提交进仓。

它是前后端之间唯一的类型真源：CI 重新生成后与仓库中的文件逐字节比对，
不一致即失败——让「改了接口忘了同步」变成红灯，而不是运行时惊喜。
"""

import json
import sys
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, SecretStr

from knowledge_server.app import build_app
from knowledge_server.settings import Settings

OUTPUT = Path(__file__).resolve().parent.parent / "openapi.json"
PREVIEW_TYPES = (
    OUTPUT.parents[3] / "web/packages/contracts/src/knowledgeSourcePreview.ts"
)
PREVIEW_SHAPES = (
    "PlatformSourceConfig",
    "PlatformSourcePreviewSample",
    "PlatformSourcePreview",
)

# ⚠ 这些占位值只在导出进程里存在，绝不能出现在运行时配置里。
_PLACEHOLDER = "openapi-export"
_PLACEHOLDER_SECRET = SecretStr("x" * 32)


def _export_settings() -> Settings:
    """导出只需要一个能构造出来的配置对象，不连任何依赖。"""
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
    """构造应用并取它的 OpenAPI 文档。"""
    return build_app(_export_settings()).openapi()


def render(schema: dict[str, Any]) -> str:
    """序列化成稳定文本：键排序 + 固定缩进，diff 才有意义。

    Args: schema。
    """
    body = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True)
    return f"{body}\n"


class _Field(BaseModel):
    kind: Literal["string", "boolean", "null"] | None = Field(
        default=None, alias="type"
    )
    ref: str | None = Field(default=None, alias="$ref")
    variants: list["_Field"] = Field(
        default_factory=list["_Field"], alias="anyOf"
    )

    def typescript(self) -> str:
        if self.kind is not None:
            return self.kind
        if self.ref is not None:
            return self.ref.rsplit("/", 1)[-1]
        if self.variants:
            return " | ".join(variant.typescript() for variant in self.variants)
        raise ValueError("来源试读形状含未覆盖的类型")


class _Shape(BaseModel):
    properties: dict[str, _Field]
    required: list[str]


def _render_preview(schema: dict[str, Any]) -> str:
    """从同一次 OpenAPI 导出生成来源试读的前端类型。Args: schema。"""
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
    """写文件；带 `--check` 时只比对不写，不一致以非零码退出。"""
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
