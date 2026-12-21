// Builds small .fit files for tests with the Garmin SDK.
import {
  Encoder,
  type ActivityMesg,
  type FileIdMesg,
  Profile,
  type RecordMesg,
  type SessionMesg,
} from "@garmin/fitsdk";

const FIT_EPOCH_S = 631065600;

export function fitFile(o: {
  /** UTC ms */
  start: number;
  /** [seconds from start, metres] */
  samples: [number, number | null][];
  gps?: boolean;
  /** [seconds from start, seconds] of each session; one for the whole file when missing */
  sessions?: [number, number][];
  /** Writes no session message, as some devices do for very short files */
  noSession?: boolean;
  sport?: string;
  subSport?: string;
  /** Local time minus UTC, s. Writes an activity message when given. */
  localOffsetS?: number;
  /** Merged into each session message */
  session?: Partial<SessionMesg>;
  /** The file type, "activity" when missing */
  type?: FileIdMesg["type"];
}): Uint8Array {
  const at = (s: number) => new Date(o.start + s * 1000);
  const encoder = new Encoder();
  const fileId: FileIdMesg = {
    type: o.type ?? "activity",
    manufacturer: "development",
    product: 0,
    timeCreated: at(0),
  };
  encoder.onMesg(Profile.MesgNum.FILE_ID, fileId);
  for (const [s, metres] of o.samples) {
    const record: RecordMesg = {
      timestamp: at(s),
      ...(metres == null ? {} : { distance: metres }),
      ...(o.gps === false
        ? {}
        : { positionLat: 566000000, positionLong: 101000000 }),
    };
    encoder.onMesg(Profile.MesgNum.RECORD, record);
  }
  const last = o.samples.at(-1)?.[0] ?? 0;
  for (const [s, seconds] of o.noSession ? [] : (o.sessions ?? [[0, last]])) {
    const session: SessionMesg = {
      timestamp: at(s + seconds),
      startTime: at(s),
      totalElapsedTime: seconds,
      ...(o.sport && { sport: o.sport }),
      ...(o.subSport && { subSport: o.subSport }),
      ...o.session,
    } as SessionMesg;
    encoder.onMesg(Profile.MesgNum.SESSION, session);
  }
  if (o.localOffsetS != null) {
    const activity: ActivityMesg = {
      timestamp: at(last),
      localTimestamp: Math.round(
        at(last).getTime() / 1000 - FIT_EPOCH_S + o.localOffsetS,
      ),
    };
    encoder.onMesg(Profile.MesgNum.ACTIVITY, activity);
  }
  return encoder.close();
}
