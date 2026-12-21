import React, { useMemo, useState } from "react";
import { format } from "date-fns";
import { Activity, CalendarCheck, Download, TrendingUp, Zap } from "lucide-react";
import RecordKpis from "./RecordKpis";
import DateInput from "../DateInput";
import { buildEnergyRows, computeEnergyStats, energyRowsToCsv } from "../../lib/energyRecords";
import { defaultDataRange, fileSlug, fmtDateTime, fmtDayLabel, recordName } from "../../lib/displayDates";
import { downloadCsv } from "../../lib/exportCsv";
import "./ProductionInputTable.css";

const num = (v) => Math.round(Number(v || 0)).toLocaleString();
const isoInput = (d) => format(d, "yyyy-MM-dd");

/** Daily kWh of a plant or pump station. Read-only: entries are made in the web portals. */
export default function EnergyRecordList({ assetId, bundle }) {
  const { energyRecords, users = [] } = bundle;
  const [startDate, setStartDate] = useState(() => isoInput(defaultDataRange(energyRecords).start));
  const [endDate, setEndDate] = useState(() => isoInput(defaultDataRange(energyRecords).end));

  const resolveUserName = (ref) => {
    if (!ref) return "N/A";
    const u = users.find((x) => x.id === ref || x.email === ref);
    return u?.name || u?.email || ref;
  };

  const rows = useMemo(() => buildEnergyRows(energyRecords, { startDate, endDate }), [energyRecords, startDate, endDate]);
  const stats = useMemo(() => computeEnergyStats(rows), [rows]);

  const exportCsv = () => {
    const name = recordName(bundle, assetId);
    downloadCsv(`energy-${fileSlug(name)}-${isoInput(new Date())}.csv`, energyRowsToCsv(rows, resolveUserName), { title: `Energy — ${name}` });
  };

  return (
    <div className="prod-input">
      <RecordKpis
        items={[
          { label: "Total energy", value: num(stats.total), unit: "kWh", icon: Zap, tone: "acc", sub: "In range" },
          { label: "Daily average", value: num(stats.average), unit: "kWh", icon: Activity, tone: "neutral", sub: "Recorded days only" },
          { label: "Highest day", value: num(stats.peak?.energy_kwh), unit: "kWh", icon: TrendingUp, tone: "neutral", sub: stats.peak ? fmtDayLabel(stats.peak.date) : "—" },
          { label: "Days recorded", value: stats.days, icon: CalendarCheck, tone: "neutral", sub: "In range" },
        ]}
      />

      <section className="prod-card">
        <div className="prod-filters">
          <label>Start Date<DateInput value={startDate} onChange={(e) => setStartDate(e.target.value)} /></label>
          <label>End Date<DateInput value={endDate} onChange={(e) => setEndDate(e.target.value)} /></label>
          <button type="button" className="prod-btn" onClick={exportCsv} disabled={rows.length === 0}><Download size={14} /> Export CSV</button>
        </div>

        <div className="prod-table-wrap">
          <table className="prod-table">
            <thead>
              <tr><th>Date</th><th className="ta-r">Energy (kWh)</th><th>Remarks</th><th>Responsible User</th><th>Submitted At</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.date}>
                  <td className="nowrap">{fmtDayLabel(r.date)}</td>
                  <td className="ta-r mono">{Number(r.energy_kwh || 0).toLocaleString()}</td>
                  <td>{r.comments || "—"}</td>
                  <td className="nowrap muted">{resolveUserName(r.submitted_by)}</td>
                  <td className="nowrap">{fmtDateTime(r.submitted_at || r.created_at)}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={5} className="empty">No energy records match the filters.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
