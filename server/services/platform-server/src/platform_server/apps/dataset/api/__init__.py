"""汇总数据集模块的 HTTP 路由集合。"""

from fastapi import APIRouter

from platform_server.apps.dataset.api import (
    dataset_backfill,
    dataset_columns,
    dataset_formula,
    dataset_formulas,
    dataset_overrides,
    dataset_recompute,
    dataset_records,
    dataset_runtime_params,
    dataset_series,
    dataset_tables,
)

ROUTERS: tuple[APIRouter, ...] = (  # 数据集模块注册的路由集合
    dataset_runtime_params.router,
    dataset_tables.router,
    dataset_columns.router,
    dataset_formula.router,
    dataset_formulas.router,
    dataset_records.router,
    dataset_overrides.router,
    dataset_series.router,
    dataset_recompute.router,
    dataset_backfill.router,
)

__all__ = ["ROUTERS"]
