/* ============ 错题收集器 · Markdown 导出 / 文件夹同步 ============ */

/* ---------- 单题 → Markdown（图片以 data URL 内嵌，单文件可随处发送） ---------- */
function qToMd(q, images) {
  const L = [];
  L.push(`# ${(q.title && q.title.trim()) ? q.title.trim() : "错题记录"}`);
  L.push("");
  L.push(`- **学科**：${Store.subjName(q.categoryId, q.subjectId)}`);
  L.push(`- **AI 模型**：${q.model || "—"}`);
  L.push(`- **创建时间**：${U.fmtTime(q.createdAt)}`);
  if (q.updatedAt && q.updatedAt !== q.createdAt) L.push(`- **最后修改**：${U.fmtTime(q.updatedAt)}`);
  L.push("");
  L.push("---");
  L.push("");

  if (q.text && q.text.trim()) {
    L.push("## 原题文字");
    L.push("");
    L.push(q.text.trim());
    L.push("");
    L.push("---");
    L.push("");
  }
  if (images && images.length) {
    L.push("## 题目图片");
    L.push("");
    images.forEach((im, i) => {
      L.push(`![题目图片${i + 1}](${im.dataUrl})`);
      L.push("");
    });
    L.push("---");
    L.push("");
  }
  if (q.fields && q.fields.questionExplanation && q.fields.questionExplanation.trim()) {
    L.push("## 题目中文解释");
    L.push("");
    L.push(q.fields.questionExplanation.trim());
    L.push("");
    L.push("---");
    L.push("");
  }

  const sec = (title, content) => {
    L.push(`## ${title}`);
    L.push("");
    L.push(String(content || "").trim());
    L.push("");
    L.push("---");
    L.push("");
  };
  sec("1. 知识点分析", q.fields.knowledgePoints);
  sec("2. 正确解答", q.fields.solution);
  sec("3. 错误原因分析", q.fields.errorAnalysis);

  L.push("## 4. 类似训练题");
  L.push("");
  L.push(String(q.fields.practiceQuestion || "").trim());
  L.push("");
  L.push("### 训练题答案");
  L.push("");
  L.push(String(q.fields.practiceAnswer || "").trim());
  L.push("");
  return L.join("\n");
}

/* ---------- 学科合集 → Markdown ---------- */
function subjectToMd(catName, subjName, questions, imagesByQ) {
  const L = [];
  L.push(`# ${subjName} 错题合集`);
  L.push("");
  L.push(`> 共 ${questions.length} 道错题 · 由「我的错题世界」生成于 ${U.fmtDate(Date.now())}`);
  L.push("");
  L.push("## 目录");
  L.push("");
  questions.forEach((q, i) => {
    const title = (q.title && q.title.trim()) ? q.title.trim() : (q.text || "").trim().replace(/\s+/g, " ");
    L.push(`${i + 1}. 错题 ${i + 1} —— ${title ? (title.length > 40 ? title.slice(0, 40) + "…" : title) : "（图片题目）"}`);
  });
  L.push("");
  L.push("---");
  L.push("");
  questions.forEach((q, i) => {
    L.push(`## 错题 ${i + 1}`);
    L.push("");
    const md = qToMd(q, imagesByQ[i]);
    L.push(md.replace(/^#[^\n]*\n+/, "").replace(/^- \*\*学科\*\*：.*\n/, `- **学科**：${Store.subjName(q.categoryId, q.subjectId)}\n`));
    L.push("");
  });
  return L.join("\n");
}

/* ---------- 下载 / 复制 ---------- */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 800);
}

function downloadText(filename, text) {
  downloadBlob(new Blob([text], { type: "text/markdown;charset=utf-8" }), filename);
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(() => true);
  }
  return new Promise((resolve) => {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); resolve(true); } catch (e) { resolve(false); }
    document.body.removeChild(ta);
  });
}

/* ---------- 导出单题 ---------- */
async function exportQuestionMd(qid) {
  const q = Store.getQuestion(qid);
  if (!q) throw new Error("题目不存在");
  const images = await DB.getImages(qid);
  downloadText(qToFilename(q), qToMd(q, images));
  return images.length;
}

function qToFilename(q) {
  const sub = Store.subjName(q.categoryId, q.subjectId);
  return `${U.sanitize(sub)}_${U.fmtDateCompact(q.createdAt)}_${q.id.slice(-5)}.md`;
}

