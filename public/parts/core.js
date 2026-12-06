/* The app's core: the build number and small helpers. Imports nothing (a check holds this).

   Screens are built with el(), which sets text with textContent – never innerHTML – so nothing that comes from
   the database or from Mark's typing can ever be read by the browser as code. */

export const BUILD = '008';

/**
 * Makes an element. attrs: plain attributes (strings), plus `text` for its words and `on` for event handlers.
 * Children: elements or strings (strings become text, never HTML).
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = String(value);
    else if (key === 'on') for (const [type, fn] of Object.entries(value)) node.addEventListener(type, fn);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === undefined || child === null) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Makes an SVG drawing from simple shape descriptions: [['polyline', { points: '5 12 10 17 19 7' }], …]. */
export function svg(viewBox, shapes) {
  const root = document.createElementNS(SVG_NS, 'svg');
  root.setAttribute('viewBox', viewBox);
  root.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of shapes) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, String(value));
    root.append(shape);
  }
  return root;
}

/** Today's date as people say it in the UK, e.g. "Sun 6 Dec". */
export function shortDate(date = new Date()) {
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** An exercise in words: "3 × 10", "2 × 30 s each side", "8–10 min · easy, building". */
export function detailOf(item) {
  const amount = item.reps || item.duration;
  let text = '';
  if (item.sets && amount) text = `${item.sets} × ${amount}`;
  else if (amount) text = amount;
  else if (item.sets) text = `${item.sets} sets`;
  if (item.note) text = text ? `${text} · ${item.note}` : item.note;
  return text;
}
