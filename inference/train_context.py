"""Fine-tune a BERT-style classifier from labeled messages and player names."""
import argparse
import json
from pathlib import Path

import torch
from torch.utils.data import DataLoader
from transformers import AutoModelForSequenceClassification, AutoTokenizer, DataCollatorWithPadding

from chat_context import ContextInput, encode_context


def load_examples(path, tokenizer):
    examples = []
    outcomes = {}
    with path.open(encoding="utf-8") as source:
        for line_number, line in enumerate(source, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
                label = row["violation"]
                if type(label) is not bool:
                    raise ValueError("violation must be true or false")
                body = ContextInput.model_validate(row)
                encoded = encode_context(tokenizer, body)
            except (KeyError, TypeError, ValueError) as err:
                raise ValueError(f"{path}:{line_number}: {err}") from err
            examples.append({**encoded, "labels": int(label)})
            outcomes.setdefault(body.kind, set()).add(label)
    if not examples:
        raise ValueError("training data is empty")
    for kind, labels in outcomes.items():
        if labels != {False, True}:
            raise ValueError(f"training data must include both policy outcomes for {kind}")
    return examples, sorted(outcomes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("train_jsonl", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--base", default="unitary/toxic-bert")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--learning-rate", type=float, default=2e-5)
    args = parser.parse_args()
    if min(args.epochs, args.batch_size) < 1 or not 0 < args.learning_rate < 1:
        parser.error("provide positive epochs, batch size, and learning rate below 1")
    if args.output_dir.exists():
        parser.error("choose a new output directory")

    torch.manual_seed(42)
    torch.set_num_threads(2)
    tokenizer = AutoTokenizer.from_pretrained(args.base)
    examples, supported_kinds = load_examples(args.train_jsonl, tokenizer)
    loader = DataLoader(
        examples, batch_size=args.batch_size, shuffle=True,
        collate_fn=DataCollatorWithPadding(tokenizer),
    )
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = AutoModelForSequenceClassification.from_pretrained(
        args.base, num_labels=2, ignore_mismatched_sizes=True,
        id2label={0: "allowed", 1: "violation"},
        label2id={"allowed": 0, "violation": 1},
        problem_type="single_label_classification",
    ).to(device)
    model.train()
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate)
    for epoch in range(args.epochs):
        total_loss = 0.0
        for batch in loader:
            optimizer.zero_grad()
            loss = model(**batch.to(device)).loss
            loss.backward()
            optimizer.step()
            total_loss += loss.item()
        print(f"epoch {epoch + 1}: mean batch loss {total_loss / len(loader):.4f}")

    model.config.moderation_input_kinds = supported_kinds
    model.save_pretrained(args.output_dir)
    tokenizer.save_pretrained(args.output_dir)


if __name__ == "__main__":
    main()
