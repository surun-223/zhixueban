# 知学伴小程序前端原型

基于原生 HTML、CSS、JavaScript 和 Node.js 的可运行原型。登录与注册使用本机 MySQL 数据库，学生端和教师 / 管理员后台共用同一套账号系统。

## 本地启动

运行环境：Node.js 18+、MySQL 8.0+。

```powershell
npm start
```

浏览器访问：<http://localhost:5173>

服务启动时会自动执行 `schema.sql`，创建 `zhixueban` 数据库和 `users` 表，并在账号不存在时添加以下演示账号：

| 入口 | 账号 | 密码 |
| --- | --- | --- |
| 学生端 | `xiaoming` | `123456` |
| 教师 / 管理员 | `teacher` | `123456` |

## 数据库配置

默认使用当前本地环境：

```text
host: 127.0.0.1
port: 3306
user: root
password: 123456
database: zhixueban
mysql client: C:\mysql8\bin\mysql.exe
```

可通过环境变量覆盖配置：

```powershell
$env:ZXB_DB_HOST = "127.0.0.1"
$env:ZXB_DB_PORT = "3306"
$env:ZXB_DB_USER = "root"
$env:ZXB_DB_PASSWORD = "your-password"
$env:ZXB_DB_NAME = "zhixueban"
$env:ZXB_MYSQL_BIN = "C:\mysql8\bin\mysql.exe"
npm start
```

浏览器不会接触数据库账号或密码。所有数据库访问都由 `server.js` 完成，用户密码使用带随机盐的 `scrypt` 哈希保存。

## 知识库文档处理

教师在“知识库文档”页面上传 PDF 或 TXT 后，浏览器会先提取文本，服务端按段落和字符窗口自动切分，再将文档与文本块写入 MySQL 的 `knowledge_documents`、`knowledge_chunks` 表。点击“分块预览”可以查看每个真实文本块的标题、正文、字符数和 token 估算。

文档状态中的“待向量化”表示：

> 文本已经完成解析和自动切分，但还没有调用 embedding 模型生成向量，因此暂时不能用于语义检索。

