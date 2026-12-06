"""Kiểm duyệt hình ảnh video: chấm điểm NSFW cho từng khung hình.

Model: Falconsai/nsfw_image_detection (ViT, 2 nhãn normal / nsfw).
Backend cắt khung hình rồi gửi sang; quyết định duyệt / chờ duyệt / chặn nằm ở backend
(services/videoModeration.service.js).

Tìm model theo thứ tự:
  1. AI_NSFW_MODEL_PATH (thư mục hoặc tên repo HuggingFace)
  2. models/falconsai-nsfw (phải có đủ config.json + preprocessor_config.json + weights)
  3. Tự tải Falconsai/nsfw_image_detection từ HuggingFace Hub
"""

import io
import logging
import os
import threading
from typing import List, Optional

from .config import get_settings

logger = logging.getLogger("ai-service.nsfw")

HUB_ID = "Falconsai/nsfw_image_detection"
LOCAL_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "models", "falconsai-nsfw")
REQUIRED_FILES = ("config.json", "preprocessor_config.json", "model.safetensors")
BATCH_SIZE = 16

_lock = threading.Lock()
_model = None  # (processor, model, device, nsfw_index)
_load_error: Optional[str] = None


def resolve_model_path() -> str:
    configured = get_settings().nsfw_model_path.strip()
    if configured:
        return configured
    # File zip cũ chỉ có weights, thiếu config → không nạp được, dùng bản trên Hub
    if all(os.path.exists(os.path.join(LOCAL_DIR, f)) for f in REQUIRED_FILES):
        return LOCAL_DIR
    return HUB_ID


def is_loaded() -> bool:
    return _model is not None


def last_error() -> Optional[str]:
    return _load_error


def ensure_loaded() -> None:
    global _model, _load_error
    if _model is not None:
        return
    with _lock:
        if _model is not None:
            return
        path = resolve_model_path()
        try:
            import torch
            from transformers import AutoImageProcessor, AutoModelForImageClassification

            logger.info("Đang nạp model kiểm duyệt hình ảnh: %s", path)
            cache = None if os.path.isdir(path) else get_settings().model_cache_dir
            processor = AutoImageProcessor.from_pretrained(path, cache_dir=cache)
            model = AutoModelForImageClassification.from_pretrained(path, cache_dir=cache).eval()
            labels = {str(v).lower(): int(k) for k, v in model.config.id2label.items()}
            if "nsfw" not in labels:
                raise RuntimeError(f"Model không có nhãn 'nsfw' (có: {', '.join(labels)})")
            device = "cuda" if torch.cuda.is_available() else "cpu"
            _model = (processor, model.to(device), device, labels["nsfw"])
            _load_error = None
            logger.info("Đã nạp model kiểm duyệt hình ảnh")
        except Exception as exc:
            _load_error = str(exc)
            # RuntimeError để phân biệt với ValueError (ảnh gửi lên bị hỏng)
            raise RuntimeError(f"Không nạp được model kiểm duyệt hình ảnh: {exc}") from exc


def score_images(images: List[bytes]) -> List[float]:
    """Xác suất NSFW (0–1) của từng ảnh. ValueError nếu có ảnh không đọc được."""
    from PIL import Image

    frames = []
    for i, raw in enumerate(images):
        try:
            frames.append(Image.open(io.BytesIO(raw)).convert("RGB"))
        except Exception as exc:
            raise ValueError(f"Khung hình {i} không đọc được: {exc}") from exc

    ensure_loaded()
    import torch

    processor, model, device, nsfw_index = _model
    scores: List[float] = []
    for start in range(0, len(frames), BATCH_SIZE):
        inputs = processor(images=frames[start : start + BATCH_SIZE], return_tensors="pt").to(device)
        with torch.no_grad():
            probs = model(**inputs).logits.softmax(dim=-1)
        scores.extend(round(float(p), 4) for p in probs[:, nsfw_index])
    return scores
