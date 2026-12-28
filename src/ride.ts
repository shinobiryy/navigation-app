// THE STARTING RIDE PLAN. Once a plan is saved in the admin panel, every phone uses that one instead.
// After changing this file, run "npm run ride" to work out the roads again. Positions are [longitude, latitude].
import type { LngLat } from './nav';

/** Something the group does between two stops: a side trip, a meal, a break. */
export interface Plan {
  title: string;
  minutes: number;
  text: string;
}

/** Someone on the ride. The photo is an id on the plan server. */
export interface Person {
  id: string;
  name: string;
  photo?: string;
}

export interface Stop {
  id: string;
  name: string;
  detail: string;
  pos: LngLat;
  /** Minutes spent at the stop. */
  stay: number;
  /** Points the road to this stop must pass, in order. Needed when the leg is over 200 km or must use one road. */
  via?: LngLat[];
  /** Done on the way to this stop, in order. Their minutes are added before arriving. */
  plans?: Plan[];
  /** A short reminder for the riders. */
  note?: string;
  /** Riding minutes to this stop, typed in by the admin in place of the estimate. */
  ride?: number;
}

export interface Day {
  title: string;
  date: string;
  /** Day 1: when each rider leaves their own location for the first stop. Later days: when it leaves the last stop of the day before. */
  depart: string;
  stops: Stop[];
}

export const DAYS: Day[] = [
  {
    title: 'Day 1',
    date: '2027-01-15',
    depart: '05:00',
    stops: [
      { id: 'gapan', name: 'Petron Gapan', detail: 'Cagayan Valley Road, Gapan, Nueva Ecija', pos: [120.9491184, 15.2768893], stay: 0 },
      { id: 'san-nicolas', name: 'San Nicolas stopover', detail: 'San Nicolas, Pangasinan', pos: [120.7619537, 16.069384], stay: 30 },
      { id: 'malico', name: 'Malico Viewpoint', detail: 'Malico, on the Pangasinan and Nueva Vizcaya border', pos: [120.8635627, 16.1736866], stay: 20 },
      { id: 'mangili-tindaan', name: 'The Mangili Tindaan Historical Nature Park', detail: 'Malico, home of the M4 Sherman tank', pos: [120.8558709, 16.1686113], stay: 30 },
      { id: 'aritao', name: 'Petron Aritao', detail: 'Maharlika Highway, Aritao, Nueva Vizcaya', pos: [121.0386692, 16.2995144], stay: 45 },
      { id: 'tinoc', name: 'Tinoc Highest Point', detail: 'Highest point of the Philippine highway system, Tinoc, Ifugao', pos: [120.8827481, 16.7015856], stay: 20, via: [[120.829061, 16.493741]] },
      { id: 'atok', name: 'Atok 2nd Highest Point', detail: 'Halsema Highway, Atok, Benguet', pos: [120.775414, 16.6406311], stay: 15 },
      { id: 'northern-blossom', name: 'Northern Blossom Flower Farm', detail: 'Atok, Benguet', pos: [120.7684694, 16.6253604], stay: 0 },
    ],
  },
  {
    title: 'Day 2',
    date: '2027-01-16',
    depart: '05:00',
    stops: [
      { id: 'mt-olis', name: 'Mt. Olis View Point', detail: 'Paoay, Atok, Benguet', pos: [120.7527437, 16.629845], stay: 30 },
      { id: 'sagada', name: 'Sagada', detail: 'Sagada, Mountain Province', pos: [120.9005584, 17.0844848], stay: 60 },
      { id: 'technohub', name: 'UP Ayala Technohub', detail: 'Commonwealth Avenue, Quezon City', pos: [121.057363, 14.6579507], stay: 0, plans: [{ title: 'Breaks', minutes: 60, text: 'Fuel, food and rest on the way home' }], via: [[121.232784, 16.540508], [121.010345, 15.884521]] },
    ],
  },
];
