const tags = new Set(('article aside blockquote br button canvas caption code dd details summary div dl dt em figcaption figure footer ' +
  'h1 h2 h3 h4 h5 h6 header hr img kbd li link main nav ol p pre s samp section small span strong style sub sup ' +
  'table tbody td th thead tfoot time tr ul var').split(' '));
const globals = ['class', 'id', 'title', 'role', 'aria-label', 'lang', 'dir', 'style'];
const relative = /^(?:\.\/)?(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

// Parse into an inert template, then *rebuild* only safe HTML. In particular raw candidate
// documents, URLs, meta refresh, forms, foreign namespaces, and event handlers never run.
export function isolatedPreview(html: string, assetBase: string): string {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{48}\/$/.test(assetBase)) throw new Error('本地预览地址无效。');
  const template = document.createElement('template');
  template.innerHTML = html;
  const result = document.createElement('template');
  let remaining = 6000;
  const copy = (source: Node, to: ParentNode, depth: number) => {
    if (--remaining < 0 || depth > 48) return;
    if (source.nodeType === Node.TEXT_NODE) { to.append(document.createTextNode(source.textContent ?? '')); return; }
    if (!(source instanceof HTMLElement) || !tags.has(source.localName)) return;
    const tag = source.localName;
    if (tag === 'link' && source.getAttribute('rel')?.toLowerCase() !== 'stylesheet') return;
    const node = document.createElement(tag);
    for (const name of [...globals, ...(tag === 'img' ? ['alt', 'width', 'height'] : tag === 'canvas' ? ['width', 'height'] : [])]) {
      const value = source.getAttribute(name);
      if (value !== null) node.setAttribute(name, value.slice(0, 4096));
    }
    if (tag === 'img' || tag === 'link') {
      const attribute = tag === 'link' ? 'href' : 'src';
      const path = source.getAttribute(attribute);
      if (!path || !relative.test(path) || path.includes('..')) return;
      if (tag === 'link') node.setAttribute('rel', 'stylesheet');
      node.setAttribute(attribute, new URL(path, assetBase).href);
    }
    if (tag === 'button') node.setAttribute('type', 'button');
    // Native disclosure works in an opaque, scriptless frame. No event handlers or form controls.
    if (tag === 'details' && source.hasAttribute('open')) node.setAttribute('open', '');
    if (tag === 'style') node.textContent = source.textContent;
    else for (const child of source.childNodes) copy(child, node, depth + 1);
    to.append(node);
  };
  for (const child of template.content.childNodes) copy(child, result.content, 0);
  const policy = "default-src 'none'; style-src 'unsafe-inline' " + assetBase + '; img-src ' + assetBase +
    "; base-uri 'none'; form-action 'none'; object-src 'none'";
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy +
    '"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width">' + result.innerHTML;
}
