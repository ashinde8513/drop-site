import template from '../artists.html';
import { edgeCached, getEntityUrls, htmlResponse, sitemapEntities, withArtistDirectory } from '../src/entity-seo.mjs';

// /artists with plain links to the artists in the sitemap (crawlable);
// falls back to the static page if the catalog is unavailable.
export async function onRequest(context) {
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') return context.next();
  try {
    return await edgeCached(context, render);
  } catch {
    return context.next();
  }
}

async function render() {
  return htmlResponse(withArtistDirectory(template, sitemapEntities(await getEntityUrls()).artists), 200, 'no-cache');
}
