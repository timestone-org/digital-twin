"""汇总实例模块的数据访问对象。"""

from opcua_server.apps.instance.crud.credential import (
    CredentialCrud,
    credential_crud,
)
from opcua_server.apps.instance.crud.instance import (
    InstanceCrud,
    instance_crud,
)
from opcua_server.apps.instance.crud.node import NodeCrud, node_crud
from opcua_server.apps.instance.crud.trusted_certificate import (
    TrustedCertificateCrud,
    trusted_certificate_crud,
)
from opcua_server.apps.instance.crud.type_definition import (
    TypeDefinitionCrud,
    type_definition_crud,
)

__all__ = [
    "CredentialCrud",
    "InstanceCrud",
    "NodeCrud",
    "TrustedCertificateCrud",
    "TypeDefinitionCrud",
    "credential_crud",
    "instance_crud",
    "node_crud",
    "trusted_certificate_crud",
    "type_definition_crud",
]
