// JSON-LD for every page of the tech blog (PS-362).
//
// The tech blog is served under www.boldare.com/tech-blog/, so Peec's agent
// readiness audit counts its pages towards boldare.com. They had no JSON-LD at
// all, which failed two level 3 gates: "JSON-LD parses" and "Organization
// identity". Each page now states one @graph: the Boldare Organization, the
// tech blog as a WebSite, and the page itself, linked by @id.
//
// The Organization keeps the @id that www.boldare.com uses
// (nyc-spa, src/config/markup/organization.js), so both sites resolve to one
// entity. Only the fields that identify it are repeated here; the full
// description lives on www.boldare.com.
//
// Plain CommonJS, like urls.js, so the smoke tests can require it in Node.

const ORGANIZATION_URL = "https://www.boldare.com/";
const ORGANIZATION_ID = `${ORGANIZATION_URL}#organization`;

const organization = {
  "@type": "Organization",
  "@id": ORGANIZATION_ID,
  name: "Boldare",
  url: ORGANIZATION_URL,
  logo: `${ORGANIZATION_URL}img/logo-menu.svg`,
  // Same list, in the same order, as organizationSameAs in nyc-spa: marketing
  // approves it, so add a profile there first, then copy it here.
  sameAs: [
    "https://www.linkedin.com/company/boldarecom/",
    "https://clutch.co/profile/boldare",
    "https://www.youtube.com/channel/UCOTEkbD0MSAmBzGFNrnRaxQ",
    "https://productbuildersainative.substack.com/",
    "https://www.instagram.com/boldarecom",
    "https://www.behance.net/boldarecom",
    "https://x.com/boldarecom"
  ]
};

const withoutEmpty = node =>
  Object.fromEntries(
    Object.entries(node).filter(
      ([, value]) => value !== undefined && value !== null && value !== ""
    )
  );

/**
 * @param {Object} options
 * @param {string} options.siteUrl - absolute URL of the blog, with no trailing slash
 * @param {string} options.siteName
 * @param {string} options.url - absolute URL of the page
 * @param {"post"|"collection"|"page"} [options.type] - what the page is
 * @param {string} options.title - of the page, without the site name
 * @param {string} [options.description]
 * @param {string} [options.image] - absolute URL
 * @param {string} [options.author] - name of a post's author
 * @param {string} [options.datePublished] - YYYY-MM-DD of a post
 * @param {string} [options.dateModified] - ISO time a post last changed; never
 *   earlier than datePublished
 * @param {string} [options.language]
 * @returns {Object} JSON-LD with a @graph of Organization, WebSite and the page
 */
function buildPageGraph({
  siteUrl,
  siteName,
  url,
  type = "page",
  title,
  description,
  image,
  author,
  datePublished,
  dateModified,
  language = "en"
}) {
  const websiteId = `${siteUrl}/#website`;

  const website = {
    "@type": "WebSite",
    "@id": websiteId,
    url: `${siteUrl}/`,
    name: siteName,
    publisher: { "@id": ORGANIZATION_ID },
    inLanguage: language
  };

  // A post scheduled ahead is committed before its publication date.
  const modified =
    dateModified && datePublished && new Date(dateModified) < new Date(datePublished)
      ? datePublished
      : dateModified;

  const page =
    type === "post"
      ? {
          "@type": "Article",
          "@id": `${url}#article`,
          url,
          mainEntityOfPage: url,
          headline: title,
          description,
          image,
          author: author ? { "@type": "Person", name: author } : { "@id": ORGANIZATION_ID },
          publisher: { "@id": ORGANIZATION_ID },
          isPartOf: { "@id": websiteId },
          datePublished,
          dateModified: modified,
          inLanguage: language
        }
      : {
          "@type": type === "collection" ? "CollectionPage" : "WebPage",
          "@id": `${url}#webpage`,
          url,
          name: title,
          description,
          isPartOf: { "@id": websiteId },
          publisher: { "@id": ORGANIZATION_ID },
          inLanguage: language
        };

  return {
    "@context": "https://schema.org",
    "@graph": [organization, website, withoutEmpty(page)]
  };
}

module.exports = { ORGANIZATION_ID, buildPageGraph, organization };
