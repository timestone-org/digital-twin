"""提供登录、令牌刷新、登出、注册、嵌入会话与个人资料维护服务。"""

import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from auth_server.apps.auth.crud import role_crud, user_crud
from auth_server.apps.auth.crud.user import LoginCredentials
from auth_server.apps.auth.errors import (
    AccountDisabled,
    CurrentPasswordIncorrect,
    InvalidCredentials,
    SignupDisabled,
    TokenInvalid,
    TooManyLoginAttempts,
)
from auth_server.apps.auth.models import User
from auth_server.apps.auth.schemas import (
    AccessTokenOut,
    ChangePasswordIn,
    EmbedSessionOut,
    MeUpdateIn,
    RegistrationIn,
    SessionOut,
    TokenPairOut,
    UserDetailOut,
)
from auth_server.apps.auth.services.api_key_service import ApiKeyService
from auth_server.apps.auth.services.bounded_hasher import BoundedHasher
from auth_server.apps.auth.services.identity import (
    Identity,
    load_identity,
    load_identity_by_id,
)
from auth_server.apps.auth.services.presenters import to_user_detail
from auth_server.apps.auth.services.token_service import (
    TokenPair,
    TokenService,
)
from lib.errors import Conflict, InfraError, RateLimited
from lib.logging import get_logger
from lib.ratelimit import FixedWindowLimiter
from lib.utils.timeutils import Clock

_logger = get_logger("auth.session")

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]

_TIMING_DECOY = (  # 不存在账号时用于平衡校验耗时的占位值
    "$argon2id$v=19$m=65536,t=3,p=4$"
    "AAAAAAAAAAAAAAAAAAAAAA$0000000000000000000000000000000"
)


async def _take_login_attempt(limiter: FixedWindowLimiter, key: str) -> None:
    """记录一次登录尝试并在超限时抛出登录限流错误。Args: limiter, key。"""
    try:
        await limiter.hit(key)
    except RateLimited as error:
        raise TooManyLoginAttempts(
            error.message, context=error.context
        ) from error


