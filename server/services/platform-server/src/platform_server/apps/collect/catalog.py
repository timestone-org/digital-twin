"""采集配置面权限码字面量，与 auth-server 权限目录保持一致。"""

COLLECT_VIEW = "collect:view"  # 采集配置与历史只读权限
COLLECT_OPERATE = "collect:operate"  # 现场测试、浏览与写值权限
COLLECT_MANAGE = "collect:manage"  # 采集配置维护权限
LLM_VIEW = "llm:view"  # 点位嵌入状态查看权限
LLM_MANAGE = "llm:manage"  # 点位向量重建权限
