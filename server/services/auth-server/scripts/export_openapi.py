"""导出或校验认证服务 OpenAPI 文档。"""

import json
import sys
from pathlib import Path
from typing import Any

from pydantic import SecretStr

from auth_server.app import build_app
from auth_server.settings import Settings

# OpenAPI 文档输出路径
OUTPUT = Path(__file__).resolve().parent.parent / "openapi.json"

_PLACEHOLDER = "openapi-export"  # 导出用占位字符串
_PLACEHOLDER_SECRET = SecretStr("x" * 32)  # 导出用占位密钥


def _export_settings() -> Settings:
    """构造用于导出 OpenAPI 的占位配置。"""
    return Settings(
        postgres_host=_PLACEHOLDER,
        postgres_user=_PLACEHOLDER,
        postgres_password=SecretStr(_PLACEHOLDER),
        postgres_db=_PLACEHOLDER,
        redis_host=_PLACEHOLDER,
        jwt_secret=_PLACEHOLDER_SECRET,
        edge_signing_secret=_PLACEHOLDER_SECRET,
        edge_service_key=_PLACEHOLDER_SECRET,
    )


def build_schema() -> dict[str, Any]:
    """构造应用并取它的 OpenAPI 文档。"""
    return build_app(_export_settings()).openapi()


def render(schema: dict[str, Any]) -> str:
    """将 OpenAPI 文档序列化为稳定文本。

    Args: schema。
    """
    body = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True)
    return f"{body}\n"


def main() -> None:
    """导出 OpenAPI 文档，指定校验参数时仅比对差异。"""
    text = render(build_schema())
    if "--check" in sys.argv:
        current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
        if current != text:
            sys.stderr.write(
                "openapi.json 与代码不一致，"
                "请运行 uv run python -m scripts.export_openapi 后提交\n"
            )
            raise SystemExit(1)
        sys.stdout.write("openapi.json 一致\n")
        return
    OUTPUT.write_text(text, encoding="utf-8")
    sys.stdout.write(f"已写出 {OUTPUT}\n")


if __name__ == "__main__":
    main()
