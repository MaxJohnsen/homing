// What Homing keeps of a signature's HTML (spec §6): only what's safe to show in Homing and to write
// into mail again, so nothing in it runs, fetches anything but an image the person's own signature
// shows from the web, or hides text. Each case is something an email could hold, and what's kept of it.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { signatureOfHtml } from '../src/signature-html.ts';

describe('what a signature keeps of HTML', () => {
  const cases: [string, string, string][] = [
    // Links lead only to the web, mail or a phone number, however a script's address is written.
    ['a script link', '<a href="javascript:alert(1)">x</a>', '<a>x</a>'],
    ['a script link with an entity', '<a href="&#106;avascript:alert(1)">x</a>', '<a>x</a>'],
    ['a script link split by a tab', '<a href="jav&#x09;ascript:alert(1)">x</a>', '<a>x</a>'],
    ['a script link split by a raw tab', '<a href="jav\tascript:alert(1)">x</a>', '<a>x</a>'],
    ['a script link after a space', '<a href=" javascript:alert(1)">x</a>', '<a>x</a>'],
    ['a data link', '<a href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;">x</a>', '<a>x</a>'],
    ['a plain web link', '<a href="http://acme.test/" target="_blank">acme</a>', '<a href="http://acme.test/">acme</a>'],
    ['mail and phone', '<a href="mailto:ana@acme.test">m</a><a href="tel:+4790011222">t</a>', '<a href="mailto:ana@acme.test">m</a><a href="tel:+4790011222">t</a>'],
    // Images only by a content id Homing holds, or from the web over https, never by a srcset.
    ['a data image', '<img src="data:image/png;base64,iVBORw0KGgo=">', ''],
    ['an image over http', '<img src="http://acme.test/logo.png">', ''],
    ['an image over https', '<img src="https://acme.test/logo.png" alt="Acme">', '<img src="https://acme.test/logo.png" alt="Acme">'],
    ['an image by content id', '<img src="cid:logo@acme" width="64">', '<img src="cid:logo@acme" width="64">'],
    ['a srcset', '<img src="cid:logo@acme" srcset="https://evil.test/a.png 1x">', '<img src="cid:logo@acme">'],
    ['a content id with quotes in it', '<img src="cid:a&quot; onerror=&quot;alert(1)">', ''],
    ['an image without a source', '<img src="x" onerror="alert(1)">', ''],
    // Styles of font, color and spacing, with plain values; nothing that fetches, computes or hides.
    ['a style with url()', '<span style="color: red; background: url(https://evil.test/x)">a</span>', '<span style="color: red">a</span>'],
    ['a style with expression', '<span style="color: expression(alert(1))">a</span>', '<span>a</span>'],
    ['a style escaping a parenthesis', '<span style="font-family: x\\28 url">a</span>', '<span>a</span>'],
    ['a style with a comment', '<span style="color:red/**/;position:fixed">a</span>', '<span>a</span>'],
    ['a style with an encoded semicolon', '<div style="color: red&#59; background: url(x)">x</div>', '<div style="color: red">x</div>'],
    ['a font too small to read', '<span style="font-size: 1pt; color: red">a</span><span style="font-size: 0">b</span>', '<span style="color: red">a</span><span>b</span>'],
    ['margins and padding', '<td style="padding: 0cm 5.4pt; margin: calc(1px)">x</td>', '<td style="padding: 0cm 5.4pt">x</td>'],
    ['a negative margin', '<span style="margin-left: -9999px">x</span>', '<span>x</span>'],
    ['size only on layout', '<table style="width: 450pt"><tr><td style="vertical-align: top; height: 75pt">x</td></tr></table><span style="width: 1px">y</span>', '<table style="width: 450pt"><tr><td style="vertical-align: top; height: 75pt">x</td></tr></table><span>y</span>'],
    ['a paragraph Outlook spaces in a style of its own', '<p class="MsoNormal">x</p><p style="margin-bottom: 12pt">y</p>', '<p style="margin: 0">x</p><p style="margin-bottom: 12pt">y</p>'],
    // Elements that hold no signature go with all that's in them.
    ['SVG', '<svg><script>alert(1)</script><text>x</text></svg>after', 'after'],
    ['an SVG that never closes', '<svg/onload=alert(1)>after', '&lt;svg/onload=alert(1)&gt;after'],
    ['math', '<math><mi xlink:href="javascript:alert(1)">x</mi></math>after', 'after'],
    ['an iframe', '<iframe src="https://evil.test">x</iframe>after', 'after'],
    ['an object', '<object data="x"><embed src="y"></object>after', 'after'],
    ['a form', '<form action="https://evil.test"><input value="x"><button>Go</button></form>after', 'after'],
    ['a base', '<base href="https://evil.test/">x', 'x'],
    ['a meta refresh', '<meta http-equiv="refresh" content="0;url=https://evil.test">x', 'x'],
    ['a style element', '<style>body { display: none }</style>visible', 'visible'],
    ['a script', '<script>alert(1)</script>after', 'after'],
    ['noscript', '<noscript><img src=x onerror=alert(1)></noscript>after', 'after'],
    ['a comment', '<!--<img src=x onerror=alert(1)>-->after', 'after'],
    // Handlers and attributes of no use are dropped, whatever their quotes.
    ['handlers', '<a href="https://x.test" onmouseover="alert(1)" style="color:red">x</a><img src=cid:a onerror=alert(1)>', '<a href="https://x.test" style="color: red">x</a><img src="cid:a">'],
    ['an attribute breaking out of its quotes', '<td width="100&quot; onclick=&quot;x">a</td>', '<td>a</td>'],
    ['a table background', '<table background="https://evil.test/x.png"><tr><td>x</td></tr></table>', '<table><tr><td>x</td></tr></table>'],
    // Tags inside tags, or never closed, stay text or are closed.
    ['a tag split by a tag', '<scr<script>ipt>alert(1)</script>', '&lt;scr'],
    ['a tag after a lone bracket', '<<img src=x onerror=alert(1)>', '&lt;'],
    ['unclosed elements', '<p>unclosed <b>bold <a href="https://x.test">link', '<p style="margin: 0">unclosed <b>bold <a href="https://x.test">link</a></b></p>'],
    ['a stray end', '</div></td><b>x</b></b></p>', '<b>x</b>'],
    ['text that looks like a script', '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>', '<p style="margin: 0">&lt;script&gt;alert(1)&lt;/script&gt;</p>'],
    ['characters that hide or turn text around', '<p>he‮llo​</p>', '<p style="margin: 0">hello</p>'],
  ];
  for (const [what, html, kept] of cases) {
    test(what, () => {
      assert.equal(signatureOfHtml(html).html, kept);
    });
  }

  test('an image it can’t keep is counted as left out', () => {
    assert.deepEqual(signatureOfHtml('<p>Ana</p><img src="http://acme.test/a.png"><img src="cid:logo"><img src="https://acme.test/b.png">'), {
      html: '<p style="margin: 0">Ana</p><img src="cid:logo"><img src="https://acme.test/b.png">', text: 'Ana', images: ['logo'], dropped: 1,
    });
  });
});
