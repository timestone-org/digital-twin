"""扩展模型目录的 FunASR 接入形态、端点协议和语音识别用途。"""

from collections.abc import Sequence

from alembic import op

revision: str = "funasr_catalog_20261130"
down_revision: str | None = "modeling_cleanup_20261129"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

KINDS = "'openai_compat', 'codex_oauth', 'mineru', 'funasr'"
PURPOSES = (
    "'assistant.chat', 'assistant.vision', 'assistant.summary', "
    "'assistant.embedding', 'knowledge.chat', 'knowledge.embedding', "
    "'knowledge.rerank', 'knowledge.parse', 'knowledge.asr'"
)
PROVIDERS = "platform.llm_providers"
ASSIGNMENTS = "platform.llm_assignments"
KIND_CHECK = "ck_llm_providers_kind_known"
PURPOSE_CHECK = "ck_llm_assignments_purpose_known"
HTTP_CHECK = "ck_llm_providers_base_url_is_http"
URL_CHECK = "ck_llm_providers_base_url_matches_kind"
HTTP_EXPRESSION = "base_url ~ '^https?://'"
URL_EXPRESSION = (
    "(kind = 'funasr' AND base_url ~ '^wss?://') "
    "OR (kind <> 'funasr' AND base_url ~ '^https?://')"
)


def _replace(table: str, old: str, new: str, expression: str) -> None:
    """验证扩展后的约束再替换旧约束。Args: table, old, new, expression。"""
    candidate = new if old != new else f"{new}_next"
    op.execute(
        f"ALTER TABLE {table} ADD CONSTRAINT {candidate} "
        f"CHECK ({expression}) NOT VALID"
    )
    op.execute(f"ALTER TABLE {table} VALIDATE CONSTRAINT {candidate}")
    op.execute(f"ALTER TABLE {table} DROP CONSTRAINT {old}")
    if candidate != new:
        op.execute(
            f"ALTER TABLE {table} RENAME CONSTRAINT {candidate} TO {new}"
        )


def upgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    _replace(PROVIDERS, KIND_CHECK, KIND_CHECK, f"kind IN ({KINDS})")
    _replace(PROVIDERS, HTTP_CHECK, URL_CHECK, URL_EXPRESSION)
    _replace(
        ASSIGNMENTS, PURPOSE_CHECK, PURPOSE_CHECK, f"purpose IN ({PURPOSES})"
    )


def downgrade() -> None:
    op.execute("SET lock_timeout = '3s'")
    kinds = KINDS.removesuffix(", 'funasr'")
    purposes = PURPOSES.removesuffix(", 'knowledge.asr'")
    _replace(
        ASSIGNMENTS, PURPOSE_CHECK, PURPOSE_CHECK, f"purpose IN ({purposes})"
    )
    _replace(PROVIDERS, URL_CHECK, HTTP_CHECK, HTTP_EXPRESSION)
    _replace(PROVIDERS, KIND_CHECK, KIND_CHECK, f"kind IN ({kinds})")
