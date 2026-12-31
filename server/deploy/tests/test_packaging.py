"""部署迁移镜像打包契约与轻量导入隔离测试。"""

import ast
from collections import deque
from pathlib import Path

SERVER_ROOT = Path(__file__).resolve().parents[2]  # server 工作区根目录
DEPLOY_DOCKERFILE = SERVER_ROOT / "deploy" / "Dockerfile"  # 部署镜像清单路径
KNOWLEDGE_ENV_PY = (  # 知识库迁移入口脚本路径
    SERVER_ROOT
    / "services"
    / "ai-server"
    / "knowledge"
    / "migrations"
    / "env.py"
)
TIER_BOOTSTRAP_PY = (  # 独立存储层自举脚本路径
    SERVER_ROOT / "deploy" / "tier_bootstrap.py"
)
SOURCE_ROOTS = (  # 迁移镜像内可解析的本地源码根路径
    SERVER_ROOT,
    SERVER_ROOT / "lib" / "src",
    SERVER_ROOT / "domain" / "llmcore" / "src",
    SERVER_ROOT / "domain" / "timeseries" / "src",
    SERVER_ROOT / "services" / "ai-server" / "src",
    SERVER_ROOT / "services" / "platform-server" / "src",
)
FORBIDDEN_MIGRATION_MODULES = (  # 轻量迁移镜像严禁级联导入的重型运行模块
    "openpyxl",
    "docx",
    "pptx",
    "knowledge_server.apps.knowledge.services",
)
FORBIDDEN_TIER_BOOTSTRAP_MODULES = (  # 自举脚本严禁级联导入的重型与内部模块
    *FORBIDDEN_MIGRATION_MODULES,
    "markdown_it",
    "mdit_py_plugins",
    "knowledge_server.apps.knowledge.crud",
    "platform_server.apps.collect.crud",
)


def _copy_sources(dockerfile: Path) -> list[str]:
    """解析 Dockerfile 中来自构建上下文的 COPY 源路径列表。Args: dockerfile。"""
    sources: list[str] = []
    for raw_line in dockerfile.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line.startswith("COPY "):
            continue
        tokens = line.split()[1:]
        if any(token.startswith("--from=") for token in tokens):
            continue
        positional = [token for token in tokens if not token.startswith("--")]
        if len(positional) >= 2:
            sources.extend(positional[:-1])
    return sources


def _resolve_local_module(module_name: str) -> Path | None:
    """将本地模块名解析为源码文件路径。Args: module_name。"""
    parts = module_name.split(".")
    for root in SOURCE_ROOTS:
        pkg_init = root.joinpath(*parts, "__init__.py")
        if pkg_init.is_file():
            return pkg_init
        py_file = root.joinpath(*parts[:-1], f"{parts[-1]}.py")
        if py_file.is_file():
            return py_file
    return None


def _direct_imports(file_path: Path) -> set[str]:
    """提取源码文件模块级直接导入的模块与祖先包集合。Args: file_path。"""
    tree = ast.parse(file_path.read_text(encoding="utf-8"))
    found: set[str] = set()
    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                found.add(alias.name)
        elif isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module)
            for alias in node.names:
                if alias.name != "*":
                    found.add(f"{node.module}.{alias.name}")
    expanded: set[str] = set()
    for name in found:
        parts = name.split(".")
        for idx in range(1, len(parts) + 1):
            expanded.add(".".join(parts[:idx]))
    return expanded


def _reachable_imports(entry_file: Path) -> set[str]:
    """自入口脚本出发收集传递可达的模块名集合。Args: entry_file。"""
    visited_files: set[Path] = {entry_file}
    seen_modules: set[str] = set()
    queue: deque[Path] = deque([entry_file])
    while queue:
        current = queue.popleft()
        for mod in _direct_imports(current):
            seen_modules.add(mod)
            resolved = _resolve_local_module(mod)
            if resolved is not None and resolved not in visited_files:
                visited_files.add(resolved)
                queue.append(resolved)
    return seen_modules


def test_deploy_dockerfile_copy_sources_exist() -> None:
    """验证部署迁移 Dockerfile 声明的全部构建上下文复制源均存在。"""
    sources = _copy_sources(DEPLOY_DOCKERFILE)
    assert "deploy/__init__.py" in sources
    missing = [src for src in sources if not (SERVER_ROOT / src).exists()]
    assert missing == []


def test_knowledge_migration_imports_skip_heavy_runtime_modules() -> None:
    """验证知识库迁移入口传递导入图不包含办公解析等重型依赖。"""
    reachable = _reachable_imports(KNOWLEDGE_ENV_PY)
    assert "knowledge_server.runtime_params_store" in reachable
    assert "knowledge_server.vector_session" in reachable
    leaked = [mod for mod in FORBIDDEN_MIGRATION_MODULES if mod in reachable]
    assert leaked == []


def test_tier_bootstrap_imports_skip_heavy_runtime_modules() -> None:
    """验证存储层自举脚本经轻量叶子导入规格且不拉入重型运行模块。"""
    reachable = _reachable_imports(TIER_BOOTSTRAP_PY)
    assert "platform_server.point_semantic_milvus_schema" in reachable
    assert "knowledge_server.milvus_schema" in reachable
    leaked = [
        mod for mod in FORBIDDEN_TIER_BOOTSTRAP_MODULES if mod in reachable
    ]
    assert leaked == []
