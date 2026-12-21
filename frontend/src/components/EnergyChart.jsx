import React, { useMemo } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { buildEnergyChartData } from "../lib/energyChartData";
import "./production/ProductionCapacityChart.css";

/** Daily energy use of a plant or pump station, from its bundle's energyRecords. */
export default function EnergyChart({ energyRecords }) {
  const data = useMemo(() => buildEnergyChartData(energyRecords), [energyRecords]);

  if (!data.some((row) => row.energy != null)) {
    return <p style={{ margin: 0, padding: "48px 0", textAlign: "center", color: "var(--mut)", fontSize: 12 }}>No energy records in the last 30 days</p>;
  }

  return (
    <div className="cap-chart">
      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
          <XAxis dataKey="date" tick={{ fill: "var(--chart-axis)", fontSize: 11 }} interval={3} />
          <YAxis
            domain={[0, "auto"]}
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
            tickFormatter={(value) => value.toLocaleString()}
            width={90}
            label={{ value: "Energy (kWh)", angle: -90, position: "insideLeft", fill: "var(--chart-axis)", fontSize: 11 }}
          />
          <Tooltip content={({ active, payload }) => {
            const row = payload?.[0]?.payload;
            if (!active || row?.energy == null) return null;
            return (
              <div className="cap-tip">
                <p className="cap-tip__title">{row.date}</p>
                <p>Energy: {row.energy.toLocaleString()} kWh</p>
              </div>
            );
          }} />
          <Line type="linear" dataKey="energy" name="Energy" stroke="var(--chart-output)" strokeWidth={2} dot={{ r: 2.5, fill: "var(--chart-output)" }} activeDot={{ r: 5 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
