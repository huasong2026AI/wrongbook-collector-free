/* ============ 错题收集器 · 前端交互 ============ */

/* ---------- 全局状态 ---------- */
const state = {
  tab: "collect",
  pendingImages: [],        // 待分析图片 [{name, mime, dataUrl}]
  pendingText: "",
  currentQ: null,           // 最近一次分析/保存的题目
  currentImages: [],
  view: { categoryId: null, subjectId: null },  // 错题本当前选中
  openCat: null,  // 学科目录默认全部折叠，渲染时若已选中学科会自动展开
  filter: ""
};
const stepState = ["", "", ""];
const STEP_NAMES = ["读取图片并压缩", "调用 AI：识别学科 + 生成四部分解析", "保存到错题本"];

/* ---------- 轻量工具 ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

let toastTimer = null;
function toast(msg, type = "ok", ms = 2600) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = "show " + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ""; }, ms);
}

/* 题目内容指纹：用于导入时自动识别"同一道题"，防止重复收录。
   基于 标题 + 原题文字 + 知识点 + 解答 生成稳定签名 */
function questionSig(q) {
  const s = [
    (q.title || "").trim(),
    (q.text || "").trim(),
    (q.fields && q.fields.knowledgePoints || "").trim(),
    (q.fields && q.fields.solution || "").trim()
  ].join("|").replace(/\s+/g, "");
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
  return "s" + h;
}

/* ---------- Markdown 渲染（marked + KaTeX，加载失败则降级） ---------- */
function mdToHtml(md) {
  let safe = String(md || "").replace(/<script[\s\S]*?<\/script>/gi, "");
  // 提取并保护数学公式 ($$...$$ 与 $...$)，避免 marked 将公式内的 _ 或 * 误解析为 markdown 强调斜体
  const mathBlocks = [];
  safe = safe.replace(/\$\$([\s\S]+?)\$\$/g, (match) => {
    mathBlocks.push(match);
    return `@@MATH_BLOCK_${mathBlocks.length - 1}@@`;
  });
  safe = safe.replace(/\$([^\$\n\r]+?)\$/g, (match) => {
    mathBlocks.push(match);
    return `@@MATH_BLOCK_${mathBlocks.length - 1}@@`;
  });

  let html = "";
  if (typeof marked !== "undefined") {
    try {
      html = marked.parse(safe);
    } catch (e) {
      html = "<pre class='md-fallback'>" + U.esc(safe) + "</pre>";
    }
  } else {
    html = "<pre class='md-fallback'>" + U.esc(safe) + "</pre>";
  }

  // 还原数学公式
  html = html.replace(/@@MATH_BLOCK_(\d+)@@/g, (match, idx) => {
    return mathBlocks[Number(idx)] || match;
  });

  return html;
}
function applyMath(container) {
  if (window.renderMathInElement) {
    try {
      renderMathInElement(container, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
          { left: "\\[", right: "\\]", display: true },
          { left: "\\(", right: "\\)", display: false }
        ],
        throwOnError: false
      });
    } catch (e) { /* ignore */ }
  }
}
function renderMdInto(el, md) {
  el.innerHTML = mdToHtml(md);
  applyMath(el);
}

/* ---------- 弹窗 ---------- */
function openModal(html) {
  $("#modalRoot").innerHTML = `<div class="modal-mask"><div class="modal">${html}</div></div>`;
}
function closeModal() { $("#modalRoot").innerHTML = ""; }
function confirmDialog(title, msg, onOk, okLabel = "确定") {
  openModal(`
    <div class="modal-head"><h3>${U.esc(title)}</h3><button class="modal-x" data-close>✕</button></div>
    <div class="modal-body"><p style="line-height:1.9">${msg}</p></div>
    <div class="modal-foot">
      <button class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-danger" id="confirmOk">${U.esc(okLabel)}</button>
    </div>`);
  $("#confirmOk").onclick = () => { closeModal(); onOk(); };
}

/* ================= 初始化 ================= */
function init() {
  Store.load();
  DB.open().catch(() => { /* IndexedDB 不可用时仅提示，不影响文本功能 */ });
  // 若已有选中学科，自动展开其栏目；否则保持全部折叠
  state.openCat = state.view.categoryId || null;
  buildCatTabs();
  buildModelSelect();
  renderTree();
  renderBook();
  renderSettings();
  bindEvents();
  updateBookCounts();
}

