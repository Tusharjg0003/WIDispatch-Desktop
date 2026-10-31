// Pure rules for deleting a transmission line only while it's empty
// (Isolation panel → trash). Kept apart from transmissionRegistry.js so they
// can be tested without a database.

// A line's transmission system, across the field names it has been stored under.
export function getLineSystemId(line) {
  return (
    line?.systemId ||
    line?.transmissionSystemId ||
    line?.parentSystemId ||
    line?.system_id ||
    line?.transmission_system_id ||
    ""
  );
}

// Edges are stored either as `{ data }` or as a bare data object.
export function edgeHasLine(edge, lineId) {
  const data = edge?.data || edge || {};
  const ids = data.meta?.specifications?.lineGroupIds;
  return Array.isArray(ids) && ids.includes(lineId);
}

// Why an empty-only delete is refused, or null when the line can go.
// `networksWithPipes` are the saved networks that still have a pipe on it.
export function lineDeleteBlocker({ networksWithPipes = [], branchCount = 0 } = {}) {
  if (networksWithPipes.length) {
    const names = networksWithPipes.map((network) => network.name || network.id);
    return {
      statusCode: 409,
      message: `This line still has segments in ${names.length === 1 ? "the network" : "the networks"} ${names.map((name) => `"${name}"`).join(", ")}. Remove them first.`,
    };
  }
  if (branchCount > 0) {
    return {
      statusCode: 409,
      message: `This line still has ${branchCount} branch${branchCount === 1 ? "" : "es"}. Delete ${branchCount === 1 ? "it" : "them"} first.`,
    };
  }
  return null;
}
