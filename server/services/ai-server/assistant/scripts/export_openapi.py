"""导出助手服务 OpenAPI 契约文件并支持一致性校验。"""

import json
import sys
from pathlib import Path
from typing import Any

from pydantic import SecretStr

from ai_assistant.app import build_app
from ai_assistant.settings import Settings

OUTPUT = Path(__file__).resolve().parent.parent / "openapi.json"  # 导出路径

_PLACEHOLDER = "openapi-export"  # 导出用占位文本
_PLACEHOLDER_SECRET = SecretStr("x" * 32)  # 导出用占位密钥


def _export_settings() -> Settings:
    """构造用于导出契约的占位配置对象。"""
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
    """构造应用并生成 OpenAPI 文档字典。"""
    return build_app(_export_settings()).openapi()


def render(schema: dict[str, Any]) -> str:
    """将 OpenAPI 文档序列化为稳定排版的文本。

    Args: schema。
    """
    body = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True)
    return f"{body}\n"


def main() -> None:
    """写出契约文件或在检查模式下校验文件内容一致性。"""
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
