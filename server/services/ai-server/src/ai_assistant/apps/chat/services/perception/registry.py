"""管理已注册的输入解码器，并提供按文件名选取与解码入口。"""

from ai_assistant.apps.chat.services.perception.decoders.image import (
    ImageDecoder,
)
from ai_assistant.apps.chat.services.perception.decoders.table import (
    TableDecoder,
)
from ai_assistant.apps.chat.services.perception.decoders.text import (
    TextDecoder,
)
from ai_assistant.apps.chat.services.perception.ports import (
    Decoded,
    InputDecoder,
    UnsupportedInput,
)

DECODERS: tuple[InputDecoder, ...] = (  # 已注册解码器列表
    TableDecoder(),
    TextDecoder(),
    ImageDecoder(),
)


def accepted_suffixes(
    decoders: tuple[InputDecoder, ...] = DECODERS,
) -> tuple[str, ...]:
    """汇总所有已注册解码器接受的文件后缀。

    Args: decoders。
    """
    return tuple(one for decoder in decoders for one in decoder.suffixes)


def decoder_for(
    filename: str, decoders: tuple[InputDecoder, ...] = DECODERS
) -> InputDecoder:
    """按文件名后缀选取首个匹配的解码器，未匹配时抛出异常。

    Args: filename, decoders。
    """
    lowered = filename.lower()
    for decoder in decoders:
        if lowered.endswith(decoder.suffixes):
            return decoder
    raise UnsupportedInput(
        f"认不出 {filename} 是什么文件。收表格（.xlsx / .csv）、"
        "纯文本（.txt / .md / .json 等）与图片（.png / .jpg / .webp）"
    )


def decode(
    filename: str,
    raw: bytes,
    decoders: tuple[InputDecoder, ...] = DECODERS,
) -> Decoded:
    """选取对应解码器并解码原始输入字节。

    Args: filename, raw, decoders。
    """
    return decoder_for(filename, decoders).decode(raw, filename)
