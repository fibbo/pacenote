// Writes a made-up data/ folder around a given day, for the README screenshots.
// A runner in London trains for a spring half marathon. Every run is seeded, so the same day gives the same data.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  Encoder,
  type FileIdMesg,
  type LapMesg,
  Profile,
  type RecordMesg,
  type SessionMesg,
  type TimeInZoneMesg,
} from "@garmin/fitsdk";
import type {
  HealthDay,
  PlanDay,
  PlanFile,
  PlanSession,
  PlanSport,
  Summary,
} from "../src/data-format.ts";
import { addDays, daysBetween, mondayOf } from "../src/days.ts";
import type { Day } from "../src/days.ts";
import { bestEfforts } from "./best-efforts.ts";
import {
  fitPath,
  writeCoach,
  writeHealth,
  writeIndex,
  writePlan,
  writeWorkouts,
} from "./data-dir.ts";
import { planWindow } from "./plan-check.ts";

/** Weeks of activities before last week */
const HISTORY_WEEKS = 60;
const HEALTH_DAYS = 380;
const ZONE_TOPS = [100, 111, 130, 149, 167, 186];
const SEMICIRCLES_PER_DEGREE = 2 ** 31 / 180;

/** Hyde Park and Kensington Gardens, clockwise from Hyde Park Corner */
const LOOP: [number, number][] = [
  [51.50275, -0.15285],
  [51.5056, -0.15405],
  [51.5096, -0.15655],
  [51.51275, -0.15885],
  [51.51225, -0.1648],
  [51.51165, -0.1712],
  [51.5112, -0.1771],
  [51.5104, -0.18295],
  [51.50725, -0.1874],
  [51.5036, -0.1874],
  [51.5019, -0.1832],
  [51.50215, -0.1775],
  [51.50235, -0.1714],
  [51.50255, -0.1647],
  [51.50265, -0.1588],
];

const round = (value: number, digits = 0) =>
  Math.round(value * 10 ** digits) / 10 ** digits;

/** Park-Miller, so the same seed always gives the same data */
function randomFrom(seed: number) {
  let state = seed;
  return (min: number, max: number) => {
    state = (state * 16807) % 2147483647;
    return min + ((state - 1) / 2147483646) * (max - min);
  };
}

/** UTC ms of `hour` on `day`. London is on UTC in winter, close enough for demo data. */
const at = (day: Day, hour: number) =>
  Date.parse(`${day}T00:00:00Z`) + hour * 3_600_000;

type Kind = "easy" | "long" | "quality" | "ride" | "swim" | "strength";

interface Demo {
  today: Day;
  random: ReturnType<typeof randomFrom>;
  activities: Summary[];
  nextId: number;
}

/** 0 at the start of the history, 1 today: paces and VO2 max improve with it */
const fitness = (demo: Demo, day: Day) =>
  1 + daysBetween(demo.today, day) / (HISTORY_WEEKS * 7);

/** s/m */
const easyPace = (demo: Demo, day: Day) =>
  ((6.15 - 0.45 * fitness(demo, day)) * 60) / 1000;

const vo2Max = (demo: Demo, day: Day) =>
  Math.round(47 + 4 * fitness(demo, day));

function zonesFor(seconds: number, avgHr: number): number[] {
  const zones = [0, 0, 0, 0, 0, 0, 0];
  const main = avgHr < 140 ? 2 : avgHr < 152 ? 3 : avgHr < 162 ? 4 : 5;
  zones[0] = round(seconds * 0.03);
  zones[1] += round(seconds * 0.07);
  zones[main] += round(seconds * 0.6);
  zones[Math.max(1, main - 1)] += round(seconds * 0.2);
  zones[Math.min(5, main + 1)] += round(seconds * 0.1);
  return zones;
}

interface ActivityShape {
  name: string;
  type: string;
  hour: number;
  /** m */
  dist: number | null;
  /** s */
  dur: number;
  hr: number;
  load: number;
  loc?: string;
  up?: number;
  cad?: number;
  pwr?: number;
  te?: number;
  ate?: number;
  teLabel?: string;
  best?: Summary["best"];
  gps?: boolean;
}

