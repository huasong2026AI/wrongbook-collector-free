/* ============ 错题收集器 · 数据模型（localStorage） ============ */
/* 结构：
   {
     version: 1,
     seq: number,
     categories: [ { id, name, subjects: [ { id, name } ] } ],
     questions: [ { id, categoryId, subjectId, text, imageCount, imageNames,
                    fields: { knowledgePoints, solution, errorAnalysis, practiceQuestion, practiceAnswer },
                    model, createdAt, updatedAt } ]
   }
   图片数据存 IndexedDB（js/db.js），键为 question.id。
*/

const Store = {
  DATA_KEY: "wrongbook_data_v1",
  data: null,

  // 栏目顺序迁移:v1.0 旧默认顺序为 AP→A-Level→IB→高考,
  // v1.1 起高考置顶。若用户数据仍是旧顺序,自动重排。
  LEGACY_CAT_ORDER: ["AP", "ALEVEL", "IB", "GAOKAO"],
  NEW_CAT_ORDER: ["GAOKAO", "AP", "ALEVEL", "IB"],

  /* v2.0 「我的错题世界」扁平模型迁移：
     旧数据为 4 栏目（高考/AP/A-Level/IB）→ 学科 的两级结构；
     新模型只有一层学科。检测到旧栏目时自动迁移：
     - 按学科名映射到新学科（数学/英语/日语/中文/物理/化学/心理学/历史/生物/经济）
     - 无法映射的归入「其他」（可自行改名）
  */
  FLAT_SUBJECTS: ["数学", "英语", "日语", "中文", "物理", "化学", "心理学", "历史", "生物", "经济"],
  FLAT_MAP: [
    { re: /数学|微积分|统计|calculus|math/i, to: "数学" },
    { re: /英语|英文|文学|english/i, to: "英语" },
    { re: /日语|japanese/i, to: "日语" },
    { re: /语文|中文|chinese/i, to: "中文" },
    { re: /物理|physics/i, to: "物理" },
    { re: /化学|chemistry/i, to: "化学" },
    { re: /心理|psychology/i, to: "心理学" },
    { re: /历史|history/i, to: "历史" },
    { re: /生物|biology/i, to: "生物" },
    { re: /经济|商务|会计|business|accounting|economics/i, to: "经济" }
  ],

  migrateFlatWorld() {
    const cats = this.data.categories || [];
    const hasLegacy = cats.some(c => ["GAOKAO", "AP", "ALEVEL", "IB"].includes(c.id));
    if (!hasLegacy) return false;

    // 收集旧学科名 → 新学科名
    const mapName = (name) => {
      const s = String(name || "");
      for (const m of this.FLAT_MAP) if (m.re.test(s)) return m.to;
      return "其他";
    };

    // 新建扁平栏目
    const cat = { id: "MY", name: "我的错题世界", subjects: [] };
    const allNames = [...this.FLAT_SUBJECTS, "其他"];
    allNames.forEach(nm => cat.subjects.push({ id: "sub_" + this.data.seq++, name: nm }));
    const nameToSub = {};
    cat.subjects.forEach(s => { nameToSub[s.name] = s; });

    // 迁移题目归属
    this.data.questions.forEach(q => {
      const oldSub = this.findSubjectName(q.categoryId, q.subjectId);
      const target = nameToSub[mapName(oldSub)] || nameToSub["其他"];
      q.categoryId = cat.id;
      q.subjectId = target.id;
    });

    this.data.categories = [cat];
    this.data.version = 2;
    this.save();
    return true;
  },

  findSubjectName(categoryId, subjectId) {
    const c = this.getCategory(categoryId);
    const s = c && c.subjects.find(x => x.id === subjectId);
    return s ? s.name : "";
  },

  defaultData() {
    const data = { version: 2, seq: 1, categories: [], questions: [] };
    APP_CONFIG.defaultCategories.forEach((c) => {
      const cat = { id: c.id, name: c.name, subjects: [] };
      c.subjects.forEach((s) => { cat.subjects.push({ id: "sub_" + data.seq++, name: s }); });
      data.categories.push(cat);
    });
    return data;
  },

  /* 清理「未分类」学科：把其中的错题并入第一个学科后删除该学科，保证界面不出现未分类选项 */
  cleanUpUnclassified() {
    const cat = this.data.categories[0];
    if (!cat) return;
    const bad = cat.subjects.find(s => s.name === "未分类");
    if (!bad) return;
    const target = cat.subjects.find(s => s.name !== "未分类") || cat.subjects[0];
    if (target) {
      this.data.questions.forEach(q => {
        if (q.categoryId === cat.id && q.subjectId === bad.id) q.subjectId = target.id;
      });
    }
    cat.subjects = cat.subjects.filter(s => s.id !== bad.id);
    this.save();
  },

  load() {
    try {
      this.data = JSON.parse(localStorage.getItem(this.DATA_KEY) || "null");
    } catch (e) { this.data = null; }
    if (!this.data || !Array.isArray(this.data.categories)) this.data = this.defaultData();
    if (!Array.isArray(this.data.questions)) this.data.questions = [];
    if (typeof this.data.seq !== "number") this.data.seq = 1000;
    this.migrateCategoryOrder();
    this.migrateFlatWorld();
    this.cleanUpUnclassified();
    return this.data;
  },

  /* 栏目顺序迁移:旧默认顺序(AP→A-Level→IB→高考)→ 新默认顺序(高考置顶)。
     仅当栏目 id 与旧默认顺序完全一致时触发,用户自定义过的顺序不受影响。 */
  migrateCategoryOrder() {
    const ids = this.data.categories.map(c => c.id);
    if (ids.length !== this.LEGACY_CAT_ORDER.length) return;
    if (!this.LEGACY_CAT_ORDER.every((id, i) => ids[i] === id)) return;
    const byId = {};
    this.data.categories.forEach(c => { byId[c.id] = c; });
    this.data.categories = this.NEW_CAT_ORDER.map(id => byId[id]).filter(Boolean);
    this.save();
  },

  save() {
    try {
      localStorage.setItem(this.DATA_KEY, JSON.stringify(this.data));
    } catch (e) {
      if (typeof toast === "function") toast("保存失败：本地存储空间不足（图片过多时请及时导出清理）", "error", 4000);
    }
  },

  /* ---------- 栏目 / 学科 ---------- */
  getCategory(id) { return this.data.categories.find(c => c.id === id) || null; },
  getSubject(categoryId, subjectId) {
    const c = this.getCategory(categoryId);
    return (c && c.subjects.find(s => s.id === subjectId)) || null;
  },
  catName(id) { const c = this.getCategory(id); return c ? c.name : "?"; },
  subjName(categoryId, subjectId) {
    const s = this.getSubject(categoryId, subjectId);
    return s ? s.name : "未分类";
  },

  addSubject(categoryId, name) {
    const c = this.getCategory(categoryId);
    if (!c) return null;
    const n = String(name || "").trim();
    if (!n) return null;
    const exist = c.subjects.find(s => s.name === n);
    if (exist) return exist;
    const sub = { id: "sub_" + this.data.seq++, name: n };
    c.subjects.push(sub);
    this.save();
    return sub;
  },

  renameSubject(categoryId, subjectId, name) {
    const c = this.getCategory(categoryId);
    const s = this.getSubject(categoryId, subjectId);
    if (!c || !s) return false;
    const n = String(name || "").trim();
    if (!n) return false;
    if (c.subjects.some(x => x.id !== subjectId && x.name === n)) return false;
    s.name = n;
    this.save();
    return true;
  },

  deleteSubject(categoryId, subjectId) {
    const c = this.getCategory(categoryId);
    if (!c) return [];
    c.subjects = c.subjects.filter(s => s.id !== subjectId);
    const removed = this.data.questions.filter(q => q.categoryId === categoryId && q.subjectId === subjectId);
    this.data.questions = this.data.questions.filter(q => !(q.categoryId === categoryId && q.subjectId === subjectId));
    this.save();
    return removed;
  },

  ensureSubject(categoryId, name) {
    let s = this.getCategory(categoryId).subjects.find(x => x.name === name);
    if (!s) s = this.addSubject(categoryId, name);
    return s;
  },

  /* ---------- 题目 ---------- */
  createQuestion(payload) {
    const q = {
      id: "q_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      categoryId: payload.categoryId,
      subjectId: payload.subjectId,
      title: payload.title || "",
      text: payload.text || "",
      imageCount: payload.imageCount || 0,
      imageNames: payload.imageNames || [],
      fields: {
        knowledgePoints: "", questionExplanation: "", solution: "", errorAnalysis: "",
        practiceQuestion: "", practiceAnswer: ""
      },
      model: payload.model || "",
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    Object.assign(q.fields, payload.fields || {});
    this.data.questions.push(q);
    this.save();
    return q;
  },

  getQuestion(id) { return this.data.questions.find(q => q.id === id) || null; },

  updateQuestion(id, patch) {
    const q = this.getQuestion(id);
    if (!q) return null;
    Object.assign(q, patch);
    q.updatedAt = Date.now();
    this.save();
    return q;
  },

  deleteQuestion(id) {
    this.data.questions = this.data.questions.filter(q => q.id !== id);
    this.save();
  },

  getQuestions(categoryId, subjectId) {
    return this.data.questions
      .filter(q => q.categoryId === categoryId && q.subjectId === subjectId)
      .slice()
      .sort((a, b) => b.createdAt - a.createdAt);
  },

  countBySubject(categoryId, subjectId) {
    return this.data.questions.filter(q => q.categoryId === categoryId && q.subjectId === subjectId).length;
  },
  countByCategory(categoryId) {
    return this.data.questions.filter(q => q.categoryId === categoryId).length;
  },
  totalCount() { return this.data.questions.length; }
};
