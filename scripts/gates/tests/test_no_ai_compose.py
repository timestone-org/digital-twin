"""核对三套部署入口的服务、配置及存储接线契约。"""

from __future__ import annotations

import re
import unittest
from collections import Counter
from collections.abc import Mapping
from pathlib import Path

from _compose_config import compose_environments, fallback_shape, interpolations
from _compose_fixture import (
    BASE_COMPOSE,
    COMPOSE,
    ROOT,
    STORAGE_COMPOSE,
    TEMPLATE,
    read_environment,
    read_object,
    read_objects,
    read_service,
    render_compose,
)

APP_NETWORK_VARIABLES: frozenset[str] = frozenset(  # 应用网络控制变量
    {"APP_NETWORK_NAME", "APP_NETWORK_EXTERNAL", "COMPOSE_PROJECT_NAME"}
)
AI_PREFIXES: tuple[str, ...] = (  # AI 相关环境变量前缀
    "AI_",
    "PLATFORM_AI_",
    "ASSISTANT_",
    "KNOWLEDGE_",
    "LLM_",
    "PLATFORM_LLM_",
    "MINERU_",
)
BUSINESS_SERVICES: tuple[str, ...] = (  # 核心业务服务集合
    "auth-server",
    "platform-server",
    "platform-worker",
    "platform-publisher",
    "collector-server",
    "opcua-server",
    "realtime-hub",
    "hierarchy-server",
)
PLATFORM_ROLES: tuple[str, ...] = (  # 平台相关部署角色集合
    "platform-server",
    "platform-worker",
    "platform-publisher",
    "database-migrate",
)
PLATFORM_OPTIONS: tuple[tuple[str, str], ...] = (  # 平台业务参数覆盖样例
    ("PLATFORM_BDM_ENABLED", "true"),
    ("PLATFORM_BDM_BASE_URL", "https://bdm.example.invalid"),
    ("PLATFORM_BDM_API_KEY", "no-ai-compose-test-only-value-1234567890"),
    ("PLATFORM_BDM_TIMEZONE", "Asia/Tokyo"),
    ("PLATFORM_BDM_TIMEOUT_S", "11.0"),
    ("PLATFORM_BDM_LOAD_TIMEOUT_S", "121.0"),
    ("PLATFORM_REPORT_SCHEDULE_ENABLED", "true"),
    (
        "PLATFORM_REPORT_API_CONNECTIONS",
        (
            '[{"code":"audit","name":"Audit",'
            '"base_url":"https://reports.example.invalid"}]'
        ),
    ),
    ("PLATFORM_MODELING_GROUP", "no-ai-test-modeling"),
    ("PLATFORM_MODELING_NODE_TIMEOUT_S", "401.0"),
    ("PLATFORM_MODELING_RUN_KEEP_PER_PIPELINE", "27"),
    ("PLATFORM_MODELING_RUN_RETENTION_DAYS", "91"),
    ("PLATFORM_DATASET_ENABLED", "true"),
    ("PLATFORM_DATASET_INTERVAL_S", "65.0"),
    ("PLATFORM_DATASET_RETENTION_ENABLED", "true"),
    ("PLATFORM_DATASET_RETENTION_MAX_ROWS_PER_RUN", "123456"),
)
COLLECT_OPTIONS: tuple[tuple[str, str], ...] = (  # 采集服务参数覆盖样例
    ("COLLECT_HTTP_READ_ENABLED", "true"),
    ("COLLECT_HTTP_ALLOWED_ENDPOINTS", "https://devices.example.invalid"),
    ("COLLECT_HTTP_MAX_CONCURRENT_REQUESTS", "3"),
    ("COLLECT_PLC_READ_ENABLED", "true"),
    ("COLLECT_PLC_ALLOWED_ENDPOINTS", "192.0.2.10:502"),
    ("COLLECT_PLC_MAX_CONCURRENT_REQUESTS", "4"),
    ("COLLECT_ARCHIVE_BATCH_ROWS", "321"),
    ("COLLECT_PLAN_REFRESH_INTERVAL_S", "31.0"),
)


