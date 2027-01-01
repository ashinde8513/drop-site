import template from '../artists.html';
import { directoryPage, getEntityUrls, htmlResponse, sitemapEntities, withArtistDirectory } from '../src/entity-seo.mjs';

// /artists with plain links to the artists in the sitemap (crawlable).
export const onRequest = (context) => directoryPage(context, async () =>
  htmlResponse(withArtistDirectory(template, sitemapEntities(await getEntityUrls()).artists), 200, 'no-cache'));
