#!/usr/bin/env node
/**
 * Build The BuzzBuzz Trail from content/guides/*.md into static HTML.
 *
 *   node scripts/build-guides.mjs
 *
 * Source of truth is the markdown. Generated pages live in /guides so the
 * site can keep shipping as static files (no CMS, no framework).
 * Commit the markdown, generated HTML, and generated sitemap.
 *
 * A file is published when:
 *   - it does not start with _
 *   - frontmatter draft is not true
 *   - filename matches slug
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const contentDir = path.join(root, "content", "guides");
const privacySource = "content/legal/privacy-policy.md";
const outDir = path.join(root, "guides");
const site = "https://buzzbuzz.club";
const authorPath = "/about/michael-holker/";
const author = {
  "@type": "Person",
  "@id": `${site}${authorPath}#person`,
  name: "Michael Holker",
  url: `${site}${authorPath}`,
};
const defaultImage = `${site}/share-image-light.png`;

const AREAS = [
  { id: "touch-grass", emoji: "🌿", name: "Touch Grass", note: "Get outside. The fancy goals can wait." },
  { id: "with-friends", emoji: "👯", name: "With Friends", note: "Walks that work better with a group chat." },
  { id: "challenge", emoji: "🔥", name: "Challenge Me", note: "Small dares with a finish line." },
  { id: "after-dark", emoji: "🌙", name: "After Dark", note: "When the streetlights come on." },
  { id: "step-nerd", emoji: "🧠", name: "Step Nerd Stuff", note: "Strangely specific answers about steps." },
  { id: "stories", emoji: "🐝", name: "BuzzBuzz Stories", note: "Notes from inside the hive." },
];

const QUESTS = {
  "quick-quest": "Quick Quest",
  "hive-challenge": "Hive Challenge",
  "seasonal-quest": "Seasonal Quest 🎃",
  beginner: "Beginner",
  "night-walk": "Night Walk",
  story: "Hive Note",
};

const areaById = Object.fromEntries(AREAS.map((area) => [area.id, area]));

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unquote(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseFrontmatter(raw) {
  const text = raw.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) {
    throw new Error("missing opening frontmatter");
  }
  const end = text.indexOf("\n---\n", 4);
  if (end === -1) throw new Error("missing closing frontmatter");
  const data = {};
  let listKey = null;
  for (const line of text.slice(4, end).split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item) {
      if (!listKey) throw new Error(`list item outside a list: ${line}`);
      data[listKey].push(unquote(item[1].trim()));
      continue;
    }
    const field = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!field) throw new Error(`bad frontmatter line: ${line}`);
    const key = field[1];
    const value = field[2].trim();
    if (value === "") {
      data[key] = [];
      listKey = key;
    } else if (value === "true" || value === "false") {
      data[key] = value === "true";
      listKey = null;
    } else if (key === "order" && /^\d+$/.test(value)) {
      data[key] = Number(value);
      listKey = null;
    } else {
      data[key] = unquote(value);
      listKey = null;
    }
  }
  return { data, body: text.slice(end + 5).trim() };
}

function safeUrl(url) {
  if (
    url.startsWith("/") ||
    url.startsWith("#") ||
    url.startsWith("https://") ||
    url.startsWith("http://") ||
    url.startsWith("mailto:")
  ) {
    return url;
  }
  return null;
}

function inline(raw) {
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let html = "";
  let last = 0;
  for (const match of raw.matchAll(re)) {
    html += escapeHtml(raw.slice(last, match.index));
    if (match[1] !== undefined) {
      const href = safeUrl(match[2]);
      if (!href) throw new Error(`unsafe link: ${match[2]}`);
      html += `<a href="${escapeHtml(href)}">${escapeHtml(match[1])}</a>`;
    } else if (match[3] !== undefined) {
      html += `<strong>${inline(match[3])}</strong>`;
    } else {
      html += `<em>${escapeHtml(match[4])}</em>`;
    }
    last = match.index + match[0].length;
  }
  html += escapeHtml(raw.slice(last));
  return html;
}

function headingId(text, used) {
  const base = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "section";
  let id = base;
  let n = 2;
  while (used.has(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  used.add(id);
  return id;
}

function beeAside(raw) {
  const paragraphs = raw
    .trim()
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((part) => `  <p>${inline(part)}</p>`)
    .join("\n");
  return `<aside class="bee-says">\n  <p class="bee-says-label"><span aria-hidden="true">🐝</span> Bee says</p>\n${paragraphs}\n</aside>`;
}

function splitTableRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length > 1 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function tableHtml(header, rows) {
  const head = header.map((cell) => `<th scope="col">${inline(cell)}</th>`).join("");
  const body = rows
    .map((row) => {
      const cells = header.map((_, index) => `<td>${inline(row[index] || "")}</td>`).join("");
      return `    <tr>${cells}</tr>`;
    })
    .join("\n");
  return `<div class="table-scroll">\n<table>\n  <thead>\n    <tr>${head}</tr>\n  </thead>\n  <tbody>\n${body}\n  </tbody>\n</table>\n</div>`;
}

function markdownToHtml(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  const usedIds = new Set();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (line.trim() === ":::bee") {
      i += 1;
      const buf = [];
      while (i < lines.length && lines[i].trim() !== ":::") {
        buf.push(lines[i]);
        i += 1;
      }
      if (i >= lines.length) throw new Error("unclosed :::bee block");
      i += 1;
      blocks.push(beeAside(buf.join("\n")));
      continue;
    }
    const heading = /^(#{2,3})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      const id = headingId(text, usedIds);
      blocks.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(`  <li>${inline(lines[i].replace(/^[-*]\s+/, ""))}</li>`);
        i += 1;
      }
      blocks.push(`<ul>\n${items.join("\n")}\n</ul>`);
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(`  <li>${inline(lines[i].replace(/^\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      blocks.push(`<ol>\n${items.join("\n")}\n</ol>`);
      continue;
    }
    if (line.trim().startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const header = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        if (!isTableSeparator(lines[i])) rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push(tableHtml(header, rows));
      continue;
    }
    const buf = [line.trim()];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("|") &&
      !/^(#{2,3}\s|:::bee\s*$|[-*]\s|\d+\.\s)/.test(lines[i])
    ) {
      buf.push(lines[i].trim());
      i += 1;
    }
    blocks.push(`<p>${inline(buf.join(" "))}</p>`);
  }

  return blocks.join("\n\n");
}

function plainFaqText(markdown) {
  return markdown
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function extractFaq(body) {
  const lines = body.split("\n").map((line) => line.trim());
  const start = lines.findIndex((line) => /^## FAQ$/i.test(line));
  if (start === -1) return [];

  const questions = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##(?:\s|$)/.test(line)) break;
    if (/^###(?:\s|$)/.test(line)) {
      questions.push({ question: plainFaqText(line.slice(3)), answerLines: [] });
    } else if (line && questions.length) {
      questions[questions.length - 1].answerLines.push(line);
    }
  }

  if (!questions.length) throw new Error("FAQ requires at least one question and answer");
  return questions.map(({ question, answerLines }) => {
    if (!question) throw new Error("FAQ question is empty");
    const answer = plainFaqText(answerLines.join(" "));
    if (!answer) throw new Error(`FAQ question is missing an answer: ${question}`);
    return { question, answer };
  });
}

function loadArticles() {
  const articles = [];
  for (const file of fs.readdirSync(contentDir).sort()) {
    if (!file.endsWith(".md") || file.startsWith("_")) continue;
    const full = path.join(contentDir, file);
    let parsed;
    try {
      parsed = parseFrontmatter(fs.readFileSync(full, "utf8"));
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
    const article = parsed.data;
    article.body = parsed.body;
    article.source = file;
    if (article.draft) continue;
    for (const key of ["title", "description", "slug", "date", "category", "questType"]) {
      if (!article[key]) throw new Error(`${file}: missing ${key}`);
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(article.slug)) {
      throw new Error(`${file}: slug must be lowercase words separated by hyphens`);
    }
    if (file !== `${article.slug}.md`) {
      throw new Error(`${file}: filename must match slug (${article.slug}.md)`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(article.date)) {
      throw new Error(`${file}: date must be YYYY-MM-DD`);
    }
    if (article.updated && !/^\d{4}-\d{2}-\d{2}$/.test(article.updated)) {
      throw new Error(`${file}: updated must be YYYY-MM-DD`);
    }
    if (article.updated && article.updated < article.date) {
      throw new Error(`${file}: updated cannot be earlier than date`);
    }
    if (!areaById[article.category]) {
      throw new Error(`${file}: unknown category "${article.category}"`);
    }
    if (!QUESTS[article.questType]) {
      throw new Error(`${file}: unknown questType "${article.questType}"`);
    }
    article.chips = Array.isArray(article.chips) ? article.chips : [];
    article.related = Array.isArray(article.related) ? article.related : [];
    article.sources = (Array.isArray(article.sources) ? article.sources : []).map((item) => {
      const match = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(String(item).trim());
      if (!match) throw new Error(`${file}: source must be a markdown link: ${item}`);
      return { title: match[1], url: match[2] };
    });
    const answerKeys = ["answerKicker", "answerFigure", "answerNote"];
    const answerCount = answerKeys.filter((key) => article[key]).length;
    if (answerCount !== 0 && answerCount !== answerKeys.length) {
      throw new Error(`${file}: answerKicker, answerFigure, and answerNote must be set together`);
    }
    article.featured = Boolean(article.featured);
    try {
      article.faq = extractFaq(article.body);
    } catch (error) {
      throw new Error(`${file}: ${error.message}`);
    }
    article.html = markdownToHtml(article.body);
    articles.push(article);
  }

  const bySlug = new Map(articles.map((article) => [article.slug, article]));
  for (const article of articles) {
    for (const slug of article.related) {
      if (!bySlug.has(slug) || slug === article.slug) {
        throw new Error(`${article.source}: related slug not found: ${slug}`);
      }
    }
  }
  return articles;
}

function compareQuests(a, b) {
  if (a.featured !== b.featured) return a.featured ? -1 : 1;
  if (a.order != null && b.order != null && a.order !== b.order) return a.order - b.order;
  return b.date.localeCompare(a.date);
}

function pageTitle(article) {
  const base = article.seoTitle || article.title;
  return base.includes("BuzzBuzz") ? base : `${base} | BuzzBuzz`;
}

function metaParts(article) {
  const parts = [...article.chips];
  if (article.readTime) parts.push(article.readTime);
  return parts;
}

function kicker(article) {
  return `${QUESTS[article.questType]} · ${areaById[article.category].name}`;
}

function formatDate(iso) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function modifiedDate(article) {
  return article.updated || article.date;
}

function articleUrl(slug) {
  return `${site}/guides/${slug}`;
}

function imageUrl(article) {
  if (!article.hero) return defaultImage;
  if (article.hero.startsWith("http://") || article.hero.startsWith("https://")) return article.hero;
  return `${site}${article.hero.startsWith("/") ? "" : "/"}${article.hero}`;
}

function jsonScript(data) {
  const json = JSON.stringify(data, null, 2).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">\n${json}\n  </script>`;
}

const appleSvg = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.05 12.04c-.03-2.83 2.31-4.19 2.42-4.26-1.32-1.93-3.38-2.2-4.11-2.22-1.75-.18-3.42 1.03-4.31 1.03-.89 0-2.27-1.01-3.74-.98-1.92.03-3.7 1.12-4.69 2.84-2 3.47-.51 8.6 1.43 11.42.95 1.38 2.08 2.92 3.56 2.87 1.43-.06 1.97-.92 3.7-.92 1.72 0 2.21.92 3.72.89 1.54-.03 2.51-1.4 3.45-2.79 1.09-1.6 1.54-3.15 1.57-3.23-.03-.01-3.01-1.15-3.04-4.58zM14.34 3.65c.79-.96 1.32-2.29 1.18-3.62-1.14.05-2.52.76-3.34 1.71-.73.85-1.37 2.21-1.2 3.51 1.27.1 2.57-.65 3.36-1.6z"/></svg>`;

const playSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="gpA" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#00d4ff"/><stop offset="1" stop-color="#00b8e6"/></linearGradient><linearGradient id="gpB" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#ffce00"/><stop offset="1" stop-color="#ffa800"/></linearGradient><linearGradient id="gpC" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#ff3a44"/><stop offset="1" stop-color="#c31162"/></linearGradient><linearGradient id="gpD" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#00f076"/><stop offset="1" stop-color="#00c853"/></linearGradient></defs><path fill="url(#gpA)" d="M3.6 1.7c-.4.4-.6 1-.6 1.8v17c0 .8.2 1.4.6 1.8l.1.1L13.2 13v-.2L3.7 1.7h-.1z"/><path fill="url(#gpB)" d="M16.4 16.2 13.2 13v-.2l3.2-3.2.1.1 3.8 2.2c1.1.6 1.1 1.6 0 2.2l-3.8 2.2-.1-.1z"/><path fill="url(#gpC)" d="M16.5 16.1 13.2 12.8 3.6 22.4c.4.4 1 .4 1.7 0l11.2-6.3"/><path fill="url(#gpD)" d="M16.5 9.7 5.3 3.4c-.7-.4-1.3-.4-1.7 0l9.6 9.6 3.3-3.3z"/></svg>`;

function storeBadges(prefix = "gp") {
  const play = playSvg.replaceAll('id="gp', `id="${prefix}`).replaceAll("url(#gp", `url(#${prefix}`);
  return `<nav class="cta-row" aria-label="Download BuzzBuzz">
      <a href="https://apps.apple.com/us/app/buzzbuzz-step-tracker/id6767195595" class="store-badge" target="_blank" rel="noopener" aria-label="Download BuzzBuzz on the App Store">
        ${appleSvg}
        <span class="badge-text"><span class="badge-small">Download on the</span><span class="badge-large">App Store</span></span>
      </a>
      <a href="https://play.google.com/store/apps/details?id=com.buzzbuzz.steptracker" class="store-badge" target="_blank" rel="noopener" aria-label="Get BuzzBuzz on Google Play">
        ${play}
        <span class="badge-text"><span class="badge-small">Get it on</span><span class="badge-large">Google Play</span></span>
      </a>
    </nav>`;
}

function footerHtml({ trailCurrent = false, privacyCurrent = false } = {}) {
  const trail = trailCurrent
    ? `<span aria-current="page">Trail</span>`
    : `<a href="/guides">Trail</a>`;
  const privacy = privacyCurrent
    ? `<span aria-current="page">Privacy Policy</span>`
    : `<a href="/privacy">Privacy Policy</a>`;
  return `<footer class="site-footer">
    <nav class="footer-links" aria-label="Footer">
      <a class="ig-link" href="https://www.instagram.com/buzzbuzz_stepcount/" target="_blank" rel="noopener me" aria-label="Follow BuzzBuzz on Instagram">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/></svg>
        @buzzbuzz_stepcount
      </a>
      <span class="dot" aria-hidden="true">·</span>
      ${trail}
      <span class="dot" aria-hidden="true">·</span>
      ${privacy}
    </nav>
    <div class="launchkoala-badge">
      <!-- Temporary LaunchKoala verification badge -->
      <a href="https://launchkoala.com/products/product-f49894fb" target="_blank" rel="noopener" aria-label="Featured on LaunchKoala" style="display:inline-block;text-decoration:none"><img src="https://launchkoala.com/brand-new/badges/launchkoala-featured-badge.svg" alt="Featured on LaunchKoala" width="240" height="64" style="display:block;max-width:100%;height:auto" /></a>
    </div>
    <p>BuzzBuzz &copy; 2026 &middot; walk. snap. buzz.</p>
  </footer>`;
}

function qrHtml(source) {
  return `<a class="qr-download-card" href="/download?source=${source}">
    <img src="/buzzbuzz-download-qr.svg" alt="QR code to download BuzzBuzz" width="328" height="328" decoding="async" />
    <span class="qr-download-title">Get BuzzBuzz</span>
    <span class="qr-download-hint">Scan with your phone</span>
  </a>`;
}

function brandHtml() {
  return `<a class="brand" href="/">
      <img src="/app-icon.png" alt="" width="84" height="84" />
      <span>BuzzBuzz</span>
    </a>`;
}

function pageShell({
  title,
  description,
  canonical,
  ogType,
  image,
  imageAlt,
  extraMeta = "",
  jsonLd = [],
  body,
  comment,
  bodyClass = "",
  headExtras = "",
  source = "guides",
  robots = "index, follow, max-snippet:-1, max-image-preview:large",
}) {
  const schemas = jsonLd.map((entry) => `  ${jsonScript(entry)}`).join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <!-- ${comment} -->
  <script src="/posthog-config.js"></script>
  <script src="/posthog.js"></script>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="theme-color" content="#efaa08" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <meta name="author" content="BuzzBuzz" />
  <meta name="robots" content="${escapeHtml(robots)}" />
  <link rel="canonical" href="${escapeHtml(canonical)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:type" content="${ogType}" />
  <meta property="og:site_name" content="BuzzBuzz" />
  <meta property="og:url" content="${escapeHtml(canonical)}" />
  <meta property="og:locale" content="en_US" />
  <meta property="og:image" content="${escapeHtml(image)}" />
  ${image === defaultImage ? `<meta property="og:image:width" content="1200" />\n  <meta property="og:image:height" content="630" />` : ""}
  <meta property="og:image:alt" content="${escapeHtml(imageAlt)}" />
  ${extraMeta}
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(description)}" />
  <meta name="twitter:image" content="${escapeHtml(image)}" />
  <link rel="icon" type="image/png" sizes="48x48" href="https://buzzbuzz.club/favicon-48.png" />
  <link rel="icon" type="image/png" sizes="192x192" href="https://buzzbuzz.club/favicon-192.png" />
  <link rel="shortcut icon" href="https://buzzbuzz.club/favicon.ico" />
  <link rel="apple-touch-icon" sizes="180x180" href="https://buzzbuzz.club/apple-touch-icon.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Baloo+2:wght@500;700;800&display=swap" />
  <link rel="stylesheet" href="/guides/trail.css" />
  <link rel="stylesheet" href="/sticky-widgets.css" />
${headExtras}${schemas}
</head>
<body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ""}>
  <a class="skip-link" href="#main">Skip to main content</a>
${body}
  <script>
    (function () {
      var properties = { source: ${JSON.stringify(source)} };
      document.querySelectorAll('a[href^="https://apps.apple.com/"]').forEach(function (link) {
        link.addEventListener("click", function () {
          if (typeof window.buzzbuzzCapture === "function") {
            window.buzzbuzzCapture("app_store_clicked", properties);
          }
        });
      });
      document.querySelectorAll('a[href^="https://play.google.com/store/"]').forEach(function (link) {
        link.addEventListener("click", function () {
          if (typeof window.buzzbuzzCapture === "function") {
            window.buzzbuzzCapture("play_store_clicked", properties);
          }
        });
      });
    })();
  </script>
</body>
</html>
`;
}

function answerBits(article) {
  if (!article.answerFigure) return null;
  const match = /^(≈\s*\S+)\s+(.+)$/.exec(article.answerFigure.trim());
  if (!match) return { figure: article.answerFigure.trim(), unit: "" };
  const figure = match[1];
  const rest = match[2];
  if (article.answerKicker && /^steps$/i.test(rest)) {
    return { figure, unit: `steps in ${article.answerKicker}` };
  }
  if (article.answerKicker && /^min$/i.test(rest)) {
    return { figure, unit: `for ${article.answerKicker}` };
  }
  return { figure, unit: rest };
}

function questCard(article, { compact = false, side = "", stop = 0 } = {}) {
  const meta = metaParts(article);
  const metaHtml = meta.length ? `\n        <p class="meta">${escapeHtml(meta.join(" · "))}</p>` : "";
  if (compact) {
    const card = `<a class="quest-card compact" href="/guides/${article.slug}">
        <p class="kicker">${escapeHtml(kicker(article))}</p>
        <h3>${escapeHtml(article.title)}</h3>
        <p class="dek">${escapeHtml(article.description)}</p>${metaHtml}
      </a>`;
    return `    <li>\n      ${card}\n    </li>`;
  }

  const seasonal = article.questType === "seasonal-quest";
  const pill = seasonal ? "Seasonal Quest" : QUESTS[article.questType];
  const answer = answerBits(article);
  const figureHtml = answer
    ? `\n        <p class="figure">${escapeHtml(answer.figure)}</p>${answer.unit ? `\n        <p class="unit">${escapeHtml(answer.unit)}</p>` : ""}`
    : "";
  const foot = meta
    .map((part) => `<span>${escapeHtml(part)}</span>`)
    .concat([`<span class="go">Read <span aria-hidden="true">→</span></span>`])
    .join("");
  const card = `<a class="quest-card" href="/guides/${article.slug}">
        <div class="card-top"><span class="stop-no">Stop ${String(stop).padStart(2, "0")}</span><span class="pill${seasonal ? " pill-season" : ""}">${escapeHtml(pill)}</span></div>
        <h3>${escapeHtml(article.title)}</h3>${figureHtml}
        <p class="dek">${escapeHtml(article.description)}</p>
        <div class="card-foot">${foot}</div>
      </a>`;
  return `      <li class="side-${side}">\n        ${card}\n      </li>`;
}

function ctaSection(prefix = "gp") {
  return `<section class="cta" aria-labelledby="cta-title">
    <h2 id="cta-title">Walking is better together.</h2>
    <p>Invite your friends, start a Hive and see where your steps take you.</p>
    ${storeBadges(prefix)}
  </section>`;
}

function renderLanding(articles) {
  let side = 0;
  const sections = AREAS.map((area) => {
    const quests = articles.filter((article) => article.category === area.id).sort(compareQuests);
    if (!quests.length) return "";
    const items = quests
      .map((article) => {
        const html = questCard(article, { side: side % 2 === 0 ? "left" : "right", stop: side + 1 });
        side += 1;
        return html;
      })
      .join("\n");
    return `    <section class="area" aria-labelledby="area-${area.id}">
      <div class="area-head">
        <span class="node" aria-hidden="true">${area.emoji}</span>
        <div>
          <h2 id="area-${area.id}">${escapeHtml(area.name)}</h2>
          <p class="area-note">${escapeHtml(area.note)}</p>
        </div>
      </div>
      <ol class="quests">
${items}
      </ol>
    </section>`;
  }).filter(Boolean).join("\n");

  const description = "Walking guides, step-count answers, and small challenges from BuzzBuzz. Pick a trail, start a streak, or learn something strangely specific about steps.";
  const canonical = `${site}/guides`;
  const itemList = articles
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((article, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: article.title,
      url: articleUrl(article.slug),
    }));

  const body = `  <main id="main">
    <div class="hero-band">
      <img class="hero-scene" src="/hero/trail-valley.jpg" alt="" width="1024" height="640" />
      <header class="top">
        ${brandHtml()}
      </header>
      <section class="trail-hero" aria-labelledby="trail-title">
        <div class="trail-hero-grid">
          <div class="trail-hero-copy">
            <h1 id="trail-title">The BuzzBuzz <span class="mark"><span>Trail</span><img src="/hero/underline.webp" alt="" width="561" height="85" decoding="async" /></span></h1>
            <p class="lede">Walking guides, challenges &amp; tiny adventures.</p>
            <p class="support">Pick a trail, find a challenge, or learn something strangely specific about steps.</p>
            ${storeBadges("hero")}
          </div>
          <div class="scene-short">
            <iframe src="https://www.youtube-nocookie.com/embed/KkGzYufG3I8" title="Walking is better together" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen loading="lazy"></iframe>
          </div>
        </div>
      </section>
    </div>
    <div class="trail-sheet">
      <div class="trail" id="trail">
        <div class="spine" aria-hidden="true"><span class="spine-walk"></span></div>
        <div class="trail-bee" aria-hidden="true"><img src="/bees/img/normal.png" alt="" width="480" height="480" decoding="async" /></div>
${sections}
        <div class="trail-end">
          <span class="node" aria-hidden="true">🐝</span>
          <p>That’s the trail so far. More stops when we walk them.</p>
        </div>
      </div>
      ${ctaSection("end")}
      ${footerHtml({ trailCurrent: true })}
    </div>
  </main>
  ${qrHtml("trail_desktop_qr")}
  <script src="/guides/trail-walk.js" defer></script>`;

  return pageShell({
    title: "The BuzzBuzz Trail — Walking Guides & Step Challenges | BuzzBuzz",
    description,
    canonical,
    ogType: "website",
    image: defaultImage,
    imageAlt: "BuzzBuzz — walking guides, challenges, and tiny adventures",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: "The BuzzBuzz Trail",
        description,
        url: canonical,
        isPartOf: { "@type": "WebSite", name: "BuzzBuzz", url: `${site}/` },
        mainEntity: { "@type": "ItemList", itemListElement: itemList },
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "BuzzBuzz", item: `${site}/` },
          { "@type": "ListItem", position: 2, name: "The BuzzBuzz Trail", item: canonical },
        ],
      },
    ],
    body,
    comment: "Generated by scripts/build-guides.mjs. Edit content/guides, then rebuild.",
    bodyClass: "trail-index",
    headExtras: `  <link rel="stylesheet" href="/guides/trail-index.css" />\n`,
  });
}

function relatedArticles(article, bySlug) {
  const chosen = article.related.map((slug) => bySlug.get(slug));
  if (chosen.length >= 2) return chosen.slice(0, 3);
  const extras = [...bySlug.values()].filter((other) => other.slug !== article.slug && !article.related.includes(other.slug));
  extras.sort((a, b) => {
    const sameA = a.category === article.category ? 0 : 1;
    const sameB = b.category === article.category ? 0 : 1;
    if (sameA !== sameB) return sameA - sameB;
    return b.date.localeCompare(a.date);
  });
  return [...chosen, ...extras].slice(0, 3);
}

function eventCtaHtml(article) {
  const { eventCtaLead, eventCtaLuma, eventCtaEventbrite } = article;
  if (!eventCtaLead || !eventCtaLuma || !eventCtaEventbrite) return "";

  return `\n      <div class="event-cta">
        <p>${escapeHtml(eventCtaLead)}</p>
        <div class="event-cta-row">
          <a class="event-cta-btn" href="${escapeHtml(eventCtaLuma)}" target="_blank" rel="noopener" data-event-platform="luma">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 133 134" aria-hidden="true"><path fill="currentColor" d="M133 67C96.282 67 66.5 36.994 66.5 0c0 36.994-29.782 67-66.5 67 36.718 0 66.5 30.006 66.5 67 0-36.994 29.782-67 66.5-67"/></svg>
            Join on Luma
          </a>
          <a class="event-cta-btn" href="${escapeHtml(eventCtaEventbrite)}" target="_blank" rel="noopener" data-event-platform="eventbrite">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1213.9" aria-hidden="true"><path fill="currentColor" d="M917 814.9L515.3 501.7c-6.7-5.1.2-15.4 7.5-11.3l156.9 87.9c71.1 39.9 161 16.8 204.1-52.4 45.4-73 21.4-169.1-53.2-212.2L600.4 180.6c-7.3-4.3-1.9-15.3 6-12.2l105.8 42.3c.2.1 2.7 1 3.7 1.3 11.2 3.9 23.3 6.1 35.9 6.1 57.4 0 104.5-45.4 108.6-99.4C865.5 48.9 812 0 748.2 0h-489c-62.8 0-115.5 51.3-114.7 113.9.4 33.3 15.3 63 38.7 83.4 17.6 15.3 76.9 62.8 105.1 85.3 5 4 2.2 12.1-4.3 12.1h-97.9C83.2 295.3 0 378.9 0 482c0 52.1 21.3 99.2 55.6 133.1l566.6 538.5c40.1 37.4 93.9 60.3 153.1 60.3 124.1 0 224.7-100.6 224.7-224.7 0-70.3-32.4-133.1-83-174.3z"/></svg>
            Register on Eventbrite
          </a>
        </div>
        <script>
          document.currentScript.parentElement.querySelectorAll("[data-event-platform]").forEach(function (link) {
            var properties = { source: ${JSON.stringify(article.slug)}, platform: link.dataset.eventPlatform };
            link.addEventListener("click", function () {
              if (typeof window.buzzbuzzCapture === "function") {
                window.buzzbuzzCapture("event_link_clicked", properties);
              }
            });
          });
        </script>
      </div>`;
}

function renderArticle(article, bySlug) {
  const canonical = articleUrl(article.slug);
  const title = pageTitle(article);
  const description = article.seoDescription || article.description;
  const image = imageUrl(article);
  const meta = metaParts(article);
  const related = relatedArticles(article, bySlug);
  const hero = article.hero
    ? `\n      <figure class="hero-fig">\n        <img src="${escapeHtml(article.hero.startsWith("http") ? article.hero : article.hero.startsWith("/") ? article.hero : `/${article.hero}`)}" alt="" width="1200" height="630" />\n      </figure>`
    : "";
  const metaHtml = meta.length ? `\n      <p class="meta">${escapeHtml(meta.join(" · "))}</p>` : "";
  const answerHtml = article.answerFigure
    ? `\n      <aside class="quick-answer" aria-label="Quick answer">
        <p class="quick-answer-kicker">${escapeHtml(article.answerKicker)}</p>
        <p class="quick-answer-figure">${escapeHtml(article.answerFigure)}</p>
        <p class="quick-answer-note">${escapeHtml(article.answerNote)}</p>
      </aside>`
    : "";
  const published = article.date;
  const modified = modifiedDate(article);
  const bylineDates = modified !== published
    ? `Published <time datetime="${published}">${formatDate(published)}</time> · Updated <time datetime="${modified}">${formatDate(modified)}</time>`
    : `<time datetime="${published}">${formatDate(published)}</time>`;
  const bylineHtml = `<p class="byline">By <a href="${authorPath}">${author.name}</a> · ${bylineDates}</p>`;
  const sourcesHtml = article.sources.length
    ? `\n<section class="sources" aria-labelledby="sources">
  <h2 id="sources">Sources</h2>
  <ul>
${article.sources.map((source) => `    <li><a href="${escapeHtml(source.url)}" rel="noopener noreferrer">${escapeHtml(source.title)}</a></li>`).join("\n")}
  </ul>
</section>`
    : "";
  const relatedHtml = related.length
    ? `<section class="still" aria-labelledby="still-buzzing">
    <h2 id="still-buzzing">Still buzzing? <span aria-hidden="true">🐝</span></h2>
    <ol class="next-stops">
${related.map((item) => questCard(item, { compact: true })).join("\n")}
    </ol>
  </section>`
    : "";

  const body = `  <header class="top">
    ${brandHtml()}
    <a class="back-link" href="/guides">← Trail</a>
  </header>
  <main id="main">
    <article class="sheet">
      <nav class="crumbs" aria-label="Breadcrumb">
        <a href="/">BuzzBuzz</a>
        <span aria-hidden="true">/</span>
        <a href="/guides">Trail</a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">${escapeHtml(article.title)}</span>
      </nav>
      <p class="kicker">${escapeHtml(kicker(article))}</p>
      <h1>${escapeHtml(article.title)}</h1>${answerHtml}${eventCtaHtml(article)}
      <p class="dek">${escapeHtml(article.description)}</p>${metaHtml}
      ${bylineHtml}${hero}
      <div class="prose">
${article.html}
${sourcesHtml}
      </div>
    </article>
    ${relatedHtml}
    ${ctaSection()}
  </main>
  ${footerHtml()}
  ${qrHtml("trail_article_desktop_qr")}`;

  return pageShell({
    title,
    description,
    canonical,
    ogType: "article",
    image,
    imageAlt: article.title,
    extraMeta: `<meta property="article:published_time" content="${published}" />\n  <meta property="article:modified_time" content="${modified}" />`,
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "Article",
        headline: article.title,
        description,
        datePublished: published,
        dateModified: modified,
        author,
        publisher: {
          "@type": "Organization",
          name: "BuzzBuzz",
          url: `${site}/`,
          logo: { "@type": "ImageObject", url: `${site}/app-icon.png` },
        },
        image,
        mainEntityOfPage: { "@type": "WebPage", "@id": canonical },
        url: canonical,
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "BuzzBuzz", item: `${site}/` },
          { "@type": "ListItem", position: 2, name: "The BuzzBuzz Trail", item: `${site}/guides` },
          { "@type": "ListItem", position: 3, name: article.title, item: canonical },
        ],
      },
      ...(article.faq.length ? [{
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: article.faq.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: { "@type": "Answer", text: item.answer },
        })),
      }] : []),
    ],
    body,
    source: article.slug,
    comment: `Generated from content/guides/${article.source} by scripts/build-guides.mjs. Do not edit by hand.`,
  });
}

function renderPrivacy() {
  const markdown = fs.readFileSync(path.join(root, privacySource), "utf8");
  const titleLine = /^# ([^\r\n]+)\r?\n/.exec(markdown);
  if (!titleLine) throw new Error(`Missing policy title in ${privacySource}`);

  return pageShell({
    title: "Privacy Policy | BuzzBuzz",
    description: "How BuzzBuzz collects, uses, and shares information, and the choices you have.",
    canonical: `${site}/privacy`,
    robots: "index, follow",
    ogType: "website",
    image: defaultImage,
    imageAlt: "BuzzBuzz",
    source: "privacy",
    comment: `Generated from ${privacySource} by scripts/build-guides.mjs. Do not edit by hand.`,
    body: `  <header class="top">
    ${brandHtml()}
  </header>
  <main id="main">
    <article class="sheet">
      <h1>${escapeHtml(titleLine[1])}</h1>
      <div class="prose">
${markdownToHtml(markdown.slice(titleLine[0].length))}
      </div>
    </article>
  </main>
  ${footerHtml({ privacyCurrent: true })}`,
  });
}

function sourceDate(file) {
  const options = { cwd: root, encoding: "utf8" };
  const unchanged = spawnSync("git", ["diff", "--quiet", "HEAD", "--", file], options);
  if (unchanged.status === 0) {
    const log = spawnSync("git", ["log", "-1", "--format=%cs", "--", file], options);
    const date = log.stdout?.trim();
    if (log.status === 0 && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  }
  return fs.statSync(path.join(root, file)).mtime.toISOString().slice(0, 10);
}

function* htmlFiles(dir = "") {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const file = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) yield* htmlFiles(file);
    if (entry.isFile() && file.endsWith(".html")) yield file;
  }
}

function writeSitemap(articles) {
  // Use the inputs for generated pages so running the build doesn't reset lastmod.
  const templateDate = sourceDate("scripts/build-guides.mjs");
  const guideDates = articles.map((article) => sourceDate(`content/guides/${article.source}`));
  const generated = new Map([
    ["privacy/index.html", { lastmod: [templateDate, sourceDate(privacySource)].sort().at(-1) }],
    ["guides/index.html", { lastmod: [templateDate, ...guideDates].sort().at(-1) }],
    ...articles.map((article, index) => [
      `guides/${article.slug}/index.html`,
      {
        lastmod: [templateDate, guideDates[index]].sort().at(-1),
        image: article.hero ? imageUrl(article) : null,
      },
    ]),
  ]);
  const urls = new Map();
  for (const file of htmlFiles()) {
    const html = fs.readFileSync(path.join(root, file), "utf8");
    const head = html.split("</head>", 1)[0];
    if (/<meta\s+name="robots"\s+content="[^"]*\bnoindex\b/i.test(head)) continue;
    const route = file.replace(/(^|\/)index\.html$/, "$1");
    const loc = head.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i)?.[1] || `${site}/${route}`;
    if (!loc.startsWith(`${site}/`)) continue;
    const lastmod = generated.get(file)?.lastmod ?? sourceDate(file);
    const image = generated.get(file)?.image ??
      (file.startsWith("bees/") ? head.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i)?.[1] : null);
    const imageXml = image
      ? `\n    <image:image><image:loc>${escapeHtml(image)}</image:loc></image:image>`
      : "";
    if (urls.has(loc)) throw new Error(`Duplicate sitemap URL: ${loc}`);
    urls.set(loc, `  <url>\n    <loc>${escapeHtml(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>${imageXml}\n  </url>`);
  }
  const entries = [...urls.keys()].sort().map((url) => urls.get(url));
  fs.writeFileSync(path.join(root, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${entries.join("\n")}
</urlset>
`);
  console.log(`Built sitemap.xml (${entries.length} URLs)`);
}

function writeOutput(articles) {
  fs.mkdirSync(outDir, { recursive: true });
  const slugs = new Set(articles.map((article) => article.slug));
  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (entry.isDirectory() && !slugs.has(entry.name)) {
      fs.rmSync(path.join(outDir, entry.name), { recursive: true, force: true });
    }
  }
  const bySlug = new Map(articles.map((article) => [article.slug, article]));
  fs.writeFileSync(path.join(outDir, "index.html"), renderLanding(articles));
  for (const article of articles) {
    const dir = path.join(outDir, article.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), renderArticle(article, bySlug));
  }
  const privacyDir = path.join(root, "privacy");
  fs.mkdirSync(privacyDir, { recursive: true });
  fs.writeFileSync(path.join(privacyDir, "index.html"), renderPrivacy());
  writeSitemap(articles);
}

const articles = loadArticles();
if (!articles.length) {
  throw new Error("No guides to publish. Add a markdown file in content/guides.");
}
writeOutput(articles);
console.log(`Built The BuzzBuzz Trail (${articles.length} guides)`);
for (const article of articles) console.log(`  /guides/${article.slug}`);
