"""定义语音输入领域的业务与服务异常。"""

from lib.errors import AppError


class SpeechBadFrame(AppError):
    """客户端发送的语音控制帧格式非法或动作不受支持。"""

    code = 42340
    http_status = 400


class AsrUnavailable(AppError):
    """语音识别服务不可达、连接失败或会话中断。"""

    code = 52340
    http_status = 503
    is_retryable = True


class SpeechRelayFailed(AppError):
    """语音中继内部处理异常。"""

    code = 52341
    http_status = 500