function addActivity(demo: Demo, day: Day, shape: ActivityShape): Summary {
  const { random } = demo;
  const start = at(day, shape.hour);
  const gps = shape.gps !== false && shape.dist != null;
  const activity: Summary = {
    id: demo.nextId,
    source: "garmin",
    sourceIds: { garmin: String(demo.nextId) },
    name: shape.name,
    type: shape.type,
    start,
    local: start,
    loc: shape.loc ?? "London",
    dist: shape.dist,
    dur: shape.dur,
    mov: round(shape.dur * 0.98, 1),
    elapsed: round(shape.dur * 1.04, 1),
    spd: shape.dist ? round(shape.dist / shape.dur, 3) : null,
    maxSpd: shape.dist ? round((shape.dist / shape.dur) * 1.35, 3) : null,
    hr: shape.hr,
    maxHr: Math.min(186, shape.hr + round(random(8, 18))),
    up: shape.up ?? null,
    down: shape.up ?? null,
    cal: round((shape.dur / 60) * random(9, 12)),
    cad: shape.cad ?? null,
    pwr: shape.pwr ?? null,
    np: shape.pwr ? shape.pwr + 6 : null,
    maxPwr: shape.pwr ? shape.pwr + 180 : null,
    te: shape.te ?? 2.8,
    ate: shape.ate ?? 0.4,
    teLabel: shape.teLabel ?? "AEROBIC_BASE",
    load: shape.load,
    vo2: shape.type === "running" ? vo2Max(demo, day) : null,
    best: shape.best ?? null,
    steps: shape.type === "running" ? round((shape.dur / 60) * 172) : null,
    laps: shape.dist ? Math.max(1, Math.floor(shape.dist / 1000)) : 1,
    zones: zonesFor(shape.dur, shape.hr),
    fav: false,
    pr: false,
    lat: gps ? 51.5073 : null,
    lon: gps ? -0.1657 : null,
    track: false,
    gps,
  };
  demo.nextId += 13 + Math.floor(random(0, 9000));
  demo.activities.push(activity);
  return activity;
}

/** Best times as if the fastest stretches were a little faster than the average pace (s/m) */
function bestTimes(
  demo: Demo,
  sport: "run" | "bike",
  dist: number,
  secondsPerMetre: number,
) {
  const spans =
    sport === "run"
      ? [5000, 10000, 15000, 21097.5, 42195]
      : [10000, 20000, 40000, 100000];
  return {
    sport,
    times: spans.map((span) =>
      span <= dist
        ? round(span * secondsPerMetre * demo.random(0.93, 0.98), 1)
        : null,
    ),
  };
}

function addRun(demo: Demo, day: Day, kind: Kind, km: number, name: string) {
  const { random } = demo;
  const quality = kind === "quality";
  const pace = easyPace(demo, day) * (quality ? 0.86 : random(0.97, 1.03));
  const dist = km * 1000 * random(0.97, 1.04);
  const dur = dist * pace;
  return addActivity(demo, day, {
    name,
    type: "running",
    hour: quality ? 18 : kind === "long" ? 9 : 7,
    dist: round(dist, 1),
    dur: round(dur, 1),
    hr: round(quality ? random(155, 162) : random(138, 148)),
    cad: round(quality ? random(176, 182) : random(168, 174)),
    pwr: round(quality ? random(280, 300) : random(230, 250)),
    up: round(random(15, kind === "long" ? 120 : 45), 1),
    load: round((dur / 60) * (quality ? 3.1 : kind === "long" ? 1.9 : 1.5)),
    te: quality ? 3.9 : 2.7,
    ate: quality ? 2.1 : 0.3,
    teLabel: quality ? "THRESHOLD" : "AEROBIC_BASE",
    best: bestTimes(demo, "run", dist, pace),
  });
}

function addRide(demo: Demo, day: Day, km: number) {
  const speed = demo.random(7.2, 8.4);
  const dist = km * 1000;
  const long = km > 60;
  return addActivity(demo, day, {
    name: long ? "Long ride" : "Morning ride",
    type: long ? "road_biking" : "cycling",
    hour: 10,
    dist: round(dist, 1),
    dur: round(dist / speed, 1),
    hr: round(demo.random(128, 140)),
    cad: round(demo.random(84, 92)),
    pwr: round(demo.random(170, 200)),
    up: round(km * demo.random(6, 11), 1),
    load: round((dist / speed / 60) * 1.2),
    loc: long ? "Surrey Hills" : "London",
    best: bestTimes(demo, "bike", dist, 1 / speed),
  });
}

