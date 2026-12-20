"""提供输入感知层的解码契约、注册表与解码入口。"""

from ai_assistant.apps.chat.services.perception.ports import (
    AsImage,
    AsText,
    Decoded,
    InputDecoder,
    UnsupportedInput,
)
from ai_assistant.apps.chat.services.perception.registry import (
    DECODERS,
    accepted_suffixes,
    decode,
    decoder_for,
)

__all__ = [
    "DECODERS",
    "AsImage",
    "AsText",
    "Decoded",
    "InputDecoder",
    "UnsupportedInput",
    "accepted_suffixes",
    "decode",
    "decoder_for",
]
