"""工作流建议接口的可读失败。"""

from lib.errors import AppError


class WorkflowEvidenceNotFound(AppError):
    """工作流或它的运行反馈不可读。"""

    code = 42205
    http_status = 404


class WorkflowRunNotFinished(AppError):
    """运行尚未结束。"""

    code = 42206
    http_status = 409


class WorkflowPromptTooLarge(AppError):
    """工作流对话必要信息超过请求预算。"""

    code = 42207
    http_status = 413


class WorkflowProposalUnavailable(AppError):
    """模型没有给出可识别的候选方案。"""

    code = 52215
    http_status = 502


class WorkflowProposalTimedOut(AppError):
    """工作流建议请求超时。"""

    code = 52216
    http_status = 504


class WorkflowProposalDisconnected(AppError):
    """调用端已关闭本次建议请求。"""

    code = 42208
    http_status = 499
