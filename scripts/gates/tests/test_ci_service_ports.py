"""主干 CI 的宿主端口由 Docker 分配。"""

from pathlib import Path
from typing import TypedDict

import pytest
import yaml

# 主干 CI 工作流路径
WORKFLOW = Path(__file__).resolve().parents[3] / ".github/workflows/ci.yml"


class Service(TypedDict):
    """服务容器的端口映射。"""

    ports: list[str]


class Job(TypedDict):
    """测试作业的依赖容器。"""

    services: dict[str, Service]


class Workflow(TypedDict):
    """主干 CI 作业。"""

    jobs: dict[str, Job]


@pytest.mark.parametrize(
    ("job", "service", "container_port"),
    [
        ("server-test", "postgres", 5432),
        ("server-test", "redis", 6379),
        ("contracts", "postgres", 5432),
    ],
)
def test_main_ci_lets_docker_assign_host_ports(
    job: str, service: str, container_port: int
) -> None:
    """验证主干 CI 服务容器默认不绑定固定宿主端口。

    Args: job, service, container_port。
    """
    workflow: Workflow = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    ports = workflow["jobs"][job]["services"][service]["ports"]
    default = ports[0].rsplit("||", maxsplit=1)[-1]
    default = default.strip().removesuffix("}}").strip().strip("'")
    assert default == f"{container_port}/tcp"
