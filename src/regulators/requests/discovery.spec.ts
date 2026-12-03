import { analysePage, assertPublicUrl, isPrivateAddress } from './discovery.service';

describe('assisted discovery: SSRF protection', () => {
  it('recognises private, loopback and link-local addresses', () => {
    for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.5', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect({ ip, private: isPrivateAddress(ip) }).toEqual({ ip, private: true });
    }
    for (const ip of ['8.8.8.8', '41.203.64.1', '2001:4860:4860::8888']) {
      expect({ ip, private: isPrivateAddress(ip) }).toEqual({ ip, private: false });
    }
  });

  it('refuses non-http schemes, credentials, internal names and private IPs', async () => {
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(/http/);
    await expect(assertPublicUrl('https://user:pw@example.org')).rejects.toThrow(/credentials/);
    await expect(assertPublicUrl('http://localhost:3000')).rejects.toThrow(/internal/);
    await expect(assertPublicUrl('http://169.254.169.254/latest/meta-data')).rejects.toThrow(/non-public/);
    await expect(assertPublicUrl('http://[::1]/')).rejects.toThrow(/non-public/);
  });
});

describe('assisted discovery: page analysis', () => {
  const html = `<html><head><title> Central Bank of Testland &amp; Co </title>
    <link rel="alternate" type="application/rss+xml" href="/feed/">
    <link rel="stylesheet" href="/x.css"></head>
    <body><a href="/circulars/">Circulars</a><a href="https://other.example/news">News</a>
    <a href="/about">About us</a><a href="/circulars/">Circulars again</a></body></html>`;

  it('extracts the title, feeds and publication-like links, resolved and de-duplicated', () => {
    const r = analysePage(html, 'https://www.cb.test/');
    expect(r.title).toBe('Central Bank of Testland & Co');
    expect(r.feeds).toEqual(['https://www.cb.test/feed/']);
    expect(r.publicationPages).toEqual([
      { text: 'Circulars', url: 'https://www.cb.test/circulars/' },
      { text: 'News', url: 'https://other.example/news' },
    ]);
  });
});
