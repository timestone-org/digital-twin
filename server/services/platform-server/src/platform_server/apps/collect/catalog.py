"""本模块的权限码字面量 —— 闸 2 用。

⚠ **权限码目录的唯一真源是 auth-server 的 `apps/auth/catalog.py`**：码的名称、
分档、内置角色与闸 1 的路由规则都登记在那里。本文件只复述闸 2 要判定的字面量，
两边必须逐字一致——写歪一个字符的表现是「边缘放行、端点拒绝」这类只在某几条
路径上才出现的 403，而两侧代码单看都对。服务之间不许互相 import，故只能复述。
"""

COLLECT_VIEW = "collect:view"
# 触碰现场设备的动作：连通性测试、地址空间浏览、下发写值
COLLECT_OPERATE = "collect:operate"
COLLECT_MANAGE = "collect:manage"
# 点位智能搜索嵌入状态与重建挂在模型管理面下，与 auth-server 923/924 规则对齐
LLM_VIEW = "llm:view"
LLM_MANAGE = "llm:manage"
