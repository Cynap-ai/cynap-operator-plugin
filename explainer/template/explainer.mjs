// The drawing library every scene loads. It fills in the frame and the small drawings, and moves the
// counted numbers. All other motion is CSS, so the renderer can put a scene at any time it wants.

const MARK = 'M119.19,91.49c10.56-2.83,21.41,3.44,24.24,14s-3.44,21.41-14,24.24c-6.06,1.62-12.22,.25-16.9-3.21-4.47-3.31-10.67-5.64-15.47-2.84-3.43,2.01-4.97,6.04-5.49,9.98-1.01,7.71-6.53,14.42-14.51,16.56-10.56,2.83-21.41-3.44-24.24-14-2.83-10.56,3.44-21.41,14-24.24,5.46-1.46,10.99-.5,15.46,2.24,5,3.06,11.5,5.31,16.55,2.35,3.55-2.07,5.26-6.15,6.14-10.16,1.53-7,6.82-12.93,14.22-14.91Z M104.92,38.53c2.85-10.63,13.78-16.94,24.41-14.1,10.63,2.85,16.94,13.78,14.1,24.41-2.85,10.63-13.78,16.94-24.41,14.1-6.56-1.76-14.02-3.6-19.88-.17l-6.68,3.91c-7.27,4.25-7.79,14.56-1,19.53l7.26,5.31c1.18,.86,1.44,2.51,.58,3.69-.86,1.19-2.52,1.45-3.71,.59l-9.84-7.19c-4.55-3.32-10.94-.1-10.97,5.53l-.02,4.23c0,1.46-1.19,2.63-2.65,2.63s-2.65-1.19-2.65-2.66l.03-4.96c.03-5.87-6.34-9.55-11.41-6.59l-9.4,5.5c-5.68,3.32-7.69,10.46-9.23,16.86-.04,.17-.08,.33-.13,.5-2.85,10.63-13.78,16.94-24.41,14.1-10.63-2.85-16.94-13.78-14.09-24.41,2.85-10.63,13.78-16.94,24.41-14.1,.19,.05,.38,.11,.57,.16,7.32,2.19,15.86,4.87,22.46,1.01l3.76-2.2c7.27-4.25,7.79-14.56,1-19.53l-7.26-5.31c-1.18-.86-1.44-2.51-.58-3.69,.86-1.19,2.52-1.45,3.71-.59l9.84,7.19c4.55,3.32,10.94,.1,10.97-5.53l.02-4.23c0-1.46,1.19-2.63,2.65-2.63s2.65,1.19,2.65,2.66l-.03,4.96c-.03,5.87,6.34,9.55,11.41,6.59l9.02-5.28c6.13-3.58,7.89-11.63,9.14-18.61,.1-.56,.22-1.12,.37-1.68Z M66.17,.68c10.56-2.83,21.41,3.44,24.24,14,2.83,10.56-3.44,21.41-14,24.24-6.09,1.63-12.27,.24-16.96-3.25-4.24-3.16-10.1-5.27-14.66-2.61-3.46,2.02-4.93,6.15-5.28,10.15-.7,8.06-6.33,15.2-14.6,17.41-10.56,2.83-21.41-3.44-24.24-14-2.83-10.56,3.44-21.41,14-24.24,5.32-1.43,10.72-.54,15.13,2.04,4.86,2.85,11.07,4.84,15.93,2,3.62-2.12,5.32-6.32,6.13-10.43,1.41-7.18,6.76-13.29,14.31-15.31Z';

const ICONS = {
  document: 'M14 6h26l12 12v40H14zM40 6v12h12M23 30h20M23 40h20M23 50h12',
  message: 'M8 14h48v32H30L18 56V46H8zM19 26h26M19 35h17',
  clock: 'M32 8a24 24 0 1 0 0 48a24 24 0 1 0 0-48M32 19v13l9 7',
  person: 'M32 10a11 11 0 1 0 0 22a11 11 0 1 0 0-22M11 56c1-12 9-18 21-18s20 6 21 18',
  list: 'M22 16h32M22 32h32M22 48h32M10 16h1M10 32h1M10 48h1',
  pencil: 'M12 52l3-13L43 11l10 10L25 49zM37 17l10 10',
  calendar: 'M10 14h44v42H10zM10 26h44M22 8v11M42 8v11M20 37h8M20 46h8M36 37h8',
  bell: 'M32 9c-10 0-15 7-15 17v11l-6 9h42l-6-9V26c0-10-5-17-15-17M26 53c2 4 10 4 12 0',
  search: 'M28 10a18 18 0 1 0 0 36a18 18 0 1 0 0-36M41 41l13 13',
  link: 'M27 37l10-10M24 29l-8 8c-9 9 3 21 12 12l8-8M40 35l8-8c9-9-3-21-12-12l-8 8',
};

const drawn = (d, order = '') => `<path pathLength="1" data-draw="${order}" d="${d}"/>`;
const svg = (box, width, inner) => `<svg viewBox="${box}" stroke-width="${width}" aria-hidden="true">${inner}</svg>`;

const page = new URLSearchParams(location.search);
const seconds = Number(page.get('seconds'));
const scene = document.querySelector('.scene');
if (!scene) throw new Error('explainer: the scene needs one <main class="scene">');
document.documentElement.style.setProperty('--scene-seconds', String(seconds));
scene.classList.toggle('last', page.get('last') === 'true');

const frame = document.createElement('div');
frame.className = 'frame';
frame.innerHTML = `<svg viewBox="0 0 144.11 150.9" aria-hidden="true"><path d="${MARK}"/></svg><span class="frame-title"></span><span class="frame-note">Made with AI. Sample data.</span>`;
frame.querySelector('.frame-title').textContent = page.get('title');
document.body.prepend(frame);

for (const element of document.querySelectorAll('[data-icon]')) {
  const path = ICONS[element.dataset.icon];
  if (!path) throw new Error(`explainer: there is no icon "${element.dataset.icon}". Use one of: ${Object.keys(ICONS).join(', ')}`);
  element.innerHTML = svg('0 0 64 64', 3.5, `<path d="${path}"/>`);
}
for (const element of document.querySelectorAll('[data-check]')) {
  element.innerHTML = svg('0 0 64 64', 4, drawn('M32 6a26 26 0 1 1 0 52a26 26 0 1 1 0-52') + drawn('M20 33l9 9l16-18', 'second'));
}
for (const element of document.querySelectorAll('[data-arrow]')) {
  element.innerHTML = svg('0 0 76 40', 4, drawn('M6 20H68') + drawn('M54 7L68 20L54 33', 'second'));
}

// data-count="from:to" counts up (or down) from --at for --for seconds.
const eased = (x) => 1 - (1 - x) ** 3;
const numbers = [...document.querySelectorAll('[data-count]')].map((element) => {
  const [from, to] = element.dataset.count.split(':').map(Number);
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('explainer: data-count needs "from:to", for example data-count="0:12"');
  const style = getComputedStyle(element);
  const at = Number(style.getPropertyValue('--at') || 0);
  const length = Number(style.getPropertyValue('--for') || 1.2);
  const digits = Math.max(...[from, to].map((value) => value.toLocaleString('en-GB').length));
  element.style.minWidth = `${digits}ch`;
  return { element, from, to, at, length };
});
window.explainerSpans = numbers.map(({ at, length }) => [at, at + length]);
window.explainerSeek = (t) => {
  for (const { element, from, to, at, length } of numbers) {
    const progress = eased(Math.min(1, Math.max(0, (t - at) / length)));
    element.textContent = Math.round(from + (to - from) * progress).toLocaleString('en-GB');
  }
};
window.explainerSeek(0);
