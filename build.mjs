/* =========================================================
   北極星 Polaris — 靜態網站建置腳本
   - content/articles/*.md → 文章頁（/articles/<slug>）與文章列表（/articles）
   - index.html：注入最新文章、替 CSS/JS 加上內容雜湊版本號
   - styles.css / main.js / assets / admin 複製到 dist/
   Vercel 以 dist/ 為輸出目錄。
   ========================================================= */

import { readdir, readFile, writeFile, mkdir, rm, cp } from "node:fs/promises";
import { existsSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { marked } from "marked";
import matter from "gray-matter";

const ROOT = path.resolve(".");
const OUT = path.join(ROOT, "dist");
const CONTENT = path.join(ROOT, "content", "articles");

const SITE = "北極星 Polaris";
const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23121212'/%3E%3Cpath d='M16 7l2 7 7 2-7 2-2 7-2-7-7-2 7-2z' fill='%23fafaf8'/%3E%3C/svg%3E";

// 內容雜湊：CSS/JS 一改，網址就變，瀏覽器與 CDN 不會拿到舊檔
let ASSET_V = "dev";

marked.setOptions({ gfm: true, breaks: false });

const esc = (s = "") =>
  String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

// ---- 文章大綱（TOC）：從 ## / ### 標題抽出，產生錨點 id ----
const slugify = (text, used) => {
  let s = String(text)
    .trim()
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, "-")
    .replace(/["'<>&，。！？：；、「」『』（）()\[\]{}《》【】〈〉…—·\/\\]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!s) s = "sec";
  s = s.slice(0, 40).replace(/-+$/, "");
  let id = s;
  let n = 2;
  while (used.has(id)) id = `${s}-${n++}`;
  used.add(id);
  return id;
};

// 用 marked 的 lexer 找出 h2/h3，配 id；再把同樣的 id 塞回渲染出的 HTML
const renderArticle = (markdownContent) => {
  const used = new Set();
  const headings = [];
  for (const t of marked.lexer(markdownContent || "")) {
    if (t.type === "heading" && (t.depth === 2 || t.depth === 3)) {
      const text = String(t.text || "").replace(/[*_`]/g, "");
      headings.push({ depth: t.depth, id: slugify(text, used), text });
    }
  }
  let i = 0;
  const html = marked.parse(markdownContent || "").replace(/<h([23])>/g, (m, d) => {
    const h = headings[i++];
    return h ? `<h${d} id="${esc(h.id)}">` : m;
  });
  return { html, headings };
};

const buildTocTree = (headings) => {
  const tree = [];
  let current = null;
  for (const h of headings) {
    if (h.depth === 2) {
      current = { ...h, subs: [] };
      tree.push(current);
    } else if (current) {
      current.subs.push(h);
    } else {
      tree.push({ ...h, subs: [] });
    }
  }
  return tree;
};

// 大綱做成可彈出/收起的固定面板（position: fixed）。
// 放在文章內容「之後」：即使樣式沒載入，也不會排在標題前面。
const renderToc = (headings) => {
  if (headings.length < 3) return "";
  const items = buildTocTree(headings)
    .map((h) => {
      const subs = h.subs.length
        ? `<ul class="toc-sub">${h.subs
            .map((s) => `<li><a href="#${esc(s.id)}">${esc(s.text)}</a></li>`)
            .join("")}</ul>`
        : "";
      return `<li><a href="#${esc(h.id)}">${esc(h.text)}</a>${subs}</li>`;
    })
    .join("");

  return `
    <button type="button" class="toc-toggle" id="tocToggle" aria-expanded="false" aria-controls="tocPanel">
      <span class="toc-toggle-icon" aria-hidden="true">☰</span>大綱
    </button>
    <div class="toc-backdrop" id="tocBackdrop"></div>
    <nav class="toc-panel" id="tocPanel" aria-label="文章大綱">
      <button type="button" class="toc-panel-close" id="tocPanelClose" aria-label="關閉大綱">✕</button>
      <p class="toc-title">本文大綱</p>
      <ol class="toc-list">${items}</ol>
    </nav>`;
};

// ---------- 多語系（zh 在根目錄；en、ja 在 /en、/ja） ----------
const BASE = "https://www.harryhsieh.com";
const LANGS = ["zh", "en", "ja"];
const WORKSHOP_URL = "https://workshop.harryhsieh.com/teachandlearning/";

const L = {
  zh: {
    htmlLang: "zh-Hant", locale: "zh_TW", site: "北極星 Polaris", author: "謝孟翔 Harry",
    skip: "跳到主要內容", navLabel: "主選單", langLabel: "語言", switchLabel: "中",
    nav: { about: "關於", work: "工作坊 ↗", software: "軟體服務", articles: "文章", contact: "聯絡" },
    footer: ["謝孟翔 Harry", "讓科學教育，回到好奇心與思考。"],
    external: "外部連結 ↗",
    software: {
      title: "軟體服務", desc: "謝孟翔 Harry 為教學現場開發的軟體與網頁服務。",
      h1: "我開發的軟體與網頁服務", sub: "從課堂現場遇到的問題出發，自己動手做的工具。",
      status: "已上線", tag: "像 Keynote 一樣簡潔的互動簡報",
      body: "學員掃碼就能投票、貼想法、上傳作品，並在策展區互相觀摩。內附「課堂火花」點子牆，讓每個人的想法在課堂上被看見。",
      btn: "前往 Inspira ↗", soon: "更多服務整理中，陸續加入。",
    },
    articles: {
      title: "文章", desc: "謝孟翔 Harry 整理十五年教學裡最重要的一些思考，寫成文章分享出來。",
      h1: "我正在寫的東西", sub: "我正在整理十五年教學裡最重要的一些思考，寫成文章分享出來。", note: "",
      empty: ["我為什麼要用 AI 重新思考教學設計", "十五年教學經驗中，我學到最重要的一件事", "從師鐸獎得主到教育機關：我對台灣科學教育的觀察", "「有趣」是怎麼設計出來的？PBL 教學的實務心得"],
      soon: "敬請期待——第一批文章正在整理中。",
    },
    about: {
      title: "關於我", desc: "謝孟翔 Harry：十五年理化／物理教師、師鐸獎得主。我的故事、我相信的事，以及教學實績。",
      h1: "關於我", sub: "我的故事、我相信的事，以及我擅長的事。",
    },
  },
  en: {
    htmlLang: "en", locale: "en_US", site: "Polaris", author: "Harry Hsieh",
    skip: "Skip to main content", navLabel: "Main menu", langLabel: "Language", switchLabel: "EN",
    nav: { about: "About", work: "Workshop ↗", software: "Software", articles: "Writing", contact: "Contact" },
    footer: ["Harry Hsieh", "Bringing science education back to curiosity and thinking."],
    external: "External link ↗",
    software: {
      title: "Software", desc: "Software and web services Harry Hsieh builds for the classroom.",
      h1: "Software and web services I build", sub: "Tools I made myself, starting from problems I ran into in the classroom.",
      status: "Live", tag: "Interactive presentations as clean as Keynote",
      body: "Participants scan a code to vote, post ideas and upload their work, then browse each other’s creations in a gallery. It includes “Classroom Sparks,” an idea wall that lets everyone’s thoughts be seen in class.",
      btn: "Go to Inspira ↗", soon: "More services are on the way.",
    },
    articles: {
      title: "Writing", desc: "Harry Hsieh writes up the most important ideas from fifteen years of teaching.",
      h1: "What I’m writing", sub: "I’m distilling the most important ideas from fifteen years of teaching into articles to share.",
      note: "Articles are currently written in Chinese.",
      empty: ["Why I use AI to rethink instructional design", "The most important thing I learned in fifteen years of teaching", "From Shi-Duo Award winner to education agency: my view of science education in Taiwan", "How is “fun” designed? Practical notes on project-based learning"],
      soon: "Coming soon — the first articles are being prepared.",
    },
    about: {
      title: "About", desc: "Harry Hsieh: a physics and chemistry teacher of fifteen years and Shi-Duo Award winner. My story, what I believe, and my teaching record.",
      h1: "About me", sub: "My story, what I believe, and what I’m good at.",
    },
  },
  ja: {
    htmlLang: "ja", locale: "ja_JP", site: "北極星 Polaris", author: "謝孟翔 Harry",
    skip: "メインコンテンツへ移動", navLabel: "メインメニュー", langLabel: "言語", switchLabel: "日",
    nav: { about: "紹介", work: "ワークショップ ↗", software: "ツール", articles: "記事", contact: "連絡" },
    footer: ["謝孟翔 Harry", "科学教育を、好奇心と思考へ。"],
    external: "外部リンク ↗",
    software: {
      title: "ソフトウェア", desc: "謝孟翔 Harry が教育現場のために開発したソフトウェアと Web サービス。",
      h1: "開発したソフトウェアと Web サービス", sub: "授業の現場で出会った課題から、自分の手で作ったツールです。",
      status: "公開中", tag: "Keynote のようにシンプルなインタラクティブ・プレゼン",
      body: "参加者は QR コードを読み取って投票し、アイデアを投稿し、作品をアップロードできます。ギャラリーでお互いの作品を鑑賞することも可能。「授業のひらめき（課堂火花）」というアイデアウォールも備え、一人ひとりの考えが授業の中で見えるようにします。",
      btn: "Inspira へ ↗", soon: "今後、サービスを順次追加していきます。",
    },
    articles: {
      title: "記事", desc: "謝孟翔 Harry が、15年の教育経験で最も大切だった考えを記事にまとめています。",
      h1: "いま書いていること", sub: "15年の教育経験で最も大切だった考えを整理して、記事として共有しています。",
      note: "記事は現在、中国語で書かれています。",
      empty: ["なぜ AI で授業設計を考え直すのか", "15年の教育経験で学んだ、いちばん大切なこと", "師鐸賞の受賞者から教育行政へ：台湾の科学教育への観察", "「おもしろさ」はどう設計されるのか？PBL 授業の実践メモ"],
      soon: "公開準備中です。最初の記事をお待ちください。",
    },
    about: {
      title: "私について", desc: "謝孟翔 Harry：15年の理科（化学・物理）教師、師鐸賞受賞。私のこれまでの歩み、信じていること、教育実績。",
      h1: "私について", sub: "これまでの歩み、信じていること、得意なこと。",
    },
  },
};

// 各ページの網址（zh 在根目錄，en／ja 在 /en、/ja）
const urlOf = (lang, key) => {
  if (key === "home") return lang === "zh" ? "/" : `/${lang}`;
  return lang === "zh" ? `/${key}` : `/${lang}/${key}`;
};
const homeAnchor = (lang, hash) => (lang === "zh" ? `/${hash}` : `/${lang}${hash}`);

// key：此頁在三種語言中的對應頁（home / about / software / articles）；文章內頁用 articles
const header = (lang, key) => {
  const t = L[lang];
  const switcher = LANGS.map(
    (l) =>
      `<a href="${urlOf(l, key)}" lang="${L[l].htmlLang}" hreflang="${L[l].htmlLang}"${
        l === lang ? ' aria-current="page"' : ""
      }>${L[l].switchLabel}</a>`
  ).join("");
  return `
<a class="skip-link" href="#main">${t.skip}</a>
<header class="site-header on-dark" id="siteHeader">
  <div class="wrap header-inner">
    <a class="brand" href="${urlOf(lang, "home")}"><span class="brand-zh">北極星</span><span class="brand-en">Polaris</span></a>
    <div class="header-right">
      <nav class="site-nav" aria-label="${t.navLabel}">
        <a href="${urlOf(lang, "about")}">${t.nav.about}</a>
        <a href="${WORKSHOP_URL}" target="_blank" rel="noopener">${t.nav.work}</a>
        <a href="${urlOf(lang, "software")}">${t.nav.software}</a>
        <a href="${urlOf(lang, "articles")}">${t.nav.articles}</a>
        <a href="${homeAnchor(lang, "#contact")}">${t.nav.contact}</a>
      </nav>
      <div class="lang-switch" role="group" aria-label="${t.langLabel}">${switcher}</div>
    </div>
  </div>
</header>`;
};

const footer = (lang) => {
  const t = L[lang];
  return `
<footer class="site-footer">
  <div class="wrap footer-inner">
    <p>© <span id="year">2026</span> ${t.footer[0]}</p>
    <p>${t.site} ｜ ${t.footer[1]}</p>
  </div>
</footer>`;
};

// <head> 裡的小腳本：加上 .js 讓進場動畫只在有 JS 時啟用；
// 3 秒後無論如何都顯示內容（main.js 載入失敗時的保險）。
const JS_FLAG = `<script>document.documentElement.classList.add("js");setTimeout(function(){document.documentElement.classList.add("show-all")},3000)</script>`;

const page = ({ lang = "zh", key = "articles", alt = true, title, description, content, ogType = "website" }) => {
  const t = L[lang];
  const alternates = alt
    ? LANGS.map((l) => `<link rel="alternate" hreflang="${L[l].htmlLang}" href="${BASE}${urlOf(l, key)}" />`).join("\n") +
      `\n<link rel="alternate" hreflang="x-default" href="${BASE}${urlOf("zh", key)}" />`
    : "";
  return `<!doctype html>
<html lang="${t.htmlLang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<meta name="author" content="${esc(t.author)}" />
<meta property="og:type" content="${ogType}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:locale" content="${t.locale}" />
<meta name="theme-color" content="#fdfdfc" />
<link rel="icon" href="${FAVICON}" />
${alternates}
${JS_FLAG}
<link rel="stylesheet" href="/styles.css?v=${ASSET_V}" />
</head>
<body>
${header(lang, key)}
<main id="main">
${content}
</main>
${footer(lang)}
<script src="/main.js?v=${ASSET_V}" defer></script>
</body>
</html>
`;
};

const fmtDate = (v) => {
  if (!v) return "";
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(
    d.getDate()
  ).padStart(2, "0")}`;
};

const articlePage = (a) => {
  const toc = renderToc(a.headings);
  // 摘要太長（多半是把內文貼進摘要欄）就不在文章頁重複顯示
  const showSummary = a.summaryText && a.summaryText.length <= 180;
  const content = `
  <article class="article">
    <header class="page-hero">
      <div class="wrap narrow">
        <a class="back-link" href="/articles">← 回文章列表</a>
        <p class="post-meta reveal">${esc(a.dateText)}${a.tag ? ` ｜ ${esc(a.tag)}` : ""}</p>
        <h1 class="reveal">${esc(a.title)}</h1>
        ${showSummary ? `<p class="post-summary reveal">${esc(a.summaryText)}</p>` : ""}
      </div>
    </header>
    <div class="wrap narrow article-main">
      <div class="article-body">
${a.html}
      </div>
      <a class="back-link" href="/articles">← 回文章列表</a>
    </div>${toc}
  </article>`;

  return page({
    lang: "zh",
    key: "articles", // 語言切換時，EN／日 會連到各自的文章列表
    alt: false,
    title: `${a.title}｜${SITE}`,
    description: a.summaryText ? a.summaryText.slice(0, 150) : a.title,
    ogType: "article",
    content,
  });
};

const card = (a, lang = "zh") => {
  const zhAttr = lang === "zh" ? "" : ' lang="zh-Hant"'; // 文章本身是中文
  const inner = `
        <time>${esc(a.dateText)}</time>
        <h2>${esc(a.title)}${a.external ? ` <span class="card-ext">${L[lang].external}</span>` : ""}</h2>
        ${a.summaryText ? `<p>${esc(a.summaryText)}</p>` : ""}`;
  return a.external
    ? `<li class="article-card"><a href="${esc(a.external)}" target="_blank" rel="noopener"${zhAttr}>${inner}</a></li>`
    : `<li class="article-card"><a href="/articles/${esc(a.slug)}"${zhAttr}>${inner}</a></li>`;
};

const articleList = (arts, lang = "zh") =>
  `<ul class="article-list">\n${arts.map((a) => card(a, lang)).join("\n")}\n      </ul>`;

const emptyState = (lang) => `
      <ul class="planned reveal">
${L[lang].articles.empty.map((x) => `        <li>${x}</li>`).join("\n")}
      </ul>
      <p class="soon reveal">${L[lang].articles.soon}</p>`;

const indexPage = (arts, lang = "zh") => {
  const t = L[lang].articles;
  return page({
    lang,
    key: "articles",
    title: `${t.title}｜${L[lang].site}`,
    description: t.desc,
    content: `
  <section class="page-hero">
    <div class="wrap list">
      <h1 class="page-title reveal">${t.h1}</h1>
      <p class="page-sub reveal">${t.sub}</p>
    </div>
  </section>
  <section class="page">
    <div class="wrap list">
      ${t.note ? `<p class="lang-note reveal">${t.note}</p>` : ""}
      ${arts.length ? articleList(arts, lang) : emptyState(lang)}
    </div>
  </section>`,
  });
};

const softwarePage = (lang = "zh") => {
  const t = L[lang].software;
  return page({
    lang,
    key: "software",
    title: `${t.title}｜${L[lang].site}`,
    description: t.desc,
    content: `
  <section class="page-hero">
    <div class="wrap list">
      <h1 class="page-title reveal">${t.h1}</h1>
      <p class="page-sub reveal">${t.sub}</p>
    </div>
  </section>
  <section class="page">
    <div class="wrap list">
      <ul class="products">
        <li class="product card reveal">
          <div class="product-head">
            <h2>Inspira</h2>
            <span class="status open">${t.status}</span>
          </div>
          <p class="product-tag">${t.tag}</p>
          <p>${t.body}</p>
          <p class="product-links">
            <a class="btn" href="https://inspira.tw" target="_blank" rel="noopener">${t.btn}</a>
          </p>
        </li>
      </ul>
      <p class="soon reveal">${t.soon}</p>
    </div>
  </section>`,
  });
};

const aboutPage = (body, lang = "zh") => {
  const t = L[lang].about;
  return page({
    lang,
    key: "about",
    title: `${t.title}｜${L[lang].site}`,
    description: t.desc,
    content: `
  <section class="page-hero">
    <div class="wrap">
      <h1 class="page-title reveal">${t.h1}</h1>
      <p class="page-sub reveal">${t.sub}</p>
    </div>
  </section>
  <div class="wrap">
${body}
  </div>`,
  });
};

const HOME_META = {
  zh: {
    title: "北極星 Polaris ｜ 謝孟翔 Harry",
    description: "十五年理化／物理教師、師鐸獎得主謝孟翔（Harry）的個人網站「北極星 Polaris」。相信科學不是選擇題篩選出來的資格，而是每個孩子與生俱來的好奇心。這裡記錄我正在做的事——教師工作坊、課程規劃，以及 AI 時代下的科學教育。",
  },
  en: {
    title: "Polaris ｜ Harry Hsieh",
    description: "Personal website of Harry Hsieh (謝孟翔), a physics and chemistry teacher of fifteen years and Shi-Duo Award winner. Science is not a qualification sifted out by multiple-choice tests; it is the curiosity every child is born with. Teacher workshops, curriculum planning and science education in the age of AI.",
  },
  ja: {
    title: "北極星 Polaris ｜ 謝孟翔 Harry",
    description: "15年の理科（化学・物理）教師で師鐸賞受賞の謝孟翔（Harry）の個人サイト「北極星 Polaris」。科学は選択式テストで選別される資格ではなく、すべての子どもが生まれながらに持つ好奇心。教師向けワークショップ、教育課程の計画、AI 時代の科学教育。",
  },
};

const hash8 = (...buffers) => {
  const h = crypto.createHash("md5");
  for (const b of buffers) h.update(b);
  return h.digest("hex").slice(0, 8);
};

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  // 版本號 = styles.css + main.js 的內容雜湊
  ASSET_V = hash8(
    await readFile(path.join(ROOT, "styles.css")),
    await readFile(path.join(ROOT, "main.js"))
  );

  // 靜態檔原樣複製
  for (const f of ["styles.css", "main.js"]) {
    if (existsSync(path.join(ROOT, f))) await cp(path.join(ROOT, f), path.join(OUT, f));
  }
  for (const d of ["assets", "admin", "card"]) {
    if (existsSync(path.join(ROOT, d)))
      await cp(path.join(ROOT, d), path.join(OUT, d), { recursive: true });
  }

  // workshop.harryhsieh.com 的頁面（vercel.json 依網域把該子網域改寫到 /workshop/）
  const WORKSHOP = path.join(ROOT, "workshop", "teachandlearning");
  if (existsSync(WORKSHOP))
    await cp(WORKSHOP, path.join(OUT, "workshop", "teachandlearning"), { recursive: true });

  // 讀文章
  let files = [];
  try {
    files = (await readdir(CONTENT)).filter((f) => f.endsWith(".md"));
  } catch {
    console.warn("（沒有 content/articles/ 資料夾，跳過文章）");
  }

  const articles = [];
  for (const file of files) {
    const raw = await readFile(path.join(CONTENT, file), "utf8");
    const { data, content } = matter(raw);
    if (data.draft) {
      console.log("略過草稿：", file);
      continue;
    }
    if (!data.title) {
      console.warn("略過（沒有標題）：", file);
      continue;
    }
    const slug = String(data.slug || file.replace(/\.md$/, "")).trim();
    const { html, headings } = renderArticle(content);
    // 標題／摘要欄位是純文字：把使用者誤貼的 Markdown 粗體、行內程式碼符號拿掉
    const plain = (v) => String(v || "").replace(/\*\*|__|`/g, "");
    const summary = plain(data.summary);
    articles.push({
      title: plain(data.title),
      summary,
      summaryText: String(summary).replace(/\s+/g, " ").trim(),
      tag: data.tag || "",
      slug,
      external: data.external || "",
      date: data.date ? new Date(data.date) : new Date(0),
      dateText: fmtDate(data.date),
      html,
      headings,
    });
  }
  articles.sort((a, b) => b.date - a.date);

  await mkdir(path.join(OUT, "articles"), { recursive: true });
  for (const a of articles) {
    if (a.external) continue;
    await writeFile(path.join(OUT, "articles", `${a.slug}.html`), articlePage(a));
  }
  for (const lang of LANGS) {
    const pre = lang === "zh" ? "" : lang;
    const outDir = path.join(OUT, pre);
    await mkdir(outDir, { recursive: true });
    const suffix = lang === "zh" ? "" : `.${lang}`;

    // 文章列表、軟體服務、關於
    const listHtml = indexPage(articles, lang);
    await writeFile(path.join(outDir, "articles.html"), listHtml);
    const softwareHtml = softwarePage(lang);
    await writeFile(path.join(outDir, "software.html"), softwareHtml);
    const aboutSrc = path.join(ROOT, "content", `about${suffix}.html`);
    if (existsSync(aboutSrc))
      await writeFile(path.join(outDir, "about.html"), aboutPage(await readFile(aboutSrc, "utf8"), lang));
    // 中文版另外寫成資料夾形式，讓本機簡易伺服器也能開（線上用 cleanUrls）
    if (lang === "zh") {
      for (const [name, html] of [["articles", listHtml], ["software", softwareHtml]]) {
        await mkdir(path.join(outDir, name), { recursive: true });
        await writeFile(path.join(outDir, name, "index.html"), html);
      }
      if (existsSync(aboutSrc)) {
        await mkdir(path.join(outDir, "about"), { recursive: true });
        await writeFile(path.join(outDir, "about", "index.html"), aboutPage(await readFile(aboutSrc, "utf8"), lang));
      }
    }

    // 首頁：套頁首頁尾、注入最新三篇
    const homeSrc = path.join(ROOT, "content", `home${suffix}.html`);
    if (existsSync(homeSrc)) {
      const body = (await readFile(homeSrc, "utf8")).replace(
        "<!--LATEST_ARTICLES-->",
        articles.length ? articleList(articles.slice(0, 3), lang) : ""
      );
      const home = page({ lang, key: "home", ...HOME_META[lang], content: body });
      await writeFile(path.join(outDir, "index.html"), home);
    }
  }

  console.log(`完成：${articles.length} 篇文章，資源版本 ${ASSET_V} → dist/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
