// A phone closes its keyboard as soon as the field being typed in leaves the page, even to be put straight back. So a
// redraw goes around that field: it is never taken out or moved.

/** Makes `nodes` the children of `box`. The one holding the focus stays where it is and the others change around it. */
export const place = (box, nodes) => {
  if (nodes.length === box.childNodes.length && nodes.every((node, i) => box.childNodes[i] === node)) return;
  const held = nodes.find(node => node.parentNode === box && node.contains(document.activeElement));
  if (!held) return box.replaceChildren(...nodes);
  for (const node of [...box.childNodes]) if (node !== held) node.remove();
  const at = nodes.indexOf(held);
  held.before(...nodes.slice(0, at));
  held.after(...nodes.slice(at + 1));
};

/** Writing that does not need this page's keyboard: the start of a message goes to the clipboard, for the lead chat. */
export const forChat = async words => {
  try {
    await navigator.clipboard.writeText(words);
    return 'Copied. Open the lead chat, paste, and write after it.';
  } catch {
    return `Could not copy. In the lead chat, start with: ${words}`;
  }
};

/** Redraws without the focused field sliding away under the thumb when something above it grows or goes. */
export const steady = draw => {
  const field = document.activeElement?.matches?.('input, textarea') ? document.activeElement : null;
  const before = field?.getBoundingClientRect().top;
  draw();
  if (field?.isConnected) scrollBy(0, field.getBoundingClientRect().top - before);
};
