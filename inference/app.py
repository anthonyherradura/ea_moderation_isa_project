"""Inference service: self-hosted unitary/toxic-bert behind POST /predict.

Run:  uvicorn app:app --port 8000   (from this folder)

MODEL_DIR can point at a local copy of the model files (for the self-hosting
demo); otherwise the model is downloaded from Hugging Face on first start.
"""
import os

import torch
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from transformers import AutoModelForSequenceClassification, AutoTokenizer, pipeline

from chat_context import ContextInput, encode_context

MODEL = os.environ.get("MODEL_DIR", "unitary/toxic-bert")

# In a container PyTorch sees every core of the host, not the CPU share the
# container is allowed, and starts that many threads. They then fight over the
# share and each request takes seconds. One short chat message needs only a
# couple of threads.
torch.set_num_threads(int(os.environ.get("TORCH_THREADS", "2")))

# Loaded once at startup, not per request. toxic-bert is multi-label, so each
# label gets its own sigmoid score (they do not sum to 1).
classifier = pipeline("text-classification", model=MODEL, top_k=None, function_to_apply="sigmoid")
classifier(["warm-up"])  # the first call is slow; do it before taking traffic


def violation_score(encoded: dict) -> float:
    inputs = {key: torch.tensor([value]) for key, value in encoded.items()}
    with torch.inference_mode():
        return context_classifier(**inputs).logits.softmax(dim=-1)[0, 1].item()


CONTEXT_MODEL = os.environ.get("CONTEXT_MODEL_DIR")
if CONTEXT_MODEL:
    context_tokenizer = AutoTokenizer.from_pretrained(CONTEXT_MODEL, local_files_only=True)
    context_classifier = AutoModelForSequenceClassification.from_pretrained(
        CONTEXT_MODEL, local_files_only=True,
    ).eval()
    if context_classifier.config.id2label != {0: "allowed", 1: "violation"}:
        raise ValueError("CONTEXT_MODEL_DIR must contain the trained moderation checkpoint")
    # Warm up like toxic-bert above. The API waits only CHAT_CONTEXT_TIMEOUT_MS for
    # this model, so a slow first call would time out on a real message.
    warm_kind = getattr(context_classifier.config, "moderation_input_kinds", ["message"])[0]
    violation_score(encode_context(context_tokenizer, ContextInput(kind=warm_kind, text="warm-up")))

app = FastAPI(title="toxic-bert inference")


class PredictIn(BaseModel):
    text: str = Field(min_length=1, max_length=500)


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL}


@app.post("/predict")
def predict(body: PredictIn):
    results = classifier([body.text], truncation=True)[0]
    return {"scores": {r["label"]: float(r["score"]) for r in results}}


@app.post("/predict/context")
def predict_context(body: ContextInput):
    if not CONTEXT_MODEL:
        raise HTTPException(status_code=503, detail="Context model is disabled")
    # Older checkpoints only trained on chat messages.
    supported = getattr(context_classifier.config, "moderation_input_kinds", ["message"])
    if body.kind not in supported:
        raise HTTPException(status_code=503, detail=f"Context model does not support {body.kind}")
    try:
        encoded = encode_context(context_tokenizer, body)
    except ValueError as err:
        raise HTTPException(status_code=422, detail=str(err)) from err
    return {"kind": body.kind, "score": violation_score(encoded)}
