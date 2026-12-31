"""提供 Word XML 文本净化与节点属性操作能力。"""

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
    """本模块依赖的最小 XML 元素操作接口。"""

    attrib: MutableMapping[str, str]

    def append(self, child: object) -> None:
        """追加子节点。Args: child。"""
        ...

    def addnext(self, child: object) -> None:
        """在当前节点后插入兄弟节点。Args: child。"""
        ...

    def set(self, key: str, value: str) -> None:
        """设置节点属性。Args: key, value。"""
        ...

    def find(self, key: str) -> "XmlElement | None":
        """查找首个匹配子节点。Args: key。"""
        ...

    def iter(self, tag: str | None = None) -> Iterator["XmlElement"]:
        """遍历匹配的后代节点。Args: tag。"""
        ...

    def insert(self, index: int, child: object) -> None:
        """在指定位置插入子节点。Args: index, child。"""
        ...

    def remove(self, child: object) -> None:
        """移除指定子节点。Args: child。"""
        ...


def append_xml(parent: object, xml: str, attribute: str = "_element") -> None:
    """向对象追加合法 XML 片段。Args: parent, xml, attribute。"""
    element = cast(XmlElement, vars(parent)[attribute])
    element.append(parse_xml(xml.encode()))


def append_property(
    parent: object, name: str, xml: str, attribute: str = "_element"
) -> None:
    """在对象的属性节点中追加 XML 设置。Args: parent, name, xml, attribute。"""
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
    """移除对象属性节点中指定的子属性。Args: parent, group, name, attribute。"""
    element = cast(XmlElement, vars(parent)[attribute])
    properties = element.find(qn(f"w:{group}"))
    if properties is not None:
        child = properties.find(qn(f"w:{name}"))
        if child is not None:
            properties.remove(child)