/* ================= 顶部 Tab ================= */
function showTab(tab) {
  state.tab = tab;
  $$("#mainTabs .tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  $$(".tab-pane").forEach(p => p.classList.toggle("active", p.id === "tab-" + tab));
  if (tab === "settings") renderSettings();
  if (tab === "book") { renderTree(); renderBook(); }
}

/* ================= 收集页 ================= */
function buildCatTabs() {
  // 「我的错题世界」为扁平学科模型，无栏目层级：直接构建学科下拉
  buildSubjectSelect();
}

function buildSubjectSelect() {
  const cid = (Store.data.categories[0] || {}).id;
  const cat = Store.getCategory(cid);
  const sel = $("#subjectSelect");
  sel.innerHTML = `<option value="auto">🤖 自动识别（推荐）</option>` +
    (cat ? cat.subjects.map(s => `<option value="${s.id}">${U.esc(s.name)}</option>`).join("") : "");
}

function buildModelSelect() {
  const el = $("#modelSelect");
  if (!el) return;
  if (isProxyMode()) {
    const field = $("#modelField");
    if (field) {
      field.innerHTML = `<label class="field-label">AI 服务（作者提供，无需 Key）</label>
        <div id="quotaBadge" class="quota-badge">额度：查询中…</div>
        <p class="hint">免费额度用完后可联系作者升级。你的用户ID：<code>${U.esc(getUserId())}</code></p>`;
      refreshQuotaBadge();
    }
    return;
  }
  const cur = U.effectiveModel("gemini");
  const options = ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-1.5-flash", "gemini-2.0-flash"];
  if (!options.includes(cur)) options.unshift(cur);
  el.innerHTML = options.map(m =>
    `<option value="${U.esc(m)}" ${m === cur ? "selected" : ""}>Gemini（${U.esc(m)}）</option>`
  ).join("");
  updateModelHint();
}

async function refreshQuotaBadge() {
  const el = $("#quotaBadge");
  if (!el) return;
  const q = await fetchQuota();
  if (!q) { el.textContent = "额度信息暂不可用"; return; }
  el.textContent = `剩余 ${q.remaining} 题 · 今日已用 ${q.dailyUsed}/${q.dailyLimit}`;
}
function updateModelHint() {
  const p = APP_CONFIG.providers.gemini;
  if (p && $("#modelHint")) $("#modelHint").textContent = p.desc;
}

function getChosenSubject() {
  const val = $("#subjectSelect").value;
  if (val === "auto") return null;
  const cid = (Store.data.categories[0] || {}).id;
  return { categoryId: cid, subjectId: val, name: Store.subjName(cid, val), categoryName: Store.catName(cid), label: `${Store.subjName(cid, val)}` };
}

function fallbackSubject() {
  // 不再创建「未分类」：AI 识别失败时回落到第一个学科（默认数学），之后可手动移动
  const cat = Store.data.categories[0];
  const sub = cat && cat.subjects[0];
  return sub ? { categoryId: cat.id, subjectId: sub.id } : null;
}

async function handleFiles(files) {
  const imgs = [...files].filter(f => /^image\//.test(f.type));
  if (!imgs.length) { toast("请选择图片文件", "error"); return; }
  if (state.pendingImages.length + imgs.length > 8) {
    toast("单道题最多 8 张图片", "error");
    while (state.pendingImages.length + imgs.length > 8) imgs.pop();
  }
  toast("正在压缩图片…", "ok");
  for (const f of imgs) {
    try {
      const im = await compressImage(f);
      state.pendingImages.push(im);
    } catch (e) {
      toast("图片处理失败：" + e.message, "error");
    }
  }
  renderThumbs();
}

function renderThumbs() {
  const el = $("#pendingThumbs");
  el.innerHTML = state.pendingImages.map((im, i) => `
    <div class="thumb">
      <img src="${im.dataUrl}" alt="" />
      <div class="thumb-tools">
        <button class="thumb-tool" data-rot="-1" data-i="${i}" title="左旋 90°">↺</button>
        <button class="thumb-tool" data-rot="1" data-i="${i}" title="右旋 90°">↻</button>
      </div>
      <button class="thumb-x" data-i="${i}" title="移除">✕</button>
    </div>`).join("");
  el.querySelectorAll(".thumb-x").forEach(b => b.addEventListener("click", () => {
    state.pendingImages.splice(Number(b.dataset.i), 1);
    renderThumbs();
  }));
  el.querySelectorAll(".thumb-tool").forEach(b => b.addEventListener("click", async () => {
    const i = Number(b.dataset.i);
    const dir = Number(b.dataset.rot);
    const img = state.pendingImages[i];
    if (!img) return;
    state.pendingImages[i] = await rotateImage(img, dir);
    renderThumbs();
  }));
}

/* ---------- 步骤显示 ---------- */
const stepErrors = ["", "", ""];

function showSteps() {
  $("#steps").classList.remove("hidden");
  stepState[0] = stepState[1] = stepState[2] = "";
  stepErrors[0] = stepErrors[1] = stepErrors[2] = "";
  renderSteps();
}
function setStep(i, st, errMsg) {
  stepState[i] = st;
  stepErrors[i] = st === "fail" ? (errMsg || stepErrors[i] || "未知错误") : "";
  renderSteps();
}
function renderSteps() {
  $("#steps").innerHTML = STEP_NAMES.map((n, i) => {
    const st = stepState[i] || "";
    const icon = st === "done" ? "✅" : st === "run" ? "⏳" : st === "fail" ? "❌" : "○";
    const err = st === "fail" && stepErrors[i]
      ? `<div class="step-err">${U.esc(stepErrors[i])}</div><div class="step-hint">💡 常见原因：① 未填 API Key；② Key 无效或额度用尽；③ 模型名写错；④ 国内网络访问 Google 服务被拦截（可改用 DeepSeek）。可在「设置」里点「🔌 测试连接」验证。</div>`
      : "";
    return `<div class="step ${st}"><span class="step-ic">${icon}</span><span>${n}</span>${err}</div>`;
  }).join("");
}

/* ---------- 分析流程 ---------- */
function setBusy(b) {
  const btn = $("#btnAnalyze");
  btn.disabled = b;
  btn.textContent = b ? "⏳ 分析中…（请稍候）" : "🚀 开始分析";
}

async function onAnalyze({ regen = false } = {}) {
  const proxy = isProxyMode();
  let cfg = null;
  if (!proxy) {
    cfg = getAIConfig();
    if (!cfg.ok) { toast(cfg.message, "error", 4200); showTab("settings"); return; }
  }
  const hasImg = state.pendingImages.length > 0;
  const hasText = state.pendingText.trim().length > 0;
  if (!hasImg && !hasText) { toast("请先上传题目图片，或输入题目文字", "error"); return; }

  setBusy(true);
  showSteps();
  try {
    setStep(0, "done");
    setStep(1, "run");
    const subjectList = buildSubjectList();
    let res;
    if (proxy) {
      res = await analyzeViaProxy({ images: state.pendingImages, text: state.pendingText, subjectList });
      refreshQuotaBadge();
    } else {
      res = await analyzeQuestion({
        apiKey: cfg.apiKey, model: cfg.model, baseUrl: cfg.baseUrl,
        images: state.pendingImages, text: state.pendingText, subjectList
      });
    }
    setStep(1, "done");

    // 若核心内容为空,提示用户查看原始输出并手动编辑
    if (!res.knowledge_points && !res.solution && !res.error_analysis) {
      toast("AI 返回内容未能自动解析,原始输出已保留,可点击「✏️ 编辑」手动整理", "error", 6500);
    }

    let matched = matchSubject(res.subject, subjectList);
    if (!matched) matched = getChosenSubject();
    let categoryId, subjectId;
    if (matched) { categoryId = matched.categoryId; subjectId = matched.subjectId; }
    else { const fb = fallbackSubject(); categoryId = fb.categoryId; subjectId = fb.subjectId; }

    const fields = {
      knowledgePoints: res.knowledge_points,
      questionExplanation: res.question_explanation,
      solution: res.solution,
      errorAnalysis: res.error_analysis,
      practiceQuestion: res.practice_question,
      practiceAnswer: res.practice_answer
    };
    const modelTag = proxy ? "代理(gemini)" : `gemini/${cfg.model}`;

    if (regen && state.currentQ) {
      Store.updateQuestion(state.currentQ.id, { categoryId, subjectId, fields, model: modelTag });
      state.currentQ = Store.getQuestion(state.currentQ.id);
    } else {
      const q = Store.createQuestion({
        categoryId, subjectId,
        text: state.pendingText.trim(),
        imageCount: state.pendingImages.length,
        imageNames: state.pendingImages.map(im => im.name),
        fields, model: modelTag
      });
      await DB.putImages(q.id, state.pendingImages);
      state.currentQ = q;
    }
    state.currentImages = state.pendingImages.slice();
    setStep(2, "done");

    renderResult();
    renderTree();
    toast(`✅ 已保存到「${Store.subjName(categoryId, subjectId)}」`);
  } catch (err) {
    const msg = String(err && err.message || err);
    setStep(1, "fail", msg);
    if (err && err.code === "QUOTA") {
      refreshQuotaBadge();
      toast("额度不足：" + msg, "error", 6000);
    } else if (err && err.code === "DAILY") {
      refreshQuotaBadge();
      toast(msg, "error", 6000);
    } else {
      const isNet = /网络请求失败|Failed to fetch|load failed|ERR_/i.test(msg);
      toast("分析失败：" + msg + (isNet ? "（请在 Chrome/Edge 独立浏览器中打开,或检查网络）" : ""), "error", 6200);
    }
  } finally {
    setBusy(false);
  }
}

/* ---------- 结果展示 ---------- */
function renderOriginalSection() {
  const q = state.currentQ;
  if (!q) return;
  const titleInput = $("#resTitle");
  if (titleInput) titleInput.value = (q.title || "").trim();
  const expEl = $("#resQuestionExplanation");
  if (expEl) {
    const expText = (q.fields && q.fields.questionExplanation && q.fields.questionExplanation.trim())
      || (q.text && q.text.trim())
      || "（暂无中文解释）";
    renderMdInto(expEl, expText);
  }
  const textEl = $("#resOriginalText");
  const textWrap = $("#resOriginalTextWrap");
  if (textEl && textWrap) {
    if (q.text && q.text.trim()) {
      textEl.textContent = q.text.trim();
      textWrap.classList.remove("hidden");
    } else {
      textWrap.classList.add("hidden");
    }
  }
  const imgsEl = $("#resOriginalImgs");
  if (imgsEl) {
    imgsEl.innerHTML = (state.currentImages || []).map((im, i) =>
      `<img src="${im.dataUrl}" alt="原题图片 ${i + 1}" data-zoom="${im.dataUrl}" title="点击放大" />`
    ).join("");
  }
}

function renderResult() {
  const q = state.currentQ;
  if (!q) return;
  $("#resultPanel").classList.remove("hidden");
  $("#resBadge").textContent = `${Store.subjName(q.categoryId, q.subjectId)}`;

  const catSel = $("#resCatSelect");
  catSel.innerHTML = Store.data.categories.map(c =>
    `<option value="${c.id}" ${c.id === q.categoryId ? "selected" : ""}>${U.esc(c.name)}</option>`
  ).join("");
  fillResSubjectSelect();
  $("#resModel").textContent = "模型：" + (q.model || "—");

  renderOriginalSection();
  renderMdInto($("#resKP"), q.fields.knowledgePoints);
  renderMdInto($("#resSol"), q.fields.solution);
  renderMdInto($("#resErr"), q.fields.errorAnalysis);
  renderMdInto($("#resPrac"), q.fields.practiceQuestion);
  renderMdInto($("#resPracAns"), q.fields.practiceAnswer);

  $("#resultPanel").scrollIntoView({ behavior: "smooth", block: "start" });
}

function fillResSubjectSelect() {
  const q = state.currentQ;
  if (!q) return;
  const cat = Store.getCategory($("#resCatSelect").value);
  $("#resSubjectSelect").innerHTML = (cat ? cat.subjects : []).map(s =>
    `<option value="${s.id}" ${q.subjectId === s.id ? "selected" : ""}>${U.esc(s.name)}</option>`
  ).join("");
}

function applyResultSubjectChange() {
  const q = state.currentQ;
  if (!q) return;
  const categoryId = $("#resCatSelect").value;
  const subjectId = $("#resSubjectSelect").value;
  if (!categoryId || !subjectId) return;
  Store.updateQuestion(q.id, { categoryId, subjectId });
  state.currentQ = Store.getQuestion(q.id);
  $("#resBadge").textContent = `${Store.subjName(categoryId, subjectId)}`;
  renderTree();
  toast(`已移动到「${Store.subjName(categoryId, subjectId)}」`);
}

function clearCollect() {
  state.pendingImages = [];
  state.pendingText = "";
  state.currentQ = null;
  state.currentImages = [];
  $("#pendingText").value = "";
  $("#pendingThumbs").innerHTML = "";
  $("#resultPanel").classList.add("hidden");
  $("#steps").classList.add("hidden");
}

/* ================= 错题本 ================= */
function renderTree() {
  const el = $("#bookTree");
  if (!el) return;
  const cat = Store.data.categories[0];
  if (!cat) { el.innerHTML = ""; return; }
  // 扁平学科列表：按错题数量倒序（有错题的排前面）
  const sorted = cat.subjects.slice().sort((a, b) => Store.countBySubject(cat.id, b.id) - Store.countBySubject(cat.id, a.id));
  el.innerHTML = sorted.map(s => {
    const n = Store.countBySubject(cat.id, s.id);
    const sel = state.view.categoryId === cat.id && state.view.subjectId === s.id;
    return `<div class="tree-sub ${sel ? "sel" : ""}" data-sub="${s.id}">
      <span class="tree-sub-name">${U.esc(s.name)}</span>
      <span class="tree-count">${n}</span>
    </div>`;
  }).join("") + `<button class="tree-add-row" id="treeAdd">➕ 添加学科</button>`;

  el.querySelectorAll(".tree-sub").forEach(s => s.addEventListener("click", (e) => {
    state.view = { categoryId: cat.id, subjectId: s.dataset.sub };
    renderTree(); renderBook();
  }));
  const addBtn = $("#treeAdd");
  if (addBtn) addBtn.addEventListener("click", () => openAddSubjectModal(cat.id));
}

function updateBookCounts() { /* 计数随 renderTree 更新 */ }

function renderBook() {
  // 右侧：宇宙图谱（常驻显示）
  renderGraph($("#bookGraph"));

  const { categoryId, subjectId } = state.view;
  if (!categoryId || !subjectId) {
    $("#bookEmpty").classList.remove("hidden");
    $("#bookHead").classList.add("hidden");
    $("#bookList").innerHTML = "";
    return;
  }
  $("#bookEmpty").classList.add("hidden");
  $("#bookHead").classList.remove("hidden");
  $("#bookTitle").textContent = `${Store.subjName(categoryId, subjectId)}`;

  const qs = Store.getQuestions(categoryId, subjectId);
  const kw = state.filter.trim().toLowerCase();
  const filtered = kw
    ? qs.filter(q => (q.title || "").toLowerCase().includes(kw) || (q.text || "").toLowerCase().includes(kw) || Object.values(q.fields).join(" ").toLowerCase().includes(kw))
    : qs;

  $("#bookMeta").textContent = `共 ${qs.length} 道错题${kw ? `，筛出 ${filtered.length} 道` : ""}`;

  if (!filtered.length) {
    $("#bookList").innerHTML = `<div class="empty-state">${kw ? "没有匹配的错题" : "该学科还没有错题，去「📥 收集错题」上传吧"}</div>`;
    return;
  }

  $("#bookList").innerHTML = filtered.map(q => `
    <div class="q-card" data-qid="${q.id}">
      <div class="q-thumb">📷</div>
      <div class="q-info">
        <div class="q-top">
          <span class="q-date">${U.fmtTime(q.createdAt)}</span>
        </div>
        <div class="q-title">${U.esc((q.title && q.title.trim()) || snippet(q))}</div>
      </div>
      <div class="q-actions">
        <button class="btn btn-ghost btn-sm" data-view="${q.id}" title="查看">👁</button>
        <button class="btn btn-ghost btn-sm" data-exp="${q.id}" title="导出 MD">📄</button>
        <button class="btn btn-ghost btn-sm danger" data-delq="${q.id}" title="删除">✕</button>
      </div>
    </div>`).join("");

  $$("#bookList .q-card").forEach(card => {
    const qid = card.dataset.qid;
    DB.getImages(qid).then(imgs => {
      if (imgs && imgs[0]) {
        const t = card.querySelector(".q-thumb");
        t.innerHTML = `<img src="${imgs[0].dataUrl}" alt="" data-zoom="${imgs[0].dataUrl}" title="点击放大" />`;
      }
    }).catch(() => {});
    card.addEventListener("click", (e) => {
      const t = e.target.closest("[data-view],[data-exp],[data-delq]");
      if (t && t.dataset.view) openDetailModal(Store.getQuestion(t.dataset.view));
      else if (t && t.dataset.exp) onExportQuestion(t.dataset.exp);
      else if (t && t.dataset.delq) onDeleteQuestion(t.dataset.delq);
      else if (!t) openDetailModal(Store.getQuestion(qid));
    });
  });
}

function snippet(q) {
  if (q.title && q.title.trim()) return q.title.trim();
  const t = (q.text || "").trim();
  const exp = (q.fields && q.fields.questionExplanation || "").trim();
  const kp = (q.fields && q.fields.knowledgePoints || "").replace(/\s+/g, " ").trim();
  const base = t || exp || kp || "（图片题目，点击查看）";
  return base.length > 90 ? base.slice(0, 90) + "…" : base;
}

const GRAPH_STOP = new Set(("的 了 在 是 我 你 他 她 它 有 和 与 及 就 不 人 都 一 一个 上 也 很 到 说 要 去 会 着 没 看 好 这 那 其 之 于 所 而 但 并 又 还 或 被 把 让 从 对 为 中 里 外 后 前 时 年 月 日 等 因为 所以 如果 但是 可以 这个 那个 什么 怎么 多少 请问 已知 求 求解 计算 求值 填空 选择 判断 题目 答案 选项 下列 正确 错误 关于 如图 所示 其中 若 则 且 即 设 一个 一种 表示 属于 存在 使得 满足 分别 大于 小于 等于 请 用 出 写 说明 证明 判断 请问 如图 图像 图象".split(/\s+/)));

function extractKeywords(q) {
  const text = `${q.title || ""} ${q.text || ""} ${q.fields.questionExplanation || ""} ${q.fields.knowledgePoints || ""} ${q.fields.solution || ""} ${q.fields.errorAnalysis || ""}`;
  const tokens = text.split(/[^\p{L}\p{N}]+/u).filter(t => {
    if (!t) return false;
    if (GRAPH_STOP.has(t)) return false;
    const isCJK = /[\u4e00-\u9fff]/.test(t);
    return isCJK ? t.length >= 2 : t.length >= 3;
  });
  const freq = {};
  tokens.forEach(t => { freq[t] = (freq[t] || 0) + 1; });
  return Object.keys(freq).slice(0, 40);
}

/* ================= 知识图谱（宇宙视图：恒星—行星—卫星） ================= */
const GRAPH_CAT_COLORS = {
  GAOKAO: "#ff4d4f",  // 恒星统一红色
  AP: "#ff4d4f",
  ALEVEL: "#ff4d4f",
  IB: "#ff4d4f"
};
function catColor(id) { return "#ff4d4f"; }

const PLANET_R_MIN = 100;  // 最近行星轨道半径（基础值，按容器尺寸+错题数延生）
let   PLANET_R_MAX = 330;  // 最远行星轨道半径（动态：错题多时延生）
const MAX_RINGS = 3;       // 卫星光环：最多层数（超过自动隐藏）
const RING_GAP = 16;       // 光环层间距
const RING_SPACING = 9;    // 环内卫星最小间距（弧长）
let activeCosmicStop = null; // 全局 RAF 清理句柄，避免图表重绘时循环累加

function navigateFromGraph(catId, subId) {
  state.view = { categoryId: catId, subjectId: subId };
  state.openCat = catId;
  showTab("book");
  renderTree();
  renderBook();
  if (subId) toast(`已跳转到 ${Store.subjName(catId, subId)}`);
  else toast("已回到我的错题世界");
}

function buildCosmicData(container) {
  const categories = Store.data.categories;
  if (!categories.length) return null;
  const cat = categories[0];

  // 视口自适应：宽固定 1180，高 = 宽 × (容器高/容器宽)，让 SVG 始终铺满右侧
  const rect = (container && container.parentElement ? container.parentElement.getBoundingClientRect() : { width: 800, height: 500 });
  const clientW = Math.max(400, rect.width);
  const clientH = Math.max(280, rect.height);
  const W = 1180;
  const H = Math.max(420, Math.min(1600, Math.round(W * (clientH / clientW))));
  const cy = H / 2, cx = W / 2;

  // 行星轨道固定（不再随题数膨胀，避免行星飞出画布）；
  // 卫星按"光环分层"延生：最多 3 环，每环 10 颗，超出自动隐藏

  const bgStars = [];
  for (let i = 0; i < 240; i++) {
    bgStars.push({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.7 + 0.4, a: Math.random() * 0.4 + 0.6, delay: Math.random() * 5 });
  }

  const nodes = []; const catNodes = {}; const subNodes = {}; const subById = {};
  // 恒星 = 「我」：明亮红色，可自由拖动（拖动时行星连线先拉长，随后行星弹性靠拢）
  const star = { type: "cat", id: cat.id, ref: cat, label: "我", color: "#ff4056", x: cx, y: cy, vx: 0, vy: 0, homeX: cx, homeY: cy, mass: 12 };
  nodes.push(star); catNodes[cat.id] = star;

  /* 太阳系式布局：行星全部明亮蓝色，由内向外轨道递增；
     有错题的学科：大行星、全亮；没有错题的学科：稍小一点但仍明亮 */
  const subs = cat.subjects;
  const n = subs.length;
  subs.forEach((s, j) => {
    const qCount = Store.countBySubject(cat.id, s.id);
    const hasQ = qCount > 0;
    const R = PLANET_R_MIN + (PLANET_R_MAX - PLANET_R_MIN) * (n > 1 ? j / (n - 1) : 0) + (Math.random() - 0.5) * 12;
    const ang = (j / Math.max(n, 1)) * Math.PI * 2 - Math.PI / 2 + (Math.random() - 0.5) * 0.1;
    const offX = R * Math.cos(ang);
    const offY = R * Math.sin(ang);
    const x = star.x + offX;
    const y = star.y + offY;
    const size = hasQ ? (10 + (R - PLANET_R_MIN) / (PLANET_R_MAX - PLANET_R_MIN) * 8) * 1.3 : 7 * 1.3;
    const n2 = { type: "sub", id: s.id, parentCatId: cat.id, ref: s, label: s.name, color: "#4d8dff", x, y, vx: 0, vy: 0, homeOffX: offX, homeOffY: offY, mass: hasQ ? 4 : 2, orbit: ang, orbitRadius: R, orbitSpeed: (0.015 / Math.sqrt(R)) * (0.85 + Math.random() * 0.3), size, hasQ };
    nodes.push(n2); subNodes[cat.id + "|" + s.id] = n2; subById[s.id] = n2;
  });

  const qNodes = [];
  const qById = {};
  cat.subjects.forEach((s) => {
    const sNode = subNodes[cat.id + "|" + s.id];
    const qs = Store.getQuestions(cat.id, s.id);
    const qTotal = qs.length;
    // 每层光环容量按周长计算：外层环大 → 能容纳更多卫星（固定最小间距）
    const base = (sNode.size || 10) * 2.2;
    const caps = [0, 1, 2].map(k => Math.max(3, Math.floor(2 * Math.PI * (base + k * RING_GAP) / RING_SPACING)));
    const maxVisible = caps[0] + caps[1] + caps[2];
    sNode.maxVisible = maxVisible; // 供行星 hover 提示计算隐藏数
    let ringIdx = 0, ringPos = 0;
    qs.forEach((q, idx) => {
      while (ringIdx < MAX_RINGS && ringPos >= caps[ringIdx]) { ringIdx++; ringPos = 0; }
      if (ringIdx >= MAX_RINGS) return;   // 超过 3 环自动隐藏
      const layer = ringIdx;
      const RQ = base + layer * RING_GAP + (Math.random() - 0.5) * 5;
      const ang = (ringPos + 0.5) / caps[layer] * Math.PI * 2 + (Math.random() - 0.5) * 0.12;
      const offX = RQ * Math.cos(ang) + (Math.random() - 0.5) * 5;
      const offY = RQ * Math.sin(ang) + (Math.random() - 0.5) * 5;
      const x = sNode.x + offX;
      const y = sNode.y + offY;
      const labelBase = (q.title && q.title.trim()) || `第${idx + 1}题`;
      // 公转内快外慢：层数越大转得越慢
      const orbitSpeed = 0.0022 - layer * 0.0004;
      const n = { type: "q", id: q.id, parentCatId: cat.id, parentSubId: s.id, ref: q, label: labelBase, color: "#ffd93d", x, y, vx: 0, vy: 0, homeOffX: offX, homeOffY: offY, mass: 1, orbit: ang, orbitRadius: Math.max(RQ, 1), orbitSpeed, layer, hidden: Math.max(0, qTotal - maxVisible) };
      nodes.push(n); qNodes.push(n); qById[q.id] = n;
      ringPos++;
    });
  });

  return { W, H, cx, cy, bgStars, nodes, catNodes, subNodes, subById, qNodes, qById, star, cat };
}

/* 单步力模拟。pinned 为正在拖动的节点 */
function stepCosmic(data, pinned) {
  const { W, H, nodes, catNodes, subNodes } = data;

  /* 环境公转：行星绕恒星、卫星绕行星缓慢绕行 */
  const orbitBoost = pinned ? 2.2 : 1;
  for (const n of nodes) {
    if (n === pinned) continue;
    if (n.type === "sub" || n.type === "q") {
      n.orbit = (n.orbit || 0) + (n.orbitSpeed || 0) * orbitBoost;
      const R = n.orbitRadius || 1;
      n.homeOffX = R * Math.cos(n.orbit);
      n.homeOffY = R * Math.sin(n.orbit);
    }
  }

  /* 锚点弹簧：
     拖动恒星时，弹簧系数 k 设为柔和的 0.022，使得连线先被明显拉长，行星再平滑靠拢；
     未拖动时快速稳定。 */
  const isStarDragging = pinned && pinned.type === "cat";
  const subK = isStarDragging ? 0.022 : 0.038;

  for (const n of nodes) {
    if (n === pinned || n.type === "cat") continue;
    let tx, ty, k;
    if (n.type === "sub") {
      const c = catNodes[n.parentCatId];
      tx = c.x + n.homeOffX;
      ty = c.y + n.homeOffY;
      k = subK;
    } else {
      const s = subNodes[n.parentCatId + "|" + n.parentSubId];
      tx = s.x + n.homeOffX;
      ty = s.y + n.homeOffY;
      k = 0.06;
    }
    n.vx += (tx - n.x) * k;
    n.vy += (ty - n.y) * k;
  }

  /* 引力井：拖动时周围节点产生柔和吸引 */
  if (pinned) {
    for (const n of nodes) {
      if (n === pinned || n.type === "cat") continue;
      const dx = pinned.x - n.x, dy = pinned.y - n.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < 120000 && d2 > 400) {
        const f = 0.003;
        n.vx += dx * f; n.vy += dy * f;
      }
    }
  }

  /* 节点间排斥：仅恒星/行星参与（防止行星重叠）；卫星不参与排斥，
     完全由轨道锚点弹簧控制——卫星在紧凑轨道上持续受排斥正是抖动的根源 */
  for (let i = 0; i < nodes.length; i++) {
    const A = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const B = nodes[j];
      if (A === pinned && B === pinned) continue;
      if (A.type === "cat" && B.type === "cat") continue;
      if (A.type === "q" || B.type === "q") continue;
      let dx = A.x - B.x, dy = A.y - B.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 0.5) d2 = 0.5;
      const d = Math.sqrt(d2);
      const f = (240 * A.mass * B.mass) / d2;
      dx /= d; dy /= d;
      if (A !== pinned && A.type !== "cat") { A.vx += dx * f; A.vy += dy * f; }
      if (B !== pinned && B.type !== "cat") { B.vx -= dx * f; B.vy -= dy * f; }
    }
  }

  /* 积分更新：恒星若未拖动则保持在 home 位置，其余节点阻尼更新 */
  for (const n of nodes) {
    if (n.type === "cat") {
      if (n !== pinned) {
        n.x += (n.homeX - n.x) * 0.08;
        n.y += (n.homeY - n.y) * 0.08;
      }
      continue;
    }
    if (n === pinned) continue;
    n.x += n.vx; n.y += n.vy;
    n.vx *= 0.9; n.vy *= 0.9;
    n.x = Math.max(36, Math.min(W - 36, n.x));
    n.y = Math.max(36, Math.min(H - 36, n.y));
  }
}

