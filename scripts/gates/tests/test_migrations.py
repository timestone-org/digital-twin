"""迁移闸：回填判定认得带 schema 的表名，存量表上加约束必须分两步。"""

import tempfile
import unittest
from collections.abc import Callable
from pathlib import Path
from unittest.mock import patch

import check_migrations as gate

import _report

HEADER = (  # 测试迁移文件公共头部
    "from alembic import op\n"
    "import sqlalchemy as sa\n\n\n"
    "def upgrade() -> None:\n"
    "    op.execute(\"SET lock_timeout = '3s'\")\n"
)
# 默认空回滚函数片段
DOWNGRADE = "\n\ndef downgrade() -> None:\n    raise NotImplementedError\n"
BACKFILL_IN_DOWNGRADE = (  # 包含回填语句的回滚函数片段
    "\n\ndef downgrade() -> None:\n"
    '    op.execute("UPDATE platform.t SET a = 1")\n'
)


class _GateCase(unittest.TestCase):
    """在临时仓库根里写一份迁移再跑某一条检查。"""

    def setUp(self) -> None:
        """创建临时目录并重绑定闸门仓库根。"""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        replacement = patch.object(_report, "ROOT", self.root)
        replacement.start()
        self.addCleanup(replacement.stop)

    def _revision(self, body: str, *, name: str = "r1.py") -> Path:
        """生成包含指定升级体内容的测试迁移文件。

        Args: body, name。
        """
        path = self.root / "versions" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(HEADER + body + DOWNGRADE, encoding="utf-8")
        return path

    def _run(
        self, check: Callable[[], list[_report.Violation]], *paths: Path
    ) -> list[_report.Violation]:
        """针对指定迁移文件集合运行单条闸门检查。

        Args: check, paths。
        """
        with patch.object(gate, "_all_versions", return_value=list(paths)):
            return check()


class BackfillPatternTests(unittest.TestCase):
    """回填正则本身：带 schema、带引号的表名都要认得。"""

    def test_schema_qualified_writes_are_backfills(self) -> None:
        """验证带 schema 或引号表名的写语句均识别为回填。"""
        for statement in (
            "UPDATE platform.t SET a = 1",
            "update t set a = 1",
            "INSERT INTO platform.t (a) SELECT 1",
            'insert into "platform"."t" select 1',
            "DELETE FROM platform.t WHERE a = 1",
        ):
            with self.subTest(statement=statement):
                assert gate.BACKFILL.search(statement) is not None

    def test_structure_statements_are_not_backfills(self) -> None:
        """验证结构变更与单行插入语句不被误判为回填。"""
        for statement in (
            "SET lock_timeout = '3s'",
            "ALTER TABLE x VALIDATE CONSTRAINT y",
            "LOCK TABLE x IN SHARE UPDATE EXCLUSIVE MODE",
            "ALTER TABLE x ADD CONSTRAINT fk FOREIGN KEY (a) "
            "REFERENCES y (id) ON UPDATE CASCADE ON DELETE SET NULL",
            "INSERT INTO platform.t (a) VALUES (1)",
        ):
            with self.subTest(statement=statement):
                assert gate.BACKFILL.search(statement) is None


class BackfillCheckTests(_GateCase):
    """回填检查：f-string 也要看，豁免只认登记过的那一处。"""

    def test_a_schema_qualified_update_is_flagged(self) -> None:
        """验证带 schema 的更新语句触发回填违规。"""
        path = self._revision('    op.execute("UPDATE platform.t SET a = 1")\n')
        found = self._run(gate.check_no_backfill_in_migration, path)
        assert [item.rule for item in found] == ["迁移里禁止回填数据"]

    def test_an_f_string_update_is_flagged(self) -> None:
        """验证插值字符串拼接的更新语句触发回填违规。"""
        path = self._revision(
            '    table = "platform.t"\n'
            '    op.execute(f"UPDATE {table} SET a = 1")\n'
        )
        found = self._run(gate.check_no_backfill_in_migration, path)
        assert len(found) == 1

    def test_the_registered_downgrade_exception_is_allowed(self) -> None:
        """验证已登记的回滚段例外允许放行。"""
        name, scope = next(iter(gate.BACKFILL_ALLOWED))
        assert scope == "downgrade"
        path = self.root / "versions" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(HEADER + BACKFILL_IN_DOWNGRADE, encoding="utf-8")
        assert self._run(gate.check_no_backfill_in_migration, path) == []

    def test_the_same_statement_in_upgrade_is_still_flagged(self) -> None:
        """验证登记回滚例外的文件在升级段回填仍被拦截。"""
        name, _scope = next(iter(gate.BACKFILL_ALLOWED))
        path = self._revision(
            '    op.execute("UPDATE platform.t SET a = 1")\n', name=name
        )
        assert len(self._run(gate.check_no_backfill_in_migration, path)) == 1


