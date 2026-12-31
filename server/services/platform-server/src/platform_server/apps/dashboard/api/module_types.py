"""提供大屏模块类型清单与详情查询接口（见 ADR-0012）。"""

from typing import Annotated

from fastapi import APIRouter, Depends

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.dashboard.catalog import DASHBOARD_VIEW
from platform_server.apps.dashboard.deps import get_container, require
from platform_server.apps.dashboard.errors import ModuleTypeNotFound
from platform_server.apps.dashboard.schemas import (
    ModuleCatalogOut,
    ModuleTypeDetailOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.services.module_catalog import ModuleCatalog
from platform_server.container import Container
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/module-types", tags=["module-type"])

ContainerDep = Annotated[Container, Depends(get_container)]
ViewDep = Annotated[CallerContext, Depends(require(DASHBOARD_VIEW))]


@router.get(
    "", response_model=ApiResponse[ModuleCatalogOut], summary="模块清单"
)
async def list_module_types(
    container: ContainerDep, _viewer: ViewDep
) -> ApiResponse[ModuleCatalogOut]:
    """列出全部模块类型及其配置字段与绑定槽定义。

    Args: container, _viewer。
    """
    catalog = container.module_catalog
    return ok(
        ModuleCatalogOut(
            catalog_version=catalog.catalog_version,
            field_types=list(catalog.field_types),
            binding_data_types=list(catalog.binding_data_types),
            chrome_keys=list(catalog.chrome_keys),
            modules=list(catalog.modules),
        )
    )


@router.get(
    "/{module_type}",
    response_model=ApiResponse[ModuleTypeDetailOut],
    summary="模块清单详情",
)
async def read_module_type(
    module_type: str, container: ContainerDep, _viewer: ViewDep
) -> ApiResponse[ModuleTypeDetailOut]:
    """获取单个模块类型的配置字段、绑定槽、预设及配套图例。

    Args: module_type, container, _viewer。
    """
    module = container.module_catalog.find(module_type)
    if module is None:
        raise ModuleTypeNotFound("模块类型不存在")
    return ok(_with_legends(container.module_catalog, module))


def _with_legends(
    catalog: ModuleCatalog, module: ModuleTypeOut
) -> ModuleTypeDetailOut:
    """为模块类型补齐配套图例信息。

    Args: catalog, module。
    """
    return ModuleTypeDetailOut(
        type=module.type,
        display_name=module.display_name,
        category=module.category,
        description=module.description,
        icon=module.icon,
        keywords=module.keywords,
        default_size=module.default_size,
        config_schema=module.config_schema,
        bindings=module.bindings,
        chrome=module.chrome,
        is_container=module.is_container,
        region=module.region,
        version=module.version,
        config_presets=module.config_presets,
        default_config=module.default_config,
        sub_editor=module.sub_editor,
        content_keys=module.content_keys,
        field_types=list(catalog.field_types),
        binding_data_types=list(catalog.binding_data_types),
        chrome_keys=list(catalog.chrome_keys),
    )
