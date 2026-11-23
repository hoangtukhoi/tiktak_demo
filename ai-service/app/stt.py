"""Speech-to-Text bằng faster-whisper.

Model được nạp một lần khi khởi động (lazy) và dùng lại cho mọi request,
vì thời gian nạp lớn hơn nhiều so với thời gian suy luận một video ngắn.
"""

import logging
import os
import threading
import time
from typing import List, Optional, Tuple

from .config import get_settings

logger = logging.getLogger(__name__)

_model = None
_device = "cpu"
_word_ts_broken = False  # model này không lấy được mốc thời gian từng từ → các lần sau bỏ qua, khỏi giải mã 2 lần
_load_lock = threading.Lock()  # nạp nền lúc khởi động và request đầu tiên không nạp trùng


def _resolve_device(preferred: str) -> str:
    if preferred != "auto":
        return preferred
    try:
        import torch

        return "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        return "cpu"


def get_model():
    global _model, _device
    with _load_lock:
        return _get_model_locked()


def _get_model_locked():
    global _model, _device
    if _model is None:
        from faster_whisper import WhisperModel

        settings = get_settings()
        device = _resolve_device(settings.whisper_device)
        compute_type = "float16" if device == "cuda" else settings.whisper_compute_type
        # CTranslate2 mặc định chỉ dùng 4 luồng; máy nhiều nhân thì cho dùng số nhân thật (≈ nửa số luồng logic).
        threads = settings.whisper_cpu_threads or max(4, (os.cpu_count() or 4) // 2)
        started = time.perf_counter()
        logger.info("Đang nạp Whisper %s trên %s (%s, %s luồng)", settings.whisper_model, device, compute_type, threads)
        _model = WhisperModel(
            settings.whisper_model,
            device=device,
            compute_type=compute_type,
            cpu_threads=threads,
            download_root=settings.model_cache_dir,
        )
        _device = device
        logger.info("Nạp Whisper xong sau %.1fs", time.perf_counter() - started)
    return _model


def is_loaded() -> bool:
    return _model is not None


SENTENCE_END = (".", "?", "!", "…", "。", "？", "！")
SOFT_BREAK = (",", ";", ":", "，", "、")


def split_words(words: List[dict], max_seconds: float = 6.0, max_words: int = 16, pause: float = 0.6) -> List[dict]:
    """Chia danh sách từ (có mốc thời gian) thành các câu phụ đề ngắn.

    Ngắt khi: hết câu (. ? !), người nói ngừng lâu hơn `pause` giây, hoặc câu quá dài
    (khi đó ưu tiên ngắt ở dấu phẩy gần nhất).
    """
    cues: List[dict] = []
    current: List[dict] = []

    def flush(upto: Optional[int] = None) -> None:
        nonlocal current
        part = current if upto is None else current[:upto]
        if part:
            text = "".join(w["word"] for w in part).strip()
            if text:
                cues.append({"start": part[0]["start"], "end": part[-1]["end"], "text": text})
        current = [] if upto is None else current[upto:]

    for index, word in enumerate(words):
        current.append(word)
        token = word["word"].strip()
        nxt = words[index + 1] if index + 1 < len(words) else None
        if token.endswith(SENTENCE_END) or (nxt and nxt["start"] - word["end"] > pause):
            flush()
            continue
        too_long = len(current) >= max_words or current[-1]["end"] - current[0]["start"] >= max_seconds
        if too_long:
            # Ngắt ở dấu phẩy gần cuối nhất (không tính vài từ đầu) để câu không bị cụt
            cut = next(
                (i + 1 for i in range(len(current) - 1, 2, -1) if current[i]["word"].strip().endswith(SOFT_BREAK)),
                None,
            )
            flush(cut)
    flush()
    return cues


def _speech_spans(audio) -> List[Tuple[float, float]]:
    """Các khoảng có tiếng nói (giây) theo bộ lọc khoảng lặng của faster-whisper. Lỗi → danh sách rỗng."""
    try:
        from faster_whisper.vad import VadOptions, get_speech_timestamps

        chunks = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=500))
        return [(c["start"] / 16000, c["end"] / 16000) for c in chunks]
    except Exception as exc:  # thiếu hàm ở phiên bản khác… → chia đều theo thời gian
        logger.warning("Không lấy được khoảng có tiếng nói: %s", exc)
        return []


