// Directions links the website uses, and ones it drops for an address search. The Hub's save (worker.js) and the MCP's
// preview (mcp/website.mjs) are both tested on this list; bargainlane-site's test/render.test.js holds the site to the same.
export const GOOD_MAPS_LINKS = [
  'https://maps.app.goo.gl/abc123',
  'https://maps.app.goo.gl/abc123?g_st=ic',
  'https://goo.gl/maps/abc123',
  'https://www.google.com/maps/place/Bargain+Lane',
  'https://google.com/maps?q=Bargain+Lane',
  'https://maps.google.com/?q=Bargain+Lane',
  'https://maps.google.com/maps?q=Bargain+Lane',
  'https://maps.apple.com/?q=Bargain+Lane',
];
export const BAD_MAPS_LINKS = [
  'javascript:alert(1)',
  'http://maps.google.com/?q=dupont',
  'https://waze.com/ul?q=dupont',
  'https://maps.example.com/?q=dupont',
  'https://maps.google.com@evil.example/',
  'https://user:pass@maps.google.com/?q=dupont',
  'https://maps.google.com:8443/?q=dupont',
  'https://maps.google.com/url?q=https://evil.example/',
  'https://maps.google.com/maps/../url?q=https://evil.example/',
  'https://www.google.com/url?q=https://evil.example/',
  'https://www.google.com/search?q=dupont',
  'https://www.google.com/maps-evil',
  'https://goo.gl/abc123',
  'https://goo.gl/forms/abc123',
  'https://maps.google.com/?q=foo bar',
  'https://maps.google.com/\u0001?q=dupont',
];
