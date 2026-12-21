import { eachDayOfInterval, format, startOfDay, subDays } from "date-fns";

/**
 * Daily kWh for the 30 days ending yesterday, the latest day that can be
 * entered in the web portals. Days without an entry are null, not zero.
 */
export function buildEnergyChartData(energyRecords = [], now = new Date()) {
  const end = subDays(startOfDay(now), 1);
  const byDate = new Map(energyRecords.map((record) => [record.date, Number(record.energy_kwh)]));
  return eachDayOfInterval({ start: subDays(end, 29), end }).map((day) => {
    const isoDate = format(day, "yyyy-MM-dd");
    return { date: format(day, "MMM dd"), isoDate, energy: byDate.get(isoDate) ?? null };
  });
}