def spread_words(text: str, start: float, end: float, speech: List[Tuple[float, float]]) -> List[dict]:
    """Ước lượng mốc thời gian từng từ khi model không cho mốc thời gian.

    Rải các từ theo độ dài chữ, CHỈ trên những khoảng có tiếng nói nằm trong [start, end]
    (bỏ qua khoảng lặng) — sát thực tế hơn nhiều so với chia đều cả đoạn.
    """
    tokens = text.split()
    if not tokens:
        return []
    spans = [(max(a, start), min(b, end)) for a, b in speech if min(b, end) - max(a, start) > 0.05]
    if not spans:
        spans = [(start, max(end, start + 0.1))]
    total = sum(b - a for a, b in spans)

    def at(pos: float, closing: bool) -> float:
        """Đổi vị trí trên trục 'thời gian nói' sang thời gian thật."""
        for a, b in spans:
            length = b - a
            if pos < length or (closing and pos <= length + 1e-9):
                return a + min(pos, length)
            pos -= length
        return spans[-1][1]

    weights = [len(t) + 1 for t in tokens]
    scale = total / sum(weights)
    words, cursor = [], 0.0
    for token, weight in zip(tokens, weights):
        nxt = cursor + weight * scale
        words.append({"word": " " + token, "start": at(cursor, False), "end": at(nxt, True)})
        cursor = nxt
    return words


def _decode(model, audio, language, beam_size, word_timestamps):
    segments, info = model.transcribe(
        audio,
        language=language,
        beam_size=beam_size,
        vad_filter=True,  # bỏ khoảng lặng để mốc thời gian sát lời thoại hơn
        vad_parameters={"min_silence_duration_ms": 500},
        # Không lấy câu trước làm gợi ý cho câu sau: model fine-tune (PhoWhisper) dễ lặp chữ,
        # mỗi lần lặp lại kéo theo giải mã lại cả đoạn 30 giây.
        condition_on_previous_text=False,
        # Mặc định faster-whisper thử lại tới 6 lần (nhiệt độ 0 → 1.0) khi kết quả bị nghi lỗi;
        # chỉ cho thử lại 1 lần để một đoạn khó không làm chậm cả video gấp nhiều lần.
        temperature=(0.0, 0.4),
        word_timestamps=word_timestamps,
    )
    return list(segments), info  # list(): chạy hết ngay tại đây để bắt được lỗi


def transcribe(audio_path: str, language: Optional[str] = None) -> Tuple[str, float, List[dict]]:
    """Trả về (ngôn ngữ nhận diện, thời lượng, danh sách segment)."""
    global _word_ts_broken
    model = get_model()
    settings = get_settings()
    beam_size = settings.whisper_beam_size or (5 if _device == "cuda" else 1)
    started = time.perf_counter()

    # Giải mã file một lần, dùng chung cho bộ lọc khoảng lặng và Whisper
    audio = audio_path
    speech: List[Tuple[float, float]] = []
    try:
        from faster_whisper.audio import decode_audio

        audio = decode_audio(audio_path, sampling_rate=16000)
        speech = _speech_spans(audio)
    except Exception as exc:
        logger.warning("Không giải mã trước được audio (%s) — để Whisper tự đọc file", exc)

    segments = None
    if settings.whisper_word_timestamps and not _word_ts_broken:
        try:
            segments, info = _decode(model, audio, language, beam_size, True)
        except Exception as exc:
            # PhoWhisper không sinh mốc thời gian nên bước căn từ của faster-whisper có thể lỗi (IndexError)
            _word_ts_broken = True
            logger.warning("Model không lấy được mốc thời gian từng từ (%s) — chuyển sang ước lượng theo khoảng có tiếng nói", exc)
    if segments is None:
        segments, info = _decode(model, audio, language, beam_size, False)

    results = []
    for seg in segments:
        text = seg.text.strip()
        if not text:
            continue
        words = [
            {"start": w.start, "end": w.end, "word": w.word}
            for w in (getattr(seg, "words", None) or [])
            if w.word and w.end >= w.start
        ]
        if not words:
            words = spread_words(text, seg.start, seg.end, speech)
        # Chia lại thành câu ngắn, khớp lúc người nói
        parts = split_words(words, settings.subtitle_max_seconds, settings.subtitle_max_words) or [
            {"start": seg.start, "end": seg.end, "text": text}
        ]
        for part in parts:
            results.append(
                {"id": len(results), "start": round(part["start"], 3), "end": round(part["end"], 3), "text": part["text"]}
            )

    elapsed = time.perf_counter() - started
    logger.info(
        "Nhận dạng xong: audio %.1fs, mất %.1fs (%.2fx thời lượng), %s đoạn, beam=%s, thiết bị=%s",
        info.duration, elapsed, elapsed / max(info.duration, 0.1), len(results), beam_size, _device,
    )
    return info.language, round(info.duration, 3), results