class ConstraintCheckTests(_GateCase):
    """存量表加约束：NOT VALID 再 VALIDATE，唯一约束走 USING INDEX。"""

    def _check(self, body: str) -> list[_report.Violation]:
        """对指定升级体运行存量表约束检查。

        Args: body。
        """
        path = self._revision(body)
        return self._run(gate.check_constraint_on_existing_table, path)

    def test_a_one_step_check_on_an_existing_table_is_flagged(self) -> None:
        """验证存量表一步添加检查约束会被拦截。"""
        found = self._check(
            '    op.create_check_constraint("ck_t_a", "t", "a > 0")\n'
        )
        assert len(found) == 1

    def test_a_check_on_a_table_created_alongside_is_fine(self) -> None:
        """验证新建表同时添加检查约束允许放行。"""
        found = self._check(
            '    op.create_table("t", sa.Column("a", sa.Integer()))\n'
            '    op.create_check_constraint("ck_t_a", "t", "a > 0")\n'
        )
        assert found == []

    def test_a_not_valid_check_keyword_is_fine(self) -> None:
        """验证带未校验标志的检查约束允许放行。"""
        found = self._check(
            "    op.create_check_constraint(\n"
            '        "ck_t_a", "t", "a > 0", postgresql_not_valid=True\n'
            "    )\n"
        )
        assert found == []

    def test_a_one_step_unique_or_foreign_key_is_flagged(self) -> None:
        """验证存量表一步添加唯一约束或外键会被拦截。"""
        found = self._check(
            '    op.create_unique_constraint("uq_t_a", "t", ["a"])\n'
            '    op.create_foreign_key("fk_t_b", "t", "b", ["b"], ["id"])\n'
        )
        assert len(found) == 2

    def test_raw_sql_without_not_valid_is_flagged(self) -> None:
        """验证缺少未校验标志的原生约束语句会被拦截。"""
        found = self._check(
            '    op.execute("ALTER TABLE platform.t '
            'ADD CONSTRAINT ck CHECK (a > 0)")\n'
        )
        assert len(found) == 1

    def test_raw_sql_with_not_valid_is_fine(self) -> None:
        """验证分步校验及基于索引的原生约束语句允许放行。"""
        found = self._check(
            '    op.execute("ALTER TABLE platform.t '
            'ADD CONSTRAINT ck CHECK (a > 0) NOT VALID")\n'
            '    op.execute("ALTER TABLE platform.t VALIDATE CONSTRAINT ck")\n'
            '    op.execute("ALTER TABLE platform.t '
            'ADD CONSTRAINT uq UNIQUE USING INDEX uq")\n'
        )
        assert found == []

    def test_a_raw_unique_without_using_index_is_flagged(self) -> None:
        """验证未使用索引的原生唯一约束语句会被拦截。"""
        found = self._check(
            '    op.execute("ALTER TABLE platform.t '
            'ADD CONSTRAINT uq UNIQUE (a)")\n'
        )
        assert len(found) == 1

    def test_a_helper_called_from_upgrade_is_inspected(self) -> None:
        """验证升级函数调用的辅助函数同样接受约束检查。"""
        path = self.root / "versions" / "r2.py"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            HEADER
            + "    _swap()\n\n\n"
            + "def _swap() -> None:\n"
            + '    op.create_check_constraint("ck_t_a", "t", "a > 0")\n'
            + DOWNGRADE,
            encoding="utf-8",
        )
        found = self._run(gate.check_constraint_on_existing_table, path)
        assert len(found) == 1

    def test_downgrade_is_not_inspected(self) -> None:
        """验证回滚段不参与存量表约束检查。"""
        path = self.root / "versions" / "r3.py"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            HEADER
            + "\n\ndef downgrade() -> None:\n"
            + '    op.create_check_constraint("ck_t_a", "t", "a > 0")\n',
            encoding="utf-8",
        )
        assert self._run(gate.check_constraint_on_existing_table, path) == []

    def test_registered_applied_revisions_are_allowed(self) -> None:
        """验证已登记的历史迁移文件免于存量表约束拦截。"""
        name = next(iter(gate.CONSTRAINT_ALLOWED))
        path = self._revision(
            '    op.create_check_constraint("ck_t_a", "t", "a > 0")\n',
            name=name,
        )
        assert self._run(gate.check_constraint_on_existing_table, path) == []


