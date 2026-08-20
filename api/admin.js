/* ============ 错题收集器 · 管理员接口（私有，口令保护） ============
 * 用途：作者自己给用户增加额度 / 查询额度
 * 调用方式（浏览器地址栏或 curl）：
 *   GET https://你的域名/api/admin?action=quota&userId=xxx       查询某用户额度
 *   GET https://你的域名/api/admin?action=grant&userId=xxx&amount=20  给某用户 +20 题
 * 鉴权：请求头 x-admin-token: <ADMIN_TOKEN>（Vercel 环境变量里设置）
 */
"use strict";

const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL || "";
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";
const FREE_QUOTA = Number(process.env.FREE_QUOTA || 10);
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT || 3);

module.exports = async function handler(req, res) {
  if (!ADMIN_TOKEN || req.headers["x-admin-token"] !== ADMIN_TOKEN) {
    return res.status(403).json({ ok: false, message: "未授权" });
  }
  const url = new URL(req.url, "http://local");
  const action = url.searchParams.get("action");
  const userId = cleanId(url.searchParams.get("userId"));
  if (!userId || userId === "anon") return res.status(400).json({ ok: false, message: "缺少 userId" });

  try {
    if (action === "quota") {
      return res.status(200).json({ ok: true, quota: await getQuota(userId) });
    }
    if (action === "grant") {
      const amount = Math.max(1, Math.min(100000, Number(url.searchParams.get("amount") || 10)));
      await kvCmd(["INCRBY", `extra:${userId}`, amount]);
      return res.status(200).json({ ok: true, message: `已为 ${userId} 增加 ${amount} 题额度`, quota: await getQuota(userId) });
    }
    return res.status(400).json({ ok: false, message: "未知操作：quota | grant" });
  } catch (e) {
    return res.status(500).json({ ok: false, message: "存储服务错误：" + e.message });
  }
};

module.exports.config = { maxDuration: 10 };

function cleanId(s) {
  return String(s || "").replace(/[^a-zA-Z0-9_\-]/g, "").slice(0, 64) || "";
}

async function kvCmd(args) {
  const r = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(args)
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

async function kvGet(key) { return kvCmd(["GET", key]); }

async function getQuota(userId) {
  const used = Number((await kvGet(`used:${userId}`)) || 0);
  const extra = Number((await kvGet(`extra:${userId}`)) || 0);
  const date = new Date().toISOString().slice(0, 10);
  const dailyUsed = Number((await kvGet(`day:${userId}:${date}`)) || 0);
  return { used, extra, limit: FREE_QUOTA, remaining: Math.max(0, FREE_QUOTA + extra - used), dailyUsed, dailyLimit: DAILY_LIMIT };
}
