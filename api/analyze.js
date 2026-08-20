/* ============ 错题收集器 · AI 代理（Vercel Serverless Function） ============
 *
 * 作用：
 *   1. API Key 只保存在服务端环境变量，浏览器永不接触
 *   2. 按用户 ID 计额度（免费 N 题，成功才扣次）
 *   3. IP 频率限制 + 图片体积上限，防刷防烧钱
 *   4. 失败/超时/被拦截 不算次数
 *
 * 环境变量（Vercel → Settings → Environment Variables）：
 *   GEMINI_API_KEY              Gemini Key（推荐，支持视觉）
 *   DEEPSEEK_API_KEY            DeepSeek Key（可选）
 *   DEFAULT_PROVIDER            默认 "gemini" 或 "deepseek"
 *   GEMINI_MODEL / DEEPSEEK_MODEL  模型名（可省略，有默认值）
 *   FREE_QUOTA                  每用户免费题数（默认 10）
 *   DAILY_LIMIT                 每用户每日题数上限（默认 3）
 *   UPSTASH_REDIS_REST_URL      计数存储（Upstash Redis 免费档）
 *   UPSTASH_REDIS_REST_TOKEN    Upstash REST Token
 */
"use strict";

const GEMINI_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
const FREE_QUOTA = Number(process.env.FREE_QUOTA || 10);
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 3);
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || "";
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const MAX_IMG_COUNT = 8;
const MAX_IMG_BYTES = 8 * 1024 * 1024; // 图片 base64 总量上限 8MB

module.exports = async function handler(req, res) {
  const url = new URL(req.url, "http://local");
  const action = url.searchParams.get("action");

  // 查询额度（GET ?action=quota&userId=xxx）
  if (req.method === "GET" && action === "quota") {
    const quota = await getQuota(cleanId(url.searchParams.get("userId")));
    return json(res, 200, { ok: true, quota });
  }
  if (req.method !== "POST") return json(res, 405, { ok: false, message: "Method Not Allowed" });

  let body;
  try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; } catch (e) { body = null; }
  if (!body) return json(res, 400, { ok: false, message: "请求体无效" });

  const userId = cleanId(body.userId);
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  const images = Array.isArray(body.images) ? body.images : [];
  const text = String(body.text || "");
  const subjectList = Array.isArray(body.subjectList) ? body.subjectList : [];

  /* 1. IP 频率限制：每 IP 每分钟最多 12 次 */
  try {
    const rl = await kvIncr(`rl:${ip}:${Math.floor(Date.now() / 60000)}`, 60);
    if (rl > 12) return json(res, 429, { ok: false, code: "RATE", message: "请求太频繁，请稍后再试" });
  } catch (e) {
    return json(res, 500, { ok: false, message: "存储服务未配置（UPSTASH_REDIS_REST_URL/TOKEN）" });
  }

  /* 2. 输入校验 */
  if (!images.length && !text.trim()) return json(res, 400, { ok: false, message: "没有可分析的题目" });
  if (images.length > MAX_IMG_COUNT) return json(res, 400, { ok: false, message: `单道题最多 ${MAX_IMG_COUNT} 张图片` });
  let imgBytes = 0;
  for (const im of images) imgBytes += Math.floor(String((im && im.dataUrl) || "").length * 0.75);
  if (imgBytes > MAX_IMG_BYTES) return json(res, 413, { ok: false, message: "图片总体积过大（上限 8MB）" });

  /* 3. 每日限额 */
  const date = new Date().toISOString().slice(0, 10);
  const dailyUsed = Number((await kvGet(`day:${userId}:${date}`)) || 0);
  if (dailyUsed >= DAILY_LIMIT) {
    return json(res, 429, { ok: false, code: "DAILY", message: `今日额度已用完（每天 ${DAILY_LIMIT} 题），明天再来，或联系作者升级` });
  }

  /* 4. 总额度（免费 + 额外 - 已用） */
  const used = Number((await kvGet(`used:${userId}`)) || 0);
  const extra = Number((await kvGet(`extra:${userId}`)) || 0);
  const remaining = FREE_QUOTA + extra - used;
  if (remaining <= 0) {
    return json(res, 429, { ok: false, code: "QUOTA", message: "免费额度已用完（10 题）。联系作者即可增加额度" });
  }

  /* 5. 调用 AI —— 成功返回才扣次数 */
  let data;
  try {
    data = await callAI(images, text, subjectList);
  } catch (e) {
    return json(res, 502, { ok: false, message: "AI 调用失败：" + e.message });
  }

  await kvIncr(`used:${userId}`);          // 累计已用（不设过期）
  await kvIncr(`day:${userId}:${date}`, 60 * 60 * 26); // 每日计数（26h 过期）

  const usedAfter = used + 1;
  return json(res, 200, {
    ok: true,
    quota: {
      used: usedAfter, extra, limit: FREE_QUOTA,
      remaining: Math.max(0, FREE_QUOTA + extra - usedAfter),
      dailyUsed: dailyUsed + 1, dailyLimit: DAILY_LIMIT
    },
    data
  });
};

module.exports.config = {
  maxDuration: 60,
  api: { bodyParser: { sizeLimit: "12mb" } }
};

/* ================= 工具 ================= */
function json(res, status, obj) { res.status(status).json(obj); }

function cleanId(s) {
  return String(s || "anon").replace(/[^a-zA-Z0-9_\-]/g, "").slice(0, 64) || "anon";
}

async function kvCmd(args) {
  const r = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(args)
  });
  const j = await r.json();
  if (j.error) throw new Error("KV 错误：" + j.error);
  return j.result;
}

