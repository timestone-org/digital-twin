"""python-docx 动态 XML 边界，立即收敛到使用的最小协议。"""

import re
from collections.abc import Iterator, MutableMapping
from typing import Protocol, cast

from docx.oxml import parse_xml
from docx.oxml.ns import qn

# XML 1.0 禁止的控制字符与非字符（保留 \t、\n、\r）
_ILLEGAL_XML_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def sanitize_xml_text(text: str) -> str:
    """剔除 XML 1.0 不合法的控制字符与非字符。Args: text。"""
    return _ILLEGAL_XML_CHARS.sub("", text)


class XmlElement(Protocol):
    """本模块需要的 XML 写面。"""

    attrib: MutableMapping[str, str]

    def append(self, child: object) -> None: ...
    def addnext(self, child: object) -> None: ...
    def set(self, key: str, value: str) -> None: ...
    def find(self, key: str) -> "XmlElement | None": ...
    def iter(self, tag: str | None = None) -> Iterator["XmlElement"]: ...
    def insert(self, index: int, child: object) -> None: ...
    def remove(self, child: object) -> None: ...


def append_xml(parent: object, xml: str, attribute: str = "_element") -> None:
    """向已知 python-docx 对象追加合法 XML。Args: parent, xml。"""
    # python-docx 的 XML 动态类无完整标注，边界收敛为两个方法。
    element = cast(XmlElement, vars(parent)[attribute])
    element.append(parse_xml(xml.encode()))


def append_property(
    parent: object, name: str, xml: str, attribute: str = "_element"
) -> None:
    """在唯一的属性节点中追加设置。Args: parent, name, xml, attribute。"""
    element = cast(XmlElement, vars(parent)[attribute])
    properties = element.find(qn(f"w:{name}"))
    if properties is None:
        properties = cast(
            XmlElement,
            parse_xml(
                f'<w:{name} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'.encode()
            ),
        )
        element.insert(0, properties)
    properties.append(parse_xml(xml.encode()))


def remove_property(
    parent: object, group: str, name: str, attribute: str = "_element"
) -> None:
    """移除内置样式残留的直接属性。Args: parent, group, name, attribute。"""
    element = cast(XmlElement, vars(parent)[attribute])
    properties = element.find(qn(f"w:{group}"))
    if properties is not None:
        child = properties.find(qn(f"w:{name}"))
        if child is not None:
            properties.remove(child)