function addSwim(demo: Demo, day: Day) {
  const dist = round(demo.random(1600, 2400) / 50) * 50;
  const dur = (dist / 100) * demo.random(115, 125);
  return addActivity(demo, day, {
    name: "Pool swim",
    type: "lap_swimming",
    hour: 7,
    dist,
    dur: round(dur, 1),
    hr: round(demo.random(128, 138)),
    load: round((dur / 60) * 1.1),
    loc: "London Aquatics Centre",
    gps: false,
  });
}

function addStrength(demo: Demo, day: Day) {
  const dur = demo.random(35, 50) * 60;
  return addActivity(demo, day, {
    name: "Strength",
    type: "strength_training",
    hour: 19,
    dist: null,
    dur: round(dur, 1),
    hr: round(demo.random(105, 118)),
    load: round((dur / 60) * 0.8),
    te: 1.6,
    teLabel: "RECOVERY",
  });
}

function addHike(demo: Demo, day: Day) {
  const place = demo.random(0, 1) < 0.5 ? "Lake District" : "Peak District";
  const km = demo.random(14, 24);
  const speed = demo.random(1.15, 1.35);
  return addActivity(demo, day, {
    name: `Hike in the ${place}`,
    type: "hiking",
    hour: 9,
    dist: round(km * 1000),
    dur: round((km * 1000) / speed, 1),
    hr: round(demo.random(112, 124)),
    up: round(km * demo.random(35, 60), 1),
    load: round(((km * 1000) / speed / 60) * 0.9),
    loc: place,
  });
}

/** A year of training before the plan: five to six sessions a week, some skipped */
function addHistory(demo: Demo, until: Day) {
  const first = addDays(until, -HISTORY_WEEKS * 7);
  const workouts = ["Tempo run", "Intervals", "Hill repeats"];
  for (let monday = first; monday < until; monday = addDays(monday, 7)) {
    const kept = () => demo.random(0, 1) > 0.12;
    const easyKm = 6 + 3 * fitness(demo, monday);
    const summer = ["05", "06", "07", "08", "09"].includes(monday.slice(5, 7));
    if (kept()) addRun(demo, monday, "easy", easyKm * 0.8, "Recovery run");
    if (kept()) {
      const name = workouts[Math.floor(demo.random(0, 3))];
      addRun(demo, addDays(monday, 1), "quality", demo.random(8, 11), name);
    }
    if (kept()) addStrength(demo, addDays(monday, 2));
    if (kept() && demo.random(0, 1) < 0.6) addSwim(demo, addDays(monday, 2));
    if (kept()) addRun(demo, addDays(monday, 3), "easy", easyKm, "Easy run");
    if (kept())
      addRide(
        demo,
        addDays(monday, 5),
        summer ? demo.random(60, 95) : demo.random(30, 45),
      );
    if (kept())
      addRun(
        demo,
        addDays(monday, 6),
        "long",
        12 + 8 * fitness(demo, monday),
        "Long run",
      );
    if (summer && demo.random(0, 1) < 0.15) addHike(demo, addDays(monday, 5));
  }
}

// --- the featured run: 5 x 1 km intervals with a .fit recording ----------

/** The loop as many points, smoothed with Catmull-Rom splines */
function smoothLoop(): [number, number][] {
  const points: [number, number][] = [];
  const n = LOOP.length;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((k) => LOOP[(i + k + n) % n]);
    for (let step = 0; step < 20; step++) {
      const t = step / 20;
      const spline = (axis: 0 | 1) =>
        0.5 *
        (2 * p1[axis] +
          (p2[axis] - p0[axis]) * t +
          (2 * p0[axis] - 5 * p1[axis] + 4 * p2[axis] - p3[axis]) * t ** 2 +
          (3 * p1[axis] - p0[axis] - 3 * p2[axis] + p3[axis]) * t ** 3);
      points.push([spline(0), spline(1)]);
    }
  }
  return points;
}

