import { h } from './dom';

// Every build gives its files new names, so a page that names other files is a newer version.
const filesOf = (page: Document) =>
  [...page.querySelectorAll('script[type=module][src], link[rel=stylesheet][href]')]
    .map((e) => e.getAttribute('src') ?? e.getAttribute('href')).filter((f) => f?.startsWith('./assets/')).sort().join();
const running = filesOf(document);
const DONE = 'navigation-app.just-updated';
const bar = h('div', { id: 'update', role: 'status', hidden: true });
let seen = '';

/** The newest published version when it differs from the one running, otherwise ''. Fails when offline. */
async function newest(cache: RequestCache = 'no-store') {
  const res = await fetch('./', { cache, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Update check ${res.status}`);
  const latest = filesOf(new DOMParser().parseFromString(await res.text(), 'text/html'));
  return latest && latest !== running ? latest : '';
}

function show() {
  const text = h('span', {}, 'New version ready');
  const now = h('button', { type: 'button' }, 'Update') as HTMLButtonElement;
  now.addEventListener('click', async () => {
    now.disabled = true;
    now.textContent = 'Updating…';
    try {
      await newest('reload'); // also replaces the copy the browser kept
      sessionStorage.setItem(DONE, '1');
      location.reload();
    } catch {
      now.disabled = false;
      now.textContent = 'Try again';
      text.textContent = 'Could not update. Check your connection.';
    }
  });
  bar.replaceChildren(text, now, h('button', { type: 'button', 'aria-label': 'Later', onclick: () => { bar.hidden = true; } }, '×'));
  bar.hidden = false;
}

/** For a "Check for updates" button. Gives the sentence to show, or '' when the update bar is shown instead. */
export async function checkNow() {
  try {
    seen = await newest();
    if (!seen) return 'You have the newest version.';
    show();
    return '';
  } catch {
    return 'Could not check. Connect to the internet and try again.';
  }
}

/** Looks on every start and whenever the app is opened again. */
export function watchUpdates(say: (text: string) => void) {
  document.body.append(bar);
  const look = async () => {
    if (document.hidden || !bar.hidden) return;
    try {
      const latest = await newest();
      if (latest && latest !== seen) { seen = latest; show(); }
    } catch { /* offline: next time */ }
  };
  document.addEventListener('visibilitychange', look);
  try {
    if (sessionStorage.getItem(DONE)) { sessionStorage.removeItem(DONE); say('Updated to the newest version.'); }
  } catch { /* storage is blocked */ }
  look();
}
