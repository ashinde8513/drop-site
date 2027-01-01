import template from '../venues.html';
import { directoryPage, getEntityUrls, htmlResponse, withVenueDirectory } from '../src/entity-seo.mjs';

// /venues with its directory rows server-rendered (crawlable venue links).
export const onRequest = (context) => directoryPage(context, async () => {
  const { venues } = await getEntityUrls();
  return htmlResponse(withVenueDirectory(template, venues), 200, 'no-cache');
});
