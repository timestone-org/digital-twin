#!/bin/sh
# 初始化素材桶并开放大屏的素材读取前缀。
set -eu

mc alias set dt "$OSS_ENDPOINT" "$OSS_ACCESS_KEY" "$OSS_SECRET_KEY"
mc mb --ignore-existing "dt/$OSS_BUCKET"
for prefix in models images icons effect-plugins; do
  mc anonymous set download "dt/$OSS_BUCKET/$prefix"
done
