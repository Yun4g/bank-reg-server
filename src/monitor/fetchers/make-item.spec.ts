import { absoluteLink } from './make-item';

describe('absoluteLink', () => {
  it('leaves absolute public links byte for byte unchanged (they are item ids)', () => {
    for (const link of [
      'https://www.bog.gov.gh/notice/some-notice/',
      'https://example.org/a b.pdf',
      'https://example.org/X?utm_source=rss&utm_medium=rss',
      'HTTP://EXAMPLE.ORG/Path',
    ]) {
      expect(absoluteLink(link, 'https://www.bog.gov.gh')).toBe(link);
    }
  });

  it('resolves relative links against the regulator site', () => {
    expect(absoluteLink('/wp-content/uploads/2026/08/Directive.pdf?x=1', 'https://naicom.gov.ng')).toBe(
      'https://naicom.gov.ng/wp-content/uploads/2026/08/Directive.pdf?x=1',
    );
  });

  it('moves localhost links onto the regulator site', () => {
    expect(absoluteLink('http://localhost/for-investors/keep-track-of-circulars/x/', 'https://www.sec.gov.ng')).toBe(
      'https://www.sec.gov.ng/for-investors/keep-track-of-circulars/x/',
    );
    expect(absoluteLink('http://127.0.0.1:8080/a', 'https://www.sec.gov.ng')).toBe('https://www.sec.gov.ng/a');
  });

  it('passes empty links through', () => {
    expect(absoluteLink('', 'https://x.org')).toBe('');
  });
});
