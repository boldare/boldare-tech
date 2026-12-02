// Plain CommonJS on purpose: gatsby-config.js requires this at build time in
// Node. Nothing in the browser bundle imports it.
//
// Real <lastmod> dates for sitemap-0.xml (PS-14), ported from
// boldare/nyc-spa#10426.
//
// A URL's lastmod is the last time its own source reached the branch being
// built, read from git -- never the build date, the post's publish date or
// "now":
// - posts and pages (content/posts/*.md, content/pages/*.md): their .md file.
//   Decap runs in editorial_workflow, so every CMS edit is a PR merged into
//   master and dated by that merge.
// - code pages (src/pages/*.js): the page file, plus the component folder in
//   PAGE_SOURCES that only that page renders (/search/ -> components/Search).
//   Site-wide chrome (layout, Navigator, Seo, content/parts) is left out.
// - listings: tag pages (/tags/<tag>/) and the pages in LISTING_PAGES (/ and
//   /tags/) also take the newest entry they list, because a new or edited post
//   changes the list.
// Template-only changes (src/templates/*) do not count: Google wants lastmod
// to reflect the page's main content.
//
// If git cannot answer (shallow clone, no git, untracked file) the URL gets no
// lastmod rather than a made-up one.

const { execFileSync } = require("child_process");
const path = require("path");

const isPost = node => /\/content\/posts\//.test(node.fileAbsolutePath || "");

// Code pages whose main content is a list of markdown entries, keyed by path.
// Each predicate mirrors the page's query.
const LISTING_PAGES = {
  // src/pages/index.js renders the featured Navigator: every post
  // (components/layout.js, allFile in content/posts).
  "/": isPost,
  // src/pages/tags.js groups the tags of every markdown file.
  "/tags/": node => (node.frontmatter?.tags || []).length > 0
};

// Component folders a code page renders and no other page does, keyed by path.
const PAGE_SOURCES = {
  "/search/": ["src/components/Search"]
};

const TAG_TEMPLATE = "src/templates/TagTemplate.js";

/**
 * Parses `git log --format=%x00%ct --name-only` output into a map of
 * repo-relative path -> newest commit time in ms. git log lists newest commits
 * first, so the first time a path appears is its last change.
 */
const parseGitLog = output => {
  const index = new Map();

  output.split("\0").forEach(chunk => {
    const [timestamp, ...files] = chunk.split("\n");
    const time = Number(timestamp) * 1000;

    if (!time) {
      return;
    }

    files.forEach(file => {
      if (file && !index.has(file)) {
        index.set(file, time);
      }
    });
  });

  return index;
};

const git = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    // One log over the whole repo takes well under a second; a hung git
    // (credential prompt, lazy blob fetch) must not stall the build.
    timeout: 60 * 1000,
    // stderr is captured, not shown, so a failure can be reported with it.
    stdio: ["ignore", "pipe", "pipe"]
  });

// execFileSync's message is "Command failed: <cmd>\n<stderr>"; keep the first
// line and git's stderr once, on one line, so it reads well in the build log.
const gitErrorDetail = error => {
  const stderr = String(error.stderr || "")
    .trim()
    .replace(/\s*\n\s*/g, " | ");
  const head = String(error.message || error).split("\n")[0];
  return stderr ? `${head}: ${stderr}` : head;
};

/**
 * Reads the last-change time of every file under `paths` with one git call.
 * --first-parent + --diff-merges=first-parent date a change by when it landed
 * on the built branch (the merge of a Decap or feature PR), and --no-renames
 * keeps git from fetching blobs in Netlify's blobless clone.
 */
const createGitIndex = ({ cwd, paths = ["content", "src"], run = git }) => {
  try {
    if (run(["rev-parse", "--is-shallow-repository"], cwd).trim() === "true") {
      console.warn("[sitemap] shallow git clone - sitemap URLs get no <lastmod>");
      return new Map();
    }

    const output = run(
      [
        "-c",
        "core.quotepath=off",
        "log",
        "--first-parent",
        "--diff-merges=first-parent",
        "--no-renames",
        "--format=%x00%ct",
        "--name-only",
        "--",
        ...paths
      ],
      cwd
    );

    return parseGitLog(output);
  } catch (error) {
    console.warn(
      `[sitemap] git history unavailable - sitemap URLs get no <lastmod> (${gitErrorDetail(error)})`
    );
    return new Map();
  }
};

