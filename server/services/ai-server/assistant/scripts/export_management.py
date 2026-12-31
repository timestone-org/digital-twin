"""从统一服务导出平台兼容入口所需的模型管理契约。"""

import json
from pathlib import Path

from fastapi import FastAPI

from ai_server.apps.llm_providers.api import ROUTERS

OUTPUT = (  # 模型管理契约导出路径
    Path(__file__).resolve().parents[3]
    / "platform-server/src/platform_server/apps/ai_gateway/management.json"
)


def render() -> str:
    """生成仅包含业务路由及引用定义的契约文本。"""
    app = FastAPI()
    for router in ROUTERS:
        app.include_router(router)
    schema = app.openapi()
    return (
        json.dumps(
            {key: schema[key] for key in ("paths", "components")},
            ensure_ascii=False,
            indent=2,
            sort_keys=True,
        )
        + "\n"
    )


if __name__ == "__main__":
    OUTPUT.write_text(render(), encoding="utf-8")