async function kvGet(key) { return kvCmd(["GET", key]); }

async function kvIncr(key, ttlSeconds) {
  const n = Number((await kvCmd(["INCR", key])) || 0);
  if (ttlSeconds && n === 1) await kvCmd(["EXPIRE", key, ttlSeconds]).catch(() => {});
  return n;
}

async function getQuota(userId) {
  const used = Number((await kvGet(`used:${userId}`)) || 0);
  const extra = Number((await kvGet(`extra:${userId}`)) || 0);
  const date = new Date().toISOString().slice(0, 10);
  const dailyUsed = Number((await kvGet(`day:${userId}:${date}`)) || 0);
  return { used, extra, limit: FREE_QUOTA, remaining: Math.max(0, FREE_QUOTA + extra - used), dailyUsed, dailyLimit: DAILY_LIMIT };
}

/* ================= AI 调用 ================= */
function buildSystemPrompt(subjectJson) {
  return `你是一位资深的中英双语教师与错题分析专家，擅长 AP、A-Level、IB、高考等课程体系的教学与命题研究。
你的任务是分析用户上传的错题，并输出规范的 JSON 结果。

学科列表（格式：体系/学科）：
${subjectJson}

要求：
1. 仔细阅读每一张题目图片与附加文字，完整、准确地理解题目（注意识别图中的公式、符号、选项与数字，不要漏看）。
2. 从学科列表中选择一个最匹配的学科，输出其完整标识（如 "AP/AP微积分"、"高考/数学"）；若无法判断则输出 "未分类"。
3. 严格按如下 JSON 结构输出，键名完全一致，不要输出 JSON 以外的任何内容，不要使用代码块包裹：
{
  "subject": "学科标识",
  "knowledge_points": "该题考察的知识点（分条列出，指出对应章节/概念，并说明常见考法）",
  "solution": "正确解答（步骤完整、推导严谨；数学公式一律用 LaTeX，行内用 $...$，独立公式用 $$...$$）",
  "error_analysis": "学生做错这道题的常见原因分析（结合易错点，给出具体误区与防范建议）",
  "practice_question": "一道同类训练题（难度与原题相当，题型相似；公式用 LaTeX）",
  "practice_answer": "训练题的答案与简要解析"
}

内容语言与题目一致：题目是中文就用中文作答，题目是英文就用英文作答；混合时以主要语言为准。解答要详细到学生能看懂每一步推导。`;
}

function buildUserText(text, imgCount, subjectJson) {
  const t = (text || "").trim();
  return `这是一道学生做错的题目，共包含 ${imgCount} 张图片。请结合图片内容完成分析。
${t ? `题目附加文字如下（可能为题目原文或补充说明）：\n"""\n${t}\n"""\n` : ""}
请严格按照系统要求输出 JSON。学科标识必须从以下列表中选取其一：${subjectJson}`;
}

async function callAI(images, text, subjectList) {
  const subjectJson = JSON.stringify(subjectList.map(s => s && s.label).filter(Boolean));
  const systemPrompt = buildSystemPrompt(subjectJson);
  const userText = buildUserText(text, images.length, subjectJson);
  const raw = await callGemini(images, systemPrompt, userText);
  return parseAnalysis(raw);
}

async function callGemini(images, systemPrompt, userText) {
  if (!GEMINI_KEY) throw new Error("服务端未配置 GEMINI_API_KEY");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`;
  const parts = images.map(im => ({
    inlineData: { mimeType: (im && im.mime) || "image/jpeg", data: String(im && im.dataUrl || "").split(",")[1] || "" }
  })).concat([{ text: userText }]);
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      systemInstruction: { parts: [{ text: systemPrompt }] },
      generationConfig: { temperature: 0.2, maxOutputTokens: 8192 }
    })
  });
  const j = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}：${(j.error && j.error.message) || "未知错误"}`);
  const textOut = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).map(p => p.text || "").join("");
  if (!textOut) throw new Error("Gemini 未返回内容（可能被安全策略拦截）");
  return textOut;
}

function parseAnalysis(raw) {
  let txt = String(raw || "").trim();
  const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) txt = fence[1].trim();
  const s = txt.indexOf("{");
  const e = txt.lastIndexOf("}");
  let obj = null;
  if (s >= 0 && e > s) {
    try { obj = JSON.parse(txt.slice(s, e + 1)); } catch (err) { obj = null; }
  }
  if (!obj) {
    obj = {};
    const grab = (keys, fallback) => {
      for (const k of keys) {
        const m = txt.match(new RegExp(`["']?${k}["']?\\s*[:：]\\s*["']([\\s\\S]*?)["']`, "i"));
        if (m) return m[1].trim();
      }
      return fallback || "";
    };
    obj.subject = grab(["subject"]);
    obj.knowledge_points = grab(["knowledge_points", "knowledgePoints"]);
    obj.solution = grab(["solution"]);
    obj.error_analysis = grab(["error_analysis", "errorAnalysis"]);
    obj.practice_question = grab(["practice_question", "practiceQuestion"]);
    obj.practice_answer = grab(["practice_answer", "practiceAnswer"]);
  }
  const str = v => (v === undefined || v === null ? "" : String(v).trim());
  return {
    subject: str(obj.subject),
    knowledge_points: str(obj.knowledge_points || obj.knowledgePoints),
    solution: str(obj.solution),
    error_analysis: str(obj.error_analysis || obj.errorAnalysis),
    practice_question: str(obj.practice_question || obj.practiceQuestion),
    practice_answer: str(obj.practice_answer || obj.practiceAnswer || obj.answer)
  };
}
