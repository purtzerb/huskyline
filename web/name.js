// What every page has: the name the owner uses, and a way back to the top.

// Every page says the name the owner uses. What is stored and sent keeps its own, so only the text on the page is changed.
const name = decodeURIComponent(document.currentScript.dataset.name);
const say = node => {
  if (node.nodeType === 3) {
    if (node.data.includes('Huskyline')) node.data = node.data.replace(/\bHuskyline\b/g, () => name);
  } else if (node.nodeType === 1 && !['SCRIPT', 'STYLE', 'TEXTAREA'].includes(node.tagName)) node.childNodes.forEach(say);
};
new MutationObserver(changes => changes.forEach(c => (c.type === 'characterData' ? say(c.target) : c.addedNodes.forEach(say)))).observe(document, {childList: true, characterData: true, subtree: true});
say(document.documentElement);

// To the top, on every page that got long, as in the pane: it comes one and a half screens down and stays until half a screen is left,
// so that it does not flicker at the edge. It is away while somebody types.
const up = document.createElement('button');
up.type = 'button';
up.textContent = '↑';
up.title = 'To the top';
up.ariaLabel = 'To the top';
up.style.cssText = 'position:fixed;right:calc(12px + env(safe-area-inset-right));bottom:calc(76px + env(safe-area-inset-bottom));z-index:9;width:44px;height:44px;padding:0;border-radius:22px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);background:Canvas;color:CanvasText;font:600 18px system-ui;box-shadow:0 4px 14px rgb(0 0 0/25%);transition:opacity .15s,visibility .15s';
let far = false;
const show = () => {
  far = scrollY > innerHeight * (far ? 0.5 : 1.5);
  const seen = far && !document.activeElement?.matches('input, textarea');
  up.style.opacity = seen ? 1 : 0;
  up.style.visibility = seen ? 'visible' : 'hidden';
};
up.onclick = () => {
  // From far away a jump first, so that the way takes the same short time from anywhere.
  if (scrollY > 560) scrollTo({top: 560, behavior: 'instant'});
  scrollTo({top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
};
addEventListener('scroll', show, {passive: true});
for (const change of ['focusin', 'focusout']) addEventListener(change, () => setTimeout(show));
show();
document.addEventListener('DOMContentLoaded', () => document.body.append(up));
