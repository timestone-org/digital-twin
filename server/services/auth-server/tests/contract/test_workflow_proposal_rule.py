"""独立工作流建议端点复用两项建模权限。"""

from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

_PATH = "/api/v1/assistant/workflow-proposals:generate"


def test_workflow_proposal_gate_only_allows_modeling_managers() -> None:
    rules = catalog_rule_views()
    post = find_rule(rules, path=_PATH, method="POST")
    assert post is not None
    assert post.permission_codes == {"modeling:view", "modeling:manage"}
    assert post.match_mode == "all"
    assert find_rule(rules, path=_PATH, method="GET") is None
