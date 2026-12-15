import type { APIRoute } from 'astro';

// Leave unpublished legal pages out until their content is available.
export const GET: APIRoute = ({ site }) => {
  const routes = ['/', '/how-it-works', '/business', '/about', '/help', '/become-a-rider'];
  const urls = routes.map(path => '<url><loc>' + new URL(path, site) + '</loc></url>');
  return new Response('<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls.join('') + '</urlset>',
    { headers: { 'Content-Type': 'application/xml' } });
};
