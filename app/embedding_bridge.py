"""Embedding-only bridge; does not import the chat agent or its checkpointer."""

import json
import os
import sys
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI


def main():
    project = Path(os.environ.get("ZXB_AGENT_PROJECT_DIR", r"H:\Langchain学习"))
    load_dotenv(project / ".env")
    payload = json.load(sys.stdin)
    texts = payload.get("texts", [])
    if not texts or len(texts) > 10 or not all(isinstance(text, str) and text.strip() for text in texts):
        raise ValueError("Embedding input must contain 1-10 nonempty texts.")
    client = OpenAI(
        api_key=os.environ.get("ZXB_EMBEDDING_API_KEY") or os.environ.get("DASHSCOPE_API_KEY"),
        base_url=os.environ.get("ZXB_EMBEDDING_BASE_URL") or os.environ.get("DASHSCOPE_BASE_URL") or "https://dashscope.aliyuncs.com/compatible-mode/v1",
        timeout=30,
        max_retries=0,
    )
    response = client.embeddings.create(
        model=payload["model"],
        dimensions=payload["dimensions"],
        input=texts,
        encoding_format="float",
    )
    items = sorted(response.data, key=lambda item: item.index)
    print(json.dumps({"vectors": [item.embedding for item in items]}, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        status = getattr(error, "status_code", None)
        chain = str(error)
        current = error.__cause__
        while current is not None:
            chain += " " + str(current)
            current = current.__cause__
        retryable = "WinError 10013" not in chain and (
            status in (408, 429) or (status is not None and status >= 500)
            or type(error).__name__ in {"APIConnectionError", "APITimeoutError"}
        )
        # Return diagnostic codes, never SDK request headers or credentials.
        print(json.dumps({"error": type(error).__name__, "status": status, "retryable": retryable}), flush=True)
        sys.exit(1)
