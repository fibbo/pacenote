// Builds activity summaries from the sessions of a .fit file.
import type { Summary } from "../src/data-format.ts";
import { sportOf } from "../src/sports.ts";
import type { FitScan } from "./fit-scan.ts";

const SUB_SPORT_TYPES: Record<string, Record<string, string>> = {
  running: {
    treadmill: "treadmill_running",
    trail: "trail_running",
    track: "track_running",
    street: "street_running",
    indoorRunning: "indoor_running",
    virtualActivity: "virtual_run",
  },
  cycling: {
    indoorCycling: "indoor_cycling",
    spin: "indoor_cycling",
    road: "road_biking",
    mountain: "mountain_biking",
    gravelCycling: "gravel_cycling",
    cyclocross: "cyclocross",
    virtualActivity: "virtual_ride",
    eBikeFitness: "e_bike_fitness",
    bmx: "bmx",
  },
  swimming: { lapSwimming: "lap_swimming", openWater: "open_water_swimming" },
  walking: { casualWalking: "casual_walking", speedWalking: "speed_walking" },
  training: {
    strengthTraining: "strength_training",
    yoga: "yoga",
    pilates: "pilates",
    cardioTraining: "cardio_training",
    breathing: "breathwork",
  },
  rockClimbing: { bouldering: "bouldering" },
};

/** The type for a sport without a matching sub sport */
const SPORT_TYPES: Record<string, string> = {
  running: "running",
  cycling: "cycling",
  swimming: "swimming",
  walking: "walking",
  hiking: "hiking",
  mountaineering: "mountaineering",
  training: "strength_training",
  hiit: "hiit",
  fitnessEquipment: "fitness_equipment",
  rockClimbing: "indoor_climbing",
  transition: "transition",
};

/** Every type fitType can return except "other" */
export const FIT_TYPES = new Set([
  ...Object.values(SPORT_TYPES),
  ...Object.values(SUB_SPORT_TYPES).flatMap((t) => Object.values(t)),
]);

/** A Garmin type key for the sport and sub sport names the FIT SDK gives. */
export function fitType(sport: string | null, subSport: string | null) {
  if (!sport) return "other";
  return (
    (subSport && SUB_SPORT_TYPES[sport]?.[subSport]) ||
    SPORT_TYPES[sport] ||
    "other"
  );
}

const SEMICIRCLES_TO_DEGREES = 180 / 2 ** 31;

function round(value: number | null, decimals: number) {
  if (value == null) return null;
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}

export function summariesFromFit(
  scan: FitScan,
  source: "polar" | "file",
  sourceId: string | null,
): Summary[] {
  // Each session of a multisport Polar file needs its own id
  const polarId = (id: string, index: number) =>
    scan.sessions.length > 1 ? `${id}:${index}` : id;
  return scan.sessions.map(({ start, sport, subSport, values }, index) => {
    const num = (key: string) => {
      const v = values[key];
      return typeof v === "number" && Number.isFinite(v) ? v : null;
    };
    const type = fitType(sport, subSport);
    const onFoot = ["run", "hike"].includes(sportOf(type));
    const cadence = num("avgCadence");
    const lat = num("startPositionLat"),
      lon = num("startPositionLong");
    const timer = num("totalTimerTime");
    return {
      id: start,
      source,
      sourceIds:
        source === "polar" && sourceId
          ? { polar: polarId(sourceId, index) }
          : {},
      name: type,
      type,
      start,
      local:
        start +
        (scan.localOffsetMs ?? -new Date(start).getTimezoneOffset() * 60000),
      loc: null,
      dist: round(num("totalDistance"), 1),
      dur: round(timer, 1),
      mov: round(num("totalMovingTime") ?? timer, 1),
      elapsed: round(num("totalElapsedTime"), 1),
      spd: round(num("enhancedAvgSpeed") ?? num("avgSpeed"), 3),
      maxSpd: round(num("enhancedMaxSpeed") ?? num("maxSpeed"), 3),
      hr: num("avgHeartRate"),
      maxHr: num("maxHeartRate"),
      up: num("totalAscent"),
      down: num("totalDescent"),
      cal: num("totalCalories"),
      cad:
        cadence == null
          ? null
          : onFoot
            ? Math.round(2 * (cadence + (num("avgFractionalCadence") ?? 0)))
            : cadence,
      pwr: num("avgPower"),
      np: num("normalizedPower"),
      maxPwr: num("maxPower"),
      te: null,
      ate: null,
      teLabel: null,
      load: null,
      vo2: scan.vo2,
      steps: null,
      laps: num("numLaps"),
      zones: null,
      fav: false,
      pr: false,
      lat: lat == null ? null : lat * SEMICIRCLES_TO_DEGREES,
      lon: lon == null ? null : lon * SEMICIRCLES_TO_DEGREES,
      track: false,
      gps: false,
    };
  });
}
