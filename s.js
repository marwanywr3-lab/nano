/* Shows a published site. The page travels compressed in the URL fragment. */
(async () => {
  const fail = () => {
    const p = document.createElement('p');
    p.textContent = 'الرابط غير مكتمل أو غير صالح · This link is broken';
    document.body.append(p);
  };
  try {
    const code = location.hash.slice(1);
    if (!code || code.length > 120000) return fail();
    const bytes = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 900000) return fail();
      parts.push(value);
    }
    let html = await new Blob(parts).text();
    // Sandboxed apps have no storage, so this page keeps it, separately for each published app.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
    const key = 'nona.appdata.' + [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
    let saved = '{}';
    try { saved = JSON.stringify(JSON.parse(localStorage.getItem(key) || '{}')); } catch { /* storage blocked */ }
    const shim = `<script>(function(){var d=${saved.replace(/</g, '\\u003c')};function save(){parent.postMessage({nonaData:d},"*")}var s={getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v);save()},removeItem:function(k){delete d[k];save()},clear:function(){d={};save()},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}};["localStorage","sessionStorage"].forEach(function(n){try{Object.defineProperty(window,n,{value:s,configurable:true})}catch(e){}});document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a)return;e.preventDefault();var h=a.getAttribute("href");var el=h.charAt(0)==="#"&&document.getElementById(h.slice(1));if(el)el.scrollIntoView({behavior:"smooth"})})})();<\/script>`;
    const head = html.match(/<head[^>]*>/i);
    html = head ? html.slice(0, head.index + head[0].length) + shim + html.slice(head.index + head[0].length) : shim + html;
    const title = new DOMParser().parseFromString(html, 'text/html').title;
    if (title) document.title = title.slice(0, 80);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
    window.addEventListener('message', (e) => {
      const data = e.source === frame.contentWindow && e.data && e.data.nonaData;
      if (!data || typeof data !== 'object' || JSON.stringify(data).length > 300000) return;
      try { localStorage.setItem(key, JSON.stringify(data)); } catch { /* storage full */ }
    });
    frame.title = document.title;
    frame.srcdoc = html;
    document.body.append(frame);
  } catch {
    fail();
  }
  // A different link pasted into the same tab only changes the fragment.
  window.addEventListener('hashchange', () => location.reload(), { once: true });
})();
