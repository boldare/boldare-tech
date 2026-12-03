const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");

// Reads the build output straight off disk — no server needed, so this runs the
// moment `gatsby build` finishes. That matters: a build that silently stops
// producing pages is exactly the failure this suite exists to catch.
const PUBLIC = path.resolve(__dirname, "../../public");

// pathPrefix from gatsby-config.js. Built HTML links are prefixed (`--prefix-paths`)
// while the files on disk are not, so every internal URL needs the prefix stripped
// before it can be resolved to a file.
const PATH_PREFIX = "/tech-blog";

// Pages that legitimately do not look like content pages.
const NOT_CONTENT = [
  /^admin\//,
  /^404\.html$/,
  /^404\//,
  // Gatsby's offline plugin emits an empty app-shell document by design.
  /^offline-plugin-app-shell-fallback\//,
  // Gatsby 5 "slices" build artifacts, not pages.
  /^_gatsby\//
];

// The home page renders no <h1> server-side: its heading lives in the InfoBox,
// which only mounts once the client knows the viewport is wide. Verified against
// production on 2026-09-01 -- the live site has no <h1> in its SSR HTML either,
// so this is long-standing behaviour and not something this upgrade changed.
const NO_SSR_H1 = [/^index\.html$/];

function htmlFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(full, base);
    return entry.name.endsWith(".html") ? [path.relative(base, full)] : [];
  });
}

function isContentPage(rel) {
  return !NOT_CONTENT.some(re => re.test(rel));
}

// Resolve a URL as it appears in built HTML to a path inside public/, or null if
// the URL is external / not a thing we can check on disk.
function toDiskPath(url) {
  if (!url) return null;
  if (/^(https?:)?\/\//i.test(url)) return null;
  if (/^(mailto:|tel:|data:|javascript:)/i.test(url)) return null;
  let p = url.split("#")[0].split("?")[0];
  if (!p || p.startsWith("#")) return null;
  if (!p.startsWith("/")) return null;
  if (p.startsWith(PATH_PREFIX + "/") || p === PATH_PREFIX) {
    p = p.slice(PATH_PREFIX.length) || "/";
  }
  const candidate = path.join(PUBLIC, p);
  return p.endsWith("/") || !path.extname(p)
    ? path.join(candidate, "index.html")
    : candidate;
}

// An absolute URL pasted into a post's `cover` (Decap's image widget allows
// "insert from URL") used to be concatenated onto the site URL, producing
// ".../tech-bloghttps://res.cloudinary.com/...". new URL() parses that happily,
// so the give-away is the second URL left sitting inside the path.
function embeddedUrlProblem(value) {
  let pathname;
  try {
    pathname = new URL(value).pathname;
  } catch {
    return "is not an absolute URL";
  }
  return pathname.includes("//") ? "has another URL embedded in its path" : null;
}

const pages = htmlFiles(PUBLIC);

// Locally the harness is often run before any build exists (that is the whole
// point of C1 — it must be usable while the root tree is still Gatsby 2 and
// cannot build at all). Skip rather than fail there. In CI a build always runs
// first, so a missing public/ there is a real failure and must not be skipped.
test.skip(
  !fs.existsSync(PUBLIC) && !process.env.CI,
  `No build output at ${PUBLIC} — run \`npm run build\` in the repo root first.`
);

test.describe("build output", () => {
  test("the build produced pages", () => {
    expect(
      pages.length,
      `No HTML found in ${PUBLIC}. Run \`npm run build\` in the repo root first.`
    ).toBeGreaterThan(0);

    // 27 posts + 1 page + ~118 tag pages + index/search/tags/404 on the last
    // known-good build. A sudden collapse means the data layer stopped resolving.
    expect(
      pages.length,
      `Only ${pages.length} pages built; production sitemap listed 148 URLs. ` +
        `A large drop usually means a GraphQL query silently returned nothing.`
    ).toBeGreaterThan(100);
  });

  test("the sitemap and feed are generated and non-empty", () => {
    // gatsby-plugin-sitemap 6 emits an index plus numbered children, where v2
    // wrote a single sitemap.xml. static/_redirects keeps the old URL working.
    for (const file of ["sitemap-index.xml", "sitemap-0.xml", "rss.xml"]) {
      const full = path.join(PUBLIC, file);
      expect(fs.existsSync(full), `${file} was not generated`).toBe(true);
      expect(fs.statSync(full).size, `${file} is empty`).toBeGreaterThan(180);
    }

    const index = fs.readFileSync(path.join(PUBLIC, "sitemap-index.xml"), "utf8");
    expect(index, "sitemap index does not reference a child sitemap").toContain("sitemap-0.xml");

    // media:thumbnail is assembled in gatsby-config.js, a separate code path from
    // the pages' og:image, and it goes out to every feed reader.
    const feed = fs.readFileSync(path.join(PUBLIC, "rss.xml"), "utf8");
    const badThumbnails = [...feed.matchAll(/url="([^"]+)"/g)]
      .map(match => match[1])
      .map(url => {
        const problem = embeddedUrlProblem(url);
        return problem ? `${url} ${problem}` : null;
      })
      .filter(Boolean);
    expect(
      badThumbnails.join("\n"),
      `${badThumbnails.length} feed thumbnail URL(s) are not fetchable`
    ).toBe("");

    const urls = (fs.readFileSync(path.join(PUBLIC, "sitemap-0.xml"), "utf8").match(/<loc>/g) || [])
      .length;
    // Production listed 148 before the upgrade (tests/BASELINE.md).
    expect(urls, `sitemap lists ${urls} URLs; production listed 148`).toBeGreaterThan(140);
  });

  test("every sitemap URL has a real lastmod (PS-14)", () => {
    // Dates come from git (src/utils/sitemap-lastmod.js), so this needs a full
    // clone -- CI checks out with fetch-depth: 0, as Netlify clones.
    const sitemap = fs.readFileSync(path.join(PUBLIC, "sitemap-0.xml"), "utf8");
    // [\s\S] so a pretty-printed sitemap (one tag per line) still matches.
    const entries = sitemap.match(/<url>[\s\S]*?<\/url>/g) || [];
    expect(entries.length, "no <url> entries matched in sitemap-0.xml").toBeGreaterThan(0);
    const now = Date.now();
    const problems = entries
      .map(entry => {
        const loc = entry.match(/<loc>([^<]+)<\/loc>/)?.[1];
        const lastmod = entry.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1];
        if (!lastmod) return `${loc} has no lastmod`;
        const time = Date.parse(lastmod);
        if (Number.isNaN(time)) return `${loc} has an invalid lastmod ${lastmod}`;
        if (time > now) return `${loc} has a lastmod in the future ${lastmod}`;
        return null;
      })
      .filter(Boolean);

    expect(problems.join("\n"), `${problems.length} sitemap URL(s) lack a valid lastmod`).toBe("");
  });
});

