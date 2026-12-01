"""pytest 全局夹具：默认禁用真飞书镜像，避免 finalize 堆夹。

需要真机联调时：@pytest.mark.feishu_live
"""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _disable_live_feishu_mirror_by_default(request, monkeypatch):
    if request.node.get_closest_marker("feishu_live"):
        return
    from backend.config import settings

    monkeypatch.setattr(settings, "feishu_app_id", None, raising=False)
    monkeypatch.setattr(settings, "feishu_app_secret", None, raising=False)
