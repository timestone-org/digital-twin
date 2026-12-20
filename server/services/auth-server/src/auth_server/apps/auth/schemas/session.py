"""定义登录、刷新与嵌入会话相关的请求与响应模型。"""

from pydantic import Field

from auth_server.apps.auth.schemas.common import InputModel, OutputModel
from auth_server.apps.auth.schemas.user import UserDetailOut


class LoginIn(InputModel):
    """表示账号口令登录的请求参数。"""

    username: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)


class RefreshIn(InputModel):
    """表示令牌刷新的请求参数。"""

    refresh_token: str = Field(min_length=1, max_length=4096)


class AccessTokenOut(OutputModel):
    """表示短期访问令牌响应。"""

    access_token: str
    token_type: str = "bearer"  # noqa: S105  OAuth2 令牌类型，不是口令
    expires_in_s: int


class TokenPairOut(OutputModel):
    """表示访问令牌与刷新令牌组合响应。"""

    access_token: str
    refresh_token: str
    token_type: str = "bearer"  # noqa: S105  OAuth2 令牌类型，不是口令
    expires_in_s: int


class SessionOut(OutputModel):
    """表示登录后的令牌与用户信息响应。"""

    token: TokenPairOut
    user: UserDetailOut


class EmbedSessionOut(OutputModel):
    """表示嵌入会话的短期令牌与用户信息响应。"""

    token: AccessTokenOut
    user: UserDetailOut
