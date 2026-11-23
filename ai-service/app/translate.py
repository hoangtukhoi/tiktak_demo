"""Dịch máy đa ngôn ngữ bằng NLLB-200.

Dịch theo từng segment thay vì cả đoạn để giữ nguyên mốc thời gian,
nhờ đó phụ đề và audio lồng tiếng vẫn khớp với khung hình gốc.
"""

import logging
import os
import threading
import time
from typing import List, Optional

from .config import get_settings

logger = logging.getLogger(__name__)

# Mã ngôn ngữ của NLLB khác chuẩn ISO-639-1 nên cần bảng ánh xạ.
NLLB_CODES = {
    "vi": "vie_Latn",
    "en": "eng_Latn",
    "zh": "zho_Hans",
    "ja": "jpn_Jpan",
    "ko": "kor_Hang",
    "fr": "fra_Latn",
    "de": "deu_Latn",
    "es": "spa_Latn",
    "th": "tha_Thai",
    "id": "ind_Latn",
}

_tokenizer = None
_model = None
_device = "cpu"
_ct2 = False  # True khi mô hình dịch là bản CTranslate2 (nén int8: ~0,7 GB RAM thay vì ~3–5 GB, nhanh hơn trên CPU)
_load_lock = threading.Lock()  # nạp nền lúc khởi động và request đầu tiên không nạp trùng

# Tokenizer của NLLB gốc — dùng khi thư mục CTranslate2 không kèm file tokenizer
BASE_TOKENIZER = "facebook/nllb-200-distilled-600M"


def _resolve_ct2_dir(name: str, cache_dir: str) -> Optional[str]:
    """Trả về thư mục model CTranslate2 nếu `name` là bản CT2 (thư mục có model.bin, hoặc repo Hub tên chứa "ct2")."""
    if os.path.isdir(name):
        return name if os.path.exists(os.path.join(name, "model.bin")) else None
    lowered = name.lower()
    if "ct2" in lowered or "ctranslate2" in lowered:
        from huggingface_hub import snapshot_download

        return snapshot_download(name, cache_dir=cache_dir)
    return None


