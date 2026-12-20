"""提供台账集成测试共用的接口地址、请求构造与归档写入辅助工具。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx
from conftest import AppContext
from sqlalchemy import text

from lib.db import Database
from timeseries import HISTORY_SCHEMA, HISTORY_TABLE

TABLES = "/api/v1/platform/dataset-tables"  # 台账接口根路径
DIRTY_KEY = "platform:dataset:dirty"  # 台账报脏通知键

HTTP_OK = 200  # 成功状态码
HTTP_CREATED = 201  # 创建成功状态码
HTTP_ACCEPTED = 202  # 已受理状态码
HTTP_NO_CONTENT = 204  # 无内容状态码
HTTP_BAD_REQUEST = 400  # 请求错误状态码
HTTP_NOT_FOUND = 404  # 未找到状态码
HTTP_CONFLICT = 409  # 资源冲突状态码


def data_of(response: httpx.Response) -> Any:
    """提取响应体中的业务数据。Args: response。"""
    return response.json()["data"]


def code_of(response: httpx.Response) -> int:
    """提取响应体中的业务错误码。Args: response。"""
    return int(response.json()["code"])


def columns_url(table_id: str) -> str:
    """生成指定台账的列集合接口地址。Args: table_id。"""
    return f"{TABLES}/{table_id}/columns"


def records_url(table_id: str) -> str:
    """生成指定台账的数据行集合接口地址。Args: table_id。"""
    return f"{TABLES}/{table_id}/records"


def record_url(table_id: str, row_id: str, ts: str | None = None) -> str:
    """生成指定台账数据行的接口地址。Args: table_id, row_id, ts。"""
    tail = "" if ts is None else f"?ts={ts}"
    return f"{records_url(table_id)}/{row_id}{tail}"


def overrides_url(table_id: str, row_id: str, ts: str | None = None) -> str:
    """生成指定数据行人工修正的接口地址。Args: table_id, row_id, ts。"""
    tail = "" if ts is None else f"?ts={ts}"
    return f"{records_url(table_id)}/{row_id}/overrides{tail}"


def table_body(**overrides: Any) -> dict[str, Any]:
    """构造最小可用的台账创建请求体。Args: overrides。"""
    body: dict[str, Any] = {"code": "shift_output", "name": "班次产量"}
    body.update(overrides)
    return body


def column_body(**overrides: Any) -> dict[str, Any]:
    """构造最小可用的人工录入列请求体。Args: overrides。"""
    body: dict[str, Any] = {"key": "产量", "name": "产量"}
    body.update(overrides)
    return body


async def create_table(
    client: httpx.AsyncClient, **overrides: Any
) -> dict[str, Any]:
    """创建台账并返回响应数据。Args: client, overrides。"""
    response = await client.post(TABLES, json=table_body(**overrides))
    assert response.status_code == HTTP_CREATED, response.text
    return data_of(response)


async def create_column(
    client: httpx.AsyncClient, table_id: str, **overrides: Any
) -> dict[str, Any]:
    """为台账新增列并返回响应数据。Args: client, table_id, overrides。"""
    response = await client.post(
        columns_url(table_id), json=column_body(**overrides)
    )
    assert response.status_code == HTTP_CREATED, response.text
    return data_of(response)


async def create_record(
    client: httpx.AsyncClient, table_id: str, **body: Any
) -> dict[str, Any]:
    """录入台账数据行并返回响应数据。Args: client, table_id, body。"""
    response = await client.post(records_url(table_id), json=body)
    assert response.status_code == HTTP_CREATED, response.text
    return data_of(response)


@dataclass(frozen=True)
class Sample:
    """表示待写入历史归档的单条测试读数。"""

    ts: datetime
    value_num: float | None = None
    value_text: str | None = None


@dataclass(frozen=True)
class ArchiveWriter:
    """管理测试历史归档读数的写入与清理。"""

    database: Database
    source_id: uuid.UUID

    def node_key(self, point_code: str) -> str:
        """生成点位对应的标准键名。

        Args: point_code。
        """
        return f"{self.source_id}:{point_code}"

    async def write(self, point_code: str, samples: Sequence[Sample]) -> None:
        """写入指定点位的测试历史读数。

        Args: point_code, samples。
        """
        statement = text(
            f"INSERT INTO {HISTORY_SCHEMA}.{HISTORY_TABLE}"  # noqa: S608  # 表名来自常量
            " (source_id, point_code, ts, value_num, value_text, quality)"
            " VALUES (:source_id, :point_code, :ts, :value_num,"
            " :value_text, 'good')"
        )
        async with self.database.session() as session:
            for sample in samples:
                await session.execute(
                    statement,
                    {
                        "source_id": self.source_id,
                        "point_code": point_code,
                        "ts": sample.ts,
                        "value_num": sample.value_num,
                        "value_text": sample.value_text,
                    },
                )

    async def clear(self) -> None:
        """清理当前数据源写入的测试历史读数。"""
        async with self.database.session() as session:
            await session.execute(
                text(
                    f"DELETE FROM {HISTORY_SCHEMA}.{HISTORY_TABLE}"  # noqa: S608  # 表名来自常量
                    " WHERE source_id = :source_id"
                ),
                {"source_id": self.source_id},
            )


async def run_recompute(
    context: AppContext, table_id: str, **body: object
) -> tuple[httpx.Response, dict[str, Any]]:
    """触发台账重算并等待获取终态结果。

    Args: context, table_id, body。
    """
    started = await context.client.post(
        f"{TABLES}/{table_id}:recompute", json=body
    )
    assert started.status_code == HTTP_ACCEPTED, started.text
    await context.recompute.run_launched()
    final = await context.client.get(f"{TABLES}/{table_id}/recompute")
    assert final.status_code == HTTP_OK, final.text
    return started, data_of(final)
