/**
 * Does the package Director lead this window? Then it alone speaks to the user, and Bookie says nothing of its own except
 * what is an error or a loss for them. Director registers its answer while it is loaded, so the order of the packages
 * plays no part. Asked each time and never kept: it may stay out of the next conversation in the same window.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function directorHere(pi: Pick<ExtensionAPI, "events">): boolean {
  let here = false;
  const reply = (answer: { leads?: () => boolean }) => {
    // Caught here, or Pi's event bus would print it.
    try {
      here = answer.leads === undefined || answer.leads() === true;
    } catch {
      here = false;
    }
  };
  try {
    pi.events?.emit?.("principal:director:v1", { version: 1, reply });
  } catch {
    return false;
  }
  return here;
}
