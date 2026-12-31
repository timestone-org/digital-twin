"""分析建模领域的 ORM 模型汇总导出。"""

from platform_server.apps.modeling.models.artifact import (
    ModelingModelArtifact,
)
from platform_server.apps.modeling.models.artifact_cleanup import (
    ModelingArtifactCleanup,
)
from platform_server.apps.modeling.models.base import Base
from platform_server.apps.modeling.models.binding import ModelingBinding
from platform_server.apps.modeling.models.command import ModelingCommand
from platform_server.apps.modeling.models.deployment import (
    ModelingApiKey,
    ModelingCallLog,
    ModelingDeployment,
)
from platform_server.apps.modeling.models.deployment_switch import (
    ModelingDeploymentSwitch,
)
from platform_server.apps.modeling.models.folder import ModelingVersionFolder
from platform_server.apps.modeling.models.model_version import (
    ModelingModelVersion,
)
from platform_server.apps.modeling.models.operator_audit import (
    ModelingOperatorAudit,
)
from platform_server.apps.modeling.models.pipeline import ModelingPipeline
from platform_server.apps.modeling.models.pipeline_folder import (
    ModelingPipelineFolder,
)
from platform_server.apps.modeling.models.rule_version import (
    ModelingRuleVersion,
)
from platform_server.apps.modeling.models.run import (
    MAX_ERROR_TEXT_LENGTH,
    ModelingNodeRun,
    ModelingRun,
)
from platform_server.apps.modeling.models.schedule import ModelingSchedule
from platform_server.apps.modeling.models.template import (
    ModelingConfigurationAudit,
    ModelingInstance,
    ModelingTemplate,
)

type ModelVersion = ModelingModelVersion | ModelingRuleVersion

__all__ = [
    "MAX_ERROR_TEXT_LENGTH",
    "Base",
    "ModelVersion",
    "ModelingApiKey",
    "ModelingArtifactCleanup",
    "ModelingBinding",
    "ModelingCallLog",
    "ModelingCommand",
    "ModelingConfigurationAudit",
    "ModelingDeployment",
    "ModelingDeploymentSwitch",
    "ModelingInstance",
    "ModelingModelArtifact",
    "ModelingModelVersion",
    "ModelingNodeRun",
    "ModelingOperatorAudit",
    "ModelingPipeline",
    "ModelingPipelineFolder",
    "ModelingRuleVersion",
    "ModelingRun",
    "ModelingSchedule",
    "ModelingTemplate",
    "ModelingVersionFolder",
]
