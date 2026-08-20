/* ============ 错题收集器 · AI 接入（Gemini 原生多模态） ============ */

/* ---------- 读取用户配置 ---------- */
function getAIConfig(preferred) {
  const provider = "gemini";
  const P = APP_CONFIG.providers.gemini;
  const apiKey = (localStorage.getItem("wb_gemini_key") || "").trim();
  if (!apiKey) {
    return { ok: false, provider, message: "请先在「设置」中填写 Gemini API Key（Google AI Studio 免费申请）" };
  }
  let model = U.effectiveModel("gemini");
  if (!model) model = P.defaultModel;
  return {
    ok: true, provider,
    apiKey,
    model,
    baseUrl: U.trimSlash(localStorage.getItem("wb_gemini_base") || P.defaultBaseUrl) || P.defaultBaseUrl
  };
}

/* ---------- 图片压缩（前端 canvas，降低体积与耗时） ---------- */
function compressImage(file, maxDim = 1400, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) { reject(new Error("不是图片文件：" + file.name)); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取文件失败：" + file.name));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error("图片解码失败：" + file.name));
      img.onload = () => {
        let w = img.naturalWidth, h = img.naturalHeight;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, w, h); // 透明 PNG 转白底，避免 JPEG 出现黑块
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        resolve({ name: file.name, mime: "image/jpeg", dataUrl, width: w, height: h });
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ---------- 图片旋转（90° 步进，dir=1 右旋 / dir=-1 左旋） ---------- */
function rotateImage(im, dir) {
  return new Promise((resolve) => {
    if (!im || !im.dataUrl) { resolve(im); return; }
    const img = new Image();
    img.onerror = () => resolve(im);
    img.onload = () => {
      const w = img.naturalWidth, h = img.naturalHeight;
      const canvas = document.createElement("canvas");
      canvas.width = h; canvas.height = w; // 90° 旋转后宽高互换
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, h, w);
      ctx.translate(h / 2, w / 2);
      ctx.rotate(dir > 0 ? Math.PI / 2 : -Math.PI / 2);
      ctx.drawImage(img, -w / 2, -h / 2);
      resolve({
        ...im,
        dataUrl: canvas.toDataURL("image/jpeg", 0.85),
        width: canvas.width,
        height: canvas.height
      });
    };
    img.src = im.dataUrl;
  });
}

/* ---------- 学科候选列表 ---------- */
function buildSubjectList() {
  const list = [];
  for (const cat of Store.data.categories) {
    for (const sub of cat.subjects) {
      list.push({
        label: sub.name,           // 扁平模型：直接以学科名为标签
        categoryId: cat.id,
        subjectId: sub.id,
        name: sub.name,
        categoryName: cat.name
      });
    }
  }
  return list;
}

/* ---------- 提示词 ---------- */
function buildSystemPrompt(subjectJson) {
  return `你是一位资深的中英双语教师与错题分析专家，精通数学、物理、化学、生物、历史、经济、心理学等多学科的教学与命题。

你的任务：分析用户上传的错题（一张或多张图片，可能附文字），输出规范的 JSON 结果。

可选学科列表（输出其中一个学科名称）：
${subjectJson}

工作步骤：
1. 仔细阅读每一张题目图片与附加文字，完整准确地理解题目（注意识别图中的公式、符号、选项、数字与图表，不要漏看）。
2. 从学科列表中选择一个最匹配的学科，输出该学科的完整名称（如 "数学"、"物理"、"AP心理学"）；若实在无法判断，选择列表中的第一个学科。
3. 对原题进行中文解释：如果是英文题目，请给出精准流畅的中文翻译并梳理题干条件与所求；如果是中文题目，请清晰梳理已知条件、关键数据与设问目标。
4. 按下面的 JSON 结构输出完整分析。

输出要求（严格）：
- 输出且只输出一个 JSON 对象，键名完全一致；不要输出 JSON 以外的任何文字，不要使用代码块包裹。
- 键 "question_explanation"（题目中文解释）、"solution"（正确解答）、"practice_question"（训练题）中的数学公式一律使用 LaTeX：行内公式用 $...$，独立公式用 $$...$$。
- 解答要详细到学生能看懂每一步推导。

JSON 结构：
{
  "subject": "学科标识",
  "knowledge_points": "该题考察的知识点：分条列出，指出对应章节/概念，并说明常见考法",
  "question_explanation": "用中文清晰解释此题目（如果是英文原题请给出准确中文翻译并梳理题意；如果是中文原题请提炼已知条件与设问目标）",
  "solution": "正确解答：步骤完整、推导严谨",
  "error_analysis": "学生做错这道题的常见原因分析：结合易错点给出具体误区与防范建议",
  "practice_question": "一道同类训练题：难度与原题相当、题型相似",
  "practice_answer": "训练题的答案与简要解析"
}`;
}

