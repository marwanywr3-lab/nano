/* Shows a published site. The page travels compressed in the URL fragment. */
(async () => {
  const fail = () => {
    const p = document.createElement('p');
    p.textContent = 'الرابط غير مكتمل أو غير صالح · This link is broken';
    document.body.append(p);
  };
  try {
    const code = location.hash.slice(1);
    if (!code || code.length > 60000) return fail();
    const bytes = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 600000) return fail();
      parts.push(value);
    }
    let html = await new Blob(parts).text();
    // In-page links must scroll, not reload this viewer inside the frame.
    const fix = '<script>document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;var h=a.getAttribute("href");e.preventDefault();if(h.charAt(0)!=="#")return;var el=h.length>1&&document.getElementById(h.slice(1));if(el)el.scrollIntoView({behavior:"smooth"});else window.scrollTo({top:0,behavior:"smooth"})});<\/script>';
    const i = html.toLowerCase().lastIndexOf('</body>');
    html = i < 0 ? html + fix : html.slice(0, i) + fix + html.slice(i);
    const title = new DOMParser().parseFromString(html, 'text/html').title;
    if (title) document.title = title.slice(0, 80);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.title = document.title;
    frame.srcdoc = html;
    document.body.append(frame);
  } catch {
    fail();
  }
  // A different link pasted into the same tab only changes the fragment.
  window.addEventListener('hashchange', () => location.reload(), { once: true });
})();
