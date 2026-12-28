// What every page an agent shows is given. The page itself reaches nothing: a choice is offered, and stands in the field below the page
// until the owner sends it.
{
  /** Offers these words as the owner's answer, or takes the offer back with ''. */
  const offer = text => window.parent.postMessage({husky: 'offer', text: String(text ?? '').slice(0, 200)}, '*');
  window.husky = {offer};

  /** <button data-offer="The larger one">: one of those in the same block is chosen, and a second tap takes it back. */
  document.addEventListener('click', event => {
    const button = event.target.closest?.('[data-offer]');
    if (!button) return;
    const on = button.getAttribute('aria-pressed') !== 'true';
    for (const other of document.querySelectorAll('[data-offer]')) other.setAttribute('aria-pressed', String(on && other === button));
    offer(on ? button.dataset.offer : '');
  });

  const ready = run => (document.readyState === 'loading' ? addEventListener('DOMContentLoaded', run) : run());
  const made = (name, props) => Object.assign(document.createElement(name), props);
  // A bar that stays at the bottom lies over the buttons of a page this small, and what is chosen stands in the field below it anyway.
  addEventListener('load', () => {
    for (const one of document.body.querySelectorAll('*')) {
      const {position, bottom} = getComputedStyle(one);
      if (position === 'sticky' && bottom !== 'auto') one.style.setProperty('position', 'static', 'important');
    }
  });
  ready(() => {
    for (const box of document.querySelectorAll('husky-compare')) {
      const [before, after] = box.children;
      if (!after) continue;
      after.classList.add('after');
      const slider = made('input', {type: 'range', min: 0, max: 100, value: 50, ariaLabel: 'Before or after'});
      const draw = () => box.style.setProperty('--at', `${slider.value}%`);
      slider.oninput = draw;
      // From anywhere on the picture: an iPhone moves a slider only by its knob.
      const follow = event => {
        const {left, width} = box.getBoundingClientRect();
        slider.value = (event.clientX - left) / width * 100;
        draw();
      };
      box.onpointerdown = event => {
        box.setPointerCapture(event.pointerId);
        follow(event);
      };
      box.onpointermove = event => box.hasPointerCapture(event.pointerId) && follow(event);
      box.append(made('span', {className: 'line'}), made('span', {className: 'name left', textContent: before.getAttribute('alt') || 'Before'}), made('span', {className: 'name right', textContent: after.getAttribute('alt') || 'After'}), slider);
    }
    for (const box of document.querySelectorAll('husky-bars')) {
      const rows = box.textContent.split('\n').map(line => line.match(/^\s*(.+?):\s*(-?[\d.]+)\s*$/)).filter(Boolean).map(([, name, value]) => [name, Number(value)]);
      const most = Math.max(...rows.map(([, value]) => value), 0) || 1;
      box.replaceChildren(...rows.flatMap(([name, value]) => {
        const bar = made('i');
        bar.style.width = `${Math.max(0, value) / most * 100}%`;
        return [made('span', {textContent: name}), bar, made('b', {textContent: `${value}${box.getAttribute('unit') ?? ''}`})];
      }));
    }
  });
}
