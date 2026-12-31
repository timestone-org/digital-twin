"""提供西门子 S7 只读直连采集驱动导出入口。"""

from collector_server.apps.collect.drivers.s7.driver import S7Driver

__all__ = ["S7Driver"]
