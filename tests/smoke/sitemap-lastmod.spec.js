const { test, expect } = require("@playwright/test");
const path = require("node:path");

// Unit checks for src/utils/sitemap-lastmod.js (PS-14). The repo has no Jest;
// like algolia-config.spec.js, these run in the smoke project with no browser,
// no network and no git -- the git index is handed in as a Map.

const {
  createGitIndex,
  createLastmodResolver,
  latestUnder,
  parseGitLog,
  reportMissingLastmod
} = require("../../src/utils/sitemap-lastmod");

const ROOT = path.resolve("/repo");
const day = iso => new Date(`${iso}T00:00:00.000Z`).getTime();
const abs = file => path.join(ROOT, file);
const md = (file, slug, tags) => ({
  fileAbsolutePath: abs(file),
  fields: { slug, kebabCaseTags: tags },
  frontmatter: { tags }
});

const markdown = [
  md("content/posts/2018-04-03_old-post.md", "/old-post/", ["git"]),
  md("content/posts/2026-09-21_new-post.md", "/new-post/", ["ai", "git"]),
  md("content/pages/how-to-contribute.md", "/how-to-contribute/", undefined),
  md("content/parts/info.md", undefined, undefined)
];

const index = new Map([
  ["content/posts/2018-04-03_old-post.md", day("2018-10-30")],
  ["content/posts/2026-09-21_new-post.md", day("2026-09-21")],
  ["content/pages/how-to-contribute.md", day("2026-09-03")],
  ["content/parts/info.md", day("2026-11-01")],
  ["src/pages/index.js", day("2026-09-03")],
  ["src/pages/tags.js", day("2019-01-01")],
  ["src/pages/search.js", day("2019-01-01")],
  ["src/components/Search/Hit.js", day("2020-05-05")],
  ["src/components/SearchBox/index.js", day("2026-11-30")],
  ["src/templates/TagTemplate.js", day("2026-11-30")],
  ["src/templates/PostTemplate.js", day("2026-11-30")]
]);

const resolve = createLastmodResolver({ rootDir: ROOT, markdown, index });
const iso = value => new Date(day(value)).toISOString();

test.describe("parseGitLog", () => {
  test("keeps the newest commit per file (git log lists newest first)", () => {
    const output = ["", "200\n\na.md\nb.md\n", "100\n\na.md\nc.md\n"].join("\0");
    const parsed = parseGitLog(output);

    expect(parsed.get("a.md")).toBe(200000);
    expect(parsed.get("b.md")).toBe(200000);
    expect(parsed.get("c.md")).toBe(100000);
  });
});

test.describe("latestUnder", () => {
  test("takes the newest file in a folder, not a sibling with the same prefix", () => {
    expect(latestUnder(index, "src/components/Search")).toBe(day("2020-05-05"));
  });

  test("matches a file given without its extension", () => {
    expect(latestUnder(index, "src/pages/index")).toBe(day("2026-09-03"));
  });

  test("returns undefined for unknown paths", () => {
    expect(latestUnder(index, "src/pages/nope")).toBeUndefined();
  });
});

test.describe("createGitIndex", () => {
  test("a shallow clone gives no dates instead of wrong ones", () => {
    const calls = [];
    const run = args => {
      calls.push(args[0]);
      return "true\n";
    };

    expect(createGitIndex({ cwd: ROOT, run }).size).toBe(0);
    expect(calls).toEqual(["rev-parse"]);
  });

  test("a git failure gives no dates and reports git's stderr", () => {
    const run = () => {
      const error = new Error("Command failed: git rev-parse");
      error.stderr = "fatal: not a git repository\n";
      throw error;
    };
    const warnings = [];
    const warn = console.warn;
    console.warn = message => warnings.push(message);

    try {
      expect(createGitIndex({ cwd: ROOT, run }).size).toBe(0);
    } finally {
      console.warn = warn;
    }
    expect(warnings.join("\n")).toContain("fatal: not a git repository");
  });

  test("the real git call has a timeout and captures stderr", () => {
    const source = require("node:fs").readFileSync(
      require.resolve("../../src/utils/sitemap-lastmod"),
      "utf8"
    );
    expect(source).toMatch(/timeout:\s*\d/);
    expect(source).toMatch(/stdio:\s*\["ignore",\s*"pipe",\s*"pipe"\]/);
  });

  test("reads first-parent history without rename detection", () => {
    let logArgs;
    const run = args => {
      if (args[0] === "rev-parse") return "false\n";
      logArgs = args;
      return "\0" + "1700000000\n\ncontent/posts/a.md\n";
    };

    const result = createGitIndex({ cwd: ROOT, run });

    expect(result.get("content/posts/a.md")).toBe(1700000000 * 1000);
    expect(logArgs).toEqual(
      expect.arrayContaining(["--first-parent", "--diff-merges=first-parent", "--no-renames"])
    );
  });
});

