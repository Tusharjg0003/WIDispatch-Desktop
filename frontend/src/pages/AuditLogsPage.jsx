import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw, Trash2 } from "lucide-react";
import { clearAuditLogs, fetchAuditLogs } from "../api/auditLogs";
import { confirmDialog } from "../components/dialog/appDialog.js";
import NotAllowed from "../components/NotAllowed";
import { useAuth } from "../contexts/AuthContext";
import { fmtShortDateTime } from "../lib/displayDates";
import { canClearAuditLogs, canViewAuditLogs, getRoleDisplayName } from "../lib/rbac";
import "./AuditLogsPage.css";

const humanize = (value) => String(value || "—").replaceAll("_", " ");
const detailOf = (log) => [log.plant_name || log.plant_id, log.field_changed, log.new_value].filter((v) => v != null && v !== "").join(" · ");

export default function AuditLogsPage() {
  const { user } = useAuth();
  const [logs, setLogs] = useState(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState(null);
  const [clearing, setClearing] = useState(false);
  const allowed = canViewAuditLogs(user);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await fetchAuditLogs({ limit: 200 });
      setLogs(data.logs);
      setTotal(data.total);
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    if (allowed) load();
  }, [allowed, load]);

  if (!allowed) return <NotAllowed message="Audit logs are available to Dispatch Managers and the General Manager." />;

  const clear = async () => {
    const sure = await confirmDialog({
      title: "Clear Dispatch audit logs?",
      message: "This deletes every Dispatch entry for your company. Entries from other portals stay. This can't be undone.",
      confirmLabel: "Clear logs",
      tone: "danger",
    });
    if (!sure) return;
    setClearing(true);
    try {
      await clearAuditLogs();
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setClearing(false);
    }
  };

  return (
    <main className="audit">
      <header className="audit__head">
        <div>
          <h1>Audit Logs</h1>
          <p>{logs ? `Showing ${logs.length} of ${total} entries` : "Loading…"}</p>
        </div>
        <span className="audit__spacer" />
        <button type="button" className="audit__btn" onClick={load}><RefreshCw size={13} aria-hidden="true" /> Refresh</button>
        {canClearAuditLogs(user) && (
          <button type="button" className="audit__btn audit__btn--danger" onClick={clear} disabled={clearing}>
            <Trash2 size={13} aria-hidden="true" /> {clearing ? "Clearing…" : "Clear Dispatch logs"}
          </button>
        )}
      </header>
      {error && <div className="metric__notice metric__notice--error">{error}</div>}
      {logs && (
        <div className="audit__scroll">
          <table className="audit__table">
            <thead>
              <tr><th>When</th><th>User</th><th>Role</th><th>Action</th><th>Detail</th></tr>
            </thead>
            <tbody>
              {logs.length === 0 && <tr><td colSpan={5} className="audit__empty">No entries yet.</td></tr>}
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="audit__nowrap">{fmtShortDateTime(log.timestamp)}</td>
                  <td>{log.user_name || "—"}</td>
                  <td>{getRoleDisplayName(log.metadata?.user_role) || "—"}</td>
                  <td>{humanize(log.action)}</td>
                  <td>{detailOf(log) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
