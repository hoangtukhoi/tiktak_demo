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

_models: dict = {}  # tên model → WhisperModel (model chính + model đa ngôn ngữ)
_device = "cpu"
_word_ts_broken: set = set()  # model không lấy được mốc thời gian từng từ → các lần sau bỏ qua, khỏi giải mã 2 lần
_load_lock = threading.Lock()  # nạp nền lúc khởi động và request đầu tiên không nạp trùng


def _resolve_device(preferred: str) -> str:
    if preferred != "auto":
        return preferred
    try:
        import torch

        return "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        return "cpu"


def _load(name: str):
    global _device
    with _load_lock:
        if name not in _models:
            from faster_whisper import WhisperModel

            settings = get_settings()
            device = _resolve_device(settings.whisper_device)
            compute_type = "float16" if device == "cuda" else settings.whisper_compute_type
            # CTranslate2 mặc định chỉ dùng 4 luồng; máy nhiều nhân thì cho dùng số nhân thật (≈ nửa số luồng logic).
            threads = settings.whisper_cpu_threads or max(4, (os.cpu_count() or 4) // 2)
            started = time.perf_counter()
            logger.info("Đang nạp Whisper %s trên %s (%s, %s luồng)", name, device, compute_type, threads)
            _models[name] = WhisperModel(
                name,
                device=device,
                compute_type=compute_type,
                cpu_threads=threads,
                download_root=settings.model_cache_dir,
            )
            _device = device
            logger.info("Nạp Whisper %s xong sau %.1fs", name, time.perf_counter() - started)
        return _models[name]


def main_langs() -> Optional[set]:
    """Các ngôn ngữ model chính xử lý được. None = mọi ngôn ngữ (model Whisper gốc)."""
    settings = get_settings()
    raw = settings.whisper_main_langs.strip()
    if raw:
        return {x.strip().lower() for x in raw.split(",") if x.strip()}
    # PhoWhisper chỉ được fine-tune trên tiếng Việt: đưa tiếng Anh vào nó vẫn "nghe" ra tiếng Việt
    return {"vi"} if "phowhisper" in settings.whisper_model.lower() else None


def multilingual_name() -> Optional[str]:
    """Model đa ngôn ngữ — chỉ cần khi model chính không xử lý được mọi ngôn ngữ."""
    name = get_settings().whisper_multilingual_model.strip()
    if not name or main_langs() is None or name == get_settings().whisper_model:
        return None
    return name


def get_model():
    """Model chính (nạp sẵn lúc khởi động)."""
    return _load(get_settings().whisper_model)


def get_multilingual_model():
    name = multilingual_name()
    return _load(name) if name else None


def is_loaded() -> bool:
    return get_settings().whisper_model in _models


def is_multilingual_loaded() -> Optional[bool]:
    """None = không cấu hình model đa ngôn ngữ."""
    name = multilingual_name()
    return None if not name else name in _models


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


MAX_WORDS_PER_SECOND = 12  # người nói nhanh ~6–7 từ/giây


def _implausible(part: dict) -> bool:
    """Câu dài mà dồn vào vài phần mười giây → model (hay gặp ở PhoWhisper) tự bịa chữ
    trên đoạn im lặng cuối video, không phải lời thoại thật."""
    words = len(part["text"].split())
    return words >= 4 and words / max(part["end"] - part["start"], 0.01) > MAX_WORDS_PER_SECOND


def _start(model, audio, language, beam_size, word_timestamps):
    """Bắt đầu giải mã. faster-whisper nhận diện ngôn ngữ ngay ở bước này (info.language),
    còn lời thoại chỉ được giải mã khi duyệt `segments` → chỉ cần ngôn ngữ thì bỏ segments đi là xong."""
    return model.transcribe(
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



def _decode(name, model, audio, language, beam_size, started=None):
    """Giải mã hết lời thoại → (segments, info). `started`: kết quả _start đã có sẵn (lần nhận diện ngôn ngữ)."""
    settings = get_settings()
    if settings.whisper_word_timestamps and name not in _word_ts_broken:
        try:
            segments, info = started or _start(model, audio, language, beam_size, True)
            return list(segments), info  # list(): chạy hết ngay tại đây để bắt được lỗi
        except Exception as exc:
            # PhoWhisper không sinh mốc thời gian nên bước căn từ của faster-whisper có thể lỗi (IndexError)
            _word_ts_broken.add(name)
            logger.warning("%s không lấy được mốc thời gian từng từ (%s) — chuyển sang ước lượng theo khoảng có tiếng nói", name, exc)
            language = language or (started[1].language if started else None)
    segments, info = _start(model, audio, language, beam_size, False)
    return list(segments), info


def transcribe(audio_path: str, language: Optional[str] = None) -> Tuple[str, float, List[dict], float, str]:
    """Trả về (ngôn ngữ, thời lượng, danh sách segment, độ tin cậy ngôn ngữ, model đã dùng).

    language=None → tự nhận diện. Model chính chỉ học vài ngôn ngữ (PhoWhisper: tiếng Việt) thì
    model đa ngôn ngữ nhận diện trước: đúng ngôn ngữ model chính hỗ trợ → model chính nhận dạng
    (chính xác hơn), ngôn ngữ khác → model đa ngôn ngữ nhận dạng luôn.
    """
    settings = get_settings()
    main_name = settings.whisper_model
    multi_name = multilingual_name()
    langs = main_langs()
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

    language = (language or "").strip().lower() or None
    probability = 1.0
    if multi_name and (language is None or language not in langs):
        multi = get_multilingual_model()
        if language is None:
            # Nhận diện ngôn ngữ (chỉ đọc ~30 giây đầu có tiếng nói, chưa giải mã lời thoại)
            first = _start(multi, audio, None, beam_size, settings.whisper_word_timestamps and multi_name not in _word_ts_broken)
            language, probability = first[1].language, round(float(first[1].language_probability or 0), 3)
            logger.info("Nhận diện ngôn ngữ: %s (%.0f%%)", language, probability * 100)
            if language in langs:
                name, segments_info = main_name, _decode(main_name, get_model(), audio, language, beam_size)
            else:
                name, segments_info = multi_name, _decode(multi_name, multi, audio, language, beam_size, started=first)
        else:
            name, segments_info = multi_name, _decode(multi_name, multi, audio, language, beam_size)
    else:
        name, segments_info = main_name, _decode(main_name, get_model(), audio, language, beam_size)
        if language is None:
            probability = round(float(segments_info[1].language_probability or 0), 3)
    segments, info = segments_info
    language = language or info.language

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
            if _implausible(part):
                logger.info("Bỏ câu nói nhanh phi lý (model tự bịa trên khoảng lặng): %r", part["text"])
                continue
            results.append(
                {"id": len(results), "start": round(part["start"], 3), "end": round(part["end"], 3), "text": part["text"]}
            )

    elapsed = time.perf_counter() - started
    logger.info(
        "Nhận dạng xong (%s, %s): audio %.1fs, mất %.1fs (%.2fx thời lượng), %s đoạn, beam=%s, thiết bị=%s",
        name, language, info.duration, elapsed, elapsed / max(info.duration, 0.1), len(results), beam_size, _device,
    )
    return language, round(info.duration, 3), results, probability, name