function metresBetween(a: [number, number], b: [number, number]) {
  const north = (b[0] - a[0]) * 111_320;
  const east = (b[1] - a[1]) * 111_320 * Math.cos((a[0] * Math.PI) / 180);
  return Math.hypot(north, east);
}

/** The position `metres` along the loop, going round as often as needed */
function walker() {
  const points = smoothLoop();
  const along = [0];
  for (let i = 1; i <= points.length; i++)
    along.push(
      along[i - 1] + metresBetween(points[i - 1], points[i % points.length]),
    );
  const length = along[along.length - 1];
  return {
    length,
    at(metres: number): [number, number] {
      const d = metres % length;
      let i = 0;
      while (along[i + 1] <= d) i++;
      const f = (d - along[i]) / (along[i + 1] - along[i]);
      const [a, b] = [points[i], points[(i + 1) % points.length]];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    },
  };
}

/** Each lap of the session: metres, pace in min/km, the heart rate it settles at */
const INTERVAL_LAPS = [
  { metres: 2000, pace: 5.45, hr: 140 },
  ...[0, 1, 2, 3, 4].flatMap((rep) => [
    { metres: 1000, pace: 4.22 - rep * 0.02, hr: 166 + rep * 2 },
    { metres: 400, pace: 6.4, hr: 145 },
  ]),
  { metres: 1800, pace: 5.55, hr: 142 },
];

function recordIntervals(demo: Demo, start: number) {
  const loop = walker();
  const records: RecordMesg[] = [];
  const laps: LapMesg[] = [];
  let second = 0,
    metres = 0,
    hr = 95,
    altitude = 28;
  for (const lap of INTERVAL_LAPS) {
    const lapStart = { second, metres };
    let hrSum = 0,
      hrMax = 0,
      ascent = 0,
      cadenceSum = 0,
      powerSum = 0;
    const speed = 1000 / (lap.pace * 60);
    while (metres < lapStart.metres + lap.metres) {
      const v =
        speed * (1 + 0.04 * Math.sin(second / 23) + demo.random(-0.03, 0.03));
      metres = Math.min(lapStart.metres + lap.metres, metres + v);
      hr += (lap.hr - hr) * 0.035 + demo.random(-0.6, 0.6);
      const [lat, lon] = loop.at(metres);
      const nextAltitude =
        28 +
        6 * Math.sin((metres / loop.length) * 2 * Math.PI) +
        2 * Math.sin(metres / 300);
      ascent += Math.max(0, nextAltitude - altitude);
      altitude = nextAltitude;
      const cadence = Math.round((v > 3.5 ? 90 : 84) + demo.random(-1.5, 1.5));
      const power = Math.round(v * 72 + demo.random(-8, 8));
      records.push({
        timestamp: new Date(start + second * 1000),
        positionLat: Math.round(lat * SEMICIRCLES_PER_DEGREE),
        positionLong: Math.round(lon * SEMICIRCLES_PER_DEGREE),
        distance: metres,
        enhancedSpeed: v,
        enhancedAltitude: altitude,
        heartRate: Math.round(hr),
        cadence,
        power,
        temperature: 7,
      });
      hrSum += hr;
      hrMax = Math.max(hrMax, hr);
      cadenceSum += cadence;
      powerSum += power;
      second++;
    }
    const samples = second - lapStart.second;
    laps.push({
      timestamp: new Date(start + second * 1000),
      startTime: new Date(start + lapStart.second * 1000),
      totalElapsedTime: samples,
      totalTimerTime: samples,
      totalDistance: metres - lapStart.metres,
      enhancedAvgSpeed: (metres - lapStart.metres) / samples,
      avgHeartRate: Math.round(hrSum / samples),
      maxHeartRate: Math.round(hrMax),
      totalAscent: Math.round(ascent),
      avgRunningCadence: Math.round(cadenceSum / samples),
      avgPower: Math.round(powerSum / samples),
    });
  }
  return { records, laps, seconds: second, metres };
}

