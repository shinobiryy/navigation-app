// The admin panel: swipe right to open, password to enter, then edit the ride for everyone.
import { h } from './dom';
import { legKey } from './nav';
import { cropPhoto, face } from './face';
import { DAYS, PEOPLE, legs } from './plan';
import type { Day, Person, Plan, Stop } from './ride';
import { RoadError, buildLeg, type Leg } from './roads';
import { FriendlyError, searchPlaces, type Place } from './services';
import type { LngLat } from './nav';
import { SYNC_URL, post } from './sync';

interface App {
  version(): number;
  near(): LngLat | null;
}

export function setUpAdmin(app: App) {
  const dialog = document.getElementById('admin') as HTMLDialogElement;
  /** Kept in memory only, so closing the page signs out. The server checks it on every save. */
  let password = '';
  let draft: Day[] | null = null;
  let people: Person[] = [];
  /** Photos chosen but not saved yet, by person: JPEG data without its prefix. */
  const newPhotos = new Map<string, string>();
  let part: 'ride' | 'people' = 'ride';
  let base = 0;
  let changed = false;
  let saving = false;
  let status = '';
  let failed = false;
  /** The open box: a stop, plan or person. */
  let openBox = '';
  let finding: { id: string; results: Place[] | null; note: string } | null = null;

  /** Roads already worked out, so that a second try does not start over. */
  const built = new Map<string, Awaited<ReturnType<typeof buildLeg>>>();

  const allStops = () => draft!.flatMap((d) => d.stops);

  function open() {
    if (dialog.open) return;
    // Without edits of my own, start from what everyone sees now.
    if (!changed) takeCurrent();
    dialog.showModal();
    render();
  }
  function takeCurrent() {
    draft = structuredClone(DAYS);
    people = structuredClone(PEOPLE);
    newPhotos.clear();
    base = app.version();
    changed = false;
    finding = null;
  }

  // ---------- Swipe ----------

  let from: { x: number; y: number; id: number } | null = null;
  let swiped = false;
  const down = (e: PointerEvent) => {
    swiped = false;
    from = e.isPrimary && !(e.target as Element).closest('input, textarea') ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
  };
  const move = (e: PointerEvent) => {
    if (!from || e.pointerId !== from.id) return;
    const [dx, dy] = [e.clientX - from.x, Math.abs(e.clientY - from.y)];
    if (dy > 60 || dx < -30) from = null;
    else if (dx > 80 && dx > dy * 2) {
      from = null;
      swiped = true;
      open();
    }
  };
  for (const id of ['edge', 'panel']) document.getElementById(id)!.addEventListener('pointerdown', down);
  addEventListener('pointermove', move);
  for (const type of ['pointerup', 'pointercancel'] as const) addEventListener(type, () => (from = null));
  // A swipe that starts on a button must not also press it.
  addEventListener('click', (e) => {
    if (swiped && !dialog.contains(e.target as Node)) {
      e.stopPropagation();
      e.preventDefault();
    }
    swiped = false;
  }, true);

  // ---------- Screens ----------

  const header = (title: string) => h('header', {}, h('h1', {}, title), h('button', { type: 'button', onclick: () => dialog.close() }, 'Close'));

  function render() {
    if (!password) return renderLogin();
    const body = dialog.querySelector('.body');
    const at = body?.scrollTop ?? 0;
    renderEditor();
    dialog.querySelector('.body')!.scrollTop = at;
  }

  function renderLogin(problem = '') {
    if (!SYNC_URL) {
      dialog.replaceChildren(header('Admin'), h('div', { class: 'body' }, h('p', { class: 'note' }, 'Live updates are not set up yet.')));
      return;
    }
    const input = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'current-password', maxlength: 100, required: true }) as HTMLInputElement;
    const button = h('button', { type: 'submit', class: 'primary' }, 'Open') as HTMLButtonElement;
    const form = h('form', { class: 'login' },
      h('label', {}, 'Password', input),
      h('p', { class: 'error', role: 'alert' }, problem),
      button);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      button.disabled = true;
      const typed = input.value;
      const res = await post('/login', { password: typed });
      if (res.status === 200) {
        password = typed;
        status = '';
        render();
      } else renderLogin(whyNot(res.status));
    });
    dialog.replaceChildren(header('Admin'), h('div', { class: 'body' }, form));
    input.focus();
  }

  const whyNot = (code: number) =>
    code === 401 ? 'That password is not right.'
    : code === 429 ? 'Too many wrong passwords. Wait 15 minutes, then try again.'
    : code === 0 ? 'The server did not respond. Check your connection and try again.'
    : 'The server could not do that. Try again in a moment.';

  /** Marks the draft as edited without drawing it again, so typing keeps its place. */
  function touch() {
    changed = true;
    status = 'You have changes that are not saved.';
    failed = false;
    showStatus();
  }
  const edit = (change: () => void) => {
    change();
    touch();
    render();
  };

  function showStatus() {
    const line = dialog.querySelector('.status');
    if (line) {
      line.textContent = status;
      line.classList.toggle('error', failed);
    }
    const button = dialog.querySelector<HTMLButtonElement>('footer .primary');
    if (button) {
      button.disabled = saving || !changed;
      button.textContent = saving ? 'Saving…' : 'Save for everyone';
    }
  }

  function field(label: string, type: string, value: string, set: (v: string) => void, extra: Record<string, unknown> = {}, hint = '') {
    const input = h('input', { type, ...extra }) as HTMLInputElement;
    input.value = value;
    input.addEventListener('input', () => {
      set(input.value);
      touch();
    });
    return h('label', {}, h('span', {}, label, hint && h('small', {}, ` ${hint}`)), input);
  }
  function area(label: string, value: string, max: number, set: (v: string) => void, hint = '') {
    const input = h('textarea', { maxlength: max, rows: 2 }) as HTMLTextAreaElement;
    input.value = value;
    input.addEventListener('input', () => {
      set(input.value);
      touch();
    });
    return h('label', {}, h('span', {}, label, hint && h('small', {}, ` ${hint}`)), input);
  }
  /** Empty means "not set". Whole minutes only. */
  const minutes = (label: string, value: number | undefined, max: number, set: (v: number | undefined) => void, hint = '') =>
    field(label, 'number', value === undefined ? '' : String(value), (v) => set(v.trim() === '' ? undefined : Math.min(max, Math.max(0, Math.round(Number(v) || 0)))), { min: 0, max, step: 1, inputmode: 'numeric' }, hint);

  function renderEditor() {
    let number = 0;
    const total = allStops().length;
    const wrap = h('fieldset', { style: 'border:0;margin:0;padding:0;min-width:0' }, ...(part === 'people' ? peopleEditor() : [
      ...draft!.map((d, i) => h('section', { class: 'edit-day' },
        h('h1', {}, d.title || `Day ${i + 1}`),
        field('Name', 'text', d.title, (v) => (d.title = v), { maxlength: 40 }),
        h('div', { class: 'pair' },
          field('Date', 'date', d.date, (v) => (d.date = v)),
          field('Leaves at', 'time', d.depart, (v) => (d.depart = v.slice(0, 5)))),
        ...d.stops.flatMap((s) => (++number > 1 ? [plansEditor(s), stopEditor(d, i, s, number, total)] : [stopEditor(d, i, s, number, total)])),
        h('div', { class: 'actions' },
          h('button', { type: 'button', onclick: () => addStop(d) }, 'Add stop'),
          draft!.length > 1 && h('button', { type: 'button', class: 'danger', onclick: () => {
            if (confirm(`Remove ${d.title || 'this day'} and its ${d.stops.length} stops?`)) edit(() => draft!.splice(i, 1));
          } }, 'Remove day')))),
      draft!.length < 10 && h('div', { class: 'actions' }, h('button', { type: 'button', onclick: addDay }, 'Add day')),
    ])) as HTMLFieldSetElement;
    wrap.disabled = saving;
    dialog.replaceChildren(
      header('Admin'),
      h('div', { class: 'parts', role: 'group', 'aria-label': 'What to edit' }, ...([['ride', 'Ride and itinerary'], ['people', 'Attendees']] as const).map(([id, name]) =>
        h('button', { type: 'button', 'aria-pressed': String(part === id), onclick: () => {
          part = id;
          render();
          dialog.querySelector('.body')!.scrollTop = 0;
        } }, name))),
      h('div', { class: 'body' }, wrap),
      h('footer', {},
        h('p', { class: 'status', role: 'status' }),
        h('button', { type: 'button', class: 'primary', onclick: save }, 'Save for everyone'),
        changed && !saving && h('div', { class: 'actions' }, h('button', { type: 'button', class: 'danger', onclick: () => {
          if (!confirm('Discard your changes?')) return;
          takeCurrent();
          status = '';
          failed = false;
          render();
        } }, 'Discard changes'))));
    showStatus();
  }

  function stopEditor(d: Day, dayIndex: number, s: Stop, number: number, total: number) {
    const title = h('span', {}, s.name || 'New stop');
    const box = h('details', { open: openBox === s.id },
      h('summary', {}, h('span', {}, String(number)), title),
      h('div', { class: 'fields' },
        field('Name', 'text', s.name, (v) => {
          s.name = v;
          title.textContent = v || 'New stop';
        }, { maxlength: 100 }),
        field('Description', 'text', s.detail, (v) => (s.detail = v), { maxlength: 300 }, '(shown in the itinerary)'),
        area('Note', s.note ?? '', 500, (v) => (s.note = v || undefined), '(a short reminder for the riders)'),
        placePicker(s),
        h('div', { class: 'pair' },
          minutes('Minutes at this stop', s.stay, 2880, (v) => (s.stay = v ?? 0)),
          number > 1 && minutes('Riding minutes to here', s.ride, 2880, (v) => (s.ride = v), '(empty = estimate)')),
        h('div', { class: 'actions' },
          h('button', { type: 'button', disabled: number === 1, onclick: () => shift(dayIndex, s, -1) }, 'Move up'),
          h('button', { type: 'button', disabled: number === total, onclick: () => shift(dayIndex, s, 1) }, 'Move down'),
          h('button', { type: 'button', class: 'danger', disabled: d.stops.length === 1, onclick: () => {
            if (confirm(`Remove ${s.name || 'this stop'}${s.plans?.length ? ' and the plans on the way to it' : ''}?`)) edit(() => d.stops.splice(d.stops.indexOf(s), 1));
          } }, 'Remove'))));
    track(box, s.id);
    return box;
  }

  /** The trips and plans between the stop before and this one. */
  function plansEditor(s: Stop) {
    const plans = s.plans ?? [];
    return h('div', { class: 'link' },
      ...plans.map((p, i) => {
        const key = `${s.id}/${i}`;
        const title = h('span', {}, p.title || 'New plan');
        const box = h('details', { open: openBox === key },
          h('summary', {}, title),
          h('div', { class: 'fields' },
            field('Trip or plan', 'text', p.title, (v) => {
              p.title = v;
              title.textContent = v || 'New plan';
            }, { maxlength: 100, placeholder: 'Lunch, side trip, photo stop…' }),
            minutes('How long, in minutes', p.minutes, 2880, (v) => (p.minutes = v ?? 0)),
            area('Description', p.text, 500, (v) => (p.text = v)),
            h('div', { class: 'actions' }, h('button', { type: 'button', class: 'danger', onclick: () => {
              if (confirm(`Remove ${p.title || 'this plan'}?`)) edit(() => {
                plans.splice(i, 1);
                openBox = '';
              });
            } }, 'Remove plan'))));
        track(box, key);
        return box;
      }),
      h('button', { type: 'button', disabled: plans.length >= 20, onclick: () => {
        const p: Plan = { title: '', minutes: 30, text: '' };
        openBox = `${s.id}/${plans.length}`;
        edit(() => (s.plans = [...plans, p]));
      } }, plans.length ? '+ Add another plan here' : '+ Add a trip or plan here'));
  }

  /** Remembers which box is open, so drawing the editor again keeps it open. */
  function track(box: HTMLElement, key: string) {
    box.addEventListener('toggle', () => {
      if ((box as HTMLDetailsElement).open) openBox = key;
      else if (openBox === key) openBox = '';
    });
  }

  // ---------- Attendees ----------

  const picture = (p: Person) => face(p, newPhotos.has(p.id) ? `data:image/jpeg;base64,${newPhotos.get(p.id)}` : undefined);

  function peopleEditor(): HTMLElement[] {
    return [
      h('h1', {}, `Attendees (${people.length})`),
      ...people.map((p) => {
        const title = h('span', {}, p.name || 'New attendee');
        const crop = h('div', {});
        const file = h('input', { type: 'file', accept: 'image/*' }) as HTMLInputElement;
        file.addEventListener('change', async () => {
          const chosen = file.files?.[0];
          file.value = '';
          if (!chosen) return;
          try {
            crop.replaceChildren(await cropPhoto(chosen, (data) => edit(() => newPhotos.set(p.id, data))));
          } catch {
            say('That picture could not be opened. Try a JPEG or PNG.', true);
          }
        });
        const box = h('details', { open: openBox === p.id },
          h('summary', {}, picture(p), title),
          h('div', { class: 'fields' },
            field('Name', 'text', p.name, (v) => {
              p.name = v;
              title.textContent = v || 'New attendee';
            }, { maxlength: 60, autocomplete: 'off' }),
            picture(p),
            h('label', {}, p.photo || newPhotos.has(p.id) ? 'Change photo' : 'Add photo', file),
            crop,
            h('div', { class: 'actions' },
              (p.photo || newPhotos.has(p.id)) && h('button', { type: 'button', onclick: () => edit(() => {
                delete p.photo;
                newPhotos.delete(p.id);
              }) }, 'Remove photo'),
              h('button', { type: 'button', class: 'danger', onclick: () => {
                if (confirm(`Remove ${p.name || 'this attendee'} from the ride?`)) edit(() => {
                  people.splice(people.indexOf(p), 1);
                  newPhotos.delete(p.id);
                });
              } }, 'Remove attendee'))));
        track(box, p.id);
        return box;
      }),
      h('div', { class: 'actions' }, h('button', { type: 'button', disabled: people.length >= 100, onclick: () => {
        const p: Person = { id: `p-${crypto.randomUUID().slice(0, 13)}`, name: '' };
        openBox = p.id;
        edit(() => people.push(p));
      } }, 'Add attendee')),
      h('p', { class: 'note' }, 'Anyone with the link to this app can see the names and photos.'),
    ];
  }

  /** Moves a stop one place, into the next day when it is at the edge of its own. */
  function shift(dayIndex: number, s: Stop, by: 1 | -1) {
    const list = draft![dayIndex].stops;
    const at = list.indexOf(s);
    const to = at + by;
    if (to >= 0 && to < list.length) {
      edit(() => {
        list.splice(at, 1);
        list.splice(to, 0, s);
      });
    } else if (list.length > 1 && draft![dayIndex + by]) {
      edit(() => {
        list.splice(at, 1);
        const other = draft![dayIndex + by].stops;
        if (by < 0) other.push(s);
        else other.unshift(s);
      });
    } else say('A day needs at least one stop.', true);
  }

  const blank = (): Stop => ({ id: `s-${crypto.randomUUID().slice(0, 13)}`, name: '', detail: '', pos: [NaN, NaN], stay: 30 });
  function addStop(d: Day) {
    const s = blank();
    openBox = s.id;
    edit(() => d.stops.push(s));
  }
  function addDay() {
    const before = draft!.at(-1)!;
    const next = new Date(`${before.date}T12:00:00Z`);
    if (!Number.isNaN(+next)) next.setUTCDate(next.getUTCDate() + 1);
    const s = blank();
    openBox = s.id;
    edit(() => draft!.push({ title: `Day ${draft!.length + 1}`, date: Number.isNaN(+next) ? before.date : next.toISOString().slice(0, 10), depart: '05:00', stops: [s] }));
  }

  function placePicker(s: Stop) {
    const input = h('input', { type: 'search', placeholder: Number.isFinite(s.pos[0]) ? 'Search to change the place' : 'Search for the place', enterkeyhint: 'search', autocomplete: 'off' }) as HTMLInputElement;
    const list = h('div', {});
    const show = () => {
      if (finding?.id !== s.id) return list.replaceChildren();
      list.replaceChildren(finding.results?.length
        ? h('ul', { class: 'places' }, ...finding.results.map((p) => h('li', {}, h('button', { type: 'button', onclick: () => edit(() => {
            s.pos = [p.pos[0], p.pos[1]];
            if (p.name !== 'Dropped pin') {
              s.name = p.name.slice(0, 100);
              s.detail = p.detail.slice(0, 300);
            }
            finding = null;
          }) }, h('strong', {}, p.name), p.detail && h('span', {}, p.detail)))))
        : h('p', { class: 'note' }, finding.note));
    };
    let timer = 0;
    let abort = new AbortController();
    const run = async () => {
      clearTimeout(timer);
      abort.abort();
      const { signal } = (abort = new AbortController());
      const q = input.value.trim();
      if (q.length < 2) {
        finding = null;
        return show();
      }
      try {
        const results = await searchPlaces(q, app.near(), signal);
        if (signal.aborted) return;
        finding = { id: s.id, results, note: 'Nothing found. You can paste coordinates from Google Maps instead, like 16.1686, 120.8558.' };
      } catch (e) {
        if (signal.aborted) return;
        finding = { id: s.id, results: null, note: e instanceof FriendlyError ? e.message : 'Something went wrong. Try again.' };
      }
      show();
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = window.setTimeout(run, 400);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        run();
      }
    });
    const where = Number.isFinite(s.pos[0]) ? `Now at ${s.pos[1].toFixed(5)}, ${s.pos[0].toFixed(5)}` : 'Not chosen yet';
    return h('div', {}, h('label', {}, h('span', {}, 'Place ', h('small', {}, where)), input), list);
  }

  // ---------- Saving ----------

  function problem(): string {
    for (const d of draft!) {
      if (!d.title.trim()) return 'Give every day a name.';
      if (!d.date || !d.depart) return `${d.title}: choose a date and a time to leave.`;
      if (d.stops.length > 30) return `${d.title}: a day can have at most 30 stops.`;
      for (const s of d.stops) {
        if (!s.name.trim()) return `${d.title}: give every stop a name.`;
        if (s.plans?.some((p) => !p.title.trim())) return `Give every plan before ${s.name} a name.`;
        if (!Number.isFinite(s.pos[0])) return `${s.name}: search for its place and pick it from the list.`;
      }
    }
    if (people.some((p) => !p.name.trim())) return 'Give every attendee a name.';
    return '';
  }
  const say = (text: string, bad = false) => {
    status = text;
    failed = bad;
    showStatus();
  };

  async function save() {
    if (saving || !changed) return;
    const wrong = problem();
    if (wrong) return say(wrong, true);
    saving = true;
    render();
    try {
      const stops = allStops();
      const old = DAYS.flatMap((d) => d.stops);
      const ends = (list: Stop[], i: number) => (i > 0 ? legKey(list[i - 1], { pos: list[i].pos }) : '');
      const before = new Map(old.map((s, i) => [s.id, { ends: ends(old, i), ride: s.ride }]));
      const next: Record<string, Leg> = {};
      for (let i = 0; i < stops.length; i++) {
        const s = stops[i];
        const was = before.get(s.id);
        if (was && was.ends !== ends(stops, i)) {
          // A different road now: forget what was fixed for the old one.
          delete s.via;
          if (s.ride === was.ride) delete s.ride;
        }
        if (!i) {
          delete s.plans;
          delete s.ride;
          continue;
        }
        const have = legs[s.id];
        if (have?.key === legKey(stops[i - 1], s)) {
          next[s.id] = have;
          continue;
        }
        const road = legKey(stops[i - 1], s);
        if (!built.has(road)) say(`Finding the road to ${s.name}…`);
        const made = built.get(road) ?? await buildLeg(stops[i - 1], s);
        if (made.via) s.via = made.via;
        next[s.id] = made.leg;
        built.set(road, made);
      }
      let res: Awaited<ReturnType<typeof post>> = { status: 200 };
      for (const p of people) {
        const data = newPhotos.get(p.id);
        if (!data) continue;
        say(`Sending the photo of ${p.name}…`);
        res = await post('/photo', { password, data });
        if (res.status !== 200 || !res.id) break;
        p.photo = res.id;
        newPhotos.delete(p.id);
      }
      if (res.status === 200) res = await post('/plan', { password, base, days: draft, legs: next, people });
      saving = false;
      if (res.status === 200) {
        base = res.version ?? base + 1;
        changed = false;
        render();
        say('Saved. Everyone has the new plan.');
      } else if (res.status === 409) {
        base = res.version ?? base;
        render();
        say('Someone else saved a change while you were editing. Press save again to replace theirs with yours.', true);
      } else if (res.status === 401) {
        password = '';
        renderLogin(whyNot(401));
      } else {
        render();
        say(whyNot(res.status), true);
      }
    } catch (e) {
      saving = false;
      render();
      if (!(e instanceof RoadError)) console.error(e);
      say(e instanceof RoadError ? e.message : 'Something went wrong. Your changes are still here, so try again.', true);
    }
  }
}
