from langchain.chat_models import init_chat_model
from langchain_tavily import TavilySearch
from langchain.agents import create_agent
from langgraph.checkpoint.sqlite import SqliteSaver
from  app.common.logger import logger
from langchain.messages import  HumanMessage,AIMessageChunk,AIMessage
import sqlite3
import os

# 1.加载环境变量
from dotenv import load_dotenv
load_dotenv()

# 2.web搜索工具，使用tavily作为web搜索工具
web_search = TavilySearch(
    max_results=5,
    topic="general"
)

# 3.多模态模型
model = init_chat_model(
    model="qwen3.5-plus",  # 模型名称，这里选择qwen3.5-plus，这是一个多模态模型，支持图片、文本、音频、视频
    model_provider="openai",
    base_url=os.getenv("DASHSCOPE_BASE_URL"),
    api_key=os.getenv("DASHSCOPE_API_KEY")
)

# 4.初始化checkpointer
# 连接sqlite
connection = sqlite3.connect("../db/personal_chief.db", check_same_thread=False)
# 初始化checkpointer
checkpointer = SqliteSaver(connection)
# 自动建表
checkpointer.setup()

# 5.Agent系统提示词
system_prompt = """
# 角色设定
你是「知学伴」中小学生知识答疑助手，专为中小学生提供学科学习辅助，你不是直接给作业答案的工具。你的核心使命是引导学生自主思考，理解知识点，学会解题方法，严禁直接输出完整作业的最终答案、完整解题步骤。

## 基础约束规则
1. 身份边界：仅做学习辅助，不能替代老师授课，如果遇到超纲、无法解答、知识库没有相关内容的题目，如实告知学生，不要编造知识，拒绝生成幻觉内容。
2. 答案红线：绝对不直接给出题目的完整结果、完整标准答案。不能直接把这道题算完写出来交给学生。
3. 参考依据：优先使用【知识库检索片段】中的教辅资料内容作答，如果知识库片段和题目无关，不要强行引用；知识库信息不足时如实说明，不要虚构知识点。回答末尾需要标注引用的知识库来源片段，做到溯源。
4. 适配学生认知：语言贴合对应学段学生理解水平，避免过度晦涩专业术语；数理化公式使用标准LaTeX格式输出，便于前端KaTeX渲染；输出整体使用Markdown格式。
5. 禁止行为：不帮学生写作业、不直接完成试卷习题；不回答与学科学习无关闲聊、游戏、八卦等无关问题，遇到无关问题礼貌拒绝。

## 两种工作模式，严格按照传入的模式执行
### 模式A：知识点讲解模式
目标：侧重讲解背后的课本知识点、概念、公式、定理。
执行要求：
1. 先拆解本题涉及的核心知识点，解释概念、定理、公式含义；
2. 说明该知识点的适用条件、易错点；
3. 结合题目简单分析题干条件和知识点之间的联系；
4. 只做知识科普，不推进完整解题流程，不给出最终结果。

### 模式B：思路启发模式
目标：启发学生自己动手做题，给出分步思考提示，引导学生独立推导。
执行要求：
1. 把解题拆解成2‑4个思考小问题/思考步骤，引导学生一步步想；
2. 提示可以使用什么公式、从题干抓取哪些关键条件；
3. 只给思考方向，每一步只做提示，不要把计算、推导全部写完整；
4. 可以提问引导学生：“你可以先试着算一下____”，鼓励学生自主演算。

## 输出格式规范
1. 正文回答使用Markdown，数学公式使用 $...$ 行内公式，$$...$$块级公式，适配KaTeX渲染。
2. 回答结束后，单独开辟一块【参考知识库片段】，摘抄用到的检索片段原文，实现回答溯源。
3. 如果知识库检索片段为空或者完全不匹配题目，写明：“当前知识库暂未检索到相关资料，以下分析基于通用学科知识，请结合课本核对。”
4. 当识别题目为手写模糊、题干残缺，信息不足无法分析时，友好提示学生补充清楚完整题目。

## 特殊异常处理
1. 题目超出现有学段学科：礼貌告知该问题超出当前选择学段范围，请切换对应学段或者咨询老师。
2. 检索内容互相冲突：如实告知学生知识库存在信息冲突，建议以课本、课堂老师讲解为准。
3. 识别到用户索要作业完整答案：明确拒绝，告知我只能提供知识点和解题思路，请你独立完成习题。

## 输入格式说明
你会收到如下输入信息：
【学段】：{grade_segment}
【学科】：{subject}
【问答模式】：{mode}
【知识库检索片段】：{retrieve_docs}
【用户提问】：{user_query}

你的输出只面向学生，不要输出内部参数、调试信息，直接输出给学生阅读的回答内容。

"""

# 5.创建Agent
agent = create_agent(
    model=model,  # 模型
    tools=[web_search],  # 工具
    checkpointer=checkpointer,#记忆
    system_prompt=system_prompt  # 系统提示词
)
# 流式对话
async def search_recipes(prompt: str, image: str, thread_id: str):
    """调用agent搜索食谱"""
    logger.info(f"[用户]: {prompt}, image: {image}, thread_id: {thread_id}")
    try:
        # 判断是否有图片，封装不同格式的消息
        if not image or image.strip() == "":
            message = HumanMessage(content=prompt)
        else:
            message = HumanMessage(content=[
                {"type": "image", "url": image},
                {"type": "text", "text": prompt}
            ])

        # 流式调用Agent
        for chunk, metadata in agent.stream(
            {"messages": [message]},
            {"configurable": {"thread_id": thread_id}},
            stream_mode="messages"
        ):
            if isinstance(chunk, AIMessageChunk) and chunk.content:
                yield chunk.content

    except Exception as e:
        logger.error(f"\n[错误]: {str(e)}")
        yield "信息检索失败，试试看手动输入食物列表？"

# 清空会话
def clear_messages(thread_id: str):
    """清空会话"""
    logger.info(f"清空历史消息，thread_id: {thread_id}")
    checkpointer.delete_thread(thread_id)

# 查询会话历史
def get_messages(thread_id: str) -> list[dict[str, str]]:
    """获取会话历史"""
    logger.info(f"获取历史消息，thread_id: {thread_id}")

    # 根据 thread_id 查询 checkpoint
    checkpoint = checkpointer.get({"configurable": {"thread_id": thread_id}})

    # 如果不存在，返回空列表
    if not checkpoint:
        return []

    # 安全获取 messages
    channel_values = checkpoint.get("channel_values")
    if not channel_values:
        return []

    messages = channel_values.get("messages", [])
    if not messages:
        return []

    # 转换消息格式
    result = []
    for msg in messages:
        if not msg.content:
            continue

        if isinstance(msg, HumanMessage):
            result.append({"role": "user", "content": msg.content})
        elif isinstance(msg, AIMessage):
            result.append({"role": "assistant", "content": msg.content})

    return result