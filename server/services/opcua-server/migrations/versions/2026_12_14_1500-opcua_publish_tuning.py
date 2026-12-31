"""独立保留值推送参数的修改记录。"""

from alembic import op

revision = "opcua_publish_20261214"
down_revision = "7b9315502fce"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """只追加变更，重置写入空的覆盖集合。"""
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '30s'")
    op.execute("""
        CREATE TABLE opcua.opcua_publish_param_changes (
            revision bigint GENERATED ALWAYS AS IDENTITY
                CONSTRAINT pk_opcua_publish_param_changes PRIMARY KEY,
            overrides jsonb NOT NULL,
            actor_id text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )
    """)


def downgrade() -> None:
    """只允许移除空表，保留已有变更记录。"""
    op.execute("SET lock_timeout = '3s'")
    op.execute("SET statement_timeout = '30s'")
    op.execute("""
        LOCK TABLE opcua.opcua_publish_param_changes IN ACCESS EXCLUSIVE MODE
    """)
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM opcua.opcua_publish_param_changes) THEN
                RAISE EXCEPTION 'runtime parameter history exists';
            END IF;
        END $$;
    """)
    op.drop_table("opcua_publish_param_changes", schema="opcua")
