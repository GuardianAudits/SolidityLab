/**
 * Builds lab.guardian.security from this repo's GitBook markdown.
 *
 *   cd site && npm ci && npm run build    → site/dist/
 *   npm run preview                       → http://localhost:4321 with the same URL rules
 *
 * SUMMARY.md gives the navigation and every page's URL, exactly as GitBook served them:
 * `encyclopedia-of-solidity-attack-vectors/reentrancy.md` → `/encyclopedia-of-solidity-attack-vectors/reentrancy`,
 * a folder's README.md → the folder's path, the root README.md → `/`. No trailing slash.
 * Pages are written as `<path>/index.html`; `amplify-rules.json` (written next to dist/)
 * serves `/<path>` from that file with a 200 and sends `/<path>/` to `/<path>` with a 301.
 *
 * GitBook blocks rendered here: front-matter `description`, {% hint %}, {% embed %}
 * (X posts as an X embed with a plain link fallback), {% content-ref %} and <figure>.
 * Relative links to .md files become page URLs; images are copied into dist/ at their
 * repo paths.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";
import hljs from "highlight.js";
import hljsSolidity from "highlightjs-solidity";

hljsSolidity(hljs);

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "..");
const DIST = resolve(here, "dist");
const ORIGIN = "https://lab.guardian.security";
const SITE_NAME = "Guardian - Solidity Lab";
const GA4_MEASUREMENT_ID = "G-74KFHNHED1";
const GA4_LINKER_DOMAINS = [
  "guardian.security",
  "defender.guardian.security",
  "lab.guardian.security",
  "ops.guardian.security",
  "sentry.guardianaudits.com",
];
const OG_IMAGE_URL = `${ORIGIN}/og-image.jpg`;

// Lines left off the published site. Interfaces cites a finding from a client Guardian never names in public.
const OMIT_LINES = [/^MIMSwap: \[H-05\]/];

const EMOJI = { point_down: "👇", point_up: "👆", point_right: "👉", point_left: "👈", warning: "⚠️", bulb: "💡" };

// ---------- pages from SUMMARY.md ----------

const pages = [];
for (const line of readFileSync(join(ROOT, "SUMMARY.md"), "utf8").split("\n")) {
  const m = line.match(/^(\s*)\* \[(.+)\]\((.+\.md)\)\s*$/);
  if (!m) continue;
  const file = m[3];
  pages.push({ depth: m[1].length / 2, title: m[2].trim(), file, url: urlFor(file) });
}
const byFile = new Map(pages.map((p) => [p.file, p]));

function urlFor(file) {
  let p = file.replace(/\.md$/, "");
  if (p === "README") return "/";
  p = p.replace(/\/README$/, "");
  return `/${p}`;
}

// A repo-relative target (file or asset) seen from a page's source file.
function fromPage(pageFile, target) {
  return posix.normalize(posix.join(posix.dirname(pageFile), target));
}

const assets = new Set();
const missing = [];

function resolveHref(pageFile, href) {
  if (!href || /^(https?:|mailto:|#)/.test(href)) return href;
  const [path, hash] = href.split("#");
  let repoPath = fromPage(pageFile, decodeURI(path));
  // A link to a folder means that folder's README page.
  if (!repoPath.endsWith(".md") && existsSync(join(ROOT, repoPath, "README.md"))) repoPath = posix.join(repoPath, "README.md");
  if (repoPath.endsWith(".md")) {
    const page = byFile.get(repoPath);
    if (!page) {
      missing.push(`${pageFile}: link to ${href}`);
      return href;
    }
    return page.url + (hash ? `#${hash}` : "");
  }
  return assetUrl(pageFile, path);
}

function assetUrl(pageFile, src) {
  if (!src || /^(https?:|data:)/.test(src)) return src;
  const repoPath = fromPage(pageFile, decodeURI(src));
  if (!existsSync(join(ROOT, repoPath)) || statSync(join(ROOT, repoPath)).isDirectory()) missing.push(`${pageFile}: file ${src}`);
  else assets.add(repoPath);
  return `/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
}

// ---------- markdown ----------

const slugger = () => {
  const seen = new Map();
  return (text) => {
    let base = text
      .toLowerCase()
      .replace(/<[^>]+>/g, "")
      .replace(/&[a-z#0-9]+;/g, "")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s+/g, "-");
    if (!base) base = "section";
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
};

const escapeHtml = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function makeMarked(pageFile, slug) {
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading(text, level) {
        const id = slug(text);
        return `<h${level} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${text}</h${level}>\n`;
      },
      link(href, title, text) {
        const url = resolveHref(pageFile, href);
        const external = /^https?:/.test(url);
        const t = title ? ` title="${escapeHtml(title)}"` : "";
        return `<a href="${escapeHtml(url)}"${t}${external ? ' rel="noopener"' : ""}>${text}</a>`;
      },
      image(href, title, text) {
        const t = title ? ` title="${escapeHtml(title)}"` : "";
        return `<img src="${escapeHtml(assetUrl(pageFile, href))}" alt="${escapeHtml(text ?? "")}"${t} loading="lazy">`;
      },
      code(code, lang) {
        const language = (lang || "").trim().split(/\s+/)[0].toLowerCase();
        const known = language && hljs.getLanguage(language);
        const html = known ? hljs.highlight(code, { language }).value : escapeHtml(code);
        return `<pre><code class="hljs${known ? ` language-${language}` : ""}">${html}</code></pre>\n`;
      },
      html(html) {
        // Raw HTML in the pages (figures, <details>): point its images at the copied assets.
        return html.replace(/src="([^"]+)"/g, (_, src) => `src="${escapeHtml(assetUrl(pageFile, src))}"`);
      },
    },
  });
  return marked;
}

function render(page) {
  let src = readFileSync(join(ROOT, page.file), "utf8");
  let description = "";
  src = src.replace(/^---\n([\s\S]*?)\n---\n/, (_, fm) => {
    const d = fm.match(/^description:\s*(.+)$/m);
    if (d) description = d[1].trim().replace(/^['"]|['"]$/g, "");
    return "";
  });
  src = src
    .split("\n")
    .filter((line) => !OMIT_LINES.some((re) => re.test(line)))
    .join("\n")
    // GitBook's emoji shortcodes (escaped underscores and all).
    .replace(/:([a-z]+(?:\\?_[a-z]+)*):/g, (all, name) => EMOJI[name.replace(/\\_/g, "_")] ?? all);

  const slug = slugger();
  const marked = makeMarked(page.file, slug);
  const blocks = [];
  const block = (html) => `\n\n@@BLOCK${blocks.push(html) - 1}@@\n\n`;
  let hasTweet = false;

  const embed = (url, caption) => {
    const href = url.replace(/^<|>$/g, "");
    const isPost = /^https?:\/\/(www\.)?(twitter|x)\.com\/[^/]+\/status\//i.test(href);
    if (isPost) hasTweet = true;
    const cap = caption?.trim() ? `<figcaption>${marked.parseInline(caption.trim())}</figcaption>` : "";
    const inner = isPost
      ? `<blockquote class="twitter-tweet" data-dnt="true" data-theme="light"><a href="${escapeHtml(href)}">View the post on X</a></blockquote>`
      : `<a class="embed-link" href="${escapeHtml(href)}" rel="noopener">${escapeHtml(href)}</a>`;
    return block(`<figure class="embed">${inner}${cap}</figure>`);
  };

  src = src
    .replace(/\{%\s*embed\s+url="([^"]+)"\s*%\}([\s\S]*?)\{%\s*endembed\s*%\}/g, (_, url, cap) => embed(url, cap))
    .replace(/\{%\s*embed\s+url="([^"]+)"\s*%\}/g, (_, url) => embed(url))
    .replace(/\{%\s*content-ref\s+url="([^"]+)"\s*%\}[\s\S]*?\{%\s*endcontent-ref\s*%\}/g, (_, ref) => {
      const refPath = fromPage(page.file, ref);
      const target = byFile.get(refPath) ?? byFile.get(posix.join(refPath, "README.md"));
      if (!target) {
        missing.push(`${page.file}: content-ref ${ref}`);
        return "";
      }
      return block(
        `<a class="content-ref" href="${target.url}"><span class="content-ref-title">${escapeHtml(target.title)}</span><span class="content-ref-arrow" aria-hidden="true">→</span></a>`,
      );
    })
    .replace(/\{%\s*hint\s+style="(\w+)"\s*%\}([\s\S]*?)\{%\s*endhint\s*%\}/g, (_, style, body) =>
      block(`<div class="hint hint-${style}">${makeMarked(page.file, slug).parse(body.trim())}</div>`),
    );

  let html = marked.parse(src);
  html = html.replace(/<p>@@BLOCK(\d+)@@<\/p>|@@BLOCK(\d+)@@/g, (_, a, b) => blocks[Number(a ?? b)]);

  // GitBook shows the page title from SUMMARY as the H1; drop a leading H1 from the body so it isn't doubled.
  html = html.replace(/^\s*<h1 [^>]*>[\s\S]*?<\/h1>\n?/, "");

  if (!description) {
    const firstP = html.match(/<p>([\s\S]*?)<\/p>/);
    if (firstP) description = firstP[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  }
  if (description.length > 158) description = `${description.slice(0, 155).replace(/\s+\S*$/, "")}...`;
  return { html, description, hasTweet };
}

// ---------- layout ----------

// Strip keycap sequences (e.g. 1️⃣, 2️⃣) before stripping emoji so stray digits never pollute <title> / og:title.
const stripEmoji = (s) =>
  s
    .replace(/[0-9#*]\uFE0F?\u20E3/gu, "")
    .replace(/[\p{Extended_Pictographic}\u20E3\uFE0F\u200D]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

const ORG_LD = {
  "@type": "Organization",
  "@id": "https://guardian.security/#organization",
  name: "Guardian",
  url: "https://guardian.security/",
  sameAs: ["https://github.com/GuardianAudits", "https://x.com/GuardianAudits"],
};

function pageJsonLd(page, plainTitle, description, canonical, lastmod) {
  const website = {
    "@type": "WebSite",
    "@id": `${ORIGIN}/#website`,
    url: `${ORIGIN}/`,
    name: SITE_NAME,
    publisher: { "@id": ORG_LD["@id"] },
  };
  if (page.url === "/") {
    return { "@context": "https://schema.org", "@graph": [ORG_LD, website] };
  }
  const article = {
    "@type": "TechArticle",
    "@id": `${canonical}#article`,
    headline: plainTitle,
    ...(description ? { description } : {}),
    url: canonical,
    ...(lastmod ? { dateModified: lastmod } : {}),
    image: OG_IMAGE_URL,
    author: { "@id": ORG_LD["@id"] },
    publisher: { "@id": ORG_LD["@id"] },
    isPartOf: { "@id": `${ORIGIN}/#website` },
  };
  const breadcrumb = {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: SITE_NAME, item: `${ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: plainTitle, item: canonical },
    ],
  };
  return { "@context": "https://schema.org", "@graph": [ORG_LD, website, article, breadcrumb] };
}

function gitLastMod(file, fallback) {
  try {
    const out = execFileSync("git", ["log", "-1", "--format=%cs", "--", file], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : fallback;
  } catch {
    return fallback;
  }
}

function nav(current) {
  const items = pages
    .map((p) => {
      const cur = p === current ? ' aria-current="page"' : "";
      return `<li class="d${p.depth}"><a href="${p.url}"${cur}>${escapeHtml(p.title)}</a></li>`;
    })
    .join("");
  return `<ul class="nav-list">${items}</ul>`;
}

const CSS = readFileSync(join(here, "site.css"), "utf8");

function layout(page, body, description, hasTweet, index, lastmod = "") {
  const prev = pages[index - 1];
  const next = pages[index + 1];
  const is404 = page.url === "/404";
  const plainTitle = stripEmoji(page.title);
  const title = page.url === "/" ? SITE_NAME : `${plainTitle} | ${SITE_NAME}`;
  const canonical = ORIGIN + page.url;
  const ogType = page.url === "/" ? "website" : "article";
  const ld = is404 ? "" : `\n<script type="application/ld+json">${JSON.stringify(pageJsonLd(page, plainTitle, description, canonical, lastmod)).replace(/</g, "\\u003c")}</script>`;
  const pager = [
    prev ? `<a class="pager-prev" href="${prev.url}"><span>Previous</span>${escapeHtml(prev.title)}</a>` : "<span></span>",
    next ? `<a class="pager-next" href="${next.url}"><span>Next</span>${escapeHtml(next.title)}</a>` : "<span></span>",
  ].join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
${is404 ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${canonical}">`}
<meta property="og:title" content="${escapeHtml(plainTitle)}">
<meta property="og:description" content="${escapeHtml(description)}">
${is404 ? "" : `<meta property="og:url" content="${canonical}">\n`}<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:type" content="${ogType}">
<meta property="og:image" content="${OG_IMAGE_URL}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@GuardianAudits">
<meta name="twitter:title" content="${escapeHtml(plainTitle)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${OG_IMAGE_URL}">${ld}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${CSS}</style>
<script async src="https://www.googletagmanager.com/gtag/js?id=${GA4_MEASUREMENT_ID}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${GA4_MEASUREMENT_ID}',{linker:{domains:${JSON.stringify(GA4_LINKER_DOMAINS)}}});</script>
</head>
<body>
<header class="top">
  <a class="brand" href="/"><img src="/brand-mark.svg" alt="" width="24" height="24"><span>${SITE_NAME}</span></a>
  <a class="home-link" href="https://guardian.security/">guardian.security</a>
</header>
<div class="shell">
  <nav class="side" aria-label="Contents">
    <details class="nav-toggle" open><summary>Contents</summary>${nav(page)}</details>
  </nav>
  <main>
    <article>
      <h1>${escapeHtml(page.title)}</h1>
      ${description && page.url !== "/" && /^---/.test(readFileSync(join(ROOT, page.file), "utf8")) ? `<p class="lede">${escapeHtml(description)}</p>` : ""}
      ${body}
    </article>
    <nav class="pager" aria-label="Pages">${pager}</nav>
    <footer class="foot">
      <span>Solidity Lab by <a href="https://guardian.security/">Guardian</a></span>
      <a href="https://github.com/GuardianAudits/SolidityLab">Contribute on GitHub</a>
    </footer>
  </main>
</div>
<script>
  // On narrow screens the contents start closed.
  if (window.matchMedia("(max-width: 860px)").matches) document.querySelector(".nav-toggle").removeAttribute("open");
</script>
${hasTweet ? `<script>
  // X embeds follow the reader's theme.
  if (window.matchMedia("(prefers-color-scheme: dark)").matches)
    document.querySelectorAll(".twitter-tweet").forEach((q) => q.setAttribute("data-theme", "dark"));
</script>
<script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>` : ""}
</body>
</html>
`;
}

// ---------- build ----------

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

const today = new Date().toISOString().slice(0, 10);
const lastMods = new Map(pages.map((p) => [p.url, gitLastMod(p.file, today)]));

pages.forEach((page, i) => {
  const { html, description, hasTweet } = render(page);
  const out = page.url === "/" ? join(DIST, "index.html") : join(DIST, page.url.slice(1), "index.html");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, layout(page, html, description, hasTweet, i, lastMods.get(page.url) || today));
});

for (const a of assets) {
  mkdirSync(dirname(join(DIST, a)), { recursive: true });
  cpSync(join(ROOT, a), join(DIST, a));
}
cpSync(join(here, "favicon.svg"), join(DIST, "favicon.svg"));
cpSync(join(here, "brand-mark.svg"), join(DIST, "brand-mark.svg"));
cpSync(join(here, "og-image.jpg"), join(DIST, "og-image.jpg"));

writeFileSync(
  join(DIST, "404.html"),
  layout(
    { title: "Page not found", url: "/404", file: "README.md" },
    `<p>This page doesn't exist. Start from the <a href="/">Solidity Lab home</a>.</p>`,
    "",
    false,
    -1,
  ),
);

writeFileSync(
  join(DIST, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
    .map((p) => `  <url><loc>${ORIGIN}${p.url}</loc><lastmod>${lastMods.get(p.url) || today}</lastmod></url>`)
    .join("\n")}\n</urlset>\n`,
);
writeFileSync(join(DIST, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`);

// Amplify rules: each page from its folder with no hop, the slashed form 301s to it, anything else 404s.
const rules = [];
for (const p of pages) {
  if (p.url === "/") continue;
  rules.push({ source: p.url, target: `${p.url}/index.html`, status: "200" });
  rules.push({ source: `${p.url}/`, target: p.url, status: "301" });
}
rules.push({ source: "/<*>", target: "/404.html", status: "404-200" });
writeFileSync(join(here, "amplify-rules.json"), `${JSON.stringify(rules, null, 2)}\n`);

console.log(`built ${pages.length} pages and ${assets.size} images into ${relative(process.cwd(), DIST) || "."}; ${rules.length} Amplify rules`);
if (missing.length) {
  console.log(`unresolved (${missing.length}):\n  ${missing.join("\n  ")}`);
}