class RoutineDefinitionTests(_GateCase):
    """延迟执行的函数定义与当场执行的迁移语句。"""

    def _check(self, sql: str) -> list[_report.Violation]:
        """对单条语句运行迁移回填检查。

        Args: sql。
        """
        path = self._revision(f"    op.execute({sql!r})\n")
        return self._run(gate.check_no_backfill_in_migration, path)

    def test_stored_bodies_are_schema(self) -> None:
        """验证内置触发器函数体定义不被判定为迁移回填。"""
        statements = (
            "CREATE FUNCTION k.touch() RETURNS pg_catalog.trigger "
            "LANGUAGE plpgsql "
            "AS $$ BEGIN UPDATE k.t SET n=1; RETURN NEW; END $$;",
            "/* outer /* nested */ comment */ CREATE OR REPLACE FUNCTION "
            '"k"."touch"(note text DEFAULT \'AS $other$\') '
            "RETURNS pg_catalog.trigger AS $fn$ BEGIN PERFORM "
            "$inner$quoting; here$inner$; "
            "DELETE FROM k.t; RETURN NEW; END $fn$ LANGUAGE plpgsql;",
            "CREATE FUNCTION k.touch() RETURNS pg_catalog.trigger AS "
            "'BEGIN PERFORM ''embedded;quote''; DELETE FROM k.t; END' "
            "LANGUAGE plpgsql;",
        )
        for statement in statements:
            with self.subTest(statement=statement):
                assert self._check(statement) == []

    def test_only_the_exact_builtin_trigger_type_qualifies(self) -> None:
        """验证仅精确限定的内置触发器返回类型获得豁免。"""
        for spelling in (
            "pg_catalog.trigger",
            '"pg_catalog".trigger',
            'pg_catalog."trigger"',
            '"pg_catalog"."trigger"',
        ):
            sql = self._routine(spelling)
            with self.subTest(qualified=spelling):
                assert self._check(sql) == []
        for spelling in (
            "trigger",
            '"trigger"',
            "app.trigger",
            '"PG_CATALOG"."trigger"',
            'pg_catalog."Trigger"',
        ):
            with self.subTest(unresolved=spelling):
                assert len(self._check(self._routine(spelling))) == 1

    @staticmethod
    def _routine(type_name: str) -> str:
        """构造使用指定返回类型的触发器函数语句。

        Args: type_name。
        """
        return " ".join(
            (
                "CREATE FUNCTION example.change() RETURNS",
                type_name,
                "LANGUAGE plpgsql AS $body$ BEGIN UPDATE sample SET n=1;",
                "END $body$;",
            )
        )

    def test_immediate_writes_remain_visible(self) -> None:
        """验证立即执行的数据写语句仍会被回填检查捕获。"""
        fn = (
            "CREATE FUNCTION k.touch() RETURNS pg_catalog.trigger "
            "LANGUAGE plpgsql "
            "AS $Body$ BEGIN RETURN NEW; END $Body$;"
        )
        statements = (
            " ".join((fn, "UPDATE k.live SET n=1")),
            " ".join(
                (fn, "/* nested /* ; */ note */ INSERT INTO k.live(n) SELECT 1")
            ),
            " ".join(
                (fn, "-- a comment with a quoted ';'\n DELETE FROM k.live")
            ),
            " ".join(("UPDATE k.live SET n=1;", fn)),
            "CREATE FUNCTION k.ordinary() RETURNS integer AS $$BEGIN "
            "UPDATE k.live SET n=1; RETURN 0; END$$ LANGUAGE plpgsql; "
            "SELECT k.ordinary();",
            "DO $outer$ BEGIN EXECUTE $inner$DELETE FROM k.live$inner$; "
            "END $outer$;",
            'SELECT "CREATE FUNCTION"; UPDATE k.live SET n=1;',
            "SELECT 'CREATE FUNCTION k.x() RETURNS int AS $$ignored$$'; "
            "DELETE FROM k.live;",
            "CREATE FUNCTION k.x() RETURNS pg_catalog.trigger AS $a$ "
            "BEGIN UPDATE k.live SET n=1; END $A$;",
        )
        for statement in statements:
            with self.subTest(statement=statement):
                assert len(self._check(statement)) == 1


if __name__ == "__main__":
    unittest.main()
