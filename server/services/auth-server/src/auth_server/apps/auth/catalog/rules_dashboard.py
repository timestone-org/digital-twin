"""定义组态大屏相关接口的内置路由权限规则。"""

from auth_server.apps.auth.catalog.permissions import (
    DASHBOARD_EDIT,
    DASHBOARD_MANAGE,
    DASHBOARD_VIEW,
)
from auth_server.apps.auth.catalog.specs import RouteRuleSpec

_PLATFORM = "/api/v1/platform"  # 平台接口前缀

DASHBOARD_RULES: tuple[RouteRuleSpec, ...] = (  # 组态大屏路由规则
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard*",
        "*",
        codes=(DASHBOARD_EDIT,),
        priority=910,
        description=(
            "大屏面写操作的兜底：项目、大屏、画布节点、绑定的一切非读方法。"
            "⚠ 用 `*` 方法而不是逐个方法列，是为了让将来新增的方法也落在大屏"
            "自己的码上——落到 900 那五条就变成拿 `ac:manage` 能改大屏"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard*",
        "GET",
        codes=(DASHBOARD_VIEW,),
        priority=912,
        description="大屏面的全部读面。必须压过上面那条写兜底",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/module-types*",
        "GET",
        codes=(DASHBOARD_VIEW,),
        priority=912,
        description="模块清单只读，它是编辑器与 Agent 的地图，没有写面",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-projects",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=915,
        description="建项目。⚠ 模式不带 `*`：项目下的子资源不归 manage",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-projects/*",
        "PATCH",
        codes=(DASHBOARD_MANAGE,),
        priority=915,
        description="改项目",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-projects/*",
        "DELETE",
        codes=(DASHBOARD_MANAGE,),
        priority=915,
        description="删项目",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=915,
        description=(
            "建大屏。⚠ 模式不带 `*`：`:replace-layout` 与 `/nodes` 同样是"
            " POST，带上 `*` 会把它们一并收进 manage，编辑者就改不动大屏了"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*",
        "DELETE",
        codes=(DASHBOARD_MANAGE,),
        priority=915,
        description="删大屏，它的节点与绑定一并消失",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*/draft-bridge/*",
        "DELETE",
        codes=(DASHBOARD_EDIT,),
        priority=918,
        description="撤销草稿桥接",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-projects/*/themes*",
        "*",
        codes=(DASHBOARD_EDIT,),
        priority=918,
        description=(
            "项目自定义主题的增删改。⚠ 必须比上面 915 那两条项目规则更窄、"
            "更靠前：`fnmatch` 的 `*` 跨斜杠，`dashboard-projects/*` 的 "
            "PATCH/DELETE 同样匹配 `/{id}/themes/{id}`，排在后面就会让改一个"
            "主题需要删项目的码——只有编辑权的人配不了色"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-projects/*/themes*",
        "GET",
        codes=(DASHBOARD_VIEW,),
        priority=919,
        description=(
            "列项目主题。⚠ 必须压过上面那条 918 的写兜底——那条用的是 `*` "
            "方法，会把 GET 一并收进 edit，只读用户于是连配色都读不到"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-templates",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=915,
        description=(
            "另存为模板。⚠ 模板是全局的：建一份等于给所有项目加一个"
            "可复制的起点，故与建屏同档而不是落到 910 的 edit"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-templates/*",
        "DELETE",
        codes=(DASHBOARD_MANAGE,),
        priority=915,
        description="删模板。影响全部引用方，与删屏同档",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:validate",
        "POST",
        codes=(DASHBOARD_VIEW,),
        priority=920,
        description=(
            "大屏自检，只列悬空引用、不改任何东西，是 POST 只因动作端点一律"
            " POST。⚠ 动作端点必须排在 910 的前缀兜底之前：`*` 跨斜杠，"
            "排在后面它就会被当成一次编辑，只读用户看不了自己那张屏的体检报告"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*/publication",
        "GET",
        codes=(DASHBOARD_MANAGE,),
        priority=920,
        description=(
            "读一张屏此刻的公开令牌。⚠ 归 manage 且必须压过 912 那条读兜底："
            "读到的就是那条谁拿到谁能看的链接，能不能发出去与能不能看见这张屏"
            "不是同一件事"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:publish",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=920,
        description=(
            "发布大屏，换发公开令牌。⚠ 归 manage 而不是 910 兜底的 edit："
            "公开一张屏是把它交给全互联网，与改一行配置不是同一类操作"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:unpublish",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=920,
        description="撤回公开。与发布同档，能发布的才能撤回",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:duplicate",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=920,
        description=(
            "复制大屏。⚠ 归 manage 不归 910 兜底的 edit：它建出一张新屏，"
            "与「建大屏」同一类，而不是改一张已有的"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:export",
        "POST",
        codes=(DASHBOARD_VIEW,),
        priority=920,
        description=(
            "导出大屏，不改任何东西，是 POST 只因动作端点一律 POST。"
            "⚠ 必须排在 910 前缀兜底之前，否则只读用户导不出自己看得见的屏"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:verify-interactions",
        "POST",
        codes=(DASHBOARD_VIEW,),
        priority=920,
        description="隔离交互验证",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:live-runtime",
        "POST",
        codes=(DASHBOARD_VIEW,),
        priority=920,
        description="实时运行态检查",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*:twin3d-inspect",
        "POST",
        codes=(DASHBOARD_VIEW,),
        priority=920,
        description="3D 孪生只读诊断",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards/*/snapshots:compare",
        "POST",
        codes=(DASHBOARD_VIEW,),
        priority=920,
        description="历史快照对比",
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboards:import",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=920,
        description=(
            "导入大屏。⚠ 模式不带 `*`：它是集合上的动作端点，"
            "写成 `dashboards/*:import` 匹配不上，写成带 `*` 的宽模式则会把 "
            "`/dashboards/*` 底下一切 POST 一并收进 manage"
        ),
    ),
    RouteRuleSpec(
        f"{_PLATFORM}/dashboard-templates/*:instantiate",
        "POST",
        codes=(DASHBOARD_MANAGE,),
        priority=920,
        description=(
            "从模板实例化出一张新屏。与复制同档：产出的是新屏，不是改动"
        ),
    ),
)
