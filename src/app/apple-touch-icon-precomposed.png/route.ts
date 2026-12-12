// P362: some browsers, iMessage/link previews and crawlers ask for /apple-touch-icon-precomposed.png directly, without reading the page's
// <link rel="apple-touch-icon">. It used to be a 404; now it points at the same 192px home-screen icon (P356).
export function GET(req: Request) {
  return Response.redirect(new URL("/icons/icon-192.png", req.url), 308);
}