function layoutCosmic(data, iterations = 420) {
  for (let i = 0; i < iterations; i++) stepCosmic(data, null);
}

function renderGraph(container, _unused) {
  if (activeCosmicStop) { activeCosmicStop(); activeCosmicStop = null; }

  const data = buildCosmicData(container);
  if (!data) { container.innerHTML = `<div class="empty-state">还没有任何栏目/学科</div>`; return; }
  const { W, H, bgStars, nodes, catNodes, subNodes, subById, qNodes, qById, star } = data;
  layoutCosmic(data);

  const hlKey = (state.view.categoryId && state.view.subjectId) ? (state.view.categoryId + "|" + state.view.subjectId) : null;

  const bgStarsSvg = bgStars.map(s =>
    `<circle class="bg-star" cx="${s.x.toFixed(1)}" cy="${s.y.toFixed(1)}" r="${s.r.toFixed(2)}" style="animation-delay:${s.delay.toFixed(2)}s;opacity:${s.a.toFixed(2)}"/>`
  ).join("");

  const subToCatSvg = Object.values(subNodes).map(s => {
    const c = catNodes[s.parentCatId];
    const op = s.hasQ ? 0.55 : 0.3;
    return `<line data-sub="${s.id}" x1="${c.x.toFixed(1)}" y1="${c.y.toFixed(1)}" x2="${s.x.toFixed(1)}" y2="${s.y.toFixed(1)}" stroke="${s.color}" stroke-width="1.3" stroke-opacity="${op}" />`;
  }).join("");

  const qToSubSvg = qNodes.map(q => {
    const s = subNodes[q.parentCatId + "|" + q.parentSubId];
    return `<line data-q="${q.id}" x1="${s.x.toFixed(1)}" y1="${s.y.toFixed(1)}" x2="${q.x.toFixed(1)}" y2="${q.y.toFixed(1)}" stroke="#ffd93d" stroke-width="0.8" stroke-opacity="0.35" />`;
  }).join("");

  const starSvg = Object.values(catNodes).map(n =>
    `<g class="graph-node graph-cat" data-id="${n.id}" transform="translate(${n.x.toFixed(1)},${n.y.toFixed(1)})" style="cursor:grab">
      <circle class="graph-star-glow" r="24" fill="${n.color}" filter="url(#glow)" opacity="1" />
      <circle r="24" fill="none" stroke="#fff" stroke-opacity="0.75" stroke-width="1.6" />
      <g class="graph-star-spin">
        <circle r="33" fill="none" stroke="rgba(255,120,140,0.7)" stroke-width="1.2" stroke-dasharray="3 8" />
        <line x1="0" y1="-33" x2="0" y2="-27" stroke="rgba(255,160,175,0.8)" stroke-width="2" />
      </g>
      <text class="graph-cat-label" y="46">${U.esc(n.label)}</text>
    </g>`
  ).join("");

  const subSvg = Object.values(subNodes).map(n => {
    const isHL = hlKey === (n.parentCatId + "|" + n.id);
    const hl = isHL ? `<circle class="graph-pulse" r="${(n.size + 6).toFixed(1)}" fill="none" stroke="#fff" stroke-width="2" stroke-opacity="0.9" />` : "";
    const label = n.label.length > 6 ? n.label.slice(0, 6) + "…" : n.label;
    const op = n.hasQ ? 1 : 0.72;
    const qCount = Store.countBySubject(n.parentCatId, n.id);
    const hiddenN = Math.max(0, qCount - (n.maxVisible || 0));
    return `<g class="graph-node graph-sub${isHL ? " hl" : ""}" data-id="${n.id}" transform="translate(${n.x.toFixed(1)},${n.y.toFixed(1)})" style="opacity:${op}">
      <title>${U.esc(n.label)} · 共 ${qCount} 题${hiddenN ? `（超过 3 环，隐藏 ${hiddenN} 题）` : ""}</title>
      ${hl}
      <circle r="${(n.size || 10).toFixed(1)}" fill="${n.color}" filter="url(#glowS)" stroke="#cfe4ff" stroke-width="1.2" />
      <text class="graph-sub-label" y="${(n.size + 14).toFixed(1)}">${U.esc(label)}</text>
    </g>`;
  }).join("");

  const qSvg = qNodes.map(n =>
    `<g class="graph-node graph-q" data-id="${n.id}" transform="translate(${n.x.toFixed(1)},${n.y.toFixed(1)})">
      <circle r="3" fill="${n.color}" filter="url(#glowS)" opacity="1" />
      <title>${U.esc(n.label)}</title>
    </g>`
  ).join("");

  container.innerHTML = `
    <svg class="graph-svg graph-cosmic" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
      <defs>
        <filter id="glow" x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="5" result="b"/>
          <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
        <filter id="glowS" x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="2.4" result="b"/>
          <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
        <filter id="nebBlur" x="-120%" y="-120%" width="340%" height="340%">
          <feGaussianBlur stdDeviation="55"/>
        </filter>
        <radialGradient id="bgGrad" cx="50%" cy="50%" r="70%">
          <stop offset="0%" stop-color="#101b36"/>
          <stop offset="55%" stop-color="#0a1226"/>
          <stop offset="100%" stop-color="#050812"/>
        </radialGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#bgGrad)" />
      <g class="graph-nebulae">
        <circle class="nebula" cx="${(W * 0.10).toFixed(0)}" cy="${(H * 0.15).toFixed(0)}" r="200" fill="#5b2a86" opacity="0.5" filter="url(#nebBlur)" style="animation-delay:0s" />
        <circle class="nebula" cx="${(W * 0.92).toFixed(0)}" cy="${(H * 0.20).toFixed(0)}" r="210" fill="#1d4d9f" opacity="0.5" filter="url(#nebBlur)" style="animation-delay:-5s" />
        <circle class="nebula" cx="${(W * 0.85).toFixed(0)}" cy="${(H * 0.88).toFixed(0)}" r="220" fill="#8a2a66" opacity="0.46" filter="url(#nebBlur)" style="animation-delay:-10s" />
        <circle class="nebula" cx="${(W * 0.12).toFixed(0)}" cy="${(H * 0.82).toFixed(0)}" r="200" fill="#0e5f85" opacity="0.46" filter="url(#nebBlur)" style="animation-delay:-15s" />
        <circle class="nebula" cx="${(W * 0.50).toFixed(0)}" cy="${(H * 0.95).toFixed(0)}" r="180" fill="#3d2a7a" opacity="0.4" filter="url(#nebBlur)" style="animation-delay:-20s" />
        <circle class="nebula" cx="${(W * 0.55).toFixed(0)}" cy="${(H * 0.05).toFixed(0)}" r="170" fill="#1d4d9f" opacity="0.4" filter="url(#nebBlur)" style="animation-delay:-25s" />
      </g>
      ${bgStarsSvg}
      ${subToCatSvg}
      ${qToSubSvg}
      ${starSvg}
      ${subSvg}
      ${qSvg}
      <g class="graph-fx"></g>
    </svg>
    <button id="graphSoundBtn" class="graph-sound-btn" title="宇宙回响：开/关">🔊</button>`;

  const svg = container.querySelector(".graph-svg");

  /* 把全部线段/节点坐标按节点数据同步到 SVG */
  function syncPositions() {
    Object.values(catNodes).forEach(n => {
      const el = svg.querySelector(`g.graph-cat[data-id="${n.id}"]`);
      if (el) el.setAttribute("transform", `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`);
    });
    Object.values(subNodes).forEach(n => {
      const el = svg.querySelector(`g.graph-sub[data-id="${n.id}"]`);
      if (el) el.setAttribute("transform", `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`);
    });
    qNodes.forEach(n => {
      const el = svg.querySelector(`g.graph-q[data-id="${n.id}"]`);
      if (el) el.setAttribute("transform", `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`);
    });
    svg.querySelectorAll("line[data-sub]").forEach(l => {
      const s = subById[l.dataset.sub];
      const c = s && catNodes[s.parentCatId];
      if (!s || !c) return;
      l.setAttribute("x1", c.x.toFixed(1)); l.setAttribute("y1", c.y.toFixed(1));
      l.setAttribute("x2", s.x.toFixed(1)); l.setAttribute("y2", s.y.toFixed(1));
      const dist = Math.hypot(s.x - c.x, s.y - c.y);
      const isStretched = dist > (s.orbitRadius || 120) * 1.25;
      l.setAttribute("stroke", isStretched ? "#ffd93d" : "#4d8dff");
      l.setAttribute("stroke-opacity", isStretched ? "0.75" : (s.hasQ ? "0.55" : "0.3"));
      l.setAttribute("stroke-width", isStretched ? "1.8" : "1.3");
    });
    svg.querySelectorAll("line[data-q]").forEach(l => {
      const q = qById[l.dataset.q];
      const s = q && subNodes[q.parentCatId + "|" + q.parentSubId];
      if (!q || !s) return;
      l.setAttribute("x1", s.x.toFixed(1)); l.setAttribute("y1", s.y.toFixed(1));
      l.setAttribute("x2", q.x.toFixed(1)); l.setAttribute("y2", q.y.toFixed(1));
    });
  }

  let pinned = null;
  let rafId = null;
  const fx = [];

  function spawnFx(x, y, color, opts) {
    fx.push({ x, y, vx: (opts && opts.vx) || 0, vy: (opts && opts.vy) || 0, life: 0, maxLife: (opts && opts.maxLife) || 22, r: (opts && opts.r) || 3, type: (opts && opts.type) || "dot", color: color || "#fff" });
    if (fx.length > 140) fx.shift();
  }
  function stepFx() {
    fx.forEach(p => { p.life++; p.x += p.vx; p.y += p.vy; p.vx *= 0.9; p.vy *= 0.9; });
    for (let i = fx.length - 1; i >= 0; i--) if (fx[i].life >= fx[i].maxLife) fx.splice(i, 1);
  }
  function updateFx() {
    const g = svg.querySelector(".graph-fx");
    if (!g) return;
    g.innerHTML = fx.map(p => {
      const age = p.life / p.maxLife;
      if (p.type === "ring") {
        return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(p.r + age * 64).toFixed(1)}" fill="none" stroke="${p.color}" stroke-width="${(2.6 * (1 - age) + 0.3).toFixed(2)}" stroke-opacity="${(1 - age).toFixed(2)}" />`;
      }
      return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(p.r * (1 - age * 0.6)).toFixed(2)}" fill="${p.color}" opacity="${(1 - age).toFixed(2)}" />`;
    }).join("");
  }

  function simLoop() {
    const pane = container.closest(".tab-pane");
    if (!svg.isConnected || !container.isConnected || (pane && !pane.classList.contains("active"))) { rafId = null; return; }
    const steps = pinned ? 3 : 2;
    for (let i = 0; i < steps; i++) stepCosmic(data, pinned);
    syncPositions();
    stepFx();
    if (pinned) {
      // 更长更浓的彗星尾迹：每帧 2 颗，寿命 46 帧，随速度拖出彩色光带
      const tc = ["#ffd93d", "#ffffff", pinned.color || "#7dd3fc"];
      for (let k = 0; k < 2; k++) {
        spawnFx(pinned.x + (Math.random() - 0.5) * 6, pinned.y + (Math.random() - 0.5) * 6, tc[(Math.random() * tc.length) | 0], { vx: (Math.random() - 0.5) * 1.1, vy: (Math.random() - 0.5) * 1.1, maxLife: 46, r: 1.8 + Math.random() * 1.4 });
      }
    }
    updateFx();
    rafId = requestAnimationFrame(simLoop);
  }
  function startSim() { if (!rafId) rafId = requestAnimationFrame(simLoop); }
  function stopSim() { if (rafId) { cancelAnimationFrame(rafId); rafId = null; } }
  activeCosmicStop = stopSim;

  function attachNode(node, onClick) {
    const selector = node.type === "cat" ? `g.graph-cat[data-id="${node.id}"]`
      : node.type === "sub" ? `g.graph-sub[data-id="${node.id}"]`
      : `g.graph-q[data-id="${node.id}"]`;
    const el = svg.querySelector(selector);
    if (!el) return;
    let start = null;
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation(); e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const pt = svg.createSVGPoint();
      pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(ctm.inverse());
      start = { cx: e.clientX, cy: e.clientY, t: Date.now() };
      pinned = node;
      el.dataset.dragging = "1";
      startSim();
    });
    el.addEventListener("pointermove", (e) => {
      if (el.dataset.dragging !== "1" || !start) return;
      e.preventDefault();
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const pt = svg.createSVGPoint();
      pt.x = e.clientX; pt.y = e.clientY;
      const p = pt.matrixTransform(ctm.inverse());
      node.x = Math.max(36, Math.min(W - 36, p.x));
      node.y = Math.max(36, Math.min(H - 36, p.y));
    });
    const endDrag = (e) => {
      if (el.dataset.dragging !== "1" || !start) return;
      el.dataset.dragging = "";
      const dt = Date.now() - start.t;
      const moved = Math.hypot(e.clientX - start.cx, e.clientY - start.cy);
      pinned = null;
      if (moved < 6 && dt < 400) {
        stopSim();
        syncPositions();
        onClick();
        return;
      }
      // 把被拖节点的锚点更新到当前位置，松手后系统自然回弹稳定在新的位置
      if (node.type === "cat") {
        node.homeX = node.x;
        node.homeY = node.y;
      } else if (node.type === "sub") {
        const c = catNodes[node.parentCatId];
        node.homeOffX = node.x - c.x;
        node.homeOffY = node.y - c.y;
      } else {
        const s = subNodes[node.parentCatId + "|" + node.parentSubId];
        node.homeOffX = node.x - s.x;
        node.homeOffY = node.y - s.y;
      }
      // 松手涟漪
      spawnFx(node.x, node.y, node.color || "#fff", { type: "ring", maxLife: 26 });
      startSim();
    };
    el.addEventListener("pointerup", endDrag);
    el.addEventListener("pointercancel", endDrag);
  }

  /* 点击恒星：同步重排行星轨道 */
  function reshufflePlanets() {
    const subs = Object.values(subNodes);
    const n = subs.length;
    const order = subs.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    subs.forEach((s, idx) => {
      const k = order[idx];
      const R = PLANET_R_MIN + (PLANET_R_MAX - PLANET_R_MIN) * (n > 1 ? k / (n - 1) : 0) + (Math.random() - 0.5) * 12;
      const ang = Math.random() * Math.PI * 2;
      s.orbitRadius = R;
      s.orbit = ang;
      s.orbitSpeed = (0.015 / Math.sqrt(R)) * (0.85 + Math.random() * 0.3);
      s.size = s.hasQ ? (10 + (R - PLANET_R_MIN) / (PLANET_R_MAX - PLANET_R_MIN) * 8) * 1.3 : 7 * 1.3;
      s.color = "#4d8dff"; // 行星统一明亮蓝色
      s.homeOffX = R * Math.cos(ang);
      s.homeOffY = R * Math.sin(ang);
      const el = svg.querySelector(`g.graph-sub[data-id="${s.id}"]`);
      if (el) {
        const circle = el.querySelector("circle");
        if (circle) circle.setAttribute("fill", s.color);
      }
      const line = svg.querySelector(`line[data-sub="${s.id}"]`);
      if (line) line.setAttribute("stroke", "#4d8dff");
    });
    for (let i = 0; i < 80; i++) stepCosmic(data, null);
    syncPositions();
    spawnFx(star.x, star.y, star.color, { type: "ring", maxLife: 30 });
    toast("🌠 已重新排布行星轨道");
  }

  /* 恒星：可手动拖动（拖动时行星/卫星弹性跟随），原位点击 = 重排行星 */
  Object.values(catNodes).forEach(n => {
    attachNode(n, reshufflePlanets);
  });
  Object.values(subNodes).forEach(n => {
    attachNode(n, () => navigateFromGraph(n.parentCatId, n.id));
  });
  qNodes.forEach(n => {
    attachNode(n, () => openDetailModal(Store.getQuestion(n.id)));
  });

  /* ===== 宇宙回响：Web Audio 合成太空音（无需音频文件） ===== */
  let audioCtx = null;
  const soundOn = () => localStorage.getItem("wb_sound") !== "off";
  function playCosmicSound(intensity = 1) {
    if (!soundOn()) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      // 低频主音：从 ~220Hz 下滑到 ~70Hz（宇宙轰鸣）
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(200 + Math.random() * 90, now);
      osc.frequency.exponentialRampToValueAtTime(55 + Math.random() * 45, now + 1.0);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.3 * intensity, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.4);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now); osc.stop(now + 1.5);
      // 高音泛音：清脆的星际叮咚
      const osc2 = audioCtx.createOscillator();
      const gain2 = audioCtx.createGain();
      osc2.type = "sine";
      osc2.frequency.setValueAtTime(660 + Math.random() * 440, now);
      gain2.gain.setValueAtTime(0.0001, now);
      gain2.gain.exponentialRampToValueAtTime(0.09 * intensity, now + 0.012);
      gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
      osc2.connect(gain2).connect(audioCtx.destination);
      osc2.start(now); osc2.stop(now + 0.7);
    } catch (e) { /* 声音失败不影响交互 */ }
  }

  // 声音开关按钮
  const sndBtn = $("#graphSoundBtn");
  if (sndBtn) {
    sndBtn.textContent = soundOn() ? "🔊" : "🔇";
    sndBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const next = localStorage.getItem("wb_sound") === "off" ? "on" : "off";
      localStorage.setItem("wb_sound", next);
      sndBtn.textContent = next === "off" ? "🔇" : "🔊";
      if (next === "on") playCosmicSound(1);
    });
  }

  /* 点击星空任意背景处 → 爆开彩色星云 + 宇宙回响
     只要不是点击在节点（恒星/行星/卫星）上，星云/背景星/连线都算背景 */
  svg.addEventListener("click", (e) => {
    if (e.target.closest && e.target.closest(".graph-node")) return;
    const ctm = svg.getScreenCTM();
    if (!ctm) return;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const p = pt.matrixTransform(ctm.inverse());
    const colors = ["#ff4056", "#4d8dff", "#ffd93d", "#ff9d5c", "#7dd3fc"];
    for (let i = 0; i < 14; i++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = 0.6 + Math.random() * 1.9;
      spawnFx(p.x, p.y, colors[i % colors.length], { vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, maxLife: 30 + Math.random() * 18, r: 1.6 + Math.random() * 2.2 });
    }
    spawnFx(p.x, p.y, "#ffffff", { type: "ring", maxLife: 32 });
    playCosmicSound(1);
  });

  // 点击恒星洗牌时也带一声回响
  const starEl = svg.querySelector("g.graph-cat");
  if (starEl) starEl.addEventListener("click", () => { playCosmicSound(0.7); }, true);

  // 启动常驻环境模拟
  startSim();
}