/* ---------- 导出学科合集 ---------- */
async function exportSubjectMd(categoryId, subjectId) {
  const cat = Store.getCategory(categoryId);
  const sub = Store.getSubject(categoryId, subjectId);
  if (!cat || !sub) throw new Error("学科不存在");
  const qs = Store.getQuestions(categoryId, subjectId);
  if (!qs.length) throw new Error("该学科还没有错题");
  const imagesByQ = await Promise.all(qs.map(q => DB.getImages(q.id)));
  downloadText(`${U.sanitize(sub.name)}_错题合集.md`, subjectToMd(cat.name, sub.name, qs, imagesByQ));
  return qs.length;
}

/* ---------- 导出全部 ZIP ---------- */
async function exportAllZip() {
  if (typeof JSZip === "undefined") {
    exportAllByDownload();
    return -1;
  }
  const zip = new JSZip();
  let n = 0;
  for (const cat of Store.data.categories) {
    for (const sub of cat.subjects) {
      const qs = Store.getQuestions(cat.id, sub.id);
      if (!qs.length) continue;
      const folder = zip.folder(`${U.sanitize(sub.name)}`);
      const imagesByQ = await Promise.all(qs.map(q => DB.getImages(q.id)));
      const parts = [];
      qs.forEach((q, i) => {
        const md = qToMd(q, imagesByQ[i]);
        folder.file(qToFilename(q), md);
        parts.push(md);
        n++;
      });
      folder.file(`${U.sanitize(sub.name)}_错题合集.md`, subjectToMd(cat.name, sub.name, qs, imagesByQ));
    }
  }
  if (!n) throw new Error("还没有任何错题");
  const blob = await zip.generateAsync({ type: "blob" });
  downloadBlob(blob, `我的错题世界_全部_${U.fmtDateCompact(Date.now())}.zip`);
  return n;
}

/* ZIP 库不可用时的兜底：逐个学科下载 */
async function exportAllByDownload() {
  let n = 0;
  for (const cat of Store.data.categories) {
    for (const sub of cat.subjects) {
      const qs = Store.getQuestions(cat.id, sub.id);
      if (!qs.length) continue;
      const imagesByQ = await Promise.all(qs.map(q => DB.getImages(q.id)));
      downloadText(`${U.sanitize(sub.name)}_错题合集.md`, subjectToMd(cat.name, sub.name, qs, imagesByQ));
      n += qs.length;
      await new Promise(r => setTimeout(r, 300)); // 避免浏览器拦截多个下载
    }
  }
  return n;
}

/* ---------- 同步到本地文件夹（File System Access API） ---------- */
async function writeFileInDir(dirHandle, name, content) {
  const fh = await dirHandle.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(content);
  await w.close();
}

async function syncAllToFolder() {
  if (!window.showDirectoryPicker) {
    throw new Error("当前浏览器不支持「同步到文件夹」，请使用 Chrome 或 Edge 打开页面；也可以改用「导出学科 MD」逐科下载。");
  }
  const root = await window.showDirectoryPicker({ mode: "readwrite" });
  const stats = { questions: 0, subjects: 0, categories: 0 };

  for (const cat of Store.data.categories) {
    for (const sub of cat.subjects) {
      const qs = Store.getQuestions(cat.id, sub.id);
      if (!qs.length) continue;
      const subDir = await root.getDirectoryHandle(U.sanitize(sub.name), { create: true });
      const imagesByQ = await Promise.all(qs.map(q => DB.getImages(q.id)));
      const parts = [];
      qs.forEach((q, i) => {
        const md = qToMd(q, imagesByQ[i]);
        parts.push(md);
        stats.questions++;
      });
      const subMd = subjectToMd(cat.name, sub.name, qs, imagesByQ);
      for (const q of qs) {
        const images = await DB.getImages(q.id);
        await writeFileInDir(subDir, qToFilename(q), qToMd(q, images));
      }
      await writeFileInDir(subDir, `${U.sanitize(sub.name)}_错题合集.md`, subMd);
      stats.subjects++;
    }
  }

  const readme = [
    `# 我的错题世界 · 数据目录`,
    ``,
    `本目录由「我的错题世界」自动生成于 ${U.fmtTime(Date.now())}`,
    ``,
    `- 错题总数：${stats.questions}`,
    `- 覆盖学科：${stats.subjects}`,
    ``,
    `目录结构：{学科}/错题文件.md + {学科}_错题合集.md`,
    ``,
    `每个 .md 文件为独立可分享文件（图片已内嵌），可直接发给老师、同学或导入 Typora / Obsidian / VSCode 等工具。`
  ].join("\n");
  await writeFileInDir(root, "README.md", readme);
  return stats;
}

