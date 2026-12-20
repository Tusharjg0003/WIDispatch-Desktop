import { sourceLabel, sourceTitle } from "../lib/assetSource.js";
import "./AssetSourceBadge.css";

/** "Registry" or "WIDispatch only": who owns the asset. */
export default function AssetSourceBadge({ source }) {
  const value = source === "registry" ? "registry" : "widispatch";
  return <span className={`asset-source asset-source--${value}`} title={sourceTitle(value)}>{sourceLabel(value)}</span>;
}
