"""local16 的额外组合发布器应从平台镜像启动，只挂载现场点位清单。"""

import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[3]  # 仓库根目录


class ObservedComposeTests(unittest.TestCase):
    """验证额外组合发布器的编排启动入口与持久化挂载契约。"""

    def test_recreate_uses_the_image_entrypoint_and_persistent_bindings(
        self,
    ) -> None:
        """验证发布器使用镜像入口、自动重启及只读点位清单绑定挂载。"""
        path = ROOT / "docker/compose.hvac-observed.yml"
        service = yaml.safe_load(path.read_text())["services"][
            "hvac-observed-publisher"
        ]
        executable, unbuffered, module_flag, module, config_path = service[
            "entrypoint"
        ]
        assert Path(executable).name == "python"
        assert (unbuffered, module_flag) == ("-u", "-m")
        platform = ROOT / "server/services/platform-server"
        assert (platform / (module.replace(".", "/") + ".py")).is_file()
        assert service["restart"] == "unless-stopped"
        assert service["volumes"] == [
            {
                "type": "bind",
                "source": "./hvac-observed/observed.json",
                "target": config_path,
                "read_only": True,
                "bind": {"create_host_path": False},
            }
        ]
