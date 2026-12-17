# CPU image of the inference server: Kokoro or Kyutai Pocket TTS, plus Whisper.
# Qwen3 needs MLX (Apple Silicon) and is not included.
#
#   docker build -t yappr python
#   docker run -p 8000:8000 -e YAPPR_API_KEY=… -v yappr-models:/root/.cache yappr
#
# Pick the TTS engine with YAPPR_TTS_BACKEND=kokoro|pocket. Weights download on
# first start into /root/.cache; keep that on a volume.
FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy

WORKDIR /app
COPY pyproject.toml uv.lock ./
# CPU-only torch: drop the lock's CUDA wheels (several GB) and take torch's +cpu build.
RUN uv export --frozen --no-dev --no-hashes --extra pocket --no-emit-project \
  | grep -vE '^(nvidia-|cuda-|triton)' > requirements.txt \
 && uv venv /opt/venv \
 && VIRTUAL_ENV=/opt/venv uv pip install -r requirements.txt \
      --extra-index-url https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match

COPY *.py ./
COPY adapters ./adapters
ENV PATH=/opt/venv/bin:$PATH \
    YAPPR_HOST=0.0.0.0 \
    YAPPR_PORT=8000
EXPOSE 8000
CMD ["python", "server.py"]
