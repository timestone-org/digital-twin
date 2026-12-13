"""扩展独立的 2048 维向量、代次和暂存布局。"""

from collections.abc import Sequence

from alembic import op

revision: str = "knowledge_halfvec_2048"
down_revision: str | None = "ae628bb5f3b7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """建立 2048 维表和匹配的半精度索引。"""
    op.execute("SET lock_timeout = '3s'")
    op.execute("""
        CREATE TABLE knowledge.kb_chunk_embeddings_2048 (
            chunk_id uuid CONSTRAINT pk_kb_chunk_embeddings_2048 PRIMARY KEY,
            base_id uuid NOT NULL,
            embedding knowledge.halfvec(2048) NOT NULL,
            embedding_model varchar(128) NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT fk_kb_chunk_embeddings_2048_chunk FOREIGN KEY (chunk_id)
                REFERENCES knowledge.kb_chunks(id) ON DELETE CASCADE,
            CONSTRAINT fk_kb_chunk_embeddings_2048_base FOREIGN KEY (base_id)
                REFERENCES knowledge.kb_bases(id) ON DELETE CASCADE,
            CONSTRAINT ck_kb_chunk_embeddings_2048_model
                CHECK (length(embedding_model) > 0)
        )
    """)
    op.execute("""
        CREATE TABLE knowledge.kb_generation_embeddings_2048 (
            generation_id uuid NOT NULL,
            chunk_id uuid NOT NULL,
            embedding knowledge.halfvec(2048) NOT NULL,
            CONSTRAINT fk_kb_generation_embeddings_2048_job
                FOREIGN KEY (generation_id)
                REFERENCES knowledge.kb_reembeddings(id) ON DELETE CASCADE,
            CONSTRAINT fk_kb_generation_embeddings_2048_chunk
                FOREIGN KEY (chunk_id)
                REFERENCES knowledge.kb_chunks(id) ON DELETE CASCADE,
            CONSTRAINT pk_kb_generation_embeddings_2048
                PRIMARY KEY (generation_id, chunk_id)
        )
    """)
    op.execute("""
        CREATE TABLE knowledge.kb_ingest_vectors_2048 (
            document_id uuid NOT NULL,
            attempt uuid NOT NULL,
            ordinal integer NOT NULL,
            embedding knowledge.halfvec(2048) NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT fk_kb_ingest_vectors_2048_document
                FOREIGN KEY (document_id)
                REFERENCES knowledge.kb_documents(id) ON DELETE CASCADE,
            CONSTRAINT pk_kb_ingest_vectors_2048
                PRIMARY KEY (document_id, attempt, ordinal)
        )
    """)
    _indexes()


def _indexes() -> None:
    """为本次新建的空表建立索引。"""
    op.execute(
        "CREATE INDEX ix_kb_chunk_embeddings_2048_base "
        "ON knowledge.kb_chunk_embeddings_2048 (base_id)"
    )
    op.execute(
        "CREATE INDEX ix_kb_generation_embeddings_2048_chunk "
        "ON knowledge.kb_generation_embeddings_2048 (chunk_id)"
    )
    op.execute(
        "CREATE INDEX ix_kb_chunk_embeddings_2048_hnsw "
        "ON knowledge.kb_chunk_embeddings_2048 "
        "USING hnsw (embedding knowledge.halfvec_cosine_ops)"
    )
    op.execute(
        "CREATE INDEX ix_kb_generation_embeddings_2048_hnsw "
        "ON knowledge.kb_generation_embeddings_2048 "
        "USING hnsw (embedding knowledge.halfvec_cosine_ops)"
    )


def downgrade() -> None:
    """移除测试或尚未切换的扩展布局。"""
    op.execute("SET lock_timeout = '3s'")
    for name in (
        "kb_ingest_vectors_2048",
        "kb_generation_embeddings_2048",
        "kb_chunk_embeddings_2048",
    ):
        op.drop_table(name, schema="knowledge")
