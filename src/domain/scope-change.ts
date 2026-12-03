export type ScopeChangeStatus = "SUBMITTED" | "APPROVED" | "REJECTED" | "CANCELLED";
export type CustomerDecision = "PENDING" | "ACCEPTED" | "DECLINED";

export function validateScopeChangeReview(
  currentStatus: ScopeChangeStatus,
  customerDecision: CustomerDecision,
  nextStatus: "APPROVED" | "REJECTED"
) {
  if (currentStatus !== "SUBMITTED") throw new Error("Only submitted scope changes can be reviewed.");
  if (nextStatus === "APPROVED" && customerDecision !== "ACCEPTED") {
    throw new Error("Customer acceptance is required before internal approval.");
  }
  return { from: currentStatus, to: nextStatus };
}

export function validateCustomerScopeDecision(
  currentStatus: ScopeChangeStatus,
  currentDecision: CustomerDecision,
  nextDecision: "ACCEPTED" | "DECLINED"
) {
  if (currentStatus !== "SUBMITTED" || currentDecision !== "PENDING") {
    throw new Error("This scope change is no longer awaiting customer decision.");
  }
  return { from: currentDecision, to: nextDecision };
}
