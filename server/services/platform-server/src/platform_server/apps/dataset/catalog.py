"""声明台账与公式域的权限码常量。"""

DATASET_VIEW = "dataset:view"  # 台账查看权限码
DATASET_MANAGE = "dataset:manage"  # 台账与列管理权限码
DATASET_RECORD_WRITE = "dataset:record:write"  # 台账行录入与编辑权限码
DATASET_OVERRIDE = "dataset:override"  # 人工修正与撤销权限码
DATASET_BACKFILL = "dataset:backfill"  # 历史回填与全表重算权限码
FORMULA_VIEW = "formula:view"  # 公式库查看权限码
FORMULA_MANAGE = "formula:manage"  # 公式库管理权限码