/* ================= 图片灯箱（点击放大） ================= */
function openLightbox(src) {
  const old = document.querySelector(".lightbox");
  if (old) old.remove();
  const ov = document.createElement("div");
  ov.className = "lightbox";
  ov.innerHTML = `
    <div class="lb-mask"></div>
    <img class="lb-img" src="${src}" alt="" />
    <button class="lb-close" title="关闭">✕</button>
    <div class="lb-hint">点击空白处或按 Esc 关闭</div>`;
  document.body.appendChild(ov);
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  ov.addEventListener("click", (e) => {
    if (e.target === ov || e.target.classList.contains("lb-mask") || e.target.classList.contains("lb-close")) close();
  });
  document.addEventListener("keydown", onKey);
}

/* 全局：点击带 data-zoom 的图片 → 灯箱放大（capture 阶段拦截，避免触发卡片点击） */
document.addEventListener("click", (e) => {
  const z = e.target.closest("[data-zoom]");
  if (z) {
    e.preventDefault();
    e.stopPropagation();
    openLightbox(z.dataset.zoom || z.src);
  }
}, true);

/* ---------- 查看详情 ---------- */
async function openDetailModal(q) {
  if (!q) return;
  const images = await DB.getImages(q.id);
  const imgHtml = images.length
    ? `<div class="detail-img-row">${images.map(im => `<div class="detail-img"><img src="${im.dataUrl}" alt="" data-zoom="${im.dataUrl}" title="点击放大" /></div>`).join("")}</div>`
    : "";
  const titleLine = (q.title && q.title.trim())
    ? `<p style="margin:6px 0"><b>题目名称：</b>${U.esc(q.title)}</p>`
    : "";
  openModal(`
    <div class="modal-head"><h3>${U.esc(Store.subjName(q.categoryId, q.subjectId))} — 错题详情</h3><button class="modal-x" data-close>✕</button></div>
    <div class="modal-body">
      <p class="hint">${U.fmtTime(q.createdAt)} · 模型 ${U.esc(q.model || "—")}</p>
      ${titleLine}
      ${imgHtml}
      ${q.fields.questionExplanation ? `<h4>📖 题目中文解释</h4><div class="md-body">${mdToHtml(q.fields.questionExplanation)}</div>` : ""}
      ${q.text ? `<p style="margin:10px 0"><b>补充原题文字：</b>${U.esc(q.text)}</p>` : ""}
      <h4>1️⃣ 知识点分析</h4><div class="md-body">${mdToHtml(q.fields.knowledgePoints)}</div>
      <h4>2️⃣ 正确解答</h4><div class="md-body">${mdToHtml(q.fields.solution)}</div>
      <h4>3️⃣ 错误原因分析</h4><div class="md-body">${mdToHtml(q.fields.errorAnalysis)}</div>
      <h4>4️⃣ 类似训练题</h4><div class="md-body">${mdToHtml(q.fields.practiceQuestion)}</div>
      <h4>训练题答案</h4><div class="md-body">${mdToHtml(q.fields.practiceAnswer)}</div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" data-close>关闭</button>
      <button class="btn btn-ghost" id="dtCopy">📋 复制 MD</button>
      <button class="btn btn-ghost" id="dtExport">📄 导出 MD</button>
      <button class="btn btn-primary" id="dtEdit">✏️ 编辑</button>
      <button class="btn btn-danger" id="dtDel">🗑 删除</button>
    </div>`);
  applyMath($("#modalRoot"));
  $("#dtCopy").onclick = async () => {
    const ok = await copyText(qToMd(q, images));
    toast(ok ? "已复制到剪贴板" : "复制失败，请手动选择复制", ok ? "ok" : "error");
  };
  $("#dtExport").onclick = () => {
    downloadText(qToFilename(q), qToMd(q, images));
    toast("已导出：" + qToFilename(q));
  };
  $("#dtEdit").onclick = () => openEditModal(q);
  $("#dtDel").onclick = () => onDeleteQuestion(q.id);
}

