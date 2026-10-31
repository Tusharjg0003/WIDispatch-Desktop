import { apiRequest, withQuery } from "./client";

export const fetchAuditLogs = ({ limit } = {}) => apiRequest(withQuery("/api/audit-logs", { limit }));
export const clearAuditLogs = () => apiRequest("/api/audit-logs", { method: "DELETE" });