function addIntervals(demo: Demo, out: string, day: Day): Summary {
  const start = at(day, 9.5);
  const { records, laps, seconds, metres } = recordIntervals(demo, start);
  const heartRates = records.map((r) => r.heartRate!);
  const zones = [0, 0, 0, 0, 0, 0, 0];
  for (const bpm of heartRates) {
    const zone = ZONE_TOPS.findIndex((top) => bpm <= top);
    zones[zone < 0 ? 6 : zone]++;
  }

  const end = new Date(start + seconds * 1000);
  const fileId: FileIdMesg = {
    type: "activity",
    manufacturer: "development",
    product: 0,
    timeCreated: new Date(start),
  };
  const timeInZone: TimeInZoneMesg = {
    timestamp: end,
    referenceMesg: "session",
    referenceIndex: 0,
    timeInHrZone: zones,
    hrZoneHighBoundary: ZONE_TOPS,
  };
  const session: SessionMesg = {
    timestamp: end,
    startTime: new Date(start),
    totalElapsedTime: seconds,
    totalTimerTime: seconds,
    totalDistance: metres,
    sport: "running",
  };
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.FILE_ID, fileId);
  for (const record of records) encoder.onMesg(Profile.MesgNum.RECORD, record);
  for (const lap of laps) encoder.onMesg(Profile.MesgNum.LAP, lap);
  encoder.onMesg(Profile.MesgNum.TIME_IN_ZONE, timeInZone);
  encoder.onMesg(Profile.MesgNum.SESSION, session);

  const activity = addActivity(demo, day, {
    name: "5 x 1 km intervals",
    type: "running",
    hour: 9.5,
    dist: round(metres, 1),
    dur: seconds,
    hr: Math.round(heartRates.reduce((a, b) => a + b, 0) / heartRates.length),
    cad: 176,
    pwr: 268,
    up: laps.reduce((sum, lap) => sum + (lap.totalAscent ?? 0), 0),
    load: 168,
    te: 4.1,
    ate: 2.6,
    teLabel: "VO2MAX",
    best: {
      sport: "run",
      times: bestEfforts(
        "run",
        records.map((_, i) => i),
        records.map((r) => r.distance ?? null),
      ),
    },
  });
  activity.zones = zones;
  activity.maxHr = Math.max(...heartRates);
  activity.laps = laps.length;
  activity.track = true;
  activity.fav = true;
  activity.pr = true;
  const path = fitPath(out, activity.id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, encoder.close());
  return activity;
}

// --- the plan -------------------------------------------------------------

interface SessionShape {
  kind: Kind;
  title: string;
  short: string;
  minutes: number;
  km: number | null;
  intensity: string;
  main?: string;
  why?: string;
}

const easy = (minutes: number, km: number, why?: string): SessionShape => ({
  kind: "easy",
  title: "Easy run",
  short: `${minutes} min Z2`,
  minutes,
  km,
  intensity: "Z2, 5:35-6:00/km",
  why,
});
const long = (minutes: number, km: number): SessionShape => ({
  kind: "long",
  title: "Long run",
  short: `${minutes} min Z2`,
  minutes,
  km,
  intensity: "Z2, 5:40-6:00/km",
  why: "Builds the endurance for the half marathon, slow enough to recover by Tuesday.",
});
const tempo = (reps: string, main: string): SessionShape => ({
  kind: "quality",
  title: "Tempo run",
  short: `${reps} Z4`,
  minutes: 55,
  km: 10,
  intensity: "Z4, 4:35-4:45/km",
  main,
  why: "Raises the pace you can hold for an hour, which is what the half marathon asks for.",
});
const intervals = (reps: string, km: number): SessionShape => ({
  kind: "quality",
  title: "Intervals",
  short: `${reps} Z5`,
  minutes: 60,
  km,
  intensity: "Z5, 4:05-4:20/km",
  main: `${reps} with 400 m jog`,
  why: "Short fast repeats lift your VO2 max.",
});
const swim = (km: number): SessionShape => ({
  kind: "swim",
  title: "Easy swim",
  short: `${km} km easy`,
  minutes: 40,
  km: null,
  intensity: "Easy, RPE 4/10",
  main: `${km} km in 200 m sets with 20 s rest`,
});
const strength: SessionShape = {
  kind: "strength",
  title: "Strength",
  short: "Legs and core",
  minutes: 40,
  km: null,
  intensity: "RPE 6/10",
  main: "Squats, lunges, calf raises, planks",
};
const ride = (minutes: number, km: number): SessionShape => ({
  kind: "ride",
  title: "Easy ride",
  short: `${minutes} min Z2`,
  minutes,
  km,
  intensity: "Z2 by heart rate",
});
const rest = null;