/* ---------- 编辑 ---------- */
async function openEditModal(q) {
  const images = await DB.getImages(q.id);
  const edState = { images: images.slice() };
  const renderEditImgs = () => {
    const wrap = $("#edImgs");
    wrap.innerHTML = edState.images.length
      ? edState.images.map((im, i) => `
        <div class="edit-img">
          <img src="${im.dataUrl}" data-zoom="${im.dataUrl}" title="点击放大" />
          <div class="thumb-tools">
            <button class="thumb-tool" data-rot="-1" data-i="${i}" title="左旋 90°">↺</button>
            <button class="thumb-tool" data-rot="1" data-i="${i}" title="右旋 90°">↻</button>
          </div>
          <button class="edit-img-x" data-i="${i}" title="移除">✕</button>
        </div>`).join("")
      : `<span class="hint">暂无图片</span>`;
    wrap.querySelectorAll(".edit-img-x").forEach(b => b.addEventListener("click", () => {
      edState.images.splice(Number(b.dataset.i), 1);
      renderEditImgs();
    }));
    wrap.querySelectorAll(".thumb-tool").forEach(b => b.addEventListener("click", async () => {
      const i = Number(b.dataset.i);
      const dir = Number(b.dataset.rot);
      const img = edState.images[i];
      if (!img) return;
      edState.images[i] = await rotateImage(img, dir);
      renderEditImgs();
    }));
  };

  openModal(`
    <div class="modal-head"><h3>✏️ 编辑错题</h3><button class="modal-x" data-close>✕</button></div>
    <div class="modal-body edit-body">
      <label class="field-label">学科（AI 分错可在这里改）</label>
      <select id="edSubject" class="select">
        ${(Store.data.categories[0] || { subjects: [] }).subjects.map(s =>
          `<option value="${s.id}" ${s.id === q.subjectId ? "selected" : ""}>${U.esc(s.name)}</option>`).join("")}
      </select>
      <label class="field-label">题目名称（可留空，用于快速辨识）</label>
      <input id="edTitle" class="input" value="${U.esc(q.title || "")}" placeholder="例如：导数求极值真题" />
      <label class="field-label">题目中文解释（题意梳理）</label>
      <textarea id="ed_questionExplanation" class="textarea" rows="3">${U.esc(q.fields.questionExplanation || "")}</textarea>
      <label class="field-label">原题补充文字</label>
      <textarea id="edText" class="textarea" rows="2">${U.esc(q.text)}</textarea>
      <label class="field-label">题目图片（点击 ✕ 移除）</label>
      <div class="edit-imgs" id="edImgs"></div>
      <div class="actions"><button id="edAddImg" class="btn btn-ghost btn-sm" type="button">➕ 添加图片</button></div>
      <input type="file" id="edFile" accept="image/*" multiple hidden />
      <label class="field-label">1️⃣ 知识点分析</label>
      <textarea id="ed_knowledgePoints" class="textarea" rows="4">${U.esc(q.fields.knowledgePoints)}</textarea>
      <label class="field-label">2️⃣ 正确解答</label>
      <textarea id="ed_solution" class="textarea" rows="5">${U.esc(q.fields.solution)}</textarea>
      <label class="field-label">3️⃣ 错误原因分析</label>
      <textarea id="ed_errorAnalysis" class="textarea" rows="4">${U.esc(q.fields.errorAnalysis)}</textarea>
      <label class="field-label">4️⃣ 类似训练题</label>
      <textarea id="ed_practiceQuestion" class="textarea" rows="4">${U.esc(q.fields.practiceQuestion)}</textarea>
      <label class="field-label">训练题答案</label>
      <textarea id="ed_practiceAnswer" class="textarea" rows="3">${U.esc(q.fields.practiceAnswer)}</textarea>
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" id="edSave">💾 保存修改</button>
    </div>`);
  renderEditImgs();

  $("#edAddImg").onclick = () => $("#edFile").click();
  $("#edFile").onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    for (const f of files) {
      try { edState.images.push(await compressImage(f)); }
      catch (err) { toast("图片处理失败：" + err.message, "error"); }
    }
    renderEditImgs();
  };
  $("#edSave").onclick = async () => {
    const fields = {
      knowledgePoints: $("#ed_knowledgePoints").value,
      questionExplanation: $("#ed_questionExplanation").value,
      solution: $("#ed_solution").value,
      errorAnalysis: $("#ed_errorAnalysis").value,
      practiceQuestion: $("#ed_practiceQuestion").value,
      practiceAnswer: $("#ed_practiceAnswer").value
    };
    Store.updateQuestion(q.id, {
      categoryId: (Store.data.categories[0] || {}).id,
      subjectId: $("#edSubject").value,
      title: $("#edTitle").value.trim(),
      text: $("#edText").value.trim(),
      fields,
      imageCount: edState.images.length,
      imageNames: edState.images.map(im => im.name)
    });
    await DB.putImages(q.id, edState.images);
    closeModal();
    toast("✅ 已保存修改");
    if (state.currentQ && state.currentQ.id === q.id) {
      state.currentQ = Store.getQuestion(q.id);
      state.currentImages = edState.images;
      renderResult();
    }
    renderBook(); renderTree();
  };
}