test.describe("createLastmodResolver", () => {
  const post = slug => ({
    path: slug,
    component: abs("src/templates/PostTemplate.js"),
    pageContext: { slug }
  });

  test("a post is dated by its own .md, not its template", () => {
    expect(resolve(post("/old-post/"))).toBe(iso("2018-10-30"));
  });

  test("a markdown page is dated by its own .md", () => {
    expect(
      resolve({
        path: "/how-to-contribute/",
        component: abs("src/templates/PageTemplate.js"),
        pageContext: { slug: "/how-to-contribute/" }
      })
    ).toBe(iso("2026-09-03"));
  });

  test("a tag page is dated by the newest post carrying that tag", () => {
    const tagPage = tag => ({
      path: `/tags/${tag}/`,
      component: abs("src/templates/TagTemplate.js"),
      pageContext: { kebabCaseTag: tag, tag }
    });

    expect(resolve(tagPage("git"))).toBe(iso("2026-09-21"));
    expect(resolve(tagPage("ai"))).toBe(iso("2026-09-21"));
    expect(resolve(tagPage("nope"))).toBeUndefined();
  });

  test("/ is dated by its page file or the newest post, whichever is newer", () => {
    expect(resolve({ path: "/", component: abs("src/pages/index.js"), pageContext: {} })).toBe(
      iso("2026-09-21")
    );
  });

  test("/tags/ is dated by its page file or the newest tagged entry", () => {
    expect(resolve({ path: "/tags/", component: abs("src/pages/tags.js"), pageContext: {} })).toBe(
      iso("2026-09-21")
    );
  });

  test("/search/ is dated by its page file and its own component folder only", () => {
    expect(
      resolve({ path: "/search/", component: abs("src/pages/search.js"), pageContext: {} })
    ).toBe(iso("2020-05-05"));
  });

  test("a page git knows nothing about gets no lastmod", () => {
    expect(resolve(post("/not-committed/"))).toBeUndefined();
    expect(
      createLastmodResolver({ rootDir: ROOT, markdown, index: new Map() })(post("/old-post/"))
    ).toBeUndefined();
  });
});

test.describe("reportMissingLastmod", () => {
  const capture = context => {
    const out = { log: [], warn: [] };
    const count = reportMissingLastmod(
      [{ path: "/a/", lastmod: "2020-01-01T00:00:00.000Z" }, { path: "/b/" }, { path: "/c/" }],
      { context, log: m => out.log.push(m), warn: m => out.warn.push(m) }
    );
    return { count, ...out };
  };

  test("logs the count on every build, even when nothing is missing", () => {
    const log = [];
    const count = reportMissingLastmod([{ path: "/a/", lastmod: "x" }], {
      log: m => log.push(m),
      warn: () => {}
    });
    expect(count).toBe(0);
    expect(log).toEqual(["[sitemap] 0 of 1 URLs have no lastmod"]);
  });

  test("warns with the count outside production", () => {
    const { count, warn } = capture("deploy-preview");
    expect(count).toBe(2);
    expect(warn).toEqual(["[sitemap] 2 of 3 URLs have no lastmod"]);
  });

  test("is loud on a production deploy, listing the URLs, and does not throw", () => {
    const { count, warn } = capture("production");
    expect(count).toBe(2);
    expect(warn[0]).toContain("WARNING [sitemap] 2 of 3 URLs have no lastmod");
    expect(warn[0]).toContain("/b/");
    expect(warn[0]).toContain("/c/");
  });
});

test.describe("gatsby-plugin-sitemap internals changing", () => {
  // Loads gatsby-config.js with a stand-in for the plugin's non-public
  // internals module, then runs resolvePages.
  const resolveWith = internalsExports => {
    const configPath = path.resolve(__dirname, "../../gatsby-config.js");
    const internalsPath = require.resolve("gatsby-plugin-sitemap/internals", {
      paths: [path.dirname(configPath)]
    });
    const saved = require.cache[internalsPath];
    const warnings = [];
    const warn = console.warn;

    require.cache[internalsPath] = {
      id: internalsPath,
      filename: internalsPath,
      loaded: true,
      exports: internalsExports
    };
    delete require.cache[configPath];
    console.warn = message => warnings.push(message);

    try {
      const plugin = require(configPath).plugins.find(
        p => p && p.resolve === "gatsby-plugin-sitemap"
      );
      const pages = plugin.options.resolvePages({
        allSitePage: { nodes: [{ path: "/x/", component: "", pageContext: {} }] },
        allMarkdownRemark: { nodes: [] }
      });
      return { pages, warnings };
    } finally {
      console.warn = warn;
      if (saved) require.cache[internalsPath] = saved;
      else delete require.cache[internalsPath];
      delete require.cache[configPath];
    }
  };

  test("missing exports skip the count instead of failing the build", () => {
    const { pages, warnings } = resolveWith({});
    expect(pages.map(p => p.path)).toEqual(["/x/"]);
    expect(warnings.join("\n")).toContain("missing-lastmod count skipped");
  });

  test("a pageFilter that throws skips the count instead of failing the build", () => {
    const { pages, warnings } = resolveWith({
      defaultFilterPages: () => false,
      pageFilter: () => {
        throw new Error("new signature");
      }
    });
    expect(pages.map(p => p.path)).toEqual(["/x/"]);
    expect(warnings.join("\n")).toContain("missing-lastmod count skipped");
  });
});

test.describe("gatsby-plugin-sitemap options", () => {
  const plugin = require("../../gatsby-config.js").plugins.find(
    p => p && p.resolve === "gatsby-plugin-sitemap"
  );

  test("keep the /contact exclude", () => {
    expect(plugin.options.excludes).toEqual(["/contact"]);
  });

  test("serialize keeps the plugin's default url, changefreq and priority", () => {
    expect(plugin.options.serialize({ path: "/a/", lastmod: "2020-01-01T00:00:00.000Z" })).toEqual({
      url: "/a/",
      changefreq: "daily",
      priority: 0.7,
      lastmod: "2020-01-01T00:00:00.000Z"
    });
    expect(plugin.options.serialize({ path: "/a/" })).toEqual({
      url: "/a/",
      changefreq: "daily",
      priority: 0.7
    });
  });
});