/** Monday to Sunday of each plan week, from last week on */
const PLAN_WEEKS: (SessionShape | null)[][] = [
  [
    easy(40, 7),
    tempo("3 x 10 min", "3 x 10 min at 4:35-4:45/km with 2 min jog"),
    swim(1.8),
    strength,
    easy(45, 8),
    ride(75, 40),
    intervals("5 x 1 km", 10.8),
  ],
  [
    rest,
    easy(
      35,
      6,
      "Your HRV is below its range after Sunday's intervals, so this run stays short and easy.",
    ),
    swim(1.8),
    tempo("3 x 10 min", "3 x 10 min at 4:35-4:45/km with 2 min jog"),
    strength,
    ride(60, 32),
    long(100, 17),
  ],
  [
    rest,
    easy(40, 7),
    swim(2),
    intervals("6 x 800 m", 9.5),
    strength,
    easy(30, 5),
    long(80, 14),
  ],
  [
    rest,
    easy(45, 8),
    strength,
    tempo("2 x 15 min", "2 x 15 min at 4:35-4:45/km with 3 min jog"),
    rest,
    ride(75, 40),
    long(110, 19),
  ],
  [
    rest,
    easy(45, 8),
    swim(2),
    intervals("5 x 1 km", 10.5),
    strength,
    easy(40, 7),
    long(115, 20),
  ],
];

const SPORTS: Record<Kind, PlanSport> = {
  easy: "run",
  long: "run",
  quality: "run",
  ride: "bike",
  swim: "swim",
  strength: "strength",
};

/** Adds the activity that did the session, or "missed" */
function doSession(
  demo: Demo,
  out: string,
  day: Day,
  shape: SessionShape,
  featured: boolean,
): "missed" | Summary {
  if (featured) return addIntervals(demo, out, day);
  switch (shape.kind) {
    case "swim":
      // Last week's swim was missed
      return day < mondayOf(demo.today) ? "missed" : addSwim(demo, day);
    case "strength":
      return addStrength(demo, day);
    case "ride":
      return addRide(demo, day, shape.km ?? 30);
    default:
      return addRun(demo, day, shape.kind, shape.km ?? 8, shape.title);
  }
}

function planSession(
  demo: Demo,
  out: string,
  day: Day,
  shape: SessionShape,
  featured: boolean,
): PlanSession {
  let status: PlanSession["status"] = null;
  const activityIds: number[] = [];
  if (day < demo.today) {
    const done = doSession(demo, out, day, shape, featured);
    if (done === "missed") status = done;
    else {
      status = "done";
      activityIds.push(done.id);
    }
  }
  return {
    id: `s-${day.replaceAll("-", "")}-${shape.kind}`,
    sport: SPORTS[shape.kind],
    title: shape.title,
    short: shape.short,
    minutes: shape.minutes,
    km: shape.km,
    intensity: shape.intensity,
    warmup:
      shape.kind === "strength"
        ? "5 min mobility"
        : "10 min easy, then 4 x 20 s strides",
    main: shape.main ?? `${shape.minutes} min ${shape.intensity}`,
    cooldown: shape.kind === "strength" ? "Stretching" : "10 min easy",
    why:
      shape.why ?? "Keeps the easy volume growing without adding much fatigue.",
    status,
    movedTo: null,
    activityIds,
  };
}

const longDate = (day: Day) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

