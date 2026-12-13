# AI 服务镜像。API 与 worker 由 AI_APP_ROLE 选择运行角色。
FROM ghcr.io/astral-sh/uv:0.9.30-python3.12-bookworm-slim AS builder

ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /src

COPY pyproject.toml uv.lock ./
COPY lib/pyproject.toml lib/
COPY domain/llmcore/pyproject.toml domain/llmcore/
COPY services/ai-server/pyproject.toml services/ai-server/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --package ai-server --frozen --no-install-project --no-dev

COPY lib/ lib/
COPY domain/llmcore/ domain/llmcore/
COPY services/ai-server/src/ services/ai-server/src/
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --package ai-server --frozen --no-dev

FROM python:3.12-slim-bookworm AS runtime

# Worker 使用无 GUI Writer 和中文字体生成 DOCX 派生预览（ADR-0054）。
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends \
      fonts-noto-cjk \
      libreoffice-writer-nogui \
 && rm -rf /var/lib/apt/lists/* \
 && soffice --headless --version

RUN groupadd --gid 10001 app \
 && useradd --uid 10001 --gid app --no-create-home --shell /usr/sbin/nologin app

ENV PATH="/src/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

COPY --from=builder --chown=app:app /src/.venv /src/.venv
COPY --from=builder --chown=app:app /src/lib/src /src/lib/src
COPY --from=builder --chown=app:app /src/domain/llmcore/src /src/domain/llmcore/src
COPY --from=builder --chown=app:app /src/services/ai-server/src /src/services/ai-server/src

WORKDIR /src/services/ai-server
USER app
EXPOSE 8009
CMD ["ai-server"]