上传后服务端会自动排队调用 DashScope `text-embedding-v4`，默认每批 8 个分块，生成 1024 维向量，写入 MySQL `knowledge_vectors`。向量生成由独立的 `embedding_bridge.py` 完成，不依赖聊天 Agent 的启动和检查点。默认复用 Agent 项目 `.env` 中的 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_BASE_URL`，账号须有该向量模型的调用权限。

状态依次为“待向量化（排队）→ 向量化中 → 已向量化”，失败时保存原因并提供“重试向量化”按钮；已完成的文档可点击“重新向量化”。每批完成后保存进度，页面每 3 秒读取真实状态，不会刷新整个上传表单。临时网络错误、超时、限流和服务端错误每批最多自动重试 2 次，鉴权、模型不存在或系统网络权限错误直接失败。服务重启后自动重新排队未完成任务，从头构建新一代索引；失败任务需手动重试。

重新向量化时保留已提交的旧向量，新一代完整生成后通过事务切换，失败不覆盖原索引。删除文档会取消任务并级联删除分块和向量。首次启动会自动迁移数据库字段，并处理现有“待向量化”文档。

学生提问会生成问题向量，使用余弦相似度召回，并与带词频权重的关键词结果做结合匹配分数的 Reciprocal Rank Fusion（关键词 0.4、语义 0.6）；学段、学科标签作为排序偏好。语义结果默认需达到 0.4 的余弦阈值。中文字符间的多余空格会清理。完整命中分块传给 Agent，界面展示摘要及检索方式；语义相似度是检索分数，不是答案正确率。向量模型不可用时明确提示并退回关键词检索，问答仍可继续。

此实现适合本地中小型知识库：MySQL JSON 保存向量，Node 在内存中计算余弦，候选快照缓存 3 秒，问题向量缓存 5 分钟、最多 100 条。大规模数据应迁移到有近似最近邻索引的 Chroma、Milvus 或其他向量数据库。切换模型或维度后需重新向量化，不混用不同模型空间的向量。可用环境变量覆盖：

```powershell
$env:ZXB_EMBEDDING_MODEL = "text-embedding-v4"
$env:ZXB_EMBEDDING_DIMENSIONS = "1024"
$env:ZXB_VECTOR_THRESHOLD = "0.4"
# 可选：与聊天服务使用不同的向量服务配置
$env:ZXB_EMBEDDING_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1"
$env:ZXB_EMBEDDING_API_KEY = "your-embedding-key"
```

PDF 文本提取使用浏览器端 PDF.js。带文本层的 PDF 可以直接解析；扫描版 PDF 没有可提取文本，需要后续接入 OCR。

文档接口：

- `GET /api/admin/documents`：读取当前管理员可见的文档列表
- `POST /api/admin/documents`：接收提取后的文本，自动切分并保存文档与文本块
- `GET /api/admin/documents/:id/chunks`：读取指定文档的真实文本块
- `POST /api/admin/documents/:id/vectorize`：排队生成、重建或重试向量；重复请求合并
- `DELETE /api/admin/documents/:id`：删除文档及其文本块
- `GET /api/knowledge/search?q=...&stage=...&subject=...&topK=4`：登录后混合检索，返回来源、检索方式和降级提示

## 图片题检索与校对

学生选择题图（PNG/JPG/WebP，最大 5 MB）后，`POST /api/ai/image-question/transcribe` 使用 DashScope 视觉模型转写文字、公式和选项，不调用聊天 Agent 或写入聊天会话。默认使用 `qwen3.5-plus`，可用 `ZXB_IMAGE_QUESTION_MODEL` 指定支持图片的兼容模型。识别失败可换图、重试或手动输入。图片会发送到已配置的模型服务，请勿上传含学生个人信息的图片。

确认后，前端通过 `POST /api/analytics/questions` 发送校对过的题干，由后端检索并保存来源。Agent 使用该记录的题干和分块，并接收原图，使用原有 SSE 返回答案。MySQL 问答记录不保存图片本身；原图会随对话进入 Agent 的本地检查点，与现有 Agent 会话保留策略一致。

## 接入 LangChain Agent

学生端的 AI 提问请求由 `server.js` 的 `/api/ai/chat/stream` 代理到 `agent_bridge.py`，桥接层导入 `H:\Langchain学习\app\agents\personal_chief.py` 中的 `agent`，并调用它的 `agent.stream(..., stream_mode="messages")`。请求会携带：

- 学段、学科和当前回答模式
- 文字问题或图片题目 Data URL
- 当前学生的独立线程 ID
- 页面当前候选的知识库片段

桥接层把你的 LangGraph agent 输出转换成浏览器可以逐段读取的 SSE 事件。由于源 agent 的 SQLite 路径依赖工作目录且原数据库当前无法完成写入，Web 接入使用项目下 `data/personal_chief.db` 作为独立检查点，不会覆盖 `H:\Langchain学习\db\personal_chief.db`。

默认要求 `H:\Langchain学习\.venv\Scripts\python.exe` 存在，并且该虚拟环境已经安装 `pyproject.toml` 中的依赖。也可以通过环境变量切换 agent 项目路径和 Python：

```powershell
$env:ZXB_AGENT_PROJECT_DIR = "H:\Langchain学习"
$env:ZXB_AGENT_PYTHON = "H:\Langchain学习\.venv\Scripts\python.exe"
npm start
```

模型服务需要能够访问 `.env` 中配置的 DashScope 地址。当前环境若限制外网访问，页面会显示可理解的服务错误，不会继续使用旧的前端模拟答案。

服务启动后会异步执行 Agent 健康检查，确认 Agent 项目目录、Python 虚拟环境、桥接脚本、API 配置和模型连接是否正常。检查会发起一次最多输出 16 token 的模型请求，不写入学生的会话。`/api/health` 返回检查状态、时间和耗时；教师 / 管理员登录后可通过 `/api/health?detail=1` 查看运行环境明细。数据库名称字段表示启动时初始化的数据库，不能作为实时数据库连接探测。

页面顶部的 AI 服务状态标识每 30 秒刷新一次。健康检查会合并并发请求：正常状态超过 5 分钟才重新探测，异常状态超过 30 秒才重新探测，避免多次刷新页面同时调用模型。完整问答成功或失败也会更新 Agent 状态。

问答流式请求遇到临时网络错误、超时、限流或模型服务端错误时，会在尚未输出回答内容、尚未执行工具的前提下自动重试，默认最多重试 2 次（总共最多请求 3 次），间隔为 0.8 秒、1.6 秒。重试从失败的 LangGraph 检查点恢复，不重复插入用户问题；SSE 会推送重试提示。每次请求最多执行 90 秒，浏览器断开后会结束 Python 子进程。可以通过以下环境变量调整：

```powershell
$env:ZXB_AGENT_MAX_RETRIES = "2"
$env:ZXB_AGENT_HEALTH_TIMEOUT_MS = "30000"
$env:ZXB_AGENT_ATTEMPT_TIMEOUT_MS = "90000"
```

鉴权失败、模型不存在、Python 依赖缺失、Agent 启动失败和 Windows 网络权限拒绝（`WinError 10013`）不会重试，会显示对应原因。已经输出的部分回答发生中断时会保留内容并标记失败。健康检查和重试无法解除操作系统的网络限制，服务仍需在允许访问模型服务的终端中启动。

运行故障分支回归测试：`node --test tests/agent-runtime.test.js`。

桥接层默认关闭 LangSmith tracing，减少一次额外的外部请求；需要追踪时启动前设置 `$env:ZXB_AGENT_LANGSMITH_TRACING = "true"`。

## 认证接口

- `POST /api/auth/register`：注册学生或教师 / 管理员账号
- `POST /api/auth/login`：校验账号、密码和登录入口角色
- `GET /api/auth/me`：读取当前会话用户
- `POST /api/auth/logout`：退出当前会话
- `GET /api/health`：服务健康检查

学生端问答已经按账户接入 MySQL：每次学生发送问题都会创建一条绑定当前 `user_id` 的 `qa_records`，AI 流式输出结束后会把完整回答、回答状态和完成时间回写到同一条记录，学生点击“有用 / 无用”后也会更新这条记录。学生登录后可以通过查询接口回读自己账号的历史问答，服务端不会返回其他账户的数据。教师 / 管理员打开统计看板时，服务端通过以下接口实时聚合这些学生端数据：

- `POST /api/analytics/questions`：记录学段、学科、回答模式、问题、图片标记和推荐知识点；传入 `captureSources: true` 时，检索结果和问答记录一并入库
- `GET /api/analytics/questions`：仅返回当前学生账号自己的问答记录
- `PUT /api/analytics/questions/:id/answer`：保存同一条记录的 AI 回答正文、`pending / completed / failed` 状态和完成时间
- `PUT /api/analytics/questions/:id/feedback`：更新当前学生自己提交的问答反馈
- `GET /api/admin/dashboard`：仅教师 / 管理员可访问，返回累计提问、活跃学生、好评率、学科分布、知识点 TOP10 和反馈分布

看板支持手动刷新，并且 Excel 导出使用当前接口返回的数据。数据库初始化时会自动创建 `qa_records` 表；若服务已经在运行，需要重启一次 Node 服务让初始化逻辑执行。

## 历史回答来源

学生在「历史会话」打开对话，点击任一回答下方的「查看来源」，可查看当轮文档名、分块标题、完整分块原文及可定位的 PDF 页码。回答中出现的 `[S1]` 等编号与该轮片段一一对应；未标注的片段仅表示当轮检索结果。

MySQL 在 `qa_records.source_snapshot` 保存独立 JSON，不依赖知识库文档或分块的外键。SSE 按当前用户和记录 ID 读取快照作为 Agent 上下文，不接受浏览器直接提交的来源正文。修改、删除或重新向量化文档不影响此前存下的引用。旧记录未保存来源，不回填猜测；新记录检索不到片段时保存空数组。

新上传的文本型 PDF 按 PDF 阅读器页序分别切分，跨过空页时保留实际页码，并写入 `knowledge_chunks.page_number`。已入库的 PDF 不重新切分，缺页码的片段显示「页码未记录」；TXT 没有页码。

## 错题复习闭环

学生可从已完成的 AI 回答加入错题，或在错题本手动录入题干。`wrong_questions` 由服务启动时创建，按用户保存题目、参考答案、错因、知识点、复习次数和最近/下次复习时间。关联问答的题目和答案由服务端从当前用户的 `qa_records` 复制，同一问答重复加入不会重置进度。图片题保留已校对的题干和图片标记，错题本不复制原图。

- 新错题立即待复习；选择“仍需复习”后排到 24 小时后，到期再次显示在待复习列表；标记“已掌握”后停止排期。已掌握的题目可重新加入复习。
- `GET /api/wrong-questions` 查询列表，`POST /api/wrong-questions` 新建；`GET` / `DELETE /api/wrong-questions/:id` 查看或删除；`POST /api/wrong-questions/:id/review` 提交 `outcome`（`mastered` 或 `retry`）和用于防止重复提交的 `version`（当前复习次数）。
- 教师端 `GET /api/admin/wrong-questions` 读取全体汇总与学段、学科分布，不返回个人题干、答案或错因。

收藏仍是前端原型数据。知识库文档、文本块和向量已保存到 MySQL，学生端来源使用真实混合检索结果。

## RAG 检索对照评测

教师端进入「RAG 对照评测」。内置 `rag-benchmark.json` 标注了当前初中化学资料中的标准分块，覆盖原文问法、同义改写、图片题转写、知识库未收录四类。图片题使用固定的人工校对转写，比较的是检索阶段，不测 OCR 准确率或最终答案质量。内置题图位于 `assets/`，是合成测试题，不含学生数据。

可下载测试集模板并导入自定义 JSON：每题包含 `id`、`category`（`literal` / `paraphrase` / `image` / `unanswerable`）、`question`、可选 `stage` 和 `subject`，以及 `expected` 分块列表。每个标注项使用 `documentName` 与 `chunkIndex`，可附 `anchor` 核对分块文本。仅 `unanswerable` 允许 `expected: []`。请按当前知识库重新核对正负样本；换库、文档重名或重新切分后请更新标注。每次最多 40 题、Top K 为 1 至 8，所有分块须具有当前模型的有效向量。

三种策略使用同一语料快照、同一题干、同一标签加权与相同的各自分数阈值。纯关键词是当前加权词匹配及领域规则，不是 BM25；纯向量只用余弦相似度，混合组使用当前融合排序。Hit@K 是至少命中一个标准块的正样本比例，Recall@K 是每题标准块召回比例的宏平均，MRR@K 是首个命中名次的倒数均值（未命中为 0）。未收录误召回率单独计算。主表只统计三种策略均成功的共同样本，并保留逐题失败状态。关键词单独计排序时间；向量与混合共用一次绕过缓存的在线查询向量，并各自计入该耗时。耗时不含取库快照、OCR、Agent 作答和浏览器网络。

报告可下载为 JSON，包含题集与语料指纹、向量模型与维度、Top K、分题型指标和逐题分块。运行状态仅在当前服务进程临时保存；需要留档时下载报告。当前内置集适合功能验收，不足以推出跨学科结论。

运行知识库与 Agent 回归测试：`node --test tests/*.test.js`。

## 错题变式练习

学生打开一条初中数学错题，点击「练一道类似题」。目前覆盖一元一次方程、一次函数、整式与幂、三角形内角和、简单概率和勾股定理。系统根据题干、标题和知识点推荐模板，学生也可自行选择。单选和数值填空由服务端判分，数值支持等值的整数、小数和分数。

作答、判分和复习排期一并保存。答对后 72 小时复习，答错后 24 小时复习。每条错题每个复习版本只有一条练习，重复提交返回原结果。错题详情可接着做未提交的练习，也可查看近期作答和解析。

## 回答质量与引用评测

教师端进入「回答质量评测」。可运行内置 6 道初中数学题，或按下载的 JSON 模板导入 1 至 12 道单选和数值题。每题填写 `id`、`type`、`question`、`expected`，单选题还需提供四个 `options`。可选字段 `stage` 和 `subject` 分别默认为初中、数学。

每道题以同一模型、提示和采样参数独立作答两次，实验组额外收到混合检索的 Top 4 资料。模型默认 `qwen3.5-plus`，可通过 `ZXB_ANSWER_EVAL_MODEL` 配置支持 JSON 输出的模型。评测使用独立模型调用，隔离历史会话和 Agent 工具。自动正确率使用两组均完成的题目，执行失败另计。内置资料可独立运行，也可以选择已完成向量化的当前知识库。评测会使用配置的外部模型服务处理题干和实验组召回的资料。

教师可以打开每题对照结果，核对标注编号、原文和页码，保存「支持 / 不支持」及备注。同一回答中的重复编号按一条计，无对应来源的编号计为不支持。引用支持率以完成核对的条目为分母，待审核数量单独展示。MySQL 保存已完成的报告和审核，报告可在历史列表重开或导出 JSON。