/* ---------- 删除 ---------- */
function onDeleteQuestion(qid) {
  const q = Store.getQuestion(qid);
  if (!q) return;
  confirmDialog("删除这道错题？", `将删除「${U.esc(Store.subjName(q.categoryId, q.subjectId))}」下的这道错题（含图片），不可恢复。`, async () => {
    Store.deleteQuestion(qid);
    await DB.deleteImages(qid);
    if (state.currentQ && state.currentQ.id === qid) { state.currentQ = null; state.currentImages = []; $("#resultPanel").classList.add("hidden"); }
    toast("已删除");
    renderBook(); renderTree();
  }, "删除");
}

function onDeleteSubject(categoryId, subjectId) {
  const count = Store.countBySubject(categoryId, subjectId);
  confirmDialog("删除整个学科？",
    `将删除「${U.esc(Store.subjName(categoryId, subjectId))}」学科及其中的 <b>${count}</b> 道错题（含图片），不可恢复。`,
    async () => {
      const removed = Store.deleteSubject(categoryId, subjectId);
      for (const q of removed) await DB.deleteImages(q.id).catch(() => {});
      if (state.view.categoryId === categoryId && state.view.subjectId === subjectId) state.view = { categoryId: null, subjectId: null };
      toast("学科已删除");
      renderTree(); renderBook();
    }, "删除学科");
}

