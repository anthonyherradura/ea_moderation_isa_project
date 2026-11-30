"""Shared BERT-style input formatting for contextual training and inference."""
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class ChatTurn(BaseModel):
    speaker: Literal["self", "other"]
    text: str = Field(min_length=1, max_length=500)


class ContextInput(BaseModel):
    kind: Literal["message", "username"] = "message"
    text: str = Field(min_length=1, max_length=500)
    history: list[ChatTurn] = Field(default_factory=list, max_length=3)

    @model_validator(mode="after")
    def validate_username(self):
        if self.kind == "username" and self.history:
            raise ValueError("usernames do not take chat history")
        return self


def encode_context(tokenizer, body: ContextInput) -> dict:
    target = tokenizer.encode(body.text, add_special_tokens=False)
    special = 3  # [CLS] history [SEP] target [SEP]
    max_positions = min(tokenizer.model_max_length, 512)
    if len(target) + special > max_positions:
        raise ValueError("target exceeds the contextual model's input limit")

    remaining = max(0, min(128, max_positions) - len(target) - special)
    turns = []
    for turn in reversed(body.history):
        if not remaining:
            break
        tokens = tokenizer.encode(
            f"{turn.speaker}: {turn.text}", add_special_tokens=False,
        )
        if len(tokens) > remaining:
            # Keep recent words from a long most-recent turn, with its speaker.
            if not turns:
                prefix = tokenizer.encode(f"{turn.speaker}:", add_special_tokens=False)
                tail_budget = remaining - len(prefix)
                if tail_budget > 0:
                    turns.append(prefix + tokens[-tail_budget:])
            break
        turns.append(tokens)
        remaining -= len(tokens)

    history = [token for turn in reversed(turns) for token in turn]
    if body.kind == "username":
        # The same text can have different policy labels as a name and a message.
        history = tokenizer.encode("player username", add_special_tokens=False)
        if len(history) + len(target) + special > max_positions:
            raise ValueError("username exceeds the contextual model's input limit")
    sep = tokenizer.sep_token_id
    input_ids = [tokenizer.cls_token_id, *history, sep, *target, sep]
    encoded = {"input_ids": input_ids, "attention_mask": [1] * len(input_ids)}
    if "token_type_ids" in tokenizer.model_input_names:
        encoded["token_type_ids"] = [0] * (len(history) + 2) + [1] * (len(target) + 1)
    return encoded