function buildUserText(text, subjectJson, imageCount) {
  const t = (text || "").trim();
  return `这是一道学生做错的题目，共包含 ${imageCount} 张题目图片。请结合所有图片内容完成分析。
${t ? `题目附加文字如下（可能是题目原文或补充说明）：\n"""\n${t}\n"""\n` : ""}
学科标识必须从系统消息给出的学科列表中选取其一（如 "AP/AP微积分"）。请务必包含 question_explanation（用中文解释此题目），并严格按系统要求输出 JSON。`;
}

/* ---------- 部署模式 / 额度（作者代理版） ---------- */
/* 本地打开（localhost / 局域网 / file://）→ 用自己的 Key 直连；部署到 Vercel 等线上且无本地强制覆盖 → 走 /api/analyze 代理 */
function isProxyMode() {
  const forced = localStorage.getItem("wb_mode"); // "direct" | "proxy"
  if (forced === "direct") return false;
  if (forced === "proxy") return true;
  const h = (location.hostname || "").toLowerCase();
  if (location.protocol === "file:" || h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "") return false;
  if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(h) || h.endsWith(".local")) return false;
  return true;
}

function getUserId() {
  let id = localStorage.getItem("wb_user_id");
  if (!id) {
    id = "u_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    localStorage.setItem("wb_user_id", id);
  }
  return id;
}

let quotaCache = null;
function setQuotaCache(q) { quotaCache = q; }
function getQuotaInfo() { return quotaCache; }

/* 代理版：POST /api/analyze，Key 在服务端 */
async function analyzeViaProxy({ images, text, subjectList }) {
  const resp = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      userId: getUserId(),
      images: images.map(im => ({ mime: im.mime || "image/jpeg", dataUrl: im.dataUrl })),
      text: text || "",
      subjectList
    })
  });
  let j = null;
  try { j = await resp.json(); } catch (e) { /* ignore */ }
  if (!resp.ok) {
    const code = j && j.code;
    const msg = (j && j.message) || `代理请求失败（HTTP ${resp.status}）`;
    const err = new Error(msg);
    if (code === "QUOTA" || code === "DAILY" || code === "RATE") err.code = code;
    throw err;
  }
  if (!j || !j.ok || !j.data) throw new Error("代理返回异常");
  if (j.quota) setQuotaCache(j.quota);
  return j.data;
}

/* 查询剩余额度（代理版） */
async function fetchQuota() {
  if (!isProxyMode()) return null;
  try {
    const resp = await fetch("/api/analyze?action=quota&userId=" + encodeURIComponent(getUserId()));
    const j = await resp.json();
    if (j && j.ok && j.quota) { setQuotaCache(j.quota); return j.quota; }
  } catch (e) { /* 网络问题忽略 */ }
  return quotaCache;
}

/* ---------- 发起请求 ---------- */
async function analyzeQuestion({ apiKey, model, baseUrl, images, text, subjectList }) {
  const subjectJson = JSON.stringify(subjectList.map(s => s.label));
  const systemPrompt = buildSystemPrompt(subjectJson);
  const userText = buildUserText(text, subjectJson, images.length);

  const parts = images.map(im => ({
    inlineData: { mimeType: im.mime || "image/jpeg", data: im.dataUrl.split(",")[1] || "" }
  }));
  parts.push({ text: userText });
  const raw = await callGemini({ baseUrl, model, apiKey, systemPrompt, parts });
  return parseAnalysis(raw);
}

async function callGemini({ baseUrl, model, apiKey, systemPrompt, parts }) {
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [{ role: "user", parts }],
    systemInstruction: { parts: [{ text: systemPrompt }] },
    generationConfig: { temperature: 0.2, maxOutputTokens: 8192 }
  };
  let resp;
  try {
    resp = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch (e) {
    throw new Error("网络请求失败，请检查网络或接口地址：" + e.message);
  }
  if (!resp.ok) {
    let detail = "";
    try { const j = await resp.json(); detail = (j.error && j.error.message) || JSON.stringify(j).slice(0, 400); }
    catch (e) { detail = (await resp.text()).slice(0, 400); }
    throw new Error(`Gemini 请求失败（HTTP ${resp.status}）：${detail}`);
  }
  const j = await resp.json();
  const text = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [])
    .map(p => p.text || "").join("");
  if (!text) {
    const reason = (j.promptFeedback && j.promptFeedback.blockReason) || "未知原因";
    throw new Error(`Gemini 未返回内容（可能被安全策略拦截：${reason}），请重试或更换模型`);
  }
  return text;
}

