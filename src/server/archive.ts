import { type Column, sql } from "drizzle-orm";
import { nowIso } from "./ids";

// PATCHのarchivedをarchivedAtの値にする。アーカイブ済みなら、最初にアーカイブした日時を保つ。
export const archivedAtFor = (archived: boolean, column: Column) =>
  archived ? sql<string>`coalesce(${column}, ${nowIso()})` : null;
