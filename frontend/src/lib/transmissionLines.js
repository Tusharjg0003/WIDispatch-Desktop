export const lineDisplayName = (line) =>
  (line?.isBranch ? line.branchName || line.name : line?.name) || line?.id || "Line";

export const lineSystemId = (line) =>
  line?.systemId ||
  line?.transmissionSystemId ||
  line?.parentSystemId ||
  line?.system_id ||
  line?.transmission_system_id ||
  line?.canvasSystemId ||
  "";

export const lineBelongsToSystem = (line, systemId) =>
  !!systemId && lineSystemId(line) === systemId;

// Pipe-form fields for a pipe drawn from a node already on `line`, after the
// user picks "Continue" or "Branch". Branches can't have branches, so
// branching off a branch makes a sibling branch of the same main line.
export const lineFieldsForRelation = (line, relation) => {
  const transmissionSystemId = lineSystemId(line);
  if (relation === "branch") {
    return {
      transmissionSystemId,
      isBranch: true,
      parentLineId: line.isBranch ? line.parentLineId : line.id,
      branchName: "",
    };
  }
  return { transmissionSystemId, lineGroupIds: [line.id] };
};

// Segment label for a pipe on a line: "Line A - 2".
export const segmentName = (lineName, n) => `${String(lineName || "").trim() || "Line"} - ${n}`;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Number for the next segment of `lineName`: one past the highest
// "<line> - n" among `segmentNames`, and never less than the segment count
// (so segments with other names still move it on).
export const nextSegmentNumber = (lineName, segmentNames = []) => {
  const pattern = new RegExp(`^${escapeRegExp(String(lineName || "").trim() || "Line")} - (\\d+)$`);
  const highest = segmentNames.reduce((max, name) => {
    const match = pattern.exec(String(name || "").trim());
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return Math.max(highest, segmentNames.length) + 1;
};
