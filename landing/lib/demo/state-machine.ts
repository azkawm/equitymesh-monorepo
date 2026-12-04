// Demo runtime phases. The runner may only move along these edges, so a scenario
// definition that skips a step (say, executing without approval) fails the tests.

export type Phase =
  | "idle"
  | "observing"
  | "evaluating"
  | "approved"
  | "rejected"
  | "executing"
  | "completed"
  | "partial";

export const TRANSITIONS: Record<Phase, readonly Phase[]> = {
  idle: ["observing"],
  observing: ["observing", "evaluating"],
  evaluating: ["evaluating", "approved", "rejected"],
  approved: ["executing"],
  rejected: [],
  executing: ["executing", "completed", "partial"],
  completed: [],
  partial: [],
};

export const TERMINAL: readonly Phase[] = ["rejected", "completed", "partial"];

export const canTransition = (from: Phase, to: Phase) => TRANSITIONS[from].includes(to);

export const isTerminal = (p: Phase) => TERMINAL.includes(p);

export const PHASE_LABEL: Record<Phase, string> = {
  idle: "Idle",
  observing: "Observing",
  evaluating: "Evaluating",
  approved: "Approved",
  rejected: "Rejected",
  executing: "Executing",
  completed: "Completed",
  partial: "Partial fill",
};

/** Phases shown on the runtime's progress rail, in order. */
export const RAIL: readonly Phase[] = ["observing", "evaluating", "approved", "executing", "completed"];