@dataclass(frozen=True)
class AuthService:
    """提供账号认证、会话管理与自助资料维护服务。"""

    tokens: TokenService
    api_keys: ApiKeyService
    hasher: BoundedHasher
    login_limiter: FixedWindowLimiter
    account_login_limiter: FixedWindowLimiter
    signup_limiter: FixedWindowLimiter
    signup_enabled: bool
    signup_default_role: str
    clock: Clock

    async def login(
        self, sessions: SessionFactory, *, login: str, password: str
    ) -> SessionOut:
        """校验账号口令并创建登录会话。

        Args: sessions, login, password。
        """
        login_key = login.strip().lower()
        await _take_login_attempt(self.login_limiter, login_key)
        async with sessions() as session:
            user = await user_crud.get_by_login(session, login)
            credentials = LoginCredentials.from_user(user) if user else None
        if credentials is None:
            await self.hasher.verify(password, _TIMING_DECOY)
            raise InvalidCredentials("用户名或密码错误")
        await self._verify_login_password(
            credentials, password, attempt_limiter=self.account_login_limiter
        )
        upgraded = (
            await self.hasher.hash(password)
            if self.hasher.needs_rehash(credentials.hashed_password)
            else None
        )
        identity = await self._confirm_login(sessions, credentials, upgraded)
        if identity is None:
            identity = await self._confirm_concurrent_rehash(
                sessions, credentials, password
            )
        user = identity.user
        await self.account_login_limiter.reset(str(user.id))
        for key in {login_key, user.username.lower(), user.email.lower()}:
            await self.login_limiter.reset(key)
        _logger.info("login_succeeded", "", user_id=str(user.id))
        return self._session_out(identity)

    async def refresh(
        self, session: AsyncSession, *, refresh_token: str
    ) -> SessionOut:
        """使用刷新令牌轮换并签发新的会话令牌。

        Args: session, refresh_token。
        """
        grant = await self.tokens.consume_refresh_grant(
            refresh_token, now=self.clock()
        )
        identity = await load_identity_by_id(session, grant.user_id)
        if identity is None:
            raise TokenInvalid("令牌对应的账号不存在")
        grant.require_generation(identity.user.refresh_generation)
        if not identity.user.is_active:
            raise AccountDisabled("账号已停用，请联系管理员")
        return self._session_out(identity)

    async def create_embed_session(
        self, sessions: SessionFactory, *, api_key: str
    ) -> EmbedSessionOut:
        """使用 API 密钥创建短期嵌入会话。

        Args: sessions, api_key。
        """
        verified = await self.api_keys.verify_detached(sessions, api_key)
        async with sessions() as session:
            identity = await load_identity_by_id(session, verified.user_id)
            if identity is None:
                raise TokenInvalid("API 密钥对应的账号不存在")
            if not identity.user.is_active:
                raise AccountDisabled("账号已停用，请联系管理员")
            await self.api_keys.touch_verified(session, verified)
            issued = self.tokens.issue_embed_access(
                identity.user.id,
                now=self.clock(),
            )
            detail = to_user_detail(identity)
        _logger.info("embed_session_created", "", user_id=str(detail.id))
        return EmbedSessionOut(
            token=AccessTokenOut(
                access_token=issued.access_token,
                expires_in_s=issued.expires_in_s,
            ),
            user=detail,
        )

    async def logout(self, *, refresh_token: str) -> None:
        """吊销刷新令牌以结束会话。

        Args: refresh_token。
        """
        await self.tokens.revoke_refresh(refresh_token, now=self.clock())

    async def register(
        self,
        sessions: SessionFactory,
        *,
        payload: RegistrationIn,
        source_ip: str | None = None,
    ) -> UserDetailOut:
        """办理用户自助注册并返回新用户详情。

        Args: sessions, payload, source_ip。
        """
        if not self.signup_enabled:
            raise SignupDisabled("本系统未开放自助注册")
        limiter_key = (
            f"ip:{source_ip}" if source_ip else payload.username.lower()
        )
        await self.signup_limiter.hit(limiter_key)
        hashed_password = await self.hasher.hash(payload.password)
        async with sessions() as session:
            role = await role_crud.get_by_name(
                session, self.signup_default_role
            )
            if role is None:
                raise InfraError(
                    "注册暂时不可用",
                    context={"missing_role": self.signup_default_role},
                )
            user = User(
                username=payload.username,
                email=payload.email,
                hashed_password=hashed_password,
                full_name=payload.full_name,
                role_id=role.id,
                is_active=True,
            )
            await self._insert_user(session, user)
            detail = to_user_detail(await load_identity(session, user))
        _logger.info("user_registered", "", user_id=str(detail.id))
        return detail

    async def update_me(
        self,
        session: AsyncSession,
        *,
        user: User,
        payload: MeUpdateIn,
    ) -> UserDetailOut:
        """更新当前用户的个人资料。

        Args: session, user, payload。
        """
        changes = payload.model_dump(exclude_unset=True)
        if "email" in changes and await self._email_taken(
            session, changes["email"], user.id
        ):
            raise Conflict("该邮箱已被占用")
        user_crud.apply_changes(user, changes)
        try:
            await session.flush()
        except IntegrityError as error:
            raise Conflict("该邮箱已被占用") from error
        return to_user_detail(await load_identity(session, user))

    async def change_password_with_sessions(
        self,
        sessions: SessionFactory,
        *,
        user_id: uuid.UUID,
        current_hashed_password: str,
        payload: ChangePasswordIn,
    ) -> None:
        """通过会话工厂校验旧口令并更新当前用户口令。

        Args: sessions, user_id, current_hashed_password, payload。
        """
        if not await self.hasher.verify(
            payload.current_password, current_hashed_password
        ):
            raise CurrentPasswordIncorrect("当前密码不正确")
        new_hash = await self.hasher.hash(payload.new_password)
        async with sessions() as session:
            user = await user_crud.get(session, user_id)
            if user is None or user.hashed_password != current_hashed_password:
                raise CurrentPasswordIncorrect("当前密码已变更，请重新登录")
            changed = await user_crud.rotate_password(session, user, new_hash)
            if not changed:
                raise CurrentPasswordIncorrect("当前密码已变更，请重新登录")
        _logger.info("password_changed", "", user_id=str(user_id))

    async def change_password(
        self,
        session: AsyncSession,
        *,
        user: User,
        payload: ChangePasswordIn,
    ) -> None:
        """校验旧口令并更新当前用户口令。

        Args: session, user, payload。
        """
        if not await self.hasher.verify(
            payload.current_password, user.hashed_password
        ):
            raise CurrentPasswordIncorrect("当前密码不正确")
        changed = await user_crud.rotate_password(
            session,
            user,
            await self.hasher.hash(payload.new_password),
        )
        if not changed:
            raise CurrentPasswordIncorrect("当前密码已变更，请重新登录")
        _logger.info("password_changed", "", user_id=str(user.id))

    async def _verify_login_password(
        self,
        credentials: LoginCredentials,
        password: str,
        *,
        attempt_limiter: FixedWindowLimiter | None = None,
    ) -> None:
        """核验登录口令及账号可用状态。

        Args: credentials, password, attempt_limiter。
        """
        verified = await self.hasher.verify(
            password, credentials.hashed_password
        )
        if attempt_limiter is not None:
            await _take_login_attempt(attempt_limiter, str(credentials.user_id))
        if not verified:
            _logger.info(
                "login_failed", "口令不符", user_id=str(credentials.user_id)
            )
            raise InvalidCredentials("用户名或密码错误")
        if not credentials.is_active:
            raise AccountDisabled("账号已停用，请联系管理员")

    async def _confirm_login(
        self,
        sessions: SessionFactory,
        credentials: LoginCredentials,
        upgraded_hash: str | None,
    ) -> Identity | None:
        """记录登录结果并返回用户身份。

        Args: sessions, credentials, upgraded_hash。
        """
        async with sessions() as session:
            user = await user_crud.record_verified_login(
                session, credentials, self.clock(), upgraded_hash
            )
            if user is None:
                return None
            return await load_identity(session, user)

    async def _confirm_concurrent_rehash(
        self,
        sessions: SessionFactory,
        credentials: LoginCredentials,
        password: str,
    ) -> Identity:
        """在凭据变更冲突时重新核验并确认登录身份。

        Args: sessions, credentials, password。
        """
        async with sessions() as session:
            user = await user_crud.get(session, credentials.user_id)
            current = LoginCredentials.from_user(user) if user else None
        if (
            current is None
            or current.refresh_generation != credentials.refresh_generation
        ):
            raise InvalidCredentials("用户名或密码错误")
        if not current.is_active:
            raise AccountDisabled("账号已停用，请联系管理员")
        if not await self.hasher.verify(password, current.hashed_password):
            raise InvalidCredentials("用户名或密码错误")
        identity = await self._confirm_login(sessions, current, None)
        if identity is None:
            raise InvalidCredentials("登录期间凭据已更新，请重新登录")
        return identity

    def _session_out(self, identity: Identity) -> SessionOut:
        """为已认证身份签发令牌对并构造会话响应。

        Args: identity。
        """
        pair = self.tokens.issue_pair(
            identity.user.id,
            generation=identity.user.refresh_generation,
            now=self.clock(),
        )
        return SessionOut(
            token=_to_token_out(pair), user=to_user_detail(identity)
        )

    @staticmethod
    async def _insert_user(session: AsyncSession, user: User) -> None:
        """写入新用户记录并在唯一冲突时抛出冲突错误。

        Args: session, user。
        """
        session.add(user)
        try:
            await session.flush()
        except IntegrityError as error:
            raise Conflict("用户名或邮箱已被占用") from error

    @staticmethod
    async def _email_taken(
        session: AsyncSession, email: str, current_id: uuid.UUID
    ) -> bool:
        """判断指定邮箱是否已被其他用户占用。

        Args: session, email, current_id。
        """
        owner = await user_crud.get_by_login(session, email)
        return owner is not None and owner.id != current_id


def _to_token_out(pair: TokenPair) -> TokenPairOut:
    """将令牌对转换为对外响应模型。Args: pair。"""
    return TokenPairOut(
        access_token=pair.access_token,
        refresh_token=pair.refresh_token,
        expires_in_s=pair.expires_in_s,
    )
