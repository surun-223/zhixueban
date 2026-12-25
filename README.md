# 知学伴 LearnMate

> 基于多模态 RAG 的中小学知识答疑系统：学生输入文字题或拍下图片题，系统检索本地学科知识库，用「讲知识点 + 启发思路」的方式给出引导式回答，而不是直接给答案；教师端可管理知识库、查看学情看板，并做 RAG 检索对照评测与回答质量评测。

<img src="app/assets/logo-512.png" width="100" alt="知学伴 logo" />

## 功能概览

### 学生端
- **AI 知识答疑**：文字题 / 图片题（PNG、JPG、WebP）提问，SSE 流式输出，支持 Markdown 与 LaTeX 公式渲染
- **两种回答模式**：知识点讲解 / 思路启发，不直接给完整答案（Prompt 约束 + 拒答策略）
- **引用溯源**：回答里的 `[S1]` 等编号对应当轮检索片段，可在「历史会话 → 查看来源」看到文档名、分块标题、原文与 PDF 页码
- **错题本**：一键把问答加入错题，按「答对 72 小时 / 答错 24 小时」排期复习；支持错题变式练习（一元一次方程、一次函数、整式与幂、三角形内角和、简单概率、勾股定理）
- **历史会话**：按账号隔离，支持回看与来源查看

### 教师 / 管理员端
- **知识库管理**：上传 PDF / TXT → 自动切分 → 预览文本块 → 排队向量化（失败可重试、已入库可重建、事务切换不覆盖旧索引）
- **学情看板**：累计提问、活跃学生、好评率、学科分布、知识点 TOP10、反馈分布，支持 Excel 导出
- **RAG 对照评测**：同一题集、同一语料下对比「纯关键词 / 纯向量 / 混合检索」的 Hit@K、Recall@K、MRR@K、未收录误召回率与耗时，报告可导出 JSON
- **回答质量评测**：同题独立作答两次（实验组带 Top4 检索资料）对照自动正确率，并人工核对引用支持率
- **学生错题汇总**：全体错题分布（不暴露个人题干 / 答案）

## 技术架构

```
浏览器（原生 HTML / CSS / JS 单页原型）
        │  HTTP + SSE
        ▼
app/server.js （Node.js 18+）
   ├── MySQL 8.0：用户、知识库文档 / 分块 / 向量(JSON)、问答记录、错题与练习、评测报告
   ├── embedding_bridge.py → 阿里云百炼 text-embedding-v4（1024 维向量）
   └── agent_bridge.py → agent/（LangGraph Agent：qwen3.5-plus + Tavily 联网搜索 + SQLite 检查点）
```

- **混合检索**：语义（余弦相似度，阈值 0.4）+ 关键词双路召回，按 RRF 融合（语义 0.6 / 关键词 0.4），学段 / 学科标签作排序偏好；向量模型不可用时自动降级为关键词检索
- **流式问答**：`/api/ai/chat/stream` 经 `agent_bridge.py` 转成 SSE；流式请求遇到超时、限流或 5xx 时，在尚未输出内容前自动重试（默认 2 次）并从 LangGraph 检查点续跑
- **权限**：学生 / 教师·管理员双入口；密码使用 `scrypt` 随机盐哈希，会话 Cookie + 角色校验

## 目录结构

```
app/                        主程序（Node.js + 原生前端 + MySQL）
  server.js                 后端：认证、文档、知识库、检索、错题、评测、看板 API
  app.js / index.html / styles.css   前端单页
  *_bridge.py               Node ↔ Python 桥接（Agent / Embedding / 相似题 / 图片题）
  schema.sql                建表脚本（9 张核心业务表）
  tests/                    node --test 测试（10 个测试脚本）
  artifacts/                评测报告与界面截图
  assets/                   图标与题图素材

agent/                      LangChain / LangGraph Agent 服务（FastAPI）
  app/agents/personal_chief.py   Agent 定义：系统提示词、工具、检查点
  app/api/v1/               FastAPI 路由（对话 SSE、OSS 上传签名）
  .env.example              环境变量模板（真实密钥不入库）
  视觉模型/main.py          多模态模型调用示例
```

## 快速开始（本地）

**环境**：Node.js 18+、MySQL 8.0+、Python 3.12+（推荐 uv）

1. **数据库**：本地 MySQL 8.0，默认库名 `zhixueban`；服务首次启动会自动执行 `schema.sql`，并创建演示账号 `xiaoming`（学生）与 `teacher`（教师 / 管理员），密码均为 `123456`。
2. **启动 Agent**（AI 提问需要）：
   ```bash
   cd agent
   cp .env.example .env     # 填入 DASHSCOPE_API_KEY、DASHSCOPE_BASE_URL、TAVILY_API_KEY 等
   uv sync
   ```
3. **启动主程序**：
   ```bash
   cd app
   export ZXB_DB_PASSWORD=你的MySQL密码
   export ZXB_AGENT_PROJECT_DIR=<agent 目录绝对路径>
   export ZXB_AGENT_PYTHON=<agent 虚拟环境 python 路径>
   npm start                # 浏览器打开 http://localhost:5173
   ```
   更多环境变量（`ZXB_DB_*`、`ZXB_EMBEDDING_*`、`ZXB_AGENT_*`）与接口清单见 [app/README.md](app/README.md)。

## 评测

### RAG 检索对照（基线：12 题 · 初中化学知识库 · 103 个分块 · TopK=5）

数据来源：`app/artifacts/rag-baseline-report.json`（2026-11-18，text-embedding-v4 / 1024 维）

| 策略 | Hit@5 | Recall@5 | MRR@5 | 未收录误召回率 | 平均耗时 |
|---|---|---|---|---|---|
| 纯关键词 | 77.8% | 72.2% | 0.689 | 66.7% | 11.4 ms |
| 纯向量 | 88.9% | 83.3% | 0.452 | 33.3% | 2158 ms |
| 混合检索 | 77.8% | 77.8% | 0.537 | 66.7% | 2168 ms |

> 这是小样本基线（9 道正样本 + 3 道「知识库未收录」负样本）：纯向量召回最高但排序偏后（MRR 低），混合策略没有超过纯向量——说明当前融合权重下关键词噪声稀释了语义结果。这是已知待优化项：下一步会调整融合权重 / 重排 / 阈值并重新评测（题集与评测代码都在仓库里，可复现）。

### 自动化测试

```bash
node --test tests/*.test.js
```

## 界面截图

| RAG 对照评测 | 图片题答疑 | 错题复习 |
|---|---|---|
| ![RAG 对照评测](app/artifacts/rag-evaluation-1440.png) | ![图片题答疑](app/artifacts/image-question-1440.png) | ![错题复习](app/artifacts/wrongbook-review-1440.png) |

## 说明与已知限制

- 当前前端是可运行的原生 HTML / CSS / JS 单页原型，微信小程序端尚未重写
- 向量以 JSON 存在 MySQL、由 Node 在内存中计算余弦（带 3 秒候选缓存），适合中小规模知识库；数据量大时应迁移到带 ANN 索引的向量数据库
- 扫描版 PDF 无文本层，暂不支持 OCR
- 仓库不含任何真实密钥：`.env` 已在 `.gitignore` 中，配置模板见 `agent/.env.example`；演示账号仅用于本地运行

## 相关文档

- [app/README.md](app/README.md)：接口清单、混合检索与评测口径细节