/* ---------- 从 Markdown 解析错题（支持单题与合集 MD） ---------- */
function parseMdToQuestions(mdText) {
  if (!mdText || !mdText.trim()) return [];
  const text = mdText.trim();
  const rawBlocks = [];

  // 判断是否为合集 MD（含有 ## 错题 N 开头，或通过 --- 分隔的多个题目）
  const parts = text.split(/\n(?=## 错题\s+\d+)/g);
  if (parts.length > 1) {
    for (const p of parts) {
      if (/^## 错题\s+\d+/i.test(p.trim())) {
        rawBlocks.push(p.trim());
      }
    }
  } else {
    rawBlocks.push(text);
  }

  const results = [];

  for (const block of rawBlocks) {
    // 1. 标题提取
    let title = "";
    const titleMatch = block.match(/^#+\s+(.+)$/m);
    if (titleMatch) {
      const t = titleMatch[1].trim();
      if (!/^.*错题合集/i.test(t) && !/^错题\s*\d+/i.test(t)) {
        title = t;
      }
    }

    // 2. 提取内嵌图片: ![...](data:image/...;base64,...)
    const images = [];
    const imgRegex = /!\[([^\]]*)\]\((data:image\/[a-zA-Z0-9+.-]+;base64,[^\)]+)\)/g;
    let imgMatch;
    while ((imgMatch = imgRegex.exec(block)) !== null) {
      images.push({
        name: imgMatch[1] || `image_${images.length + 1}.png`,
        dataUrl: imgMatch[2]
      });
    }

    // 3. 模型与学科信息
    let model = "";
    const modelMatch = block.match(/-\s+\*\*AI\s*模型\*\*[：:]\s*(.+)/);
    if (modelMatch) model = modelMatch[1].trim();

    // 4. 解析各小节 (## 开头)
    const sections = {};
    const secRegex = /^##\s+(.+)$/gm;
    const matches = [];
    let m;
    while ((m = secRegex.exec(block)) !== null) {
      matches.push({ index: m.index, title: m[1].trim(), raw: m[0] });
    }

    for (let i = 0; i < matches.length; i++) {
      const cur = matches[i];
      const start = cur.index + cur.raw.length;
      const end = (i + 1 < matches.length) ? matches[i + 1].index : block.length;
      let body = block.slice(start, end).trim();
      body = body.replace(/---+$/, "").trim();
      sections[cur.title] = body;
    }

    let origText = "";
    let questionExplanation = "";
    let knowledgePoints = "";
    let solution = "";
    let errorAnalysis = "";
    let practiceQuestion = "";
    let practiceAnswer = "";

    for (const [secTitle, secBody] of Object.entries(sections)) {
      if (/原题文字|原题/i.test(secTitle)) {
        origText = secBody;
      } else if (/题目中文解释|题目解释|中文解释/i.test(secTitle)) {
        questionExplanation = secBody;
      } else if (/知识点/i.test(secTitle)) {
        knowledgePoints = secBody;
      } else if (/正确解答|解答|解析/i.test(secTitle)) {
        solution = secBody;
      } else if (/错误原因|错因/i.test(secTitle)) {
        errorAnalysis = secBody;
      } else if (/训练题|类似题/i.test(secTitle)) {
        const subAnswerMatch = secBody.match(/###+\s*(?:训练题答案|答案|类似训练题答案)\s*([\s\S]*)$/i);
        if (subAnswerMatch) {
          practiceQuestion = secBody.slice(0, subAnswerMatch.index).trim();
          practiceAnswer = subAnswerMatch[1].trim();
        } else {
          practiceQuestion = secBody;
        }
      } else if (/训练题答案/i.test(secTitle)) {
        practiceAnswer = secBody;
      }
    }

    if (!knowledgePoints && !solution && !questionExplanation) {
      questionExplanation = block.replace(/^#+.*$/gm, "").replace(/---+/g, "").trim();
    }

    results.push({
      title: title || (origText ? origText.slice(0, 30) : "导入错题"),
      text: origText,
      imageCount: images.length,
      imageNames: images.map(im => im.name),
      images,
      model: model || "导入(Markdown)",
      fields: {
        knowledgePoints,
        questionExplanation,
        solution,
        errorAnalysis,
        practiceQuestion,
        practiceAnswer
      }
    });
  }

  return results;
}
