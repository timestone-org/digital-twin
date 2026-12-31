"""报告权限码。"""

REPORT_VIEW = "report:view"  # 查看报告权限
REPORT_MANAGE = "report:manage"  # 管理报告模板与连接权限
REPORT_RENDER = "report:render"  # 触发与下载报告权限
REPORT_SCHEDULE = "report:schedule"  # 管理报告定时规则权限

# 全部报告权限码
REPORT_CODES = (REPORT_VIEW, REPORT_MANAGE, REPORT_RENDER, REPORT_SCHEDULE)
