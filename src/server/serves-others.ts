import { hostedRunsOn } from "./hosted-switch";

/**
 * Is this install a place others run on: its GPUs run for its accounts (hosted runs, FUOBE_HOSTED_RUNS=1), or apps link
 * to it (linked apps, FUOBE_ACCOUNT_APPS=1)? Such an install is what another Fuobe links to, and links to none itself
 * (remote-url.ts), whoever asks and whatever address it was reached at. Read from the environment only.
 */
export const servesOthers = (): boolean => hostedRunsOn() || process.env.FUOBE_ACCOUNT_APPS?.trim() === "1";
