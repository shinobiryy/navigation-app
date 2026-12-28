import { h } from './dom';
import type { Person } from './ride';
import { photoUrl } from './sync';

/** A round photo, or the person's initials when there is none or it cannot load. */
export function face(p: Person, src = p.photo && photoUrl(p.photo)): HTMLElement {
  const initials = p.name.trim().split(/\s+/).filter(Boolean).map((w) => [...w][0]);
  const letters = (initials.length > 1 ? initials[0] + initials[initials.length - 1] : initials[0] ?? '?').toUpperCase();
  const box = h('div', { class: 'face' });
  if (src) {
    const img = h('img', { src, alt: `Photo of ${p.name}` });
    img.addEventListener('error', () => box.replaceChildren(letters));
    box.append(img);
  } else box.append(letters);
  return box;
}

const SIZE = 320;

/**
 * Lets the admin place a face in the circle. Drawing it again as a small JPEG also removes the hidden data
 * phones put in photos, such as where they were taken.
 */
export async function cropPhoto(file: File, use: (base64: string) => void): Promise<HTMLElement> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const canvas = h('canvas', { width: SIZE, height: SIZE, role: 'img', 'aria-label': 'Photo preview. Drag to move it.' }) as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  const fit = SIZE / Math.min(image.width, image.height);
  let zoom = 1;
  // The point of the photo at the centre of the circle. Faces are usually above the middle of a tall photo.
  let x = image.width / 2;
  let y = image.height > image.width ? Math.max(image.width / 2, image.height * 0.4) : image.height / 2;
  const draw = () => {
    const scale = fit * zoom;
    const half = SIZE / 2 / scale;
    x = Math.min(image.width - half, Math.max(half, x));
    y = Math.min(image.height - half, Math.max(half, y));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, SIZE / 2 - x * scale, SIZE / 2 - y * scale, image.width * scale, image.height * scale);
  };
  let last: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    last = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    const k = SIZE / canvas.getBoundingClientRect().width / (fit * zoom);
    x -= (e.clientX - last.x) * k;
    y -= (e.clientY - last.y) * k;
    last = { x: e.clientX, y: e.clientY };
    draw();
  });
  for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, () => (last = null));
  const slider = h('input', { type: 'range', min: 1, max: 5, step: 0.02, value: 1 }) as HTMLInputElement;
  slider.addEventListener('input', () => {
    zoom = Number(slider.value);
    draw();
  });
  draw();
  return h('div', {},
    canvas,
    h('p', { class: 'note' }, 'Drag the photo to put the face in the circle.'),
    h('label', {}, 'Zoom', slider),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => use(canvas.toDataURL('image/jpeg', 0.85).split(',')[1]) }, 'Use this photo')));
}