def _read_variable_shapes(
    environment: Mapping[str, str],
) -> dict[str, tuple[tuple[str, str], ...]]:
    """归一变量名与嵌套回退表达式。Args: environment。"""
    return {
        name: tuple(
            (item.name, fallback_shape(item.fallback))
            for item in interpolations(value)
        )
        for name, value in environment.items()
        if not name.startswith(AI_PREFIXES)
    }


class NoAiComposeTests(unittest.TestCase):
    """部署配置可以独立审阅且所有非 AI 参数可从模板发现。"""

    def test_compose_does_not_depend_on_another_compose_file(self) -> None:
        """验证无 AI 部署编排不依赖其他编排文件继承。"""
        source = COMPOSE.read_text(encoding="utf-8")
        assert re.search(r"(?m)^\s*extends\s*:", source) is None

    def test_template_covers_non_ai_deployment_variables(self) -> None:
        """验证环境变量模板覆盖全部非 AI 部署参数。"""
        source = BASE_COMPOSE.read_text(encoding="utf-8")
        source += COMPOSE.read_text(encoding="utf-8")
        variables = {
            name
            for name in re.findall(r"(?<!\$)\$\{([A-Z][A-Z0-9_]*)", source)
            if not name.startswith(AI_PREFIXES)
            and name not in APP_NETWORK_VARIABLES
        }
        declared = set(
            re.findall(
                r"(?m)^\s*#?\s*([A-Z][A-Z0-9_]*)=",
                TEMPLATE.read_text(encoding="utf-8"),
            )
        )
        assert variables - declared == set()

    def test_template_declares_each_variable_once(self) -> None:
        """验证环境变量模板中每个变量仅声明一次。"""
        names = re.findall(
            r"(?m)^\s*#?\s*([A-Z][A-Z0-9_]*)=",
            TEMPLATE.read_text(encoding="utf-8"),
        )
        duplicates = {
            name for name, count in Counter(names).items() if count > 1
        }
        assert not duplicates

    def test_template_explains_each_variable_in_chinese(self) -> None:
        """验证环境变量模板中每个变量上方都有中文说明。"""
        lines = TEMPLATE.read_text(encoding="utf-8").splitlines()
        for index, line in enumerate(lines):
            match = re.match(r"^\s*#?\s*([A-Z][A-Z0-9_]*)=", line)
            if match is None:
                continue
            previous = lines[index - 1].strip() if index else ""
            with self.subTest(variable=match.group(1)):
                assert previous.startswith("#")
                assert re.search(r"[\u4e00-\u9fff]", previous)

    def test_default_services_exclude_ai_and_optional_hierarchy(self) -> None:
        """验证默认启用服务不包含 AI 与可选层级服务。"""
        services = read_object(render_compose(COMPOSE).get("services"))
        expected = set(BUSINESS_SERVICES) - {"hierarchy-server"}
        expected.update(
            {"postgres", "redis", "minio", "minio-init", "database-migrate"}
        )
        expected.add("edge-gateway")
        assert set(services) == expected

    def test_hierarchy_is_available_only_through_its_profile(self) -> None:
        """验证层级服务仅在显式启用对应 profile 时加入编排。"""
        config = render_compose(COMPOSE, profile="hierarchy")
        hierarchy = read_service(config, "hierarchy-server")
        assert hierarchy.get("profiles") == ["hierarchy"]
        assert set(read_object(config.get("services"))) == set(
            BUSINESS_SERVICES
        ) | {
            "postgres",
            "redis",
            "minio",
            "minio-init",
            "database-migrate",
            "edge-gateway",
        }

    def test_platform_roles_receive_business_configuration(self) -> None:
        """验证各平台部署角色均能接收业务配置参数。"""
        config = render_compose(COMPOSE, overrides=dict(PLATFORM_OPTIONS))
        for service in PLATFORM_ROLES:
            environment = read_environment(config, service)
            for name, expected in PLATFORM_OPTIONS:
                with self.subTest(service=service, variable=name):
                    assert environment.get(name) == expected

    def test_collector_receives_protocol_and_archive_configuration(
        self,
    ) -> None:
        """验证采集服务能接收协议读取与归档相关配置。"""
        config = render_compose(COMPOSE, overrides=dict(COLLECT_OPTIONS))
        environment = read_environment(config, "collector-server")
        for name, expected in COLLECT_OPTIONS:
            with self.subTest(variable=name):
                assert environment.get(name) == expected

    def test_business_environments_preserve_non_ai_base_semantics(self) -> None:
        """验证业务服务的非 AI 环境变量取值与基础编排一致。"""
        original = render_compose(BASE_COMPOSE, profile="*")
        deployed = render_compose(COMPOSE, profile="*")
        retained = (
            *BUSINESS_SERVICES,
            "database-migrate",
            "edge-gateway",
            "minio-init",
        )
        for service in retained:
            expected = {
                name: value
                for name, value in read_environment(original, service).items()
                if not name.startswith(AI_PREFIXES)
            }
            actual = {
                name: value
                for name, value in read_environment(deployed, service).items()
                if not name.startswith(AI_PREFIXES)
            }
            with self.subTest(service=service):
                assert actual == expected

    def test_collector_has_its_own_persistent_opcua_identity(self) -> None:
        """验证采集服务持有独立的持久化身份存储卷且支持只读挂载覆盖。"""
        for path in (BASE_COMPOSE, COMPOSE):
            with self.subTest(compose=path.name):
                config = render_compose(path)
                target = "/var/lib/collector/opcua-pki"
                environment = read_environment(config, "collector-server")
                assert environment["COLLECT_OPCUA_PKI_DIR"] == target
                service = read_service(config, "collector-server")
                [mount] = read_objects(service.get("volumes"))
                assert mount["type"] == "volume"
                assert mount["source"] == "collector-opcua-pki"
                assert mount["target"] == target
                assert not mount.get("read_only")
                manual = render_compose(
                    path,
                    overrides={"COLLECT_OPCUA_PKI_HOST_DIR": "/mnt/pki"},
                    additional_files=(
                        ROOT / "docker" / "compose.collector-opcua.yml",
                    ),
                )
                service = read_service(manual, "collector-server")
                [bind] = read_objects(service.get("volumes"))
                assert bind["type"] == "bind"
                assert bind["source"] == "/mnt/pki"
                assert bind["target"] == target
                assert bind["read_only"] is True

    def test_business_builds_reuse_the_original_service_images(self) -> None:
        """验证无 AI 编排复用基础编排的业务服务镜像构建定义。"""
        original = render_compose(BASE_COMPOSE, profile="*")
        deployed = render_compose(COMPOSE, profile="*")
        for service in (*BUSINESS_SERVICES, "database-migrate"):
            with self.subTest(service=service):
                assert read_service(deployed, service).get(
                    "build"
                ) == read_service(original, service).get("build")

    def test_business_variable_names_and_fallbacks_match_the_base(self) -> None:
        """验证业务服务的变量引用与回退结构同基础编排一致。"""
        original = compose_environments(
            BASE_COMPOSE.read_text(encoding="utf-8")
        )
        deployed = compose_environments(COMPOSE.read_text(encoding="utf-8"))
        retained = (
            *BUSINESS_SERVICES,
            "database-migrate",
            "edge-gateway",
            "minio-init",
        )
        for service in retained:
            with self.subTest(service=service):
                assert _read_variable_shapes(
                    deployed[service]
                ) == _read_variable_shapes(original[service])

    def test_frontend_and_provider_configuration_disable_ai(self) -> None:
        """验证前端构建、网关配置与平台角色均禁用 AI 能力。"""
        secret = "no-ai-test-provider-value-1234567890"
        keys = [f"{p}LLM_PROVIDER_SECRET" for p in ("", "AI_", "PLATFORM_")]
        config = render_compose(COMPOSE, overrides=dict.fromkeys(keys, secret))
        gateway = read_service(config, "edge-gateway")
        build = read_object(gateway.get("build"))
        assert read_object(build.get("args"))["VITE_AI_ENABLED"] == "false"
        assert any(
            mount.get("target") == "/etc/nginx/dt-edge/disable-ai.conf"
            and mount.get("read_only") is True
            for mount in read_objects(gateway.get("volumes"))
        )
        for service in PLATFORM_ROLES:
            with self.subTest(service=service):
                params = read_environment(config, service)
                for key in (
                    "PLATFORM_AI_BASE_URL",
                    "PLATFORM_LLM_PROVIDER_SECRET",
                ):
                    assert params.get(key) in (None, "null")

    def test_default_frontend_builds_without_a_host_dist_directory(
        self,
    ) -> None:
        """验证默认前端在镜像内构建且不依赖宿主机产物目录。"""
        config = render_compose(
            BASE_COMPOSE, overrides={"IMAGE_TAG": "0.1.0-compose-contract"}
        )
        gateway = read_service(config, "edge-gateway")
        build = read_object(gateway.get("build"))
        assert build.get("context") == str(ROOT / "web")
        assert build.get("dockerfile") == "Dockerfile"
        assert read_object(build.get("args"))["VITE_AI_ENABLED"] == "true"
        assert gateway.get("image") == "digitaltwin/web:0.1.0-compose-contract"
        assert read_object(gateway.get("sysctls")) == {
            "net.ipv4.ip_unprivileged_port_start": "0"
        }
        mounts = read_objects(gateway.get("volumes"))
        assert [mount.get("target") for mount in mounts] == [
            "/etc/nginx/templates/nginx.conf.template",
            "/etc/nginx/conf.d/proxy-common.conf",
            "/etc/nginx/conf.d/auth-inject.conf",
        ]
        assert all(mount.get("read_only") is True for mount in mounts)

    def test_all_ai_clients_follow_the_only_api_address(self) -> None:
        """验证所有 AI 调用方统一指向单一服务地址且 worker 不持有模型密钥。"""
        config = render_compose(
            BASE_COMPOSE, overrides={"AI_APP_HTTP_PORT": "8019"}
        )
        services = read_object(config["services"])
        assert not {
            "ai-assistant",
            "knowledge-server",
            "knowledge-worker",
        } & set(services)
        assert (
            read_service(config, "ai-server")["image"]
            == read_service(config, "ai-worker")["image"]
        )
        api = read_environment(config, "ai-server")
        worker = read_environment(config, "ai-worker")
        gateway = read_environment(config, "edge-gateway")
        address = "ai-server:8019"
        assert api["ASSISTANT_KNOWLEDGE_BASE_URL"] == f"http://{address}"
        assert worker["KNOWLEDGE_LLM_BASE_URL"] == f"http://{address}"
        assert (
            gateway["ASSISTANT_UPSTREAM"]
            == gateway["KNOWLEDGE_UPSTREAM"]
            == address
        )
        assert "AI_LLM_PROVIDER_SECRET" not in worker
        for role in (
            "platform-server",
            "platform-worker",
            "platform-publisher",
        ):
            assert (
                read_environment(config, role)["PLATFORM_AI_BASE_URL"]
                == f"http://{address}"
            )
        networks = read_object(read_service(config, "ai-server")["networks"])
        assert not read_object(networks["default"] or {}).get("aliases")
        disabled = render_compose(
            BASE_COMPOSE, overrides={"ASSISTANT_KNOWLEDGE_BASE_URL": ""}
        )
        assert (
            read_environment(disabled, "ai-server")[
                "ASSISTANT_KNOWLEDGE_BASE_URL"
            ]
            == ""
        )

    def test_default_application_can_join_the_storage_network(self) -> None:
        """验证默认应用编排支持独立网络及接入外部存储网络。"""
        standalone = read_object(
            read_object(render_compose(BASE_COMPOSE).get("networks"))["default"]
        )
        assert standalone.get("name") == "no-ai-compose-contract_default"
        assert standalone.get("external", False) is False

        linked = render_compose(
            BASE_COMPOSE,
            overrides={
                "APP_NETWORK_NAME": "compose-contract-storage",
                "APP_NETWORK_EXTERNAL": "true",
            },
        )
        network = read_object(read_object(linked.get("networks"))["default"])
        assert network.get("name") == "compose-contract-storage"
        assert network.get("external") is True
        services = read_object(linked.get("services"))
        assert {"ai-server", "ai-worker"} <= set(services)
        assert not {"postgres", "redis", "minio"} & set(services)

    def test_storage_runs_only_infrastructure_on_a_reusable_network(
        self,
    ) -> None:
        """验证存储编排仅包含基础设施服务并暴露于可复用网络。"""
        config = render_compose(
            STORAGE_COMPOSE,
            overrides={"STORAGE_NETWORK_NAME": "compose-contract-storage"},
        )
        assert set(read_object(config.get("services"))) == {
            "postgres",
            "redis",
            "minio",
            "minio-init",
        }
        assert set(read_object(config.get("volumes"))) == {
            "postgres-data",
            "redis-data",
            "minio-data",
        }
        network = read_object(read_object(config.get("networks"))["default"])
        assert network.get("name") == "compose-contract-storage"
        for name in ("postgres", "redis", "minio"):
            with self.subTest(service=name):
                ports = read_objects(read_service(config, name).get("ports"))
                assert ports
                assert all(port.get("host_ip") == "127.0.0.1" for port in ports)
        initializer = read_service(config, "minio-init")
        dependencies = read_object(initializer.get("depends_on"))
        assert (
            read_object(dependencies["minio"])["condition"] == "service_healthy"
        )
        assert (
            read_environment(config, "minio-init")["OSS_ENDPOINT"]
            == "http://minio:9000"
        )

    def test_deployment_modes_share_bucket_initialization(self) -> None:
        """验证各部署入口共享同一套存储桶初始化脚本与挂载方式。"""
        for path in (BASE_COMPOSE, COMPOSE, STORAGE_COMPOSE):
            with self.subTest(compose=path.name):
                initializer = read_service(render_compose(path), "minio-init")
                assert initializer.get("entrypoint") == [
                    "/bin/sh",
                    "/init-bucket.sh",
                ]
                mount = read_objects(initializer.get("volumes"))[0]
                assert mount.get("source") == str(
                    ROOT / "docker/minio/init-bucket.sh"
                )
                assert mount.get("target") == "/init-bucket.sh"
                assert mount.get("read_only") is True

    def test_host_frontend_mount_requires_explicit_override(self) -> None:
        """验证宿主机前端产物挂载仅通过显式覆盖文件启用。"""
        config = render_compose(
            BASE_COMPOSE,
            additional_files=(ROOT / "docker" / "web-host.override.yml",),
        )
        gateway = read_service(config, "edge-gateway")
        mounts = read_objects(gateway.get("volumes"))
        html_mounts = [
            mount
            for mount in mounts
            if mount.get("target") == "/usr/share/nginx/html"
        ]
        assert len(html_mounts) == 1
        assert html_mounts[0].get("source") == str(ROOT / "web/app/dist")
        assert html_mounts[0].get("type") == "bind"
        assert html_mounts[0].get("read_only") is True
        original = read_service(render_compose(BASE_COMPOSE), "edge-gateway")
        for name in ("build", "image", "depends_on", "environment", "ports"):
            with self.subTest(field=name):
                assert gateway.get(name) == original.get(name)

    def test_migration_selects_all_six_non_ai_owners(self) -> None:
        """验证迁移任务覆盖全部六个非 AI 服务归属。"""
        config = render_compose(COMPOSE)
        assert read_service(config, "database-migrate").get("command") == [
            "--service",
            "auth-server",
            "--service",
            "platform-server",
            "--service",
            "opcua-server",
            "--service",
            "collector-server",
            "--service",
            "realtime-hub",
            "--service",
            "hierarchy-server",
        ]

    def test_startup_dependencies_wait_for_initialized_storage(self) -> None:
        """验证迁移与业务服务按顺序等待存储及初始化任务就绪。"""
        config = render_compose(COMPOSE, profile="hierarchy")
        migration = read_object(
            read_service(config, "database-migrate").get("depends_on")
        )
        expected = {
            "postgres": "service_healthy",
            "redis": "service_healthy",
            "minio-init": "service_completed_successfully",
        }
        for name, condition in expected.items():
            assert (
                read_object(migration.get(name)).get("condition") == condition
            )
        for service in BUSINESS_SERVICES:
            with self.subTest(service=service):
                dependencies = read_object(
                    read_service(config, service).get("depends_on")
                )
                assert (
                    read_object(dependencies.get("database-migrate")).get(
                        "condition"
                    )
                    == "service_completed_successfully"
                )
        initialization = read_object(
            read_service(config, "minio-init").get("depends_on")
        )
        assert (
            read_object(initialization.get("minio")).get("condition")
            == "service_healthy"
        )

    def test_storage_volumes_are_persistent_and_databases_are_internal(
        self,
    ) -> None:
        """验证存储卷持久化配置与数据库端口隔离策略。"""
        config = render_compose(COMPOSE)
        assert set(read_object(config.get("volumes"))) == {
            "postgres-data",
            "redis-data",
            "minio-data",
            "opcua-pki",
            "collector-opcua-pki",
        }
        targets = (
            ("postgres", "postgres-data", "/var/lib/postgresql"),
            ("redis", "redis-data", "/data"),
            ("minio", "minio-data", "/data"),
            ("opcua-server", "opcua-pki", "/var/lib/opcua/pki"),
        )
        for service, source, target in targets:
            mounts = read_objects(read_service(config, service).get("volumes"))
            with self.subTest(service=service):
                assert any(
                    mount.get("source") == source
                    and mount.get("target") == target
                    and mount.get("type") == "volume"
                    for mount in mounts
                )
        for service in ("postgres", "redis"):
            assert not read_service(config, service).get("ports")
        ports = read_objects(read_service(config, "minio").get("ports"))
        assert [port.get("host_ip") for port in ports] == ["127.0.0.1"]

    def test_postgres_waits_for_tcp_during_cold_start(self) -> None:
        """验证数据库健康检查在冷启动期间探测本地 TCP 就绪状态。"""
        postgres = read_service(render_compose(COMPOSE), "postgres")
        probe = read_object(postgres.get("healthcheck"))
        assert "pg_isready -h 127.0.0.1" in str(probe.get("test"))

    def test_object_storage_can_build_without_removed_registry_images(
        self,
    ) -> None:
        """验证对象存储相关镜像均具备本地构建定义与目标阶段。"""
        config = render_compose(COMPOSE)
        for name, target in (("minio", "server"), ("minio-init", "client")):
            with self.subTest(service=name):
                service = read_service(config, name)
                build = read_object(service.get("build"))
                context = build.get("context")
                assert isinstance(context, str)
                assert (Path(context) / "Dockerfile").is_file()
                assert build.get("target") == target
                image = service.get("image")
                assert isinstance(image, str)
                assert image.startswith("digitaltwin/")

    def test_opcua_port_pool_and_frontend_mounts_match_the_deployment(
        self,
    ) -> None:
        """验证服务端口池、通告主机与默认前端挂载符合部署要求。"""
        config = render_compose(
            COMPOSE,
            overrides={
                "OPCUA_PORT_POOL": "14840-14842",
                "OPCUA_ADVERTISED_HOST": "ua.example.test",
            },
        )
        assert (
            read_environment(config, "opcua-server")["OPCUA_ADVERTISED_HOST"]
            == "ua.example.test"
        )
        ports = read_objects(read_service(config, "opcua-server").get("ports"))
        assert {
            (port.get("published"), port.get("target")) for port in ports
        } == {("14840", 14840), ("14841", 14841), ("14842", 14842)}
        assert (
            read_environment(config, "opcua-server").get("OPCUA_PORT_POOL")
            == "14840-14842"
        )
        mounts = read_objects(
            read_service(config, "edge-gateway").get("volumes")
        )
        assert "/usr/share/nginx/html" not in [
            mount.get("target") for mount in mounts
        ]


if __name__ == "__main__":
    unittest.main()
