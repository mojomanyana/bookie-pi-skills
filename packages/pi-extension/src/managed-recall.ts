import {
  recallVault,
  suggestVault,
  type FilesystemSearchFilters,
} from "pi-bookie-core";
import type { createDisclosureAuthority } from "./disclosure-authority.js";

export const RECALL_INPUT_ERROR =
  "Bookie search needs words in query, or mode=recent with no query. Limit must be an integer from 1 to 50.";

/** The host selects the vault and visibility; tool arguments cannot widen them. */
export async function managedRecall(
  ticket: Awaited<
    ReturnType<ReturnType<typeof createDisclosureAuthority>["capture"]>
  >,
  values: Record<string, unknown>,
  signal?: AbortSignal,
  onEmptySource?: (current: (signal?: AbortSignal) => Promise<boolean>) => void,
) {
  const recent = values.mode === "recent";
  const candidates = values.mode === "candidates";
  if (
    (values.mode !== undefined &&
      values.mode !== "search" &&
      !recent &&
      !candidates) ||
    (recent ? values.query !== undefined : typeof values.query !== "string") ||
    (values.limit !== undefined &&
      (typeof values.limit !== "number" ||
        !Number.isSafeInteger(values.limit) ||
        values.limit < 1 ||
        values.limit > 50))
  )
    throw Error(RECALL_INPUT_ERROR);
  const filters: Record<string, string> = {};
  for (const name of [
    "type",
    "project",
    "status",
    "state",
    "sensitivity",
    "tag",
  ]) {
    if (values[name] === undefined) continue;
    if (typeof values[name] !== "string") throw Error(RECALL_INPUT_ERROR);
    filters[name] = values[name];
  }
  try {
    const options = {
      maxResults: values.limit === undefined ? 10 : (values.limit as number),
      maxExcerptBytes: 1024,
      maxTotalTextBytes: 32000,
      include: ticket.allows,
      ...(onEmptySource ? { onEmptySource } : {}),
      ...(signal === undefined ? {} : { signal }),
    };
    if (candidates)
      return await suggestVault(
        ticket.root,
        {
          query: values.query as string,
          filters: filters as FilesystemSearchFilters,
        },
        options,
      );
    return await recallVault(
      ticket.root,
      recent
        ? { mode: "recent", filters: filters as FilesystemSearchFilters }
        : {
            mode: "terms",
            query: values.query as string,
            filters: filters as FilesystemSearchFilters,
          },
      options,
    );
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError)
      throw Error(RECALL_INPUT_ERROR, { cause: error });
    throw error;
  }
}
