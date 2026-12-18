"""西门子 S7 只读直连驱动。第三方协议栈隔离在本目录内。"""

from collector_server.apps.collect.drivers.s7.driver import S7Driver

__all__ = ["S7Driver"]