def _load_ct2(model_dir: str, cache_dir: str):
    import ctranslate2
    from transformers import AutoTokenizer

    try:
        import torch

        device = "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        device = "cpu"

    has_tokenizer = any(
        os.path.exists(os.path.join(model_dir, f)) for f in ("tokenizer.json", "sentencepiece.bpe.model")
    )
    tokenizer = AutoTokenizer.from_pretrained(model_dir if has_tokenizer else BASE_TOKENIZER, cache_dir=cache_dir)
    threads = max(4, (os.cpu_count() or 4) // 2)
    model = ctranslate2.Translator(
        model_dir,
        device=device,
        compute_type="int8_float16" if device == "cuda" else "int8",
        intra_threads=threads,
    )
    return tokenizer, model, device


def _load():
    with _load_lock:
        return _load_locked()


def _load_locked():
    global _tokenizer, _model, _device
    if _model is not None:
        return _tokenizer, _model

    from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

    settings = get_settings()
    started = time.perf_counter()

    ct2_dir = _resolve_ct2_dir(settings.translation_model, settings.model_cache_dir)
    if ct2_dir:
        global _ct2
        logger.info("Đang nạp mô hình dịch CTranslate2 %s", settings.translation_model)
        _tokenizer, _model, _device = _load_ct2(ct2_dir, settings.model_cache_dir)
        _ct2 = True
        logger.info("Nạp mô hình dịch xong sau %.1fs (CTranslate2, %s)", time.perf_counter() - started, _device)
        return _tokenizer, _model

    try:
        import torch

        _device = "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        _device = "cpu"

    logger.info("Đang nạp mô hình dịch %s trên %s (lần đầu phải tải ~2,4 GB)", settings.translation_model, _device)
    _tokenizer = AutoTokenizer.from_pretrained(
        settings.translation_model, cache_dir=settings.model_cache_dir
    )
    _model = AutoModelForSeq2SeqLM.from_pretrained(
        settings.translation_model, cache_dir=settings.model_cache_dir
    ).to(_device)
    _model.eval()
    logger.info("Nạp mô hình dịch xong sau %.1fs", time.perf_counter() - started)
    return _tokenizer, _model


def is_loaded() -> bool:
    return _model is not None


def to_nllb(code: str) -> Optional[str]:
    return NLLB_CODES.get(code)


def translate_texts(texts: List[str], source_lang: str, target_lang: str, batch_size: int = 8) -> List[str]:
    if source_lang == target_lang:
        return list(texts)

    src = to_nllb(source_lang)
    tgt = to_nllb(target_lang)
    if not src or not tgt:
        raise ValueError(f"Chưa hỗ trợ cặp ngôn ngữ {source_lang} -> {target_lang}")

    tokenizer, model = _load()
    tokenizer.src_lang = src

    # convert_tokens_to_ids hoạt động với cả tokenizer NLLB cũ và mới.
    bos_id = tokenizer.convert_tokens_to_ids(tgt)

    num_beams = get_settings().translation_num_beams or (4 if _device == "cuda" else 2)
    started = time.perf_counter()

    if _ct2:
        outputs = _translate_ct2(tokenizer, model, texts, tgt, num_beams)
        logger.info(
            "Dịch xong %s đoạn %s→%s trong %.1fs (CTranslate2, beam=%s, thiết bị=%s)",
            len(texts), source_lang, target_lang, time.perf_counter() - started, num_beams, _device,
        )
        return outputs

    import torch

    # Gom các câu dài gần bằng nhau vào cùng một lô để không phải đệm (padding) câu ngắn theo câu dài nhất.
    order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
    outputs: List[str] = [""] * len(texts)
    for start in range(0, len(order), batch_size):
        indexes = order[start : start + batch_size]
        batch = [texts[i] for i in indexes]
        encoded = tokenizer(batch, return_tensors="pt", padding=True, truncation=True, max_length=512)
        encoded = {k: v.to(_device) for k, v in encoded.items()}
        # Bản dịch hiếm khi dài quá 1,5 lần câu gốc → chặn độ dài sinh ra để một câu bị lặp không chạy tới 512 token.
        max_new = min(512, int(encoded["input_ids"].shape[1] * 1.5) + 16)
        with torch.inference_mode():
            generated = model.generate(
                **encoded, forced_bos_token_id=bos_id, max_new_tokens=max_new, num_beams=num_beams
            )
        for i, text in zip(indexes, tokenizer.batch_decode(generated, skip_special_tokens=True)):
            outputs[i] = text

    logger.info(
        "Dịch xong %s đoạn %s→%s trong %.1fs (beam=%s, thiết bị=%s)",
        len(texts), source_lang, target_lang, time.perf_counter() - started, num_beams, _device,
    )
    return outputs


def _translate_ct2(tokenizer, model, texts: List[str], tgt: str, num_beams: int) -> List[str]:
    """Dịch bằng CTranslate2. tokenizer.src_lang đã được đặt trước khi gọi."""
    sources = [
        tokenizer.convert_ids_to_tokens(tokenizer.encode(text, truncation=True, max_length=512)) for text in texts
    ]
    longest = max((len(s) for s in sources), default=0)
    results = model.translate_batch(
        sources,
        target_prefix=[[tgt]] * len(sources),
        beam_size=num_beams,
        max_decoding_length=min(512, int(longest * 1.5) + 16),
        max_batch_size=8,
    )
    outputs: List[str] = []
    for result in results:
        tokens = result.hypotheses[0]
        if tokens and tokens[0] == tgt:  # bỏ mã ngôn ngữ đích ở đầu
            tokens = tokens[1:]
        outputs.append(tokenizer.decode(tokenizer.convert_tokens_to_ids(tokens), skip_special_tokens=True).strip())
    return outputs