/* ---------- 解析 AI 返回 ---------- */
function parseAnalysis(raw) {
  let txt = String(raw || "").trim();

  // 去掉可能的 ```json ... ``` 包裹
  const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) txt = fence[1].trim();

  let obj = null;

  // 策略1:整体直接就是 JSON
  if (txt.startsWith("{")) {
    try { obj = JSON.parse(txt); } catch (e) { obj = null; }
  }

  // 策略2:截取首个 { 到末个 } 之间的内容
  if (!obj) {
    const s = txt.indexOf("{");
    const e = txt.lastIndexOf("}");
    if (s >= 0 && e > s) {
      try { obj = JSON.parse(txt.slice(s, e + 1)); } catch (err) { obj = null; }
    }
  }

  // 策略3:JSON 结构不完整时,按 "key": "value" 逐行手工提取
  if (!obj) obj = extractJsonLines(txt);

  if (!obj) return extractBySections(txt);

  const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
  const res = {
    subject: str(obj.subject),
    knowledge_points: str(obj.knowledge_points || obj.knowledgePoints),
    question_explanation: str(obj.question_explanation || obj.questionExplanation || obj.explanation || obj.translation),
    solution: str(obj.solution),
    error_analysis: str(obj.error_analysis || obj.errorAnalysis),
    practice_question: str(obj.practice_question || obj.practiceQuestion),
    practice_answer: str(obj.practice_answer || obj.practiceAnswer || obj.answer)
  };

  // 核心字段全部为空 → 解析失败,保留原始输出,便于用户手动整理
  if (!res.knowledge_points && !res.solution && !res.error_analysis && !res.practice_question && raw && String(raw).trim()) {
    res.knowledge_points = "⚠️ AI 返回内容未能自动解析,以下是原始输出:\n\n```\n" + String(raw).trim() + "\n```\n\n可点击「✏️ 编辑」手动整理。";
  }
  return res;
}

