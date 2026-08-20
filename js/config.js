/* ============ 错题收集器 · 全局配置与通用工具 ============ */

const APP_CONFIG = {
  version: "2.0.0",
  appName: "我的错题世界",
  // 扁平学科列表（无栏目层级）。用户可在「设置-学科管理」中自由增删改。
  // 注意:顺序即页面展示顺序
  defaultCategories: [
    {
      id: "MY",
      name: "我的错题世界",
      subjects: [
        "数学", "英语", "日语", "中文", "物理",
        "化学", "心理学", "历史", "生物", "经济"
      ]
    }
  ],
  providers: {
    gemini: {
      label: "Gemini",
      defaultModel: "gemini-3.1-flash-lite",
      defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
      desc: "支持图片视觉理解，多图识别效果好、速度快。默认使用 gemini-3.1-flash-lite（支持 gemini-3.1-flash-lite / gemini-3.5-flash-lite 等）。",
      keyHint: "API Key 可在 Google AI Studio 免费申请：https://aistudio.google.com/apikey"
    }
  }
};

/* ---------- 通用工具 ---------- */
const U = {
  esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, c => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
    ));
  },
  /* 返回当前生效的模型名:用户未自定义时,回落为默认模型 */
  effectiveModel(provider = "gemini") {
    const P = APP_CONFIG.providers[provider] || APP_CONFIG.providers.gemini;
    if (!P) return "gemini-3.1-flash-lite";
    const v = (localStorage.getItem("wb_gemini_model") || "").trim();
    if (!v) return P.defaultModel;
    return v;
  },
  p2(n) { return String(n).padStart(2, "0"); },
  fmtTime(t) {
    const d = new Date(t);
    return `${d.getFullYear()}-${U.p2(d.getMonth() + 1)}-${U.p2(d.getDate())} ${U.p2(d.getHours())}:${U.p2(d.getMinutes())}`;
  },
  fmtDate(t) {
    const d = new Date(t);
    return `${d.getFullYear()}-${U.p2(d.getMonth() + 1)}-${U.p2(d.getDate())}`;
  },
  fmtDateCompact(t) { return U.fmtDate(t).replace(/-/g, ""); },
  trimSlash(s) { return String(s || "").replace(/\/+$/, ""); },
  sanitize(name) { return String(name || "").replace(/[\\/:*?"<>|]/g, "-").trim(); }
};