/* ---------- 导出 ---------- */
async function onExportQuestion(qid) {
  try {
    const n = await exportQuestionMd(qid);
    toast(n ? `已导出（含 ${n} 张图片）` : "已导出");
  } catch (e) { toast("导出失败：" + e.message, "error"); }
}

async function onExportSubject() {
  const { categoryId, subjectId } = state.view;
  if (!categoryId || !subjectId) return;
  try {
    const n = await exportSubjectMd(categoryId, subjectId);
    toast(`已导出「${Store.subjName(categoryId, subjectId)}」共 ${n} 道错题的合集 MD`);
  } catch (e) { toast(e.message, "error"); }
}

/* ---------- 导入学科 Markdown 错题 ---------- */
async function onImportSubjectMd(files) {
  const { categoryId, subjectId } = state.view;
  if (!categoryId || !subjectId) {
    toast("请先在左侧选择要导入的目标学科", "error");
    return;
  }
  if (!files || !files.length) return;

  toast(`正在导入 ${files.length} 个 Markdown 文件…`, "ok");
  let importedCount = 0, skippedCount = 0;
  const seen = new Set(Store.data.questions.map(q => questionSig(q)));

  for (const file of files) {
    try {
      const text = await file.text();
      const questions = parseMdToQuestions(text);
      for (const item of questions) {
        const sig = questionSig({ title: item.title, text: item.text, fields: item.fields });
        if (seen.has(sig)) { skippedCount++; continue; }  // 自动跳过重复题目
        seen.add(sig);
        const q = Store.createQuestion({
          categoryId,
          subjectId,
          title: item.title,
          text: item.text,
          imageCount: (item.images || []).length,
          imageNames: (item.images || []).map(im => im.name),
          fields: item.fields,
          model: item.model || "导入(Markdown)"
        });
        if (item.images && item.images.length) {
          await DB.putImages(q.id, item.images).catch(() => {});
        }
        importedCount++;
      }
    } catch (err) {
      toast(`文件 ${file.name} 导入失败: ${err.message}`, "error", 4000);
    }
  }

  if (importedCount > 0 || skippedCount > 0) {
    renderTree();
    renderBook();
    toast(`✅ 向「${Store.subjName(categoryId, subjectId)}」新增 ${importedCount} 道错题${skippedCount ? `，自动跳过 ${skippedCount} 道重复题` : ""}！`);
  } else {
    toast("未能从文件中解析出有效错题内容", "error");
  }
}

async function onSyncAll() {
  const btn = $("#btnSyncAll");
  const old = btn.textContent;
  btn.textContent = "⏳ 同步中…";
  btn.disabled = true;
  try {
    const stats = await syncAllToFolder();
    toast(`✅ 已同步 ${stats.questions} 道错题 → ${stats.categories} 个栏目 / ${stats.subjects} 个学科`);
  } catch (e) {
    toast("同步失败：" + e.message, "error", 4500);
  } finally {
    btn.textContent = old;
    btn.disabled = false;
  }
}

/* ================= 学科管理（设置页） ================= */
function renderSubjectManager() {
  const el = $("#subjectManager");
  if (!el) return;
  el.innerHTML = Store.data.categories.map(c => `
    <div class="sm-cat">
      <div class="sm-cat-head">
        <span class="sm-cat-name">${U.esc(c.name)}（${c.subjects.length}）</span>
        <button class="btn btn-ghost btn-sm" data-addcat="${c.id}">➕ 添加学科</button>
      </div>
      <div class="chips">
        ${c.subjects.map(s => `
          <span class="chip">
            <span class="chip-name" data-rencat="${c.id}" data-rensid="${s.id}" title="点击重命名">${U.esc(s.name)}</span>
            <button class="chip-x" data-delcat="${c.id}" data-delsid="${s.id}" title="删除">✕</button>
          </span>`).join("")}
      </div>
    </div>`).join("");

  el.querySelectorAll("[data-addcat]").forEach(b => b.addEventListener("click", () => openAddSubjectModal(b.dataset.addcat)));
  el.querySelectorAll(".chip-name").forEach(b => b.addEventListener("click", () => openRenameSubjectModal(b.dataset.rencat, b.dataset.rensid)));
  el.querySelectorAll(".chip-x").forEach(b => b.addEventListener("click", () => onDeleteSubject(b.dataset.delcat, b.dataset.delsid)));
}

function openAddSubjectModal(categoryId) {
  openModal(`
    <div class="modal-head"><h3>➕ 添加学科</h3><button class="modal-x" data-close>✕</button></div>
    <div class="modal-body">
      <p class="hint">将添加到「${U.esc(Store.catName(categoryId))}」</p>
      <input id="subName" class="input" placeholder="例如：地理、计算机科学…" autofocus />
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" id="subOk">添加</button>
    </div>`);
  const ok = () => {
    const name = $("#subName").value.trim();
    if (!name) { toast("请输入学科名称", "error"); return; }
    const s = Store.addSubject(categoryId, name);
    closeModal();
    toast(`已添加「${s.name}」`);
    renderTree(); renderSubjectManager(); buildSubjectSelect();
  };
  $("#subOk").onclick = ok;
  $("#subName").addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); });
}

function openRenameSubjectModal(categoryId, subjectId) {
  const oldName = Store.subjName(categoryId, subjectId);
  openModal(`
    <div class="modal-head"><h3>✎ 重命名学科</h3><button class="modal-x" data-close>✕</button></div>
    <div class="modal-body">
      <input id="subName" class="input" value="${U.esc(oldName)}" autofocus />
    </div>
    <div class="modal-foot">
      <button class="btn btn-ghost" data-close>取消</button>
      <button class="btn btn-primary" id="subOk">保存</button>
    </div>`);
  const ok = () => {
    const name = $("#subName").value.trim();
    if (!name) { toast("名称不能为空", "error"); return; }
    if (!Store.renameSubject(categoryId, subjectId, name)) { toast("改名失败：可能已存在同名学科", "error"); return; }
    closeModal();
    toast("已重命名");
    renderTree(); renderSubjectManager(); buildSubjectSelect();
    renderBook();
  };
  $("#subOk").onclick = ok;
  $("#subName").addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); });
}

/* ================= 设置页 ================= */
function renderSettings() {
  // 代理模式：作者提供 AI 服务，显示额度与使用须知
  if (isProxyMode()) {
    renderProxySettings();
    return;
  }

  const radios = $("#providerRadios");
  if (radios) radios.innerHTML = "";

  const p = APP_CONFIG.providers.gemini;
  const key = localStorage.getItem("wb_gemini_key") || "";
  const model = U.effectiveModel("gemini");
  const base = localStorage.getItem("wb_gemini_base") || p.defaultBaseUrl;

  const form = $("#providerForm");
  form.innerHTML = `
    <div class="field">
      <label class="field-label">Gemini API Key（仅保存在本机浏览器，请勿分享）</label>
      <div class="key-row">
        <input id="cfgKey" type="password" class="input" value="${U.esc(key)}" placeholder="粘贴 Gemini API Key" autocomplete="off" />
        <button id="btnKeyToggle" class="btn btn-ghost btn-sm" type="button" title="显示/隐藏">👁</button>
      </div>
      <small class="hint">${U.esc(p.keyHint)}</small>
    </div>
    <div class="field">
      <label class="field-label">模型名（如 gemini-3.1-flash-lite / gemini-3.5-flash-lite / gemini-1.5-flash）</label>
      <input id="cfgModel" class="input" list="modelList" value="${U.esc(model)}" placeholder="如 ${U.esc(p.defaultModel)}" />
      <datalist id="modelList">
        <option value="gemini-3.1-flash-lite"></option>
        <option value="gemini-3.5-flash-lite"></option>
        <option value="gemini-1.5-flash"></option>
        <option value="gemini-2.0-flash"></option>
      </datalist>
    </div>
    <div class="field">
      <label class="field-label">接口地址 Base URL</label>
      <input id="cfgBase" class="input" value="${U.esc(base)}" />
    </div>`;

  const keyInput = $("#cfgKey");
  keyInput.addEventListener("input", () => {
    localStorage.setItem("wb_gemini_key", keyInput.value.trim());
    buildModelSelect();
  });
  $("#btnKeyToggle").addEventListener("click", () => {
    keyInput.type = keyInput.type === "password" ? "text" : "password";
  });
  $("#cfgModel").addEventListener("change", (e) => {
    localStorage.setItem("wb_gemini_model", e.target.value.trim() || p.defaultModel);
    buildModelSelect();
  });
  $("#cfgBase").addEventListener("change", (e) => {
    localStorage.setItem("wb_gemini_base", e.target.value.trim() || p.defaultBaseUrl);
  });
  $("#connResult").textContent = "";

  renderSubjectManager();
}

