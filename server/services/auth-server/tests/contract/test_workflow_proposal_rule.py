"""验证工作流建议生成端点的边缘规则权限契约。"""

from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

_PATH = "/api/v1/assistant/workflow-proposals:generate"  # 工作流建议接口路径


def test_workflow_proposal_gate_only_allows_modeling_managers() -> None:
    """验证工作流建议生成端点仅允许同时具备建模查看与管理权限的 POST 请求。"""
    rules = catalog_rule_views()
    post = find_rule(rules, path=_PATH, method="POST")
    assert post is not None
    assert post.permission_codes == {"modeling:view", "modeling:manage"}
    assert post.match_mode == "all"
    assert find_rule(rules, path=_PATH, method="GET") is None
