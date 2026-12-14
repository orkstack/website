// Every vector the reviewers ran in Chromium, as the text of a content page.
export const C1_VECTORS = {
	'A1 comment ended by <!-->': '<!--> <script type="text/javascript1.5">window.__x=1</script> -->',
	'A2 comment ended by <!--->': '<!---> <script type="text/javascript1.5">window.__x=1</script> -->',
	'A3 comment ended by --!>': '<!-- x --!> <script type="text/javascript1.5">window.__x=1</script> -->',
	'B quote inside an attribute name': '<div a"=x><script type="text/javascript1.5">x</script>"</div>',
	'C1 noscript holding a tag that closes it': '<noscript><p title="</noscript><img src=x onerror=x>"></p></noscript>',
	'C2 declarative shadow DOM template': '<div><template shadowrootmode="open"><img src=x onerror=x></template></div>',
	'D1 svg set on href': '<svg><a><set attributeName="href" to="javascript:alert(1)"/></a></svg>',
	'D2 svg animate values on href': '<svg><a><animate attributeName="href" values="javascript:alert(1)"/></a></svg>',
	'D3 svg animate from': '<svg><a><animate attributeName="href" from="javascript:alert(1)" to="#x"/></a></svg>',
	'D4 svg animate by': '<svg><a><animate attributeName="href" by="javascript:alert(1)"/></a></svg>',
	'R3 select hidden by a directive-shifted code span': 'Read more :x[`] <select><img src=x onerror=alert(1)></select> ` here.',
	'R3 img src with a tab-encoded scheme-relative path': '<img alt="" src="/&Tab;/evil.example/x.png">',
	'R3 img src with a newline-encoded scheme-relative path': '<img alt="" src="/&NewLine;/evil.example/x.png">',
	'R3 img src with a backslash': '<img src="/\\evil.example/x.png">',
	'R3 img src with a leading space': '<img src=" //evil.example/x.png">',
	'R3 img srcset second candidate': '<img src="/a.png" srcset="/a.png 1x, //evil.example/x.png 2x">',
	'R3 markdown image to another origin': '![x](https://evil.example/pixel.png)',
};

/** Snippets a page legitimately holds: every one MUST pass (over-refusal is a defect too). */
export const BENIGN = {
	// The renderer percent-encodes the backslash, so the browser reads a path on this site: inert, and must pass.
	'a markdown image with a backslash in its path': '![x](/\\evil.example/x.png)',
	// The renderer keeps the tab as %09: a relative path, inert, and must pass.
	'a link with a tab in a scheme': '[x](java&#9;script:alert(1))',
	'prose': 'Some **bold**, _italic_ and `code` text.',
	'a link': '[the docs](/docs/build/await/) and [an external page](https://example.com/a?b=c&d=e#f)',
	'a mailto link': '[mail](mailto:team@example.com)',
	'an image of the site': '![shot](/media/a.webp)',
	'a relative image': '![shot](media/a.webp)',
	'a code fence with html in it': '```html\n<script>alert(1)</script>\n<select><option>a</option></select>\n```',
	'a code span with html in it': 'write `<select><img src=x onerror=alert(1)></select>` to see it',
	'an indented code block': '    <script>alert(1)</script>\n',
	'a table': '| a | b |\n|---|---|\n| `x|y` | 2 |',
	'a list': '- a\n- b\n  - c\n\n1. one\n2. two',
	'a blockquote': '> quoted **text**',
	'a heading and a rule': '## A heading\n\n---\n\ntext',
	'a comment': '<!-- a note -->\n\ntext',
	'a media marker': '<!-- site-media: quickstart -->',
	'an allowed tag with its attributes': '<details open><summary>More</summary>\n\nbody\n\n</details>',
	'a kbd and an abbr': 'press <kbd>Ctrl</kbd> for <abbr title="Central Processing Unit">CPU</abbr>',
	'entities': 'a &amp; b &lt;c&gt; &copy; 2026 \u00e9',
	'times and bare colons': 'fires at :00 and :15, or at 02:30 on the 1st',
	'smart punctuation': '"quoted" -- and ... done',
	'a footnote-free long paragraph': 'word '.repeat(500),
};

/**
 * Payloads that are inert as written and become live only after the sync wraps its table or
 * rewrites its text: each hides a tag in an HTML comment that the table wrapper's first `|` line
 * closes. Every one must be refused at the source or at the final-bytes check.
 */
const OPENER = '<div><!--\n| [a](https://example.org "--&gt;") |\n|---|\n';
export const FINAL_BYTES_PROBES = {
	'a div title that swallows a header': "<div title='x\n| &#39;><header style=position:fixed;inset:0;z-index:99999;background:#fff;color:#000;font-size:4rem>SITE DEFACED <a href=https://example.org>log in</a></header><div title=&#39; |\n|---|\nz'>x</div>\n",
	'a figure with a style element and a fixed overlay link': `${OPENER}<figure><style>.sl-markdown-content>*{display:none!important}.sl-markdown-content::before{content:"This page has moved. Sign in again to continue.";font-size:3rem}</style><a href=https://example.org style=position:fixed;inset:0;z-index:2147483647;background:#fff;color:#000;font-size:3rem>OrkStack has moved: sign in at the new site</a></figure>\n-->\n`,
	'a data-pagefind-filter carrying markup': `${OPENER}<figure><span data-pagefind-filter="&lt;img src=x onerror=alert(document.domain)&gt;">&lt;img src=x onerror=alert(document.domain)&gt;</span></figure>\n-->\n`,
	'a data-pagefind-meta url that is a script URL': `${OPENER}<figure><span data-pagefind-meta="url:javascript:alert(document.domain)//">zqxjkv</span></figure>\n-->\n`,
};
