"""导出并校验层级图服务的 OpenAPI 契约文件。"""

import json
import sys
from pathlib import Path
from typing import Any

from pydantic import SecretStr

from hierarchy_server.app import build_app
from hierarchy_server.settings import Settings

# 导出的 OpenAPI 文档路径
OUTPUT = Path(__file__).resolve().parent.parent / "openapi.json"

_PLACEHOLDER = "openapi-export"  # 导出专用占位字符串
_PLACEHOLDER_SECRET = SecretStr("x" * 32)  # 导出专用占位密钥


def _export_settings() -> Settings:
    """构造无需外部依赖的导出专用服务配置。"""
    return Settings(
        postgres_host=_PLACEHOLDER,
        postgres_user=_PLACEHOLDER,
        postgres_password=SecretStr(_PLACEHOLDER),
        postgres_db=_PLACEHOLDER,
        redis_host=_PLACEHOLDER,
        edge_signing_secret=_PLACEHOLDER_SECRET,
        edge_service_key=_PLACEHOLDER_SECRET,
    )


def build_schema() -> dict[str, Any]:
    """构建层级图应用并获取其 OpenAPI 文档对象。"""
    return build_app(_export_settings()).openapi()


def render(schema: dict[str, Any]) -> str:
    """将 OpenAPI 文档对象序列化为稳定格式的 JSON 文本。

    Args: schema。
    """
    body = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True)
    return f"{body}\n"


def main() -> None:
    """写出 OpenAPI 文件，或在校验模式下比对现有文件一致性。"""
    text = render(build_schema())
    if "--check" in sys.argv:
        current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
        if current != text:
            sys.stderr.write(
                "openapi.json 与代码不一致，"
                "请重新运行 scripts/export_openapi.py 后提交\n"
            )
            raise SystemExit(1)
        sys.stdout.write("openapi.json 一致\n")
        return
    OUTPUT.write_text(text, encoding="utf-8")
    sys.stdout.write(f"已写出 {OUTPUT}\n")


if __name__ == "__main__":
    main()
