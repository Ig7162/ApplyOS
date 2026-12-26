/** The overnight columns of user_settings. Small on its own because the push sender reads it. */
import { eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { userSettings } from "@/db/schema";
import { OVERNIGHT_DEFAULTS, overnightSettingsSchema, type OvernightSettings } from "@/domain/overnight";

export const overnightColumns = {
  enabled: userSettings.overnightEnabled,
  startMinute: userSettings.overnightStartMinute,
  endMinute: userSettings.overnightEndMinute,
  timeZone: userSettings.overnightTimeZone,
  maxPerNight: userSettings.overnightMaxPerNight,
  source: userSettings.overnightSource,
  fitThreshold: userSettings.overnightFitThreshold,
  parallel: userSettings.overnightParallel,
};

export async function getOvernightSettings(db: Db, userId: string): Promise<OvernightSettings> {
  const [row] = await db.select(overnightColumns).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row ?? { ...OVERNIGHT_DEFAULTS };
}

/** `raw` is the form shape: start and end as "HH:MM". Throws ZodError when invalid. */
export async function saveOvernightSettings(db: Db, userId: string, raw: unknown): Promise<OvernightSettings> {
  const s = overnightSettingsSchema.parse(raw);
  const set = {
    overnightEnabled: s.enabled,
    overnightStartMinute: s.startMinute,
    overnightEndMinute: s.endMinute,
    overnightTimeZone: s.timeZone,
    overnightMaxPerNight: s.maxPerNight,
    overnightSource: s.source,
    overnightFitThreshold: s.fitThreshold,
    overnightParallel: s.parallel,
  };
  await db.insert(userSettings).values({ userId, ...set }).onConflictDoUpdate({ target: userSettings.userId, set: { ...set, updatedAt: new Date() } });
  return s;
}
