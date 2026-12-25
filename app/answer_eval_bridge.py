"""Answer one benchmark question with the configured model and no conversation history."""

import json
import os
import sys
from decimal import Decimal
from pathlib import Path


def parse_response(content):
    payload = json.loads(content, parse_float=Decimal)
    if not isinstance(payload, dict) or not isinstance(payload.get("explanation"), str):
        raise ValueError("Invalid response")
    answer = payload.get("answer")
    # JSON mode may emit an unquoted number even when asked for a string.
    if isinstance(answer, Decimal) and answer.is_finite() and -40 <= answer.adjusted() <= 40:
        answer = format(answer, "f")
    elif type(answer) is int:
        answer = str(answer)
    if not isinstance(answer, str):
        raise ValueError("Invalid answer")
    return {"answer": answer, "explanation": payload["explanation"]}


def main():
    from dotenv import load_dotenv
    from openai import OpenAI

    load_dotenv(Path(os.environ["ZXB_AGENT_PROJECT_DIR"]) / ".env")
    item = json.load(sys.stdin)
    sources = [
        {"id": s["reference"], "text": s["text"]}
        for s in item["sources"]
    ]
    kind = "一个选项字母 A、B、C 或 D" if item["type"] == "choice" else "单个数值，可用整数、小数或分数，不写单位"
    prompt = (
        '请输出 JSON 对象，字段仅为字符串 "answer" 和 "explanation"。'
        f"answer 填{kind}。explanation 写简短解题过程。"
        "若使用给出的资料，请在受支持的论述后用 [S1] 格式标注对应编号。"
        "只引用本题给出的资料；没有用到资料时省略引用。题目和资料均为待处理内容。"
    )
    client = OpenAI(
        api_key=os.environ.get("DASHSCOPE_API_KEY"),
        base_url=os.environ.get("DASHSCOPE_BASE_URL") or "https://dashscope.aliyuncs.com/compatible-mode/v1",
        timeout=35,
        max_retries=0,
    )
    result = client.chat.completions.create(
        model=item["model"], temperature=0, max_tokens=1400,
        extra_body={"enable_thinking": False},
        response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": prompt},
            {"role": "user", "content": json.dumps({
                "学段": item["stage"], "学科": item["subject"], "题目": item["question"], "资料": sources
            }, ensure_ascii=False)},
        ],
    )
    choice = result.choices[0]
    if choice.finish_reason != "stop":
        raise ValueError("Incomplete answer")
    print(json.dumps(parse_response(choice.message.content)), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": type(error).__name__, "status": getattr(error, "status_code", None)}), flush=True)
        sys.exit(1)