function writeDemoPlan(demo: Demo, out: string): Summary {
  const { start } = planWindow(demo.today);
  const days: PlanDay[] = [];
  let featured: Summary | undefined;
  for (const [weekIndex, week] of PLAN_WEEKS.entries())
    for (const [weekday, shape] of week.entries()) {
      const day = addDays(start, weekIndex * 7 + weekday);
      // Last week's Sunday is the run with the recording
      const isFeatured = weekIndex === 0 && weekday === 6;
      const sessions = shape
        ? [planSession(demo, out, day, shape, isFeatured)]
        : [];
      if (isFeatured)
        featured = demo.activities.find(
          (a) => a.id === sessions[0].activityIds[0],
        );
      days.push({ date: day, sessions });
    }

  const thisWeek = mondayOf(demo.today);
  const race = addDays(thisWeek, 17 * 7 + 6);
  const plan: PlanFile = {
    version: 1,
    generated: new Date(at(demo.today, 7.2)).toISOString(),
    basedOn: {
      date: demo.today,
      activityId: featured!.id,
      healthDate: demo.today,
      notesUpdated: null,
    },
    note: {
      title: "An easier start to the week",
      text:
        "Sunday's intervals went well: all five at 4:11-4:16/km, faster than planned. " +
        "Your HRV is below its normal range, so Tuesday's run is now 35 easy minutes and the tempo moved to Thursday.",
    },
    phases: [
      {
        name: "Base",
        start: addDays(thisWeek, -6 * 7),
        end: addDays(thisWeek, 4 * 7 - 1),
        focus:
          "Easy volume to 45 km/week, one quality session, strength twice a week",
      },
      {
        name: "Build",
        start: addDays(thisWeek, 4 * 7),
        end: addDays(thisWeek, 12 * 7 - 1),
        focus: "Threshold work at 4:30-4:40/km and long runs to 22 km",
      },
      {
        name: "Sharpen",
        start: addDays(thisWeek, 12 * 7),
        end: addDays(thisWeek, 15 * 7 - 1),
        focus:
          "Half marathon pace of 4:40/km in the long runs, a 10K tune-up race",
      },
      {
        name: "Taper and race",
        start: addDays(thisWeek, 15 * 7),
        end: race,
        focus: "Less volume, keep the intensity, race the half marathon",
      },
    ],
    days,
    changed: [
      `s-${addDays(thisWeek, 1).replaceAll("-", "")}-easy`,
      `s-${addDays(thisWeek, 3).replaceAll("-", "")}-quality`,
    ],
  };
  writePlan(out, plan);
  writeCoach(
    out,
    `Goal: half marathon on ${longDate(race)}, under 1:40.\n` +
      "I can run 5 days a week. Long runs on Sundays, no running on Wednesdays (swim or gym).",
  );
  return featured!;
}

// --- health ---------------------------------------------------------------

function demoHealth(demo: Demo): HealthDay[] {
  const { random } = demo;
  const days: HealthDay[] = [];
  let rhr = 52,
    hrvDrift = 0;
  for (let back = HEALTH_DAYS - 1; back >= 0; back--) {
    const date = addDays(demo.today, -back);
    const f = Math.max(0, fitness(demo, date));
    rhr += (52 - 6 * f - rhr) * 0.1 + random(-1, 1);
    hrvDrift += random(-3, 3) - hrvDrift * 0.25;
    const hrvBase = 52 + 12 * f;
    // The intervals two days ago still show
    const tired = back < 2;
    days.push({
      date,
      rhr: round(rhr + (tired ? 2 : 0)),
      rhr7: round(rhr),
      sleep: round(random(6.4, 8.2) * 3600),
      stress: round(random(18, 34)),
      bbWake: round(random(55, 90)),
      bbHigh: round(random(70, 95)),
      bbLow: round(random(8, 25)),
      spo2: null,
      resp: round(random(12, 14)),
      hrv: round(tired ? hrvBase - 10 : hrvBase + hrvDrift + random(-2, 2)),
      hrvWeek: round(hrvBase),
      hrvLow: round(hrvBase - 9),
      hrvHigh: round(hrvBase + 9),
      hrvStatus: tired ? "UNBALANCED" : "BALANCED",
      vo2Run: date.endsWith("-01") || back === 0 ? vo2Max(demo, date) : null,
      vo2Bike: null,
    });
  }
  return days;
}

/** Writes the demo data/ folder into `out` for `today` */
export function writeDemoData(
  out: string,
  today: Day,
): { activityIds: number[]; recordedId: number } {
  const demo: Demo = {
    today,
    random: randomFrom(7),
    activities: [],
    nextId: 21_480_000_000,
  };
  const { start } = planWindow(today);
  addHistory(demo, start);
  const featured = writeDemoPlan(demo, out);
  writeIndex(out, demo.activities);
  writeHealth(out, demoHealth(demo));
  writeWorkouts(out, { version: 1, sessions: {} });
  return {
    activityIds: demo.activities.map((a) => a.id),
    recordedId: featured.id,
  };
}
