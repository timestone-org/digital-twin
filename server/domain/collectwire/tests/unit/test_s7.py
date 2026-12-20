"""collectwire.s7 静态地址、端点与连接参数的单元测试。"""

import pytest

from collectwire.s7 import (
    S7AddressInvalid,
    S7ConfigInvalid,
    S7Options,
    parse_s7_address,
    parse_s7_endpoint,
)


class TestParseS7Endpoint:
    """校验 S7 端点解析行为。"""

    def test_valid_ipv4_and_ipv6(self) -> None:
        """验证合法的 IPv4 与 IPv6 S7 端点解析正确。"""
        assert parse_s7_endpoint("s7://192.168.10.20:102") == (
            "192.168.10.20",
            102,
            "192.168.10.20:102",
        )
        assert parse_s7_endpoint("s7://[::1]:1102/") == (
            "::1",
            1102,
            "[::1]:1102",
        )

    @pytest.mark.parametrize(
        "raw",
        [
            "modbus.tcp://127.0.0.1:102",
            "s7://plc.local:102",
            "s7://127.0.0.1",
            "s7://127.0.0.1:0",
            "s7://127.0.0.1:99999",
            "s7://user:pass@127.0.0.1:102",
            "s7://127.0.0.1:102/extra",
            "s7://127.0.0.1:102?a=1",
            "s7://127.0.0.1:102#frag",
        ],
    )
    def test_rejects_invalid_endpoint(self, raw: str) -> None:
        """验证非法 S7 端点被拒绝。

        Args: raw。
        """
        with pytest.raises(S7ConfigInvalid):
            parse_s7_endpoint(raw)


class TestParseS7Address:
    """校验 S7 点位寻址解析行为。"""

    def test_db_scalar_and_bool_addresses(self) -> None:
        """验证 DB 区标量与布尔地址解析结果正确。"""
        real = parse_s7_address("DB10:8:float32")
        assert real.area == "db"
        assert real.protocol_area == "db"
        assert real.db_number == 10
        assert real.protocol_db_number == 10
        assert real.byte_offset == 8
        assert real.bit_offset is None
        assert real.byte_size == 4
        assert real.data_type == "float"
        assert real.canonical == "DB10:8:float32"

        flag = parse_s7_address("db10:0.3:bool")
        assert flag.area == "db"
        assert flag.byte_offset == 0
        assert flag.bit_offset == 3
        assert flag.byte_size == 1
        assert flag.data_type == "bool"
        assert flag.canonical == "DB10:0.3:bool"

    def test_v_area_maps_to_db1_in_protocol(self) -> None:
        """验证 V 区地址映射到协议 DB1 存储区。"""
        v_word = parse_s7_address("V:100:int16")
        assert v_word.area == "v"
        assert v_word.db_number == 0
        assert v_word.protocol_area == "db"
        assert v_word.protocol_db_number == 1
        assert v_word.data_type == "int"
        assert v_word.canonical == "V:100:int16"

    def test_i_q_m_and_string_char_types(self) -> None:
        """验证 M 区、字符串、字符数组与时间类型地址解析正确。"""
        m_bit = parse_s7_address("M:2.7:bool")
        assert m_bit.protocol_area == "m"
        assert m_bit.protocol_db_number == 0
        assert m_bit.canonical == "M:2.7:bool"

        s_val = parse_s7_address("DB20:32:string[32]")
        assert s_val.byte_size == 34
        assert s_val.data_type == "string"
        assert s_val.canonical == "DB20:32:string[32]"

        c_val = parse_s7_address("DB20:70:char[16]")
        assert c_val.byte_size == 16
        assert c_val.data_type == "string"
        assert c_val.canonical == "DB20:70:char[16]"

        t_val = parse_s7_address("DB5:4:time")
        assert t_val.byte_size == 4
        assert t_val.data_type == "int"

    @pytest.mark.parametrize(
        "raw",
        [
            "DB10:0",
            "DB10:0:float32:extra",
            "DB0:0:int16",
            "DB65536:0:int16",
            "X:0:int16",
            "DB10:0:unknown",
            "DB10:0:string[0]",
            "DB10:0:string[201]",
            "DB10:0:char[201]",
            "DB10:0:bool",
            "DB10:0.8:bool",
            "DB10:0.a:bool",
            "DB10:0.1:int16",
            "DB10:65536:int8",
            "DB10:65534:float32",
            "DB10:65500:string[40]",
        ],
    )
    def test_rejects_invalid_addresses(self, raw: str) -> None:
        """验证非法 S7 点位地址被拒绝。

        Args: raw。
        """
        with pytest.raises(S7AddressInvalid):
            parse_s7_address(raw)


class TestS7Options:
    """校验 S7 连接参数解析与边界行为。"""

    def test_defaults_and_derived_values(self) -> None:
        """验证默认 S7 参数及其派生值计算正确。"""
        opts = S7Options.from_options({})
        assert opts.plc_model == "s7_1200"
        assert opts.connection_mode == "rack_slot"
        assert opts.rack == 0
        assert opts.slot == 1
        assert opts.connection_type_code == 2
        assert opts.local_tsap_int == 0x0100
        assert opts.remote_tsap_int == 0x0200
        assert opts.max_read_bytes() == 222
        assert opts.max_read_bytes(480) == 222
        assert opts.max_read_bytes(100) == 222

    def test_custom_tsap_and_pdu_bound(self) -> None:
        """验证自定义 TSAP 与 PDU 上限计算正确。"""
        opts = S7Options.from_options(
            {
                "plc_model": "s7_200_smart",
                "connection_mode": "tsap",
                "local_tsap": "0100",
                "remote_tsap": "0201",
                "connection_type": "pg",
                "max_pdu_bytes": "480",
                "max_gap_bytes": "4",
                "max_requests_per_cycle": "8",
            }
        )
        assert opts.connection_type_code == 1
        assert opts.local_tsap_int == 0x0100
        assert opts.remote_tsap_int == 0x0201
        assert opts.max_read_bytes(240) == 222
        assert opts.max_read_bytes(960) == 462

    @pytest.mark.parametrize(
        "bad",
        [
            {"unknown_key": "1"},
            {"plc_model": "mitsubishi"},
            {"rack": "8"},
            {"slot": "32"},
            {"local_tsap": "123"},
            {"remote_tsap": "ZZZZ"},
            {"max_pdu_bytes": "100"},
            {"max_gap_bytes": "32"},
            {"max_requests_per_cycle": "0"},
        ],
    )
    def test_rejects_invalid_options(self, bad: dict[str, str]) -> None:
        """验证非法 S7 连接参数被拒绝。

        Args: bad。
        """
        with pytest.raises(S7ConfigInvalid):
            S7Options.from_options(bad)
