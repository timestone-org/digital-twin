"""导出平台服务 OpenAPI 文档并校验其与当前接口定义一致。"""

import json
import sys
from pathlib import Path
from typing import Any

from pydantic import SecretStr

from platform_server.app import build_app
from platform_server.settings import Settings

OUTPUT = Path(__file__).resolve().parent.parent / "openapi.json"  # 输出路径

_PLACEHOLDER = "openapi-export"  # 导出用占位配置值
_PLACEHOLDER_SECRET = SecretStr("x" * 32)  # 导出用占位密钥


def _export_settings() -> Settings:
    """构造仅用于导出 OpenAPI 文档的占位配置对象。"""
    return Settings(
        postgres_host=_PLACEHOLDER,
        postgres_user=_PLACEHOLDER,
        postgres_password=SecretStr(_PLACEHOLDER),
        postgres_db=_PLACEHOLDER,
        sqlserver_host=_PLACEHOLDER,
        sqlserver_user=_PLACEHOLDER,
        sqlserver_password=SecretStr(_PLACEHOLDER),
        sqlserver_database=_PLACEHOLDER,
        redis_host=_PLACEHOLDER,
        edge_signing_secret=_PLACEHOLDER_SECRET,
        edge_service_key=_PLACEHOLDER_SECRET,
        collect_credential_secret=_PLACEHOLDER_SECRET,
        objectstore_endpoint="http://openapi-export:9000",
        objectstore_bucket=_PLACEHOLDER,
        objectstore_access_key=SecretStr(_PLACEHOLDER),
        objectstore_secret_key=_PLACEHOLDER_SECRET,
    )


def build_schema() -> dict[str, Any]:
    """构造应用并获取其 OpenAPI 文档字典。"""
    return build_app(_export_settings()).openapi()


def render(schema: dict[str, Any]) -> str:
    """将 OpenAPI 文档序列化为稳定格式文本。

    Args: schema。
    """
    body = json.dumps(schema, ensure_ascii=False, indent=2, sort_keys=True)
    return f"{body}\n"


def main() -> None:
    """写出 OpenAPI 文档或在校验模式下比对现有文件内容。"""
    text = render(build_schema())
    if "--check" in sys.argv:
        current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
        if current != text:
            sys.stderr.write(
                "openapi.json 与代码不一致，"
                "请运行 uv run platform-openapi 后提交\n"
            )
            raise SystemExit(1)
        sys.stdout.write("openapi.json 一致\n")
        return
    OUTPUT.write_text(text, encoding="utf-8")
    sys.stdout.write(f"已写出 {OUTPUT}\n")


if __name__ == "__main__":
    main()