test.describe("every page", () => {
  test("has a title, description, canonical and h1", async ({ page }) => {
    const problems = [];

    for (const rel of pages.filter(isContentPage)) {
      await page.goto("file://" + path.join(PUBLIC, rel));
      const found = await page.evaluate(() => ({
        title: document.title,
        description: document
          .querySelector('meta[name="description"]')
          ?.getAttribute("content"),
        canonical: document
          .querySelector('link[rel="canonical"]')
          ?.getAttribute("href"),
        ogUrl: document
          .querySelector('meta[property="og:url"]')
          ?.getAttribute("content"),
        ogImage: document
          .querySelector('meta[property="og:image"]')
          ?.getAttribute("content"),
        h1: document.querySelector("h1")?.textContent?.trim(),
        bodyLength: document.body?.innerText?.trim().length ?? 0,
      }));

      // nyc-spa shipped /blog/ with no head tags at all and a bare-domain og:url
      // on 12 pages. Both were invisible until someone looked.
      if (!found.title) problems.push(`${rel}: no <title>`);
      if (!found.description) problems.push(`${rel}: no meta description`);
      if (!found.canonical) problems.push(`${rel}: no canonical`);
      if (found.ogUrl && new URL(found.ogUrl).pathname === "/") {
        problems.push(`${rel}: og:url is the bare domain (${found.ogUrl})`);
      }
      if (!found.ogImage) {
        problems.push(`${rel}: no og:image`);
      } else {
        const problem = embeddedUrlProblem(found.ogImage);
        if (problem) problems.push(`${rel}: og:image ${problem} (${found.ogImage})`);
      }
      if (!found.h1 && !NO_SSR_H1.some(re => re.test(rel))) {
        problems.push(`${rel}: no <h1>`);
      }
      if (found.bodyLength < 50) {
        problems.push(`${rel}: body has ${found.bodyLength} chars of text`);
      }
    }

    expect(problems.join("\n"), `${problems.length} page(s) with head/content problems`).toBe("");
  });
});

test.describe("links and images", () => {
  test("no broken internal links", async ({ page }) => {
    const broken = new Map();

    for (const rel of pages) {
      await page.goto("file://" + path.join(PUBLIC, rel));
      const hrefs = await page.$$eval("a[href]", els =>
        els.map(el => el.getAttribute("href"))
      );
      for (const href of hrefs) {
        const disk = toDiskPath(href);
        if (disk && !fs.existsSync(disk)) {
          if (!broken.has(href)) broken.set(href, new Set());
          broken.get(href).add(rel);
        }
      }
    }

    const report = [...broken.entries()].map(
      ([href, from]) => `${href}  <- ${[...from].slice(0, 3).join(", ")}`
    );
    expect(report.join("\n"), `${broken.size} broken internal link target(s)`).toBe("");
  });

  test("no images with a missing file", async ({ page }) => {
    const missing = new Map();

    for (const rel of pages.filter(isContentPage)) {
      await page.goto("file://" + path.join(PUBLIC, rel));
      const srcs = await page.$$eval("img[src], source[srcset]", els =>
        els.flatMap(el => {
          const src = el.getAttribute("src");
          const srcset = el.getAttribute("srcset");
          const fromSet = srcset
            ? srcset.split(",").map(part => part.trim().split(/\s+/)[0])
            : [];
          return src ? [src, ...fromSet] : fromSet;
        })
      );
      for (const src of srcs) {
        const disk = toDiskPath(src);
        if (disk && !fs.existsSync(disk)) {
          if (!missing.has(src)) missing.set(src, new Set());
          missing.get(src).add(rel);
        }
      }
    }

    const report = [...missing.entries()].map(
      ([src, from]) => `${src}  <- ${[...from].slice(0, 3).join(", ")}`
    );
    expect(report.join("\n"), `${missing.size} image(s) with no file on disk`).toBe("");
  });
});
