// Every page says the name the owner uses. What is stored and sent keeps its own, so only the text on the page is changed.
const name = decodeURIComponent(document.currentScript.dataset.name);
const say = node => {
  if (node.nodeType === 3) {
    if (node.data.includes('Huskyline')) node.data = node.data.replace(/\bHuskyline\b/g, () => name);
  } else if (node.nodeType === 1 && !['SCRIPT', 'STYLE', 'TEXTAREA'].includes(node.tagName)) node.childNodes.forEach(say);
};
new MutationObserver(changes => changes.forEach(c => (c.type === 'characterData' ? say(c.target) : c.addedNodes.forEach(say)))).observe(document, {childList: true, characterData: true, subtree: true});
say(document.documentElement);
