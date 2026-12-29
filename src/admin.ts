// The admin panel: swipe right to open, password to enter, then edit the ride for everyone.
import { h } from './dom';
import { icons } from './icons';
import { formatDuration, legKey } from './nav';
import { cropPhoto, face } from './face';
import { DAYS, PEOPLE, clockText, legs, timetable, type Lead } from './plan';
import type { Day, Person, Plan, Stop } from './ride';
import { RoadError, buildLeg, type Leg } from './roads';
import { FriendlyError, searchPlaces, type Place } from './services';
import type { LngLat } from './nav';
import { SYNC_URL, post } from './sync';
import { editRoute } from './route-editor';

interface App {
  version(): number;
  near(): LngLat | null;
  /** The ride from this phone to the first stop, for times on day 1. */
  lead(): Lead | null;
  dayColor(i: number): string;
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
  /** Set while roads are looked up for the route map. Editing waits, as it does for saving. */
  let preparing = false;
  let status = '';
  let failed = false;
  /** The open box: a stop, plan or person. */
  let openBox = '';
  let finding: { id: string; results: Place[] | null; note: string } | null = null;

  /** Roads already worked out, so that a second try does not start over. */
  const built = new Map<string, { leg: Leg; via?: LngLat[] }>();
  /** What each stop's road points and typed riding time were made for: the places at both ends. */
  let madeFor = new Map<string, { ends: string; ride?: number }>();
  /** Set while "Leave now" is ticked, with what to put back when it is unticked. */
  let leaving: { day: Day; depart: string; dates: Map<Day, string> } | null = null;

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
    const stops = allStops();
    madeFor = new Map(stops.map((s, i) => [s.id, { ends: endsOf(stops, i), ride: s.ride }]));
    leaving = null;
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

