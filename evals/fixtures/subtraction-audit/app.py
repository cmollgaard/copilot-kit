import json
from pathlib import Path
from utils.wrapper import JsonLoaderFactoryAdapter


def summarize(path: Path) -> int:
    data = JsonLoaderFactoryAdapter().load_payload(path.read_text(encoding="utf-8"))
    return sum(item["amount"] for item in data)
