from functools import lru_cache

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Cấu hình đọc từ biến môi trường, có giá trị mặc định chạy được ngay trên CPU."""

    host: str = "0.0.0.0"
    port: int = 8002
    internal_key: str = "internal_secret_key"

    # Whisper: tiny/base/small/medium/large-v3.
    # Máy không có GPU nên dùng "small" trở xuống để giữ tốc độ chấp nhận được.
    whisper_model: str = "small"
    whisper_device: str = "auto"
    whisper_compute_type: str = "int8"
    # Số beam khi giải mã. 0 = tự chọn: 1 trên CPU (nhanh gấp 2–3 lần beam 5), 5 trên GPU.
    whisper_beam_size: int = 0
    # Lấy mốc thời gian từng từ rồi tự chia câu phụ đề. Cần cho model fine-tune (PhoWhisper):
    # các model này không sinh mốc thời gian nên cả video chỉ ra 1 đoạn dài → phụ đề / lồng tiếng lệch.
    whisper_word_timestamps: bool = True
    # Một câu phụ đề dài tối đa bao nhiêu giây / từ trước khi bị cắt
    subtitle_max_seconds: float = 6.0
    subtitle_max_words: int = 16
    # Số luồng CPU cho Whisper. 0 = tự chọn theo số nhân của máy.
    whisper_cpu_threads: int = 0
    # Model chính chỉ dùng cho các ngôn ngữ này (cách nhau dấu phẩy). Bỏ trống = tự đoán:
    # model PhoWhisper (chỉ học tiếng Việt) → "vi"; model Whisper gốc → mọi ngôn ngữ.
    whisper_main_langs: str = ""
    # Model đa ngôn ngữ dùng để NHẬN DIỆN ngôn ngữ và nhận dạng các ngôn ngữ model chính không hỗ trợ
    # (VD video tiếng Anh khi model chính là PhoWhisper). Bỏ trống = không dùng.
    whisper_multilingual_model: str = "small"

    # Mô hình dịch máy đa ngôn ngữ.
    translation_model: str = "facebook/nllb-200-distilled-600M"
    # Số beam khi dịch. 0 = tự chọn: 2 trên CPU, 4 trên GPU.
    translation_num_beams: int = 0

    # Nạp sẵn Whisper + mô hình dịch lúc khởi động (chạy nền) để video đầu tiên không phải chờ nạp model.
    preload_models: bool = True
    # Số đoạn gửi tới edge-tts cùng lúc.
    tts_concurrency: int = 4

    tts_engine: str = "edge"  # edge | none
    max_audio_seconds: int = 900
    download_timeout: int = 120
    model_cache_dir: str = "/models"

    # ── Tìm kiếm theo ý nghĩa (vector nội dung) ────────────────────────
    embedding_model: str = "intfloat/multilingual-e5-small"
    embedding_max_length: int = 256

    # ── Kiểm duyệt bình luận (model bạn tự train) ──────────────────────
    # Đường dẫn thư mục HuggingFace hoặc file .pkl/.joblib. Bỏ trống = tắt (backend dùng bộ lọc từ khoá).
    moderation_model_path: str = ""
    moderation_model_type: str = "auto"  # auto | hf | sklearn
    # Nhãn được coi là "sạch" (so khớp không phân biệt hoa thường)
    moderation_clean_labels: str = "clean,normal,non-toxic,non_toxic,ok,label_0,0"
    # Tên nhãn theo thứ tự lớp nếu model chỉ lưu số 0,1,2 (VD "clean,offensive,hate")
    moderation_label_names: str = ""
    moderation_max_length: int = 256
    moderation_lowercase: bool = False
    # Tách từ trước khi đưa vào model: auto (theo config.json của model) | none | pyvi
    moderation_word_segmenter: str = "auto"
    moderation_device: str = "auto"  # auto | cpu
    moderation_max_batch: int = 64

    # ── Kiểm duyệt hình ảnh video (NSFW) ───────────────────────────────
    # Thư mục model hoặc tên repo HuggingFace. Bỏ trống = models/falconsai-nsfw, không có thì tự tải.
    nsfw_model_path: str = ""
    nsfw_max_frames: int = 40

    class Config:
        env_prefix = "AI_"
        env_file = ".env"


@lru_cache
def get_settings() -> Settings:
    return Settings()