  const header = (title: string) => h('header', {}, h('h1', {}, title), h('button', { type: 'button', class: 'x', 'aria-label': 'Close', onclick: () => dialog.close() }, icons.close()));
  /** At the end of a box's title: a pencil when closed, an X when open. */
  const toggleIcon = () => h('span', { class: 'toggle' }, icons.edit(), icons.close());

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
      button.textContent = saving && !preparing ? 'Saving…' : 'Save for everyone';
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
    if (leaving && !saving) stampLeaving();
    let number = 0;
    const wrap = h('fieldset', { style: 'border:0;margin:0;padding:0;min-width:0' }, ...(part === 'people' ? peopleEditor() : [
      ...draft!.map((d, i) => h('section', { class: 'edit-day' },
        h('h1', {}, d.title || `Day ${i + 1}`),
        field('Name', 'text', d.title, (v) => (d.title = v), { maxlength: 40 }),
        h('div', { class: 'pair' },
          field('Date', 'date', d.date, (v) => (d.date = v), { disabled: leaving?.dates.has(d) }),
          field('Leaves at', 'time', d.depart, (v) => (d.depart = v.slice(0, 5)), { disabled: leaving?.day === d })),
        leaveNow(d, i),
        h('p', { class: 'note' }, i ? 'Leaving the last stop of the day before.' : 'Each rider leaves their own location at this time. Their ride to the first stop is added.'),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'route-button', onclick: () => openRouteEditor(d) }, icons.ride(), 'Change the route on the map')),
        i === 0 && h('p', { class: 'note' }, 'Hold a stop and drag it to change the order.'),
        ...d.stops.flatMap((s) => (++number > 1 ? [plansEditor(s), stopEditor(d, s, number)] : [stopEditor(d, s, number)])),
        h('div', { class: 'actions' },
          h('button', { type: 'button', onclick: () => addStop(d) }, 'Add stop'),
          draft!.length > 1 && h('button', { type: 'button', class: 'danger', onclick: () => {
            if (confirm(`Remove ${d.title || 'this day'} and its ${d.stops.length} stops?`)) edit(() => {
              if (leaving?.dates.has(d)) stopLeaving();
              draft!.splice(i, 1);
            });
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

  // ---------- Leaving now ----------

  /** The date and time in the Philippines, like 2027-01-15T05:12. */
  const nowThere = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 16);

  function leaveNow(d: Day, i: number) {
    const tooEarly = i > 0 && nowThere().slice(0, 10) < draft![i - 1].date && leaving?.day !== d;
    const ticked = leaving?.day === d;
    const box = h('input', { type: 'checkbox', disabled: tooEarly }) as HTMLInputElement;
    box.checked = ticked;
    box.addEventListener('change', () => edit(() => {
      stopLeaving();
      if (box.checked) {
        leaving = { day: d, depart: d.depart, dates: new Map(draft!.slice(i).map((x) => [x, x.date])) };
        stampLeaving();
      }
    }));
    const moved = ticked && leaving!.dates.get(d) !== d.date;
    return h('div', {}, h('label', { class: 'tick' }, box, h('span', {}, 'Leave now')),
      tooEarly && h('p', { class: 'note' }, `You can use this from the date of ${draft![i - 1].title || 'the day before'}.`),
      ticked && h('p', { class: 'note' }, `The time is set at the moment you save, and every arrival time follows it.${moved ? ' The date changes to today, and later days move with it.' : ''}`));
  }
  /** Puts the day at this moment, and moves the days after it by as many days. */
  function stampLeaving() {
    const { day, dates } = leaving!;
    const now = nowThere();
    const shift = Date.parse(now.slice(0, 10)) - Date.parse(dates.get(day)!);
    for (const [d, was] of dates) {
      const at = Date.parse(was) + shift;
      if (!Number.isNaN(at)) d.date = new Date(at).toISOString().slice(0, 10);
    }
    day.date = now.slice(0, 10);
    day.depart = now.slice(11);
  }
  function stopLeaving() {
    if (!leaving) return;
    for (const [d, was] of leaving.dates) d.date = was;
    leaving.day.depart = leaving.depart;
    leaving = null;
  }

  // ---------- Changing the road ----------

  /** The road to a stop of the draft, once it has been found. */
  function roadTo(s: Stop): Leg | null {
    const stops = allStops();
    const before = stops[stops.indexOf(s) - 1];
    return (before && built.get(legKey(before, s))?.leg) ?? null;
  }

  async function openRouteEditor(d: Day) {
    if (saving) return;
    const stops = allStops();
    const at = stops.indexOf(d.stops[0]);
    const shown = stops.slice(Math.max(0, at - 1), at + d.stops.length);
    const lost = shown.find((s) => !Number.isFinite(s.pos[0]));
    if (lost) return say(`${lost.name || 'New stop'}: search for its place and pick it from the list first.`, true);
    if (shown.length < 2) return say('Add another stop first, so that there is a road to change.', true);
    // Stops that were moved need their new road before it can be changed.
    saving = preparing = true;
    render();
    say('Getting the route ready…');
    let wrong = '';
    try {
      await findRoads(d);
    } catch (e) {
      if (!(e instanceof RoadError)) console.error(e);
      wrong = e instanceof RoadError ? e.message : 'Something went wrong. Try again.';
    }
    saving = preparing = false;
    render();
    say(wrong || (changed ? 'You have changes that are not saved.' : ''), !!wrong);
    if (wrong || !dialog.open) return;
    const i = draft!.indexOf(d);
    const lead = i ? null : app.lead();
    editRoute({
      title: d.title,
      color: app.dayColor(i),
      stops: shown,
      firstNumber: stops.indexOf(shown[0]) + 1,
      roadTo,
      totals() {
        const { km, ride, end } = timetable(d, lead, roadTo);
        return [['Distance', `${Math.round(km)} km`], ['Riding', formatDuration(ride)], ['Ends about', i || lead ? clockText(end).replace(/ \(.*/, '') : '–']];
      },
      async change(s, via, stillWanted) {
        const before = stops[stops.indexOf(s) - 1];
        const made = await buildLeg(before, { name: s.name, pos: s.pos, via: via.length ? via : undefined });
        if (!stillWanted()) return;
        // Points go onto the road, where the next drag can pick them up.
        const passed = made.passed.length ? made.passed : undefined;
        const key = legKey(before, { pos: s.pos, via: passed });
        built.set(key, { leg: { ...made.leg, key }, via: passed });
        this.restore(s, passed);
      },
      restore(s, via, ride) {
        if (via?.length) s.via = via;
        else delete s.via;
        // A riding time typed for the old road does not fit the new one.
        if (ride === undefined) delete s.ride;
        else s.ride = ride;
        touch();
      },
      closed: render,
    });
  }

  function stopEditor(d: Day, s: Stop, number: number) {
    const title = h('strong', {}, s.name || 'New stop');
    const stay = h('small', {});
    const showStay = () => (stay.textContent = s.stay ? `Stay ${formatDuration(s.stay * 60)}` : 'No stay time');
    showStay();
    const grip = h('button', { type: 'button', class: 'grip', 'aria-label': `Move ${s.name || 'new stop'}: drag, or press the up and down arrow keys` }, icons.grip());
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      shift(s, e.key === 'ArrowUp' ? -1 : 1);
      dialog.querySelector<HTMLElement>(`[data-stop="${CSS.escape(s.id)}"] .grip`)?.focus();
    });
    const box = h('details', { open: openBox === s.id, 'data-stop': s.id },
      h('summary', {}, grip, h('b', { class: 'badge' }, String(number)), h('span', { class: 'name' }, title, stay), toggleIcon()),
      h('div', { class: 'fields' },
        field('Name', 'text', s.name, (v) => {
          s.name = v;
          title.textContent = v || 'New stop';
        }, { maxlength: 100 }),
        field('Description', 'text', s.detail, (v) => (s.detail = v), { maxlength: 300 }, '(shown in the itinerary)'),
        area('Note', s.note ?? '', 500, (v) => (s.note = v || undefined), '(a short reminder for the riders)'),
        placePicker(s),
        h('div', { class: 'pair' },
          minutes('Minutes at this stop', s.stay, 2880, (v) => {
            s.stay = v ?? 0;
            showStay();
          }),
          number > 1 && minutes('Riding minutes to here', s.ride, 2880, (v) => (s.ride = v), '(empty = estimate)')),
        h('div', { class: 'actions' },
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
        const title = h('span', { class: 'name' }, p.title || 'New plan');
        const box = h('details', { open: openBox === key },
          h('summary', {}, title, toggleIcon()),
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
        const title = h('span', { class: 'name' }, p.name || 'New attendee');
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
          h('summary', {}, picture(p), title, toggleIcon()),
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

  // ---------- Changing the order ----------

  /** Puts a stop in a day, at a place counted without the stop itself. */
  function moveStop(s: Stop, to: Day, at: number) {
    const from = draft!.find((d) => d.stops.includes(s))!;
    if (from === to && from.stops.indexOf(s) === at) return;
    if (from !== to && from.stops.length === 1) return say('A day needs at least one stop.', true);
    edit(() => {
      from.stops.splice(from.stops.indexOf(s), 1);
      to.stops.splice(at, 0, s);
    });
    const first = allStops()[0];
    if (first.plans?.length) say(`${first.name || 'This stop'} is now the first stop, so the plans on the way to it will be removed when you save.`, true);
  }
  /** Moves a stop one place, into the next day when it is at the edge of its own. */
  function shift(s: Stop, by: 1 | -1) {
    const dayIndex = draft!.findIndex((d) => d.stops.includes(s));
    const to = draft![dayIndex].stops.indexOf(s) + by;
    const other = draft![dayIndex + by];
    if (to >= 0 && to < draft![dayIndex].stops.length) moveStop(s, draft![dayIndex], to);
    else if (other) moveStop(s, other, by < 0 ? other.stops.length : 0);
  }

  interface Drag {
    box: HTMLDetailsElement;
    stop: Stop;
    pointer: number;
    startY: number;
    y: number;
    scroll: number;
    line: HTMLElement;
    target: { day: Day; at: number } | null;
  }
  let drag: Drag | null = null;
  /** A finger resting on a stop, before it counts as holding. */
  let hold: { timer: number; x: number; y: number; pointer: number } | null = null;
  /** The press that ended a drag must not also open the stop. */
  let dropped = false;
  const letGoOfHold = () => {
    clearTimeout(hold?.timer);
    hold = null;
  };

  dialog.addEventListener('pointerdown', (e) => {
    if (drag) return;
    dropped = false;
    letGoOfHold();
    const target = e.target as Element;
    const box = target.closest('summary')?.parentElement as HTMLDetailsElement | undefined;
    const stop = box?.dataset.stop && allStops().find((s) => s.id === box.dataset.stop);
    if (!box || !stop || saving || !e.isPrimary || e.button) return;
    const start = () => {
      hold = null;
      startDrag(box, stop, e.pointerId, e.clientY);
    };
    if (target.closest('.grip')) start();
    else hold = { timer: window.setTimeout(start, 350), x: e.clientX, y: e.clientY, pointer: e.pointerId };
  });
  addEventListener('pointermove', (e) => {
    if (hold?.pointer === e.pointerId && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 8) letGoOfHold();
    if (drag?.pointer !== e.pointerId) return;
    drag.y = e.clientY;
    followFinger();
  });
  addEventListener('pointerup', (e) => {
    letGoOfHold();
    if (drag?.pointer === e.pointerId) endDrag(true);
  });
  addEventListener('pointercancel', () => {
    letGoOfHold();
    endDrag(false);
  });
  dialog.addEventListener('close', () => {
    letGoOfHold();
    endDrag(false);
  });
  // While a stop is held, the finger moves the stop and not the list.
  dialog.addEventListener('touchmove', (e) => {
    if (drag && e.cancelable) e.preventDefault();
  }, { passive: false });
  dialog.addEventListener('contextmenu', (e) => {
    if (drag || hold) e.preventDefault();
  });
  dialog.addEventListener('click', (e) => {
    if (!dropped) return;
    dropped = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  function startDrag(box: HTMLDetailsElement, stop: Stop, pointer: number, y: number) {
    const body = dialog.querySelector('.body')!;
    box.open = false;
    const line = h('div', { class: 'drop-line', hidden: true });
    box.closest('fieldset')!.append(line);
    box.classList.add('dragged');
    dialog.classList.add('sorting');
    navigator.vibrate?.(15);
    drag = { box, stop, pointer, startY: y, y, scroll: body.scrollTop, line, target: null };
    requestAnimationFrame(scrollAtEdges);
  }

  /** Moves the held stop and works out where it would land. */
  function followFinger() {
    if (!drag) return;
    const { box, line } = drag;
    const body = dialog.querySelector('.body')!;
    box.style.transform = `translateY(${drag.y - drag.startY + body.scrollTop - drag.scroll}px) scale(1.02)`;
    const held = box.getBoundingClientRect();
    const middle = held.top + held.height / 2;
    const sections = [...dialog.querySelectorAll<HTMLElement>('.edit-day')];
    const index = Math.max(0, sections.filter((s) => s.getBoundingClientRect().top <= middle).length - 1);
    const others = [...sections[index].querySelectorAll<HTMLElement>(':scope > details')].filter((d) => d !== box);
    let at = others.findIndex((d) => {
      const r = d.getBoundingClientRect();
      return middle < r.top + r.height / 2;
    });
    if (at < 0) at = others.length;
    const day = draft![index];
    drag.target = { day, at };
    line.hidden = !others.length || day.stops.indexOf(drag.stop) === at;
    if (line.hidden) return;
    // The plans above a stop belong to it, so the gap is above them.
    const after = others[at];
    const above = after?.previousElementSibling;
    const edge = after
      ? (above?.classList.contains('link') ? above : after).getBoundingClientRect().top - 5
      : others[others.length - 1].getBoundingClientRect().bottom + 4;
    line.style.top = `${edge - line.parentElement!.getBoundingClientRect().top}px`;
  }

  function scrollAtEdges() {
    if (!drag) return;
    const body = dialog.querySelector('.body')!;
    const { top, bottom } = body.getBoundingClientRect();
    const past = drag.y < top + 70 ? drag.y - top - 70 : drag.y > bottom - 70 ? drag.y - bottom + 70 : 0;
    if (past && drag.y !== drag.startY) {
      body.scrollTop += Math.max(-12, Math.min(12, past / 5));
      followFinger();
    }
    requestAnimationFrame(scrollAtEdges);
  }

  function endDrag(drop: boolean) {
    if (!drag) return;
    const { box, stop, line, target } = drag;
    drag = null;
    dropped = drop;
    line.remove();
    box.classList.remove('dragged');
    box.style.transform = '';
    dialog.classList.remove('sorting');
    if (drop && target) moveStop(stop, target.day, target.at);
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

  const endsOf = (list: Stop[], i: number) => (i > 0 ? legKey(list[i - 1], { pos: list[i].pos }) : '');

  /** Makes sure every stop, or every stop of one day, has the road that leads to it. */
  async function findRoads(only?: Day) {
    const stops = allStops();
    const next: Record<string, Leg> = {};
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      if (only && (!i || !only.stops.includes(s))) continue;
      const was = madeFor.get(s.id);
      const ends = endsOf(stops, i);
      if (was && was.ends !== ends) {
        // A different road now: forget what was fixed for the old one.
        delete s.via;
        if (s.ride === was.ride) delete s.ride;
      }
      madeFor.set(s.id, { ends, ride: s.ride });
      if (!i) {
        delete s.plans;
        delete s.ride;
        continue;
      }
      const road = legKey(stops[i - 1], s);
      const have = legs[s.id];
      let made = have?.key === road ? { leg: have, via: s.via } : built.get(road);
      if (!made) {
        say(`Finding the road to ${s.name}…`);
        made = await buildLeg(stops[i - 1], s);
      }
      if (made.via) s.via = made.via;
      next[s.id] = made.leg;
      built.set(road, made);
      built.set(made.leg.key, made);
    }
    return next;
  }

  async function save() {
    if (saving || !changed) return;
    const wrong = problem();
    if (wrong) return say(wrong, true);
    saving = true;
    render();
    try {
      const next = await findRoads();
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
      if (leaving) stampLeaving();
      if (res.status === 200) res = await post('/plan', { password, base, days: draft, legs: next, people });
      saving = false;
      if (res.status === 200) {
        base = res.version ?? base + 1;
        changed = false;
        leaving = null;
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
  return { open };
}