/* JSON 结构不完整时,按 "键": "值" 模式手工提取字段(支持转义引号与跨行值) */
function extractJsonLines(txt) {
  const out = {};
  const map = [
    ["subject", ["subject"]],
    ["knowledge_points", ["knowledge_points", "knowledgePoints", "知识点"]],
    ["question_explanation", ["question_explanation", "questionExplanation", "explanation", "题目解释", "中文解释", "题意解释", "翻译"]],
    ["solution", ["solution", "正确解答"]],
    ["error_analysis", ["error_analysis", "errorAnalysis", "错误原因"]],
    ["practice_question", ["practice_question", "practiceQuestion", "训练题"]],
    ["practice_answer", ["practice_answer", "practiceAnswer", "answer", "训练题答案"]]
  ];
  const unescapeVal = (s) => {
    try { return JSON.parse('"' + s + '"'); }
    catch (e) { return s.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\"); }
  };
  for (const [outKey, keyNames] of map) {
    for (const kn of keyNames) {
      const re = new RegExp('"?\\b' + kn + '\\b"?\\s*[:：]\\s*"((?:[^"\\\\]|\\\\.)*)"', "i");
      const m = txt.match(re);
      if (m) { out[outKey] = unescapeVal(m[1]); break; }
    }
  }
  return Object.keys(out).length ? out : null;
}

/* 兜底:JSON 解析失败时,按标题切分 */
function extractBySections(txt) {
  const out = { subject: "", knowledge_points: "", question_explanation: "", solution: "", error_analysis: "", practice_question: "", practice_answer: "" };
  const subj = txt.match(/(?:学科|subject)\s*(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*"?([^\n"{}]+?)"?[\s,]/i);
  if (subj) out.subject = subj[1].trim();

  const lines = txt.split(/\r?\n/);
  let cur = null;
  const map = {};
  const norm = (s) => String(s || "").replace(/^#{1,4}\s*/, "").replace(/^\*{1,2}/, "").replace(/\*{1,2}\s*$/, "").trim();
  for (const line of lines) {
    const raw = line.trim();
    let t = norm(raw);
    if (!t) { if (cur) map[cur] += line + "\n"; continue; }
    let num = "";
    const mNum = t.match(/^(\d{1,2})\s*[、.．:：)）]\s*(.+)$/);
    if (mNum) { num = mNum[1]; t = mNum[2].trim(); }
    const hasColon = /[:：]$/.test(t);
    const title = hasColon ? t.replace(/[:：]\s*$/, "").trim() : t;
    const key = num + title;
    const isHeading = (num && /^\d{1,2}$/.test(num)) || (title.length <= 16 && /知识点|考点|考察|原题|解释|翻译|题意|解答|解析|错误|错因|误区|训练题|练习|同类题|巩固|答案|分析/.test(title));
    if (isHeading) {
      if (/答案|解析$/.test(key) && cur === "4") { cur = "4a"; map[cur] = ""; continue; }
      if (/解释|翻译|题意|原题/.test(key)) { cur = "exp"; map[cur] = ""; continue; }
      if (num === "1" || /知识点|考点|考察|知识分析/.test(key)) { cur = "1"; map[cur] = ""; continue; }
      if (num === "2" || /正确解答|解答|解析过程|解题过程/.test(key)) { cur = "2"; map[cur] = ""; continue; }
      if (num === "3" || /错误原因|错因|错误分析|误区|常见错误|错解分析/.test(key)) { cur = "3"; map[cur] = ""; continue; }
      if (num === "4" || /训练题|练习|同类题|巩固/.test(key)) { cur = "4"; map[cur] = ""; continue; }
      if (!cur) continue;
    }
    if (cur) map[cur] += line + "\n";
  }
  const clean = (v) => String(v || "").trim();
  out.knowledge_points = clean(map["1"]);
  out.question_explanation = clean(map["exp"]);
  out.solution = clean(map["2"]);
  out.error_analysis = clean(map["3"]);
  out.practice_question = clean(map["4"]);
  out.practice_answer = clean(map["4a"]);

  if (!out.solution && !out.knowledge_points && !out.practice_question) {
    out.solution = txt;
  }
  return out;
}

/* ---------- 学科匹配 ---------- */
function matchSubject(raw, list) {
  if (!raw) return null;
  const s = String(raw).trim().replace(/^["'`]+|["'`]+$/g, "");
  if (!s || s === "未分类") return null;

  let hit = list.find(x => x.label === s);
  if (hit) return hit;

  const norm = s.toLowerCase().replace(/[\s\-_/]/g, "");
  hit = list.find(x => x.label.toLowerCase().replace(/[\s\-_/]/g, "") === norm);
  if (hit) return hit;

  hit = list.find(x => x.name === s);
  if (hit) return hit;

  // 模糊：名称被包含
  const cands = list.filter(x => x.name.length >= 2 && s.includes(x.name));
  if (cands.length === 1) return cands[0];
  if (cands.length > 1) return cands.sort((a, b) => a.name.length - b.name.length)[0];

  // 带体系前缀，如 "AP微积分" / "高考数学"
  for (const cat of ["AP", "A-Level", "IB", "高考"]) {
    if (s.startsWith(cat)) {
      const rest = s.slice(cat.length).replace(/^[\s\-_/]+/, "");
      const h = list.find(x => x.categoryName === cat && (x.name === rest || (rest.includes(x.name) && x.name.length >= 2)));
      if (h) return h;
    }
  }
  return null;
}

/* ---------- 工具：查询可用模型 ---------- */
async function listModels(provider = "gemini") {
  const cfg = getAIConfig(provider);
  if (!cfg.ok) throw new Error(cfg.message);
  const url = `${cfg.baseUrl}/models?key=${encodeURIComponent(cfg.apiKey)}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error("查询失败（HTTP " + resp.status + "），请检查 API Key 与接口地址");
  const j = await resp.json();
  return (j.models || []).map(m => String(m.name).replace(/^models\//, "")).sort();
}

/* ---------- 工具：测试连接 ---------- */
async function testConnection(provider = "gemini") {
  const cfg = getAIConfig(provider);
  if (!cfg.ok) throw new Error(cfg.message);
  const msg = "请只回复两个字：正常";
  const raw = await callGemini({ baseUrl: cfg.baseUrl, model: cfg.model, apiKey: cfg.apiKey, systemPrompt: "你是连接测试助手。", parts: [{ text: msg }] });
  return { model: cfg.model, reply: String(raw).trim().slice(0, 120) };
}
