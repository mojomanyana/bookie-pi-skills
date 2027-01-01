/**
 * Does the package Director lead this window? Then it alone speaks to the user: what Bookie has to tell them unasked goes
 * through it, and the rest is left out. Director registers its answer while it is loaded, so the order of the packages
 * plays no part. Asked each time and never kept: it may stay out of the next conversation in the same window.
 */
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

type Bus = Pick<ExtensionAPI, "events">;
interface Director {
  leads?: () => boolean;
  /** Shows a line once, however often it is said. False: the package has to say it itself. */
  tell?: (text: string, level: "info" | "warning") => boolean;
}

function director(pi: Bus): Director | undefined {
  let here: Director | undefined;
  const reply = (answer: Director) => {
    // Caught here, or Pi's event bus would print it.
    try {
      here =
        answer.leads === undefined || answer.leads() === true
          ? answer
          : undefined;
    } catch {
      here = undefined;
    }
  };
  try {
    pi.events?.emit?.("principal:director:v1", { version: 1, reply });
  } catch {
    return;
  }
  return here;
}

export const directorHere = (pi: Bus): boolean => director(pi) !== undefined;

/** What the user has to know without having asked. An answer to their own command or choice does not go this way. */
export function tellUser(
  pi: Bus,
  ctx: Pick<ExtensionContext, "ui">,
  text: string,
  level: "info" | "warning",
): void {
  try {
    if (director(pi)?.tell?.(text, level) === true) return;
  } catch {
    /* Then Bookie says it itself. */
  }
  ctx.ui.notify(text, level);
}
