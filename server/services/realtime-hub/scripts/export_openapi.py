"""导出并校验实时枢纽服务的 OpenAPI 契约文件。"""

import json
import sys
from pathlib import Path
from typing import Any

from pydantic import SecretStr
from realtime_hub.app import build_app
from realtime_hub.settings import Settings

# 导出的 OpenAPI 文档路径
OUTPUT = Path(__file__).resolve().parent.parent / "openapi.json"

_PLACEHOLDER = "openapi-export"  # 导出专用的常规配置占位值
_PLACEHOLDER_SECRET = SecretStr("x" * 32)  # 导出专用的密钥配置占位值


def _export_settings() -> Settings:
    """构造仅用于契约导出的占位服务配置。"""
    return Settings(
        postgres_host=_PLACEHOLDER,
        postgres_user=_PLACEHOLDER,
        postgres_password=SecretStr(_PLACEHOLDER),
        postgres_db=_PLACEHOLDER,
        redis_host=_PLACEHOLDER,
        edge_signing_secret=_PLACEHOLDER_SECRET,
        edge_service_key=_PLACEHOLDER_SECRET,
        jwt_secret=_PLACEHOLDER_SECRET,
    )


def build_schema() -> dict[str, Any]:
    """构造应用并生成其 OpenAPI 接口文档。"""
    return build_app(_export_settings()).openapi()


def render(schema: dict[str, Any]) -> str:
    """将 OpenAPI 文档序列化为稳定文本。

    Args: schema。
    """
    body = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True)
    return f"{body}\n"


def main() -> None:
    """写出契约文件或在校验模式下比对一致性。"""
    text = render(build_schema())
    if "--check" in sys.argv:
        current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
        if current != text:
            sys.stderr.write(
                "openapi.json 与代码不一致，"
                "请运行 uv run python scripts/export_openapi.py 后提交\n"
            )
            raise SystemExit(1)
        sys.stdout.write("openapi.json 一致\n")
        return
    OUTPUT.write_text(text, encoding="utf-8")
    sys.stdout.write(f"已写出 {OUTPUT}\n")


if __name__ == "__main__":
    main()
