// The road seen from the side. Drag along it to see where on the map that height is.
import { h } from './dom';
import type { Profile } from './relief';
import type { LngLat } from './nav';

const metresText = (m: number) => `${(Math.round(m / 10) * 10).toLocaleString('en-US')} m`;

export function makeProfile(onMove: (pos: LngLat | null) => void) {
  const canvas = h('canvas', { 'aria-hidden': 'true' }) as HTMLCanvasElement;
  const posts = h('div', { class: 'heads', 'aria-hidden': 'true' });
  const cursor = h('i', { class: 'cursor', hidden: true });
  const plot = h('div', { class: 'plot', role: 'slider', tabindex: 0, 'aria-label': 'Place along the road', 'aria-valuemin': 0 }, canvas, posts, cursor);
  const read = h('p', { class: 'read' });
  const scale = h('p', { class: 'scale', 'aria-hidden': 'true' });
  const root = h('section', { class: 'profile' }, h('div', { class: 'profile-head' }, h('h2', {}, 'Height of the road'), read), plot, scale);
  let p: Profile | null = null;
  let first = 1;
  let topName = '';
  let at = -1;

  const TOP = 34;
  const ceiling = () => Math.max(400, p!.top.height * 1.08);
  function draw() {
    const w = plot.clientWidth;
    const tall = plot.clientHeight;
    if (!p || !w || !tall) return;
    const k = devicePixelRatio || 1;
    canvas.width = w * k;
    canvas.height = tall * k;
    const ctx = canvas.getContext('2d')!;
    const y = (m: number) => tall - 6 - (m / ceiling()) * (tall - TOP - 6);
    const heightAt = (x: number) => {
      const f = Math.min(1, Math.max(0, x / w)) * (p!.height.length - 1);
      const i = Math.min(p!.height.length - 2, Math.floor(f));
      return p!.height[i] + (f - i) * (p!.height[i + 1] - p!.height[i]);
    };
    ctx.scale(k, k);
    const color = getComputedStyle(root).getPropertyValue('--road').trim();
    const line = new Path2D();
    for (let x = 0; x <= w; x += 1) line[x ? 'lineTo' : 'moveTo'](x, y(heightAt(x)));
    const area = new Path2D(line);
    area.lineTo(w, tall);
    area.lineTo(0, tall);
    const fill = ctx.createLinearGradient(0, y(p.top.height), 0, tall);
    fill.addColorStop(0, `${color}59`);
    fill.addColorStop(1, `${color}08`);
    ctx.fillStyle = fill;
    ctx.fill(area);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke(line);

    // Stop numbers in one row, moved apart where stops are close, each with a line down to its place.
    const gap = 23;
    const xs = p.stops.map((s) => (s.km / p!.total) * w);
    const put = xs.map((x) => Math.max(11, Math.min(w - 11, x)));
    for (let i = 1; i < put.length; i++) put[i] = Math.max(put[i], put[i - 1] + gap);
    for (let i = put.length - 1, edge = w - 11; i >= 0; i--, edge = put[i + 1] - gap) put[i] = Math.min(put[i], edge);
    ctx.strokeStyle = getComputedStyle(root).getPropertyValue('--leader');
    ctx.lineWidth = 1;
    xs.forEach((x, i) => {
      ctx.beginPath();
      ctx.moveTo(put[i], 20);
      ctx.lineTo(x, 32);
      ctx.lineTo(x, y(heightAt(x)));
      ctx.stroke();
    });
    posts.replaceChildren(...put.map((x, i) => {
      const b = h('b', {}, String(first + i));
      b.style.left = `${x}px`;
      return b;
    }));
    const step = p.total > 250 ? 100 : 50;
    scale.replaceChildren(...Array.from({ length: Math.floor(p.total / step) + 1 }, (_, i) => {
      const s = h('span', {}, i ? `${i * step}` : '0 km');
      s.style.left = `${((i * step) / p!.total) * 100}%`;
      return s;
    }));
    showCursor();
  }
  function showCursor() {
    if (!p) return;
    cursor.hidden = at < 0;
    if (at < 0) {
      read.replaceChildren('Highest: ', h('b', {}, metresText(p.top.height)), topName ? `, ${topName}` : '');
      plot.setAttribute('aria-valuenow', '0');
      plot.setAttribute('aria-valuetext', read.textContent!);
      return onMove(null);
    }
    cursor.style.left = `${(at / (p.km.length - 1)) * 100}%`;
    read.replaceChildren(`${Math.round(p.km[at])} km: `, h('b', {}, metresText(p.height[at])));
    plot.setAttribute('aria-valuenow', String(Math.round(p.km[at])));
    plot.setAttribute('aria-valuetext', read.textContent!);
    onMove(p.pos[at]);
  }
  const point = (e: PointerEvent) => {
    if (!p) return;
    const box = plot.getBoundingClientRect();
    at = Math.round(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * (p.km.length - 1));
    showCursor();
  };
  const clear = () => {
    at = -1;
    showCursor();
  };
  plot.addEventListener('pointerdown', (e) => {
    // Neither the panel nor the admin swipe should react to a finger on the road.
    e.stopPropagation();
    plot.setPointerCapture(e.pointerId);
    point(e);
  });
  plot.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
  plot.addEventListener('pointermove', (e) => (e.pointerType === 'mouse' || e.buttons) && point(e));
  plot.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && clear());
  plot.addEventListener('blur', clear);
  plot.addEventListener('keydown', (e) => {
    const by = { ArrowRight: 16, ArrowLeft: -16, PageUp: 160, PageDown: -160 }[e.key];
    if (!p || (by === undefined && e.key !== 'Home' && e.key !== 'End')) return;
    e.preventDefault();
    at = e.key === 'Home' ? 0 : e.key === 'End' ? p.km.length - 1 : Math.max(0, Math.min(p.km.length - 1, Math.max(0, at) + by!));
    showCursor();
  });
  new ResizeObserver(draw).observe(plot);

  return {
    root,
    draw,
    /** null while the heights load, or when they could not be loaded. */
    show(next: Profile | null, firstNumber = 1, name = '', problem = '') {
      p = next;
      first = firstNumber;
      topName = name;
      at = -1;
      cursor.hidden = true;
      onMove(null);
      root.classList.toggle('empty', !p);
      if (p) {
        plot.setAttribute('aria-valuemax', String(Math.round(p.total)));
        showCursor();
        draw();
      } else {
        read.textContent = problem || 'Loading…';
        posts.replaceChildren();
        scale.replaceChildren();
        canvas.width = 0;
      }
    },
  };
}
