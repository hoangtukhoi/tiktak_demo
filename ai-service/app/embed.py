"""Vector nội dung (embedding) cho tìm kiếm theo ý nghĩa.

Model mặc định intfloat/multilingual-e5-small (~470 MB, 384 chiều, đa ngôn ngữ, chạy CPU).
E5 cần tiền tố: "query: " cho từ khoá tìm kiếm, "passage: " cho văn bản của video.
Vector trả về đã chuẩn hoá độ dài 1 → cosine = tích vô hướng.
"""

import logging
import threading
from typing import List

from .config import get_settings

logger = logging.getLogger(__name__)

_tokenizer = None
_model = None
_load_lock = threading.Lock()
_infer_lock = threading.Lock()


def is_loaded() -> bool:
    return _model is not None


def _load():
    global _tokenizer, _model
    if _model is not None:
        return
    with _load_lock:
        if _model is not None:
            return
        import torch
        from transformers import AutoModel, AutoTokenizer

        settings = get_settings()
        name = settings.embedding_model
        logger.info("Nạp model embedding %s", name)
        tok = AutoTokenizer.from_pretrained(name, cache_dir=settings.model_cache_dir)
        model = AutoModel.from_pretrained(name, cache_dir=settings.model_cache_dir)
        model.eval()
        torch.set_grad_enabled(False)
        _tokenizer, _model = tok, model
        logger.info("Đã nạp model embedding")


def embed(texts: List[str], kind: str = "passage") -> List[List[float]]:
    import torch

    _load()
    prefix = "query: " if kind == "query" else "passage: "
    settings = get_settings()
    out: List[List[float]] = []
    with _infer_lock:  # model dùng chung giữa các luồng
        for i in range(0, len(texts), 16):
            batch = [prefix + (t or "").strip() for t in texts[i : i + 16]]
            enc = _tokenizer(batch, padding=True, truncation=True, max_length=settings.embedding_max_length, return_tensors="pt")
            hidden = _model(**enc).last_hidden_state
            mask = enc["attention_mask"].unsqueeze(-1).to(hidden.dtype)
            pooled = (hidden * mask).sum(1) / mask.sum(1).clamp(min=1e-9)  # trung bình các token (bỏ padding)
            pooled = torch.nn.functional.normalize(pooled, p=2, dim=1)
            out.extend([[round(float(x), 6) for x in row] for row in pooled.tolist()])
    return out
