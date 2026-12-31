"""定义 HVAC 模块鉴权使用的权限码字面量。

权限码的唯一真源位于 auth-server 的 apps/auth/catalog.py，两边须保持一致。
"""

AC_VIEW = "ac:view"  # 空调查看权限码
AC_MANAGE = "ac:manage"  # 空调管理权限码
