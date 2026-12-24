/**
 * The mechanical half of the self-review. Runs inside the page, so it must stay self-contained.
 * It looks at the settled frame for what makes a scene unreadable: text off the frame, under the
 * captions, cut off, overlapping, too small, too faint, too much for the time, or in letters the
 * bundled fonts do not have (`letters` is the pattern of those they have).
 *
 * With `leavingAt` it looks only at the text that starts to leave at that second, which the settled frame
 * no longer shows, and only at its place and its letters: the rest of the scene is still moving.
 */
export function reviewScene({ seconds, settledAt, letters, leavingAt = null }) {
  const MARGIN = 60; // px at 1920x1080
  const CAPTION_TOP = 900; // the player draws captions below this line
  const MIN_FONT = 30; // the video is often shown at a third of its size
  const MIN_CONTRAST = 4.5;
  const MAX_WORDS_PER_SECOND = 3;
  const READING_SECONDS = 2;

  const findings = [];
  const add = (code, text, detail) => findings.push({ code, text: text.slice(0, 80), ...(detail ? { detail } : {}) });
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (color) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];
  const luminance = ([r, g, b]) => [r, g, b]
    .map((value) => value / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
    .reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
  const ancestors = (element) => {
    const chain = [];
    for (let at = element; at; at = at.parentElement) chain.push(at);
    return chain;
  };

  const leaving = leavingAt === null ? null : document.getAnimations()
    .filter((animation) => animation.animationName === 'depart' && Math.abs(animation.effect.getComputedTiming().delay / 1000 - leavingAt) < 0.001)
    .map((animation) => animation.effect.target);

  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.data.replace(/\s+/g, ' ').trim();
    const element = node.parentElement;
    if (!text || !element || ['SCRIPT', 'STYLE'].includes(element.tagName)) continue;
    if (leaving && !leaving.some((gone) => gone.contains(element))) continue;
    const chain = ancestors(element);
    const styles = chain.map((at) => getComputedStyle(at));
    const opacity = styles.reduce((product, style) => product * Number(style.opacity), 1);
    if (opacity < 0.05 || styles[0].visibility === 'hidden') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 1 && rect.height > 1);
    if (!rects.length) continue;
    const background = styles.map((style) => rgba(style.backgroundColor)).filter(([, , , a]) => a > 0)
      .reduceRight((under, layer) => over(layer, under), [255, 255, 255, 1]);
    const color = rgba(styles[0].color);
    texts.push({ text, element, chain, rects, frame: Boolean(element.closest('.frame')), size: Number.parseFloat(styles[0].fontSize),
      ratio: contrast(over([color[0], color[1], color[2], color[3] * opacity], background), background) });
  }

  for (const { text, chain, rects, size, ratio, frame } of texts) {
    if (rects.some((r) => r.left < MARGIN || r.right > innerWidth - MARGIN || r.top < 30)) add('text_off_frame', text);
    if (rects.some((r) => r.bottom > CAPTION_TOP)) add('text_under_captions', text);
    if (chain.some((at) => {
      const style = getComputedStyle(at);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') return false;
      const box = at.getBoundingClientRect();
      return rects.some((r) => r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1);
    })) add('text_cut_off', text);
    // A box whose text is wider than itself, even when nothing hides the rest.
    const holder = chain.find((at) => at.matches('.card, .panel, .pill, .step'));
    if (holder) {
      const box = holder.getBoundingClientRect();
      if (rects.some((r) => r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1)) add('text_outside_its_box', text);
    }
    if (!letters.test(text)) add('letters_not_in_fonts', text);
    if (leaving) continue;
    if (size < MIN_FONT && !frame) add('text_too_small', text, `${size}px, at least ${MIN_FONT}px`);
    if (ratio < MIN_CONTRAST) add('low_contrast', text, `${ratio.toFixed(2)}:1, at least ${MIN_CONTRAST}:1`);
  }
  if (leaving) return { findings };
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length; j += 1) {
      const hit = texts[i].rects.some((a) => texts[j].rects.some((b) => (
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4
        && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) * 0.25)));
      if (hit) add('text_overlaps', texts[i].text, `with "${texts[j].text.slice(0, 60)}"`);
    }
  }
  const words = texts.filter(({ frame }) => !frame).flatMap(({ text }) => text.split(' ')).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  if (words > seconds * MAX_WORDS_PER_SECOND) add('too_much_to_read', `${words} words in ${seconds} seconds`, `at most ${Math.floor(seconds * MAX_WORDS_PER_SECOND)}`);
  const arrivals = [
    ...document.getAnimations().filter((animation) => !['leave', 'depart'].includes(animation.animationName)).map((animation) => animation.effect.getComputedTiming().endTime / 1000),
    ...(window.explainerSpans ?? []).map(([, end]) => end),
  ].filter(Number.isFinite);
  const last = Math.max(0, ...arrivals);
  if (last > settledAt - READING_SECONDS) add('arrives_too_late', `the last part arrives at ${last.toFixed(1)} s`, `by ${(settledAt - READING_SECONDS).toFixed(1)} s at the latest`);
  return { words, lastArrival: last, findings };
}
