// Who owns an asset (its `source`): "registry" assets come from the Asset Registry
// sync and are read-only in WIDispatch; anything else was made here or by a portal.
export const isRegistryAsset = (asset) => asset?.source === "registry";
export const SOURCES = ["registry", "widispatch"];
export const sourceOf = (asset) => (isRegistryAsset(asset) ? "registry" : "widispatch");
export const sourceLabel = (source) => (source === "registry" ? "Registry" : "WIDispatch only");
export const sourceTitle = (source) => (source === "registry"
  ? "From the Asset Registry: change it there"
  : "Made in WIDispatch: not in the Asset Registry");
