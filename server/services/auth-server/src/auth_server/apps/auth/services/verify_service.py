"""提供请求认证、路由权限校验与签名身份上下文头下发能力。"""

import uuid
from dataclasses import dataclass

from auth_server.apps.auth.errors import (
    AccountDisabled,
    PermissionRequired,
    TokenInvalid,
)
from auth_server.apps.auth.services.api_key_service import (
    ApiKeyService,
    SessionFactory,
    VerifiedApiKey,
    looks_like_api_key,
)
from auth_server.apps.auth.services.identity import (
    Identity,
    load_identity_by_id,
)
from auth_server.apps.auth.services.matching import (
    Decision,
    decide,
    normalize_path,
)
from auth_server.apps.auth.services.route_rule_service import (
    RouteRuleCache,
)
from auth_server.apps.auth.services.token_service import (
    TokenService,
    is_embed_session,
    parse_bearer,
)
from auth_server.settings import API_PREFIX
from lib.auth import (
    HEADER_EXPIRES,
    HEADER_NAMED_SIGNATURE,
    HEADER_PERMISSIONS,
    HEADER_ROLE,
    HEADER_SIGNATURE,
    HEADER_TRUNCATED,
    HEADER_USER_ID,
    HEADER_USERNAME,
    MAX_PERMISSION_HEADER_BYTES,
    SignedContext,
    encode_identity,
    encode_permissions,
    sign_context,
    sign_named_context,
)
from lib.logging import get_logger
from lib.utils.timeutils import Clock

_logger = get_logger("auth.verify")


@dataclass(frozen=True)
class AuthenticatedIdentity:
    """表示已认证身份及是否来自嵌入会话。"""

    identity: Identity
    is_embed: bool


@dataclass(frozen=True)
class VerifyService:
    """执行请求鉴权并生成签名后的身份与权限响应头。"""

    tokens: TokenService
    api_keys: ApiKeyService
    rules: RouteRuleCache
    signing_secret: str
    header_ttl_s: int
    clock: Clock

    async def verify(
        self,
        sessions: SessionFactory,
        *,
        authorization: str | None,
        path: str,
        method: str,
    ) -> dict[str, str]:
        """校验请求凭据与路由权限并生成签名身份头。

        Args: sessions, authorization, path, method。
        """
        token = parse_bearer(authorization)
        if token is None:
            raise TokenInvalid("未提供访问令牌")
        verified_key: VerifiedApiKey | None = None
        is_embed = False
        if looks_like_api_key(token):
            verified_key = await self.api_keys.verify_detached(sessions, token)
            user_id = verified_key.user_id
        else:
            claims = self.tokens.decode_access(token)
            user_id = _subject(claims.subject)
            is_embed = is_embed_session(claims)
        async with sessions() as session:
            identity = await load_identity_by_id(session, user_id)
            if identity is None:
                raise TokenInvalid("令牌对应的账号不存在")
            if not identity.user.is_active:
                raise AccountDisabled("账号已停用")
            if is_embed and _is_auth_path(path):
                raise TokenInvalid("嵌入会话不能用于账号管理面")
            decision = decide(
                await self.rules.rules(session),
                path=path,
                method=method,
                held_codes=identity.codes,
                is_sorted=True,
            )
            if not decision.is_allowed:
                self._log_denied(identity, path, method, decision)
                raise PermissionRequired("没有该操作的权限")
            if verified_key is not None:
                await self.api_keys.touch_verified(session, verified_key)
            return self.build_headers(identity)

    def build_headers(self, identity: Identity) -> dict[str, str]:
        """根据身份视图构造签名后的身份与权限请求头。

        Args: identity。
        """
        user_id = str(identity.user.id)
        role = encode_identity(identity.user.role.name)
        permissions = encode_permissions(identity.codes)
        expires_at = int(self.clock().timestamp()) + self.header_ttl_s
        signed = SignedContext(user_id, role, permissions, expires_at)
        username = encode_identity(identity.user.username)
        headers = {
            HEADER_USER_ID: user_id,
            HEADER_USERNAME: username,
            HEADER_ROLE: role,
            HEADER_EXPIRES: str(expires_at),
            HEADER_SIGNATURE: sign_context(self.signing_secret, signed),
            HEADER_NAMED_SIGNATURE: sign_named_context(
                self.signing_secret, signed, username
            ),
        }
        headers.update(_permission_header(permissions, user_id))
        return headers

    @staticmethod
    def _log_denied(
        identity: Identity, path: str, method: str, decision: Decision
    ) -> None:
        """记录路由权限拒绝事件日志。

        Args: identity, path, method, decision。
        """
        _logger.info(
            "authorization_denied",
            "闸 1 拒绝",
            user_id=str(identity.user.id),
            path=path,
            http_method=method,
            reason=str(decision.reason),
            required=sorted(decision.required_codes),
        )


def _permission_header(permissions: str, user_id: str) -> dict[str, str]:
    """按长度限制生成权限头或超限截断标记头。

    Args: permissions, user_id。
    """
    if len(permissions.encode("ascii")) > MAX_PERMISSION_HEADER_BYTES:
        _logger.warning(
            "permission_header_truncated",
            "权限头超出上限，改发降级标记",
            user_id=user_id,
            size=len(permissions),
        )
        return {HEADER_TRUNCATED: "1"}
    return {HEADER_PERMISSIONS: permissions}


def _subject(raw: str) -> uuid.UUID:
    """将令牌主体字符串解析为用户 UUID。

    Args: raw。
    """
    try:
        return uuid.UUID(raw)
    except ValueError as error:
        raise TokenInvalid("令牌主体不是合法标识") from error


def _is_auth_path(path: str) -> bool:
    """判断请求路径是否位于认证服务管理前缀下。

    Args: path。
    """
    target = normalize_path(path)
    return target == API_PREFIX or target.startswith(f"{API_PREFIX}/")