/**
 * Logs how many sitemap URLs have no lastmod, on every build. On a Netlify
 * production deploy (CONTEXT=production) a non-zero count is a loud warning.
 * It never fails the build: a broken deploy is worse than missing dates.
 * Returns the number of URLs without a lastmod.
 */
const reportMissingLastmod = (
  pages,
  { context = process.env.CONTEXT, warn = console.warn, log = console.log } = {}
) => {
  const missing = pages.filter(page => !page.lastmod);
  const summary = `[sitemap] ${missing.length} of ${pages.length} URLs have no lastmod`;

  if (!missing.length) {
    log(summary);
  } else if (context === "production") {
    const sample = missing
      .slice(0, 10)
      .map(page => `  ${page.path}`)
      .join("\n");
    warn(
      [
        "",
        "=".repeat(72),
        `WARNING ${summary} on a production deploy.`,
        "Search engines will see these URLs without a date (PS-14). Usually the",
        "clone is shallow or git failed - see the [sitemap] lines above.",
        sample,
        missing.length > 10 ? `  ... and ${missing.length - 10} more` : null,
        "=".repeat(72),
        ""
      ]
        .filter(line => line !== null)
        .join("\n")
    );
  } else {
    warn(summary);
  }

  return missing.length;
};

const latest = times => {
  const known = times.filter(Boolean);
  return known.length ? Math.max(...known) : undefined;
};

/** Newest change to a file or folder (repo-relative; a file may omit its extension). */
const latestUnder = (index, target) => {
  let newest;

  index.forEach((time, file) => {
    if (
      (file === target || file.startsWith(`${target}.`) || file.startsWith(`${target}/`)) &&
      (newest === undefined || time > newest)
    ) {
      newest = time;
    }
  });

  return newest;
};

const toRepoPath = (rootDir, absolutePath) =>
  absolutePath && path.relative(rootDir, absolutePath).split(path.sep).join("/");

/**
 * Builds `(page) => ISO string | undefined` for the sitemap's resolvePages.
 * `pages` are allSitePage nodes ({ path, component, pageContext }),
 * `markdown` are allMarkdownRemark nodes
 * ({ fileAbsolutePath, fields: { slug, kebabCaseTags }, frontmatter: { tags } }).
 */
const createLastmodResolver = ({ rootDir, markdown, index = createGitIndex({ cwd: rootDir }) }) => {
  const fileTime = node => node && index.get(toRepoPath(rootDir, node.fileAbsolutePath));
  const bySlug = new Map(markdown.map(node => [node.fields?.slug, node]));
  const newest = predicate => latest(markdown.filter(predicate).map(fileTime));

  const ownTime = page => {
    // gatsby-node.js passes the markdown slug to post and page templates.
    const slug = page.pageContext?.slug;
    if (slug) {
      return fileTime(bySlug.get(slug));
    }

    const component = toRepoPath(rootDir, page.component) || "";
    if (!component.startsWith("src/pages/")) {
      return undefined;
    }

    return latest(
      [component.replace(/\.(js|jsx)$/, ""), ...(PAGE_SOURCES[page.path] || [])].map(target =>
        latestUnder(index, target)
      )
    );
  };

  const listingTime = page => {
    const component = toRepoPath(rootDir, page.component);
    const tag = page.pageContext?.kebabCaseTag;

    if (component === TAG_TEMPLATE && tag) {
      // Mirrors TagTemplate's filter: fields.kebabCaseTags contains the tag.
      return newest(node => (node.fields?.kebabCaseTags || []).includes(tag));
    }

    const listing = LISTING_PAGES[page.path];
    return listing ? newest(listing) : undefined;
  };

  return page => {
    const time = latest([ownTime(page), listingTime(page)]);
    return time ? new Date(time).toISOString() : undefined;
  };
};

module.exports = {
  createGitIndex,
  createLastmodResolver,
  latestUnder,
  parseGitLog,
  reportMissingLastmod
};
