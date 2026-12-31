"""验证凭据表仅保留回滚兼容声明且服务内不再存在读写引用。"""

from pathlib import Path

import ai_assistant
from ai_assistant.apps.credential.models import ModelCredential


def test_the_table_is_still_declared_for_the_rollback_window() -> None:
    """验证模型凭据表 ORM 声明仍然保留。"""
    assert ModelCredential.__tablename__ == "model_credentials"


def test_nothing_in_this_service_reads_or_writes_it_any_more() -> None:
    """验证服务代码内不再引用凭据模块。"""
    root = Path(ai_assistant.__file__).parent
    readers = [
        path.relative_to(root).as_posix()
        for path in root.rglob("*.py")
        if "apps/credential/" not in path.as_posix()
        and "apps.credential" in path.read_text(encoding="utf-8")
    ]
    assert readers == []
