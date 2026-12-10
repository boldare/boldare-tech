const { test, expect } = require("@playwright/test");

// Unit checks for src/utils/structured-data.js (PS-362). Like the other specs
// here that need no browser, they run in the smoke project.

const { ORGANIZATION_ID, buildPageGraph } = require("../../src/utils/structured-data");

const siteUrl = "https://www.boldare.com/tech-blog";
const base = { siteUrl, siteName: "Boldare Tech Blog" };

const nodes = graph => Object.fromEntries(graph["@graph"].map(node => [node["@type"], node]));

test.describe("buildPageGraph", () => {
  test("names the Organization with the @id www.boldare.com uses", () => {
    const { Organization } = nodes(
      buildPageGraph({ ...base, url: `${siteUrl}/`, title: "Boldare Tech Blog" })
    );

    expect(Organization).toMatchObject({
      "@id": "https://www.boldare.com/#organization",
      name: "Boldare",
      url: "https://www.boldare.com/"
    });
    expect(Organization.sameAs.length).toBeGreaterThan(0);
  });

  test("describes a tag page as a CollectionPage of the blog", () => {
    const url = `${siteUrl}/tags/asp-net-core/`;
    const { CollectionPage, WebSite } = nodes(
      buildPageGraph({ ...base, url, type: "collection", title: "Posts with tag ASP.NET Core" })
    );

    expect(CollectionPage).toMatchObject({
      "@id": `${url}#webpage`,
      url,
      name: "Posts with tag ASP.NET Core",
      isPartOf: { "@id": WebSite["@id"] },
      publisher: { "@id": ORGANIZATION_ID }
    });
    expect(WebSite.url).toBe(`${siteUrl}/`);
  });

  test("describes a post as an Article by its author", () => {
    const url = `${siteUrl}/a-post/`;
    const { Article } = nodes(
      buildPageGraph({
        ...base,
        url,
        type: "post",
        title: "A post",
        description: "About a post",
        author: "Jane Doe",
        datePublished: "2026-09-21"
      })
    );

    expect(Article).toMatchObject({
      "@id": `${url}#article`,
      headline: "A post",
      author: { "@type": "Person", name: "Jane Doe" },
      publisher: { "@id": ORGANIZATION_ID },
      datePublished: "2026-09-21"
    });
  });

  test("dates a post's last change, never before it was published", () => {
    const post = dateModified =>
      nodes(
        buildPageGraph({
          ...base,
          url: `${siteUrl}/a-post/`,
          type: "post",
          title: "A post",
          datePublished: "2026-09-21",
          dateModified
        })
      ).Article;

    expect(post("2026-10-02T08:15:00.000Z").dateModified).toBe("2026-10-02T08:15:00.000Z");
    // Committed ahead of a scheduled publication date.
    expect(post("2026-09-18T12:00:00.000Z").dateModified).toBe("2026-09-21");
  });

  test("leaves out fields a page does not have", () => {
    const { Article } = nodes(
      buildPageGraph({ ...base, url: `${siteUrl}/a-post/`, type: "post", title: "A post" })
    );

    expect(Article).not.toHaveProperty("datePublished");
    expect(Article).not.toHaveProperty("dateModified");
    expect(Article).not.toHaveProperty("description");
    expect(Article.author).toEqual({ "@id": ORGANIZATION_ID });
  });

  test("survives a JSON round trip", () => {
    const graph = buildPageGraph({ ...base, url: `${siteUrl}/`, title: 'Quotes " and <tags>' });

    expect(JSON.parse(JSON.stringify(graph))).toEqual(graph);
  });
});
