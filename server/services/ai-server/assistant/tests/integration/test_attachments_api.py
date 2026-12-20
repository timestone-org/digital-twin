"""验证参考文件上传解析接口的格式支持、鉴权与错误响应契约。"""

import base64
from multiprocessing import active_children

import httpx
import pytest

pytestmark = pytest.mark.requires_postgres

PARSE_URL = "/api/v1/assistant/attachments:parse"  # 附件解析接口路径


def _body(filename: str, raw: bytes) -> dict[str, str]:
    """构造附件解析请求体。Args: filename, raw。"""
    return {
        "filename": filename,
        "content_base64": base64.b64encode(raw).decode(),
    }


async def test_attachment_parsing_runs_in_a_child_process(
    db_client: httpx.AsyncClient,
) -> None:
    """验证附件解析在子进程中执行并返回概况。Args: db_client。"""
    existing = {process.pid for process in active_children()}
    response = await db_client.post(
        PARSE_URL, json=_body("点表.csv", "code,name\na,出口温度\n".encode())
    )
    assert response.status_code == 200
    assert response.json()["data"]["summary"] == "2 列 × 1 行"
    assert {process.pid for process in active_children()} - existing


async def test_a_csv_comes_back_as_a_table(
    db_client: httpx.AsyncClient,
) -> None:
    """验证 CSV 文件解析为表格文本与行列概况。Args: db_client。"""
    response = await db_client.post(
        PARSE_URL, json=_body("点表.csv", "code,name\na,出口温度\n".encode())
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert "code | name" in data["text"]
    assert data["summary"] == "2 列 × 1 行"


async def test_the_flattened_text_is_pipe_separated(
    db_client: httpx.AsyncClient,
) -> None:
    """验证表格扁平化文本使用竖线分隔列。Args: db_client。"""
    response = await db_client.post(
        PARSE_URL, json=_body("点表.csv", b"code,name\na,b\n")
    )
    assert "code | name" in response.json()["data"]["text"]


async def test_a_plain_text_file_comes_back_verbatim(
    db_client: httpx.AsyncClient,
) -> None:
    """验证纯文本文件原样返回正文与行数概况。Args: db_client。"""
    response = await db_client.post(
        PARSE_URL, json=_body("巡检记录.txt", "1 号机组一切正常".encode())
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["text"] == "1 号机组一切正常"
    assert data["summary"] == "1 行"


async def test_content_that_is_not_base64_is_refused(
    db_client: httpx.AsyncClient,
) -> None:
    """验证非 base64 内容被拒绝并提示原因。Args: db_client。"""
    response = await db_client.post(
        PARSE_URL,
        json={"filename": "点表.csv", "content_base64": "不是 base64"},
    )
    assert response.status_code == 400
    assert "base64" in response.json()["message"]


async def test_an_unknown_suffix_is_refused_with_what_is_accepted(
    db_client: httpx.AsyncClient,
) -> None:
    """验证不支持的扩展名被拒绝并列出可用格式。Args: db_client。"""
    response = await db_client.post(
        PARSE_URL, json=_body("点表.pdf", b"%PDF-1.4")
    )
    assert response.status_code == 400
    assert ".csv" in response.json()["message"]


async def test_a_caller_without_the_code_is_refused(
    db_client: httpx.AsyncClient, sign: object
) -> None:
    """验证缺少权限码的调用方被拒绝。Args: db_client, sign。"""
    make = sign
    assert callable(make)
    response = await db_client.post(
        PARSE_URL,
        json=_body("点表.csv", b"code\na\n"),
        headers=make(["dashboard:view"]),
    )
    assert response.status_code == 403


async def test_an_image_is_turned_away_from_this_endpoint(
    db_client: httpx.AsyncClient,
) -> None:
    """验证图片文件被此解析接口拒绝并提示。Args: db_client。"""
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    response = await db_client.post(PARSE_URL, json=_body("现场.png", png))
    assert response.status_code == 400
    assert "图片" in response.json()["message"]
