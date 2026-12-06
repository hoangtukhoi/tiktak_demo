"""AI service cho TikTak: Speech-to-Text, dịch máy và tổng hợp giọng nói.

Backend Node gọi ba endpoint /transcribe, /translate, /tts theo đúng thứ tự
của pipeline lồng tiếng. Service này không truy cập database, chỉ nhận
URL audio hoặc văn bản và trả kết quả.
"""

import base64
import logging
import os
import tempfile
import threading

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

from . import embed, moderation, nsfw, stt, translate, tts
from .config import get_settings
from .schemas import (
    EmbedRequest,
    EmbedResponse,
    HealthResponse,
    ModerateRequest,
    ModerateResponse,
    ModerateVideoRequest,
    ModerateVideoResponse,
    ModerationResult,
    Segment,
    TranscribeRequest,
    TranscribeResponse,
    TranslateRequest,
    TranslateResponse,
    TTSRequest,
    TTSResponse,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("ai-service")

app = FastAPI(title="TikTak AI Service", version="1.0.0")


def verify_internal_key(x_internal_key: str = Header(default="")) -> None:
    """Service chỉ phục vụ backend nội bộ, không mở ra Internet."""
    expected = get_settings().internal_key
    if expected and x_internal_key != expected:
        raise HTTPException(status_code=403, detail="Internal key không hợp lệ")


async def download_audio(url: str) -> str:
    settings = get_settings()
    suffix = os.path.splitext(url.split("?")[0])[1] or ".wav"
    fd, path = tempfile.mkstemp(suffix=suffix)
    os.close(fd)

    try:
        async with httpx.AsyncClient(timeout=settings.download_timeout, follow_redirects=True) as client:
            async with client.stream("GET", url) as response:
                response.raise_for_status()
                with open(path, "wb") as fh:
                    async for chunk in response.aiter_bytes(1024 * 256):
                        fh.write(chunk)
        return path
    except Exception as exc:
        os.path.exists(path) and os.remove(path)
        raise HTTPException(status_code=400, detail=f"Không tải được audio: {exc}") from exc


@app.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    settings = get_settings()
    try:
        import torch

        device = "cuda" if torch.cuda.is_available() else "cpu"
    except ImportError:
        device = "cpu"

    return HealthResponse(
        status="ok",
        whisper_loaded=stt.is_loaded(),
        whisper_multilingual_loaded=stt.is_multilingual_loaded(),
        translator_loaded=translate.is_loaded(),
        tts_engine=settings.tts_engine,
        device=device,
        moderation_configured=moderation.is_configured(),
        moderation_loaded=moderation.is_loaded(),
        moderation_error=moderation.last_error(),
        moderation_model=moderation.model_name(),
        moderation_labels=moderation.labels(),
        moderation_segmenter=moderation.segmenter(),
        nsfw_loaded=nsfw.is_loaded(),
        nsfw_error=nsfw.last_error(),
    )


@app.post("/transcribe", response_model=TranscribeResponse, dependencies=[Depends(verify_internal_key)])
async def transcribe_endpoint(payload: TranscribeRequest) -> TranscribeResponse:
    audio_path = await download_audio(payload.audio_url)
    try:
        # Chạy trong luồng phụ: suy luận mất hàng chục giây, không được chặn /health và /moderate
        language, duration, segments, probability, model_name = await run_in_threadpool(
            stt.transcribe, audio_path, payload.language
        )
    except Exception as exc:
        logger.exception("Transcribe thất bại")
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        os.path.exists(audio_path) and os.remove(audio_path)

    return TranscribeResponse(
        language=language,
        language_probability=probability,
        duration=duration,
        text=" ".join(s["text"] for s in segments),
        segments=[Segment(**s) for s in segments],
        model=model_name,
    )


@app.post("/translate", response_model=TranslateResponse, dependencies=[Depends(verify_internal_key)])
async def translate_endpoint(payload: TranslateRequest) -> TranslateResponse:
    if not payload.segments:
        return TranslateResponse(source_lang=payload.source_lang, target_lang=payload.target_lang)

    try:
        translated = await run_in_threadpool(
            translate.translate_texts, [s.text for s in payload.segments], payload.source_lang, payload.target_lang
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Translate thất bại")
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    segments = [
        Segment(id=src.id, start=src.start, end=src.end, text=text)
        for src, text in zip(payload.segments, translated)
    ]

    return TranslateResponse(
        source_lang=payload.source_lang,
        target_lang=payload.target_lang,
        text=" ".join(s.text for s in segments),
        segments=segments,
        model=get_settings().translation_model,
    )


@app.post("/tts", response_model=TTSResponse, dependencies=[Depends(verify_internal_key)])
async def tts_endpoint(payload: TTSRequest) -> TTSResponse:
    if not payload.segments:
        raise HTTPException(status_code=400, detail="Không có nội dung để đọc")

    try:
        audio, duration, voice = await run_in_threadpool(
            tts.synthesize,
            [s.model_dump() for s in payload.segments],
            payload.target_lang,
            payload.total_duration,
            payload.match_duration,
        )
    except Exception as exc:
        logger.exception("TTS thất bại")
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    return TTSResponse(
        audio_base64=base64.b64encode(audio).decode("ascii"),
        format="mp3",
        duration=duration,
        voice=voice,
    )


@app.post("/moderate/comments", response_model=ModerateResponse, dependencies=[Depends(verify_internal_key)])
def moderate_comments_endpoint(payload: ModerateRequest) -> ModerateResponse:
    """Chấm điểm vi phạm cho bình luận. 503 khi chưa cấu hình / nạp được model
    (backend sẽ tự chuyển sang bộ lọc từ khoá)."""
    settings = get_settings()
    if not moderation.is_configured():
        raise HTTPException(status_code=503, detail="Chưa có model kiểm duyệt (chép vào ai-service/moderation_model/ hoặc đặt AI_MODERATION_MODEL_PATH)")
    if not payload.texts:
        return ModerateResponse(results=[], model=moderation.model_name())
    if len(payload.texts) > settings.moderation_max_batch:
        raise HTTPException(status_code=400, detail=f"Tối đa {settings.moderation_max_batch} bình luận mỗi lần")
    try:
        results = moderation.classify(payload.texts)
    except Exception as exc:
        logger.exception("Kiểm duyệt bình luận thất bại")
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return ModerateResponse(results=[ModerationResult(**r) for r in results], model=moderation.model_name())


@app.post("/moderate/video", response_model=ModerateVideoResponse, dependencies=[Depends(verify_internal_key)])
def moderate_video_endpoint(payload: ModerateVideoRequest) -> ModerateVideoResponse:
    """Chấm điểm NSFW cho các khung hình của 1 video."""
    limit = get_settings().nsfw_max_frames
    if not payload.frames:
        raise HTTPException(status_code=400, detail="Không có khung hình để kiểm duyệt")
    if len(payload.frames) > limit:
        raise HTTPException(status_code=400, detail=f"Tối đa {limit} khung hình mỗi lần")
    try:
        images = [base64.b64decode(f, validate=True) for f in payload.frames]
        scores = nsfw.score_images(images)
    except ValueError as exc:  # gồm cả lỗi base64 (binascii.Error)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Kiểm duyệt video thất bại")
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return ModerateVideoResponse(scores=scores, model=os.path.basename(nsfw.resolve_model_path()))


@app.post("/embed", response_model=EmbedResponse, dependencies=[Depends(verify_internal_key)])
async def embed_endpoint(payload: EmbedRequest) -> EmbedResponse:
    if payload.kind not in ("passage", "query"):
        raise HTTPException(status_code=400, detail="kind phải là passage hoặc query")
    if not payload.texts:
        return EmbedResponse(vectors=[], model=get_settings().embedding_model, dim=0)
    try:
        vectors = await run_in_threadpool(embed.embed, payload.texts, payload.kind)
    except Exception as exc:
        logger.exception("Embed thất bại")
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return EmbedResponse(vectors=vectors, model=get_settings().embedding_model, dim=len(vectors[0]) if vectors else 0)


@app.on_event("startup")
def preload_moderation_model() -> None:
    # Nạp sẵn model kiểm duyệt để bình luận đầu tiên không phải chờ (lỗi thì chỉ ghi log)
    if moderation.is_configured():
        try:
            moderation.ensure_loaded()
        except Exception as exc:
            logger.warning("Không nạp được model kiểm duyệt: %s", exc)


def _preload_dubbing_models() -> None:
    # Model NSFW nhẹ và mọi video tải lên đều cần → nạp trước
    for name, load in (("model kiểm duyệt hình ảnh", nsfw.ensure_loaded), ("Whisper", stt.get_model),
                       ("Whisper đa ngôn ngữ", stt.get_multilingual_model), ("mô hình dịch", translate._load),
                       ("model vector tìm kiếm", embed._load)):
        try:
            load()
        except Exception as exc:
            logger.warning("Không nạp sẵn được %s: %s", name, exc)


@app.on_event("startup")
def preload_dubbing_models() -> None:
    # Nạp nền để service nhận request ngay; video đầu tiên không phải chờ nạp (và tải) model
    if get_settings().preload_models:
        threading.Thread(target=_preload_dubbing_models, name="preload-models", daemon=True).start()


@app.exception_handler(Exception)
async def unhandled_exception_handler(request, exc):
    logger.exception("Lỗi không bắt được")
    return JSONResponse(status_code=500, content={"detail": str(exc)})


if __name__ == "__main__":
    import uvicorn

    settings = get_settings()
    uvicorn.run("app.main:app", host=settings.host, port=settings.port)
