import { format, parseISO } from "date-fns";
import { toCsv } from "./csvCell.js";

/** Records with a date from startDate to endDate (YYYY-MM-DD, both included), newest first. */
export function buildEnergyRows(energyRecords = [], { startDate, endDate } = {}) {
  return energyRecords
    .filter((r) => r.date && (!startDate || r.date >= startDate) && (!endDate || r.date <= endDate))
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Days without a record are left out of the average rather than counted as zero. */
export function computeEnergyStats(rows) {
  const total = rows.reduce((sum, r) => sum + Number(r.energy_kwh || 0), 0);
  const peak = rows.reduce((max, r) => (!max || Number(r.energy_kwh) > Number(max.energy_kwh) ? r : max), null);
  return { days: rows.length, total, average: rows.length ? total / rows.length : 0, peak };
}

const fmtDT = (v) => {
  if (!v) return "N/A";
  const d = parseISO(v);
  return Number.isNaN(d.getTime()) ? "N/A" : format(d, "yyyy-MM-dd HH:mm");
};

export function energyRowsToCsv(rows, resolveUserName) {
  return toCsv(
    ["Date", "Energy (kWh)", "Remarks", "Responsible User", "Submitted At"],
    rows.map((r) => [r.date, r.energy_kwh, r.comments || "", resolveUserName(r.submitted_by), fmtDT(r.submitted_at || r.created_at)]),
  );
}
