"""Speaker diarisation adapter over sherpa-onnx (CPU, every platform).

pyannote segmentation 3.0 (MIT) finds the speech turns and NeMo TitaNet small
(CC-BY-4.0) embeds the voices. Both are ONNX exports that need no Hugging Face
token. TitaNet small kept the widest gap between same-speaker and
different-speaker scores of the four embedding models tried, and was the fastest.

Install with ``uv sync --extra diarize``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final

import numpy as np

from ports import Diarizer, Speaker
from result import Err, Ok, Result

if TYPE_CHECKING:
    from codec import FloatArray

_SAMPLE_RATE: Final = 16_000
# (repository, pinned revision, file)
_SEGMENTATION = (
    "csukuangfj/sherpa-onnx-pyannote-segmentation-3-0",
    "9403a6902bb58e3d5ae8c7e77c3422de279db2e0",
    "model.onnx",
)
_EMBEDDING = (
    "csukuangfj/speaker-embedding-models",
    "7829dca2f727a909e19d85983779c16db91a8f98",
    "nemo_en_titanet_small.onnx",
)
_CLUSTER_THRESHOLD = 0.7
"""Distance under which turns in one clip are one voice; higher finds fewer speakers."""


class SherpaDiarizer(Diarizer):
    """Adapter over a sherpa-onnx diarization pipeline and embedding extractor."""

    name = "sherpa"
    sample_rate = _SAMPLE_RATE

    def __init__(self, pipeline: Any, extractor: Any) -> None:
        self._pipeline = pipeline
        self._extractor = extractor

    @classmethod
    def load(cls) -> SherpaDiarizer:
        """Load both models. Raises on failure; the composition root turns that
        into transcripts without speaker labels."""
        import sherpa_onnx as so
        from huggingface_hub import hf_hub_download

        def fetch(model: tuple[str, str, str]) -> str:
            repo, revision, name = model
            return str(hf_hub_download(repo, name, revision=revision))

        embedding = so.SpeakerEmbeddingExtractorConfig(model=fetch(_EMBEDDING))
        config = so.OfflineSpeakerDiarizationConfig(
            segmentation=so.OfflineSpeakerSegmentationModelConfig(
                pyannote=so.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=fetch(_SEGMENTATION)
                ),
            ),
            embedding=embedding,
            clustering=so.FastClusteringConfig(threshold=_CLUSTER_THRESHOLD),
        )
        if not config.validate():
            raise ValueError(f"Invalid sherpa-onnx diarization config: {config}")
        return cls(so.OfflineSpeakerDiarization(config), so.SpeakerEmbeddingExtractor(embedding))

    def diarize(self, samples: FloatArray) -> Result[list[Speaker], Exception]:
        try:
            turns: dict[int, list[tuple[float, float]]] = {}
            for turn in self._pipeline.process(samples).sort_by_start_time():
                turns.setdefault(turn.speaker, []).append((turn.start, turn.end))
            return Ok(
                [Speaker(self._embed(samples, spans), tuple(spans)) for spans in turns.values()]
            )
        except Exception as exc:  # noqa: BLE001 — boundary
            return Err(exc)

    def _embed(self, samples: FloatArray, spans: list[tuple[float, float]]) -> tuple[float, ...]:
        """Unit-length voiceprint of the speech in ``spans``."""
        stream = self._extractor.create_stream()
        for start, end in spans:
            stream.accept_waveform(
                _SAMPLE_RATE, samples[int(start * _SAMPLE_RATE) : int(end * _SAMPLE_RATE)]
            )
        stream.input_finished()
        voice = np.asarray(self._extractor.compute(stream), dtype=np.float64)
        return tuple((voice / (float(np.linalg.norm(voice)) or 1.0)).tolist())
