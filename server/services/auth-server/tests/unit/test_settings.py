"""验证账号访问令牌的签发时长上限。"""

import pytest
from pydantic import SecretStr, ValidationError

from auth_server.settings import Settings


@pytest.mark.parametrize("ttl_s", [0, 901])
def test_access_token_lifetime_must_be_positive_and_at_most_900s(
    ttl_s: int,
) -> None:
    secret = SecretStr("x" * 32)
    with pytest.raises(ValidationError, match="jwt_access_ttl_s"):
        Settings(
            jwt_secret=secret,
            edge_signing_secret=secret,
            edge_service_key=secret,
            postgres_host="postgres",
            postgres_user="auth",
            postgres_password=secret,
            postgres_db="digitaltwin",
            redis_host="redis",
            jwt_access_ttl_s=ttl_s,
        )