/* ---------- 代理模式设置页（作者提供 AI 服务） ---------- */
function renderProxySettings() {
  const uid = getUserId();
  const radios = $("#providerRadios");
  if (radios) radios.innerHTML = "";
  const form = $("#providerForm");
  const btnTest = $("#btnTestConn");
  const btnList = $("#btnListModels");
  if (btnTest) btnTest.classList.add("hidden");
  if (btnList) btnList.classList.add("hidden");
  if (form) {
    form.innerHTML = `
      <div class="field">
        <label class="field-label">🎯 AI 服务（作者统一提供，无需 API Key）</label>
        <div id="quotaCard" class="quota-badge">额度：查询中…</div>
        <p class="hint">免费额度用完后，复制下面的「用户ID」联系作者即可增加额度。</p>
      </div>
      <div class="field">
        <label class="field-label">我的用户ID（升级时发给作者）</label>
        <div class="key-row">
          <input id="uidCopy" class="input" value="${U.esc(uid)}" readonly />
          <button id="btnUidCopy" class="btn btn-ghost btn-sm" type="button">📋 复制</button>
        </div>
      </div>
      <div class="card" style="margin-top:14px">
        <h2 class="card-title">🔒 使用须知（隐私说明）</h2>
        <p class="hint" style="line-height:1.9">
          ① 你的题目图片仅用于本次 AI 分析，发送给模型服务商处理后不保留；<br />
          ② 错题数据（文字 + 图片）全部保存在你自己的浏览器本地，不会上传到任何服务器；<br />
          ③ 服务端仅记录你的「用户ID 与已用次数」，用于限额，不存储任何题目内容；<br />
          ④ 请勿上传包含个人隐私或敏感信息的题目。
        </p>
      </div>`;
    const badge = $("#quotaCard");
    const btn = $("#btnUidCopy");
    if (btn) btn.addEventListener("click", async () => {
      const ok = await copyText(uid);
      toast(ok ? "用户ID 已复制" : "复制失败", ok ? "ok" : "error");
    });
    fetchQuota().then((q) => {
      if (!badge) return;
      if (!q) { badge.textContent = "额度信息暂不可用"; return; }
      badge.textContent = `剩余 ${q.remaining} 题 · 今日已用 ${q.dailyUsed}/${q.dailyLimit} · 累计 ${q.used} 题`;
    });
  }
  const out = $("#connResult");
  if (out) out.textContent = "";
  renderSubjectManager();
}

/* ---------- 连接测试 / 模型列表 ---------- */
async function onTestConn() {
  const provider = "gemini";
  const btn = $("#btnTestConn");
  const out = $("#connResult");
  btn.disabled = true;
  out.textContent = "⏳ 测试中…";
  try {
    const r = await testConnection(provider);
    out.textContent = `✅ 连接正常（${r.model}）\n回复：${r.reply}`;
  } catch (e) {
    out.textContent = `❌ ${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

async function onListModels() {
  const provider = "gemini";
  const btn = $("#btnListModels");
  const out = $("#connResult");
  btn.disabled = true;
  out.textContent = "⏳ 查询中…";
  try {
    const models = await listModels(provider);
    const dl = $("#modelList");
    if (dl) dl.innerHTML = models.map(m => `<option value="${U.esc(m)}"></option>`).join("");
    out.textContent = `✅ 共 ${models.length} 个可用模型（可在模型输入框下拉选择），示例：\n${models.slice(0, 8).join("\n")}`;
  } catch (e) {
    out.textContent = `❌ ${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

/* ---------- 数据备份 ---------- */
async function onExportJson() {
  // 备份必须带原题图片（内嵌 base64），文件可能较大
  toast("正在打包备份（含全部图片）…", "ok");
  const questions = [];
  for (const q of Store.data.questions) {
    const images = await DB.getImages(q.id).catch(() => []);
    questions.push({ ...q, images });
  }
  const payload = {
    app: "错题收集器",
    version: APP_CONFIG.version,
    exportedAt: U.fmtTime(Date.now()),
    data: { ...Store.data, questions }
  };
  downloadBlob(new Blob([JSON.stringify(payload)], { type: "application/json;charset=utf-8" }), `错题收集器_备份_${U.fmtDateCompact(Date.now())}.json`);
  toast("✅ 备份已导出（含全部原题图片）");
}

function onImportJson(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const obj = JSON.parse(reader.result);
      const incoming = obj && obj.data ? obj.data : obj;
      if (!incoming || !Array.isArray(incoming.categories)) throw new Error("文件格式不正确（缺少 categories）");
      const count = (incoming.questions || []).length;
      const hasImg = (incoming.questions || []).some(q => Array.isArray(q.images) && q.images.length);
      confirmDialog("合并导入（自动去重）",
        `备份来自 ${U.esc(obj.exportedAt || "未知时间")}，包含 ${count} 道错题${hasImg ? "（含原题图片）" : "（无图片）"}。<br/><br/>将以<b>合并</b>方式导入：与当前已有错题（按题目内容自动比对）<b>重复的会自动跳过</b>，不会覆盖你现在的任何数据。`,
        async () => {
          const imagesMap = {};
          const questions = (incoming.questions || []).map(q => {
            const { images, ...rest } = q;
            if (Array.isArray(images)) imagesMap[rest.id] = images;
            return rest;
          });
          // 当前数据：按 id 与内容指纹去重
          const cat = Store.data.categories[0];
          const validSubIds = new Set((cat ? cat.subjects : []).map(s => s.id));
          const existingIds = new Set(Store.data.questions.map(q => q.id));
          const seen = new Set(Store.data.questions.map(q => questionSig(q)));
          let added = 0, skipped = 0;
          for (const q of questions) {
            if (!q || !q.id) continue;
            if (existingIds.has(q.id)) { skipped++; continue; }
            const sig = questionSig(q);
            if (seen.has(sig)) { skipped++; continue; }
            seen.add(sig); existingIds.add(q.id);
            // 备份里的学科若在当前不存在，归入第一个学科
            if (cat && !validSubIds.has(q.subjectId)) q.subjectId = cat.subjects[0].id;
            Store.data.questions.push(q);
            added++;
          }
          Store.save();
          for (const [qid, imgs] of Object.entries(imagesMap)) {
            if (existingIds.has(qid)) await DB.putImages(qid, imgs).catch(() => {});
          }
          state.view = { categoryId: null, subjectId: null };
          renderTree(); renderBook(); renderSettings(); buildCatTabs(); clearCollect();
          toast(`✅ 合并完成：新增 ${added} 道${skipped ? `，跳过 ${skipped} 道重复题` : ""}`);
        }, "合并导入");
    } catch (e) {
      toast("导入失败：" + e.message, "error", 4000);
    }
  };
  reader.readAsText(file);
}

function onClearData() {
  confirmDialog("清空全部数据？",
    "将删除所有错题、图片与学科自定义内容，恢复为初始状态，不可恢复。",
    () => {
      confirmDialog("再次确认",
        "真的要清空吗？建议先导出 JSON 备份或 MD 文件。<br/><br/>点击「确认清空」后立即生效。",
        async () => {
          Store.data = Store.defaultData();
          Store.save();
          await DB.clearAll().catch(() => {});
          state.view = { categoryId: null, subjectId: null };
          state.currentQ = null; state.currentImages = [];
          clearCollect();
          renderTree(); renderBook(); renderSettings(); buildCatTabs();
          toast("已清空全部数据");
        }, "确认清空");
    }, "清空");
}

/* ================= 事件绑定 ================= */
function bindEvents() {
  // 顶部 Tab
  $("#mainTabs").addEventListener("click", (e) => {
    const b = e.target.closest(".tab-btn");
    if (b) showTab(b.dataset.tab);
  });

  // 上传
  const dz = $("#dropzone");
  dz.addEventListener("click", () => $("#fileInput").click());
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("over"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("over");
    handleFiles(e.dataTransfer.files);
  });
  $("#fileInput").addEventListener("change", (e) => {
    handleFiles(e.target.files);
    e.target.value = "";
  });

  // 收集页
  $("#pendingText").addEventListener("input", (e) => { state.pendingText = e.target.value; });
  const ms = $("#modelSelect");
  if (ms) ms.addEventListener("change", () => {
    localStorage.setItem("wb_provider", ms.value);
    updateModelHint();
  });
  $("#btnAnalyze").addEventListener("click", () => onAnalyze());

  // 结果区
  $("#btnExportQ").addEventListener("click", () => { if (state.currentQ) onExportQuestion(state.currentQ.id); });
  $("#btnCopyQ").addEventListener("click", async () => {
    if (!state.currentQ) return;
    const ok = await copyText(qToMd(state.currentQ, state.currentImages));
    toast(ok ? "已复制到剪贴板" : "复制失败", ok ? "ok" : "error");
  });
  $("#btnRegen").addEventListener("click", () => onAnalyze({ regen: true }));
  $("#btnEditQ").addEventListener("click", () => { if (state.currentQ) openEditModal(state.currentQ); });
  $("#btnNewQ").addEventListener("click", clearCollect);
  $("#resCatSelect").addEventListener("change", () => { fillResSubjectSelect(); applyResultSubjectChange(); });
  $("#resSubjectSelect").addEventListener("change", applyResultSubjectChange);
  // 题目名称实时保存
  $("#resTitle").addEventListener("change", (e) => {
    if (!state.currentQ) return;
    Store.updateQuestion(state.currentQ.id, { title: e.target.value.trim() });
    state.currentQ = Store.getQuestion(state.currentQ.id);
    renderTree();
    toast("题目名称已保存");
  });

  // 错题本
  $("#bookFilter").addEventListener("input", (e) => { state.filter = e.target.value; renderBook(); });
  const btnImp = $("#btnImportSubjectMd");
  const impFile = $("#importSubjectMdFile");
  if (btnImp && impFile) {
    btnImp.addEventListener("click", () => impFile.click());
    impFile.addEventListener("change", async (e) => {
      if (e.target.files && e.target.files.length) {
        await onImportSubjectMd(e.target.files);
      }
      e.target.value = "";
    });
  }
  $("#btnExportSubject").addEventListener("click", onExportSubject);
  $("#btnSyncAll").addEventListener("click", onSyncAll);

  // 设置页
  $("#providerRadios").addEventListener("change", (e) => {
    if (e.target.name === "provider") {
      localStorage.setItem("wb_provider", e.target.value);
      renderSettings();
      buildModelSelect();
    }
  });
  $("#btnTestConn").addEventListener("click", onTestConn);
  $("#btnListModels").addEventListener("click", onListModels);
  $("#btnExportJson").addEventListener("click", onExportJson);
  $("#btnImportJson").addEventListener("click", () => $("#importFile").click());
  $("#importFile").addEventListener("change", (e) => {
    if (e.target.files[0]) onImportJson(e.target.files[0]);
    e.target.value = "";
  });
  $("#btnClearData").addEventListener("click", onClearData);

  // 弹窗
  $("#modalRoot").addEventListener("click", (e) => {
    if (e.target.classList.contains("modal-mask") || e.target.closest("[data-close]")) closeModal();
  });
}

/* ---------- 启动 ---------- */
document.addEventListener("DOMContentLoaded", init);
