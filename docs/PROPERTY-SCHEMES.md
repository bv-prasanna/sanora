# Sanora property payment-plan templates

## Scope

Property schemes are configuration templates attached to an approved property offering. They describe a proposed instalment schedule and the property's total price. They do **not** collect money, reserve a unit, create a customer enrolment, issue a receipt or promise an investment return.

## Plan types

### Fixed

- Every schedule line has a fixed amount per instalment.
- Recurring lines use weekly, monthly, quarterly, half-yearly or yearly frequency.
- Lump-sum lines use the ONCE frequency and exactly one instalment.
- The sum of each line's fixed amount multiplied by its instalment count must equal the scheme total price. The API rejects a mismatch.

### Flexible

- Every line has a minimum contribution amount.
- Suggested and maximum amounts are optional; when supplied, suggested must not be below minimum and maximum must not be below minimum or suggested.
- Recurring and one-time lump-sum lines can be combined.
- The scheme total remains the agreed property price; actual payment allocation and outstanding-balance calculation are not part of this template module.

Each line stores its sequence, label, frequency, instalment count and day offset from the plan start. The day offset is a schedule rule, not a generated invoice or legal due-date notice.

## Approval lifecycle

1. A permitted property administrator creates a draft scheme for an approved or published property offering.
2. Draft or rejected schemes can be edited. Schedule lines are replaced together in one database transaction.
3. The scheme is submitted for review.
4. A different user with Director or Super Admin authority must approve or return it with a reason. The creator cannot review their own scheme.
5. A Director or Super Admin can publish an approved scheme only after the linked property offering is published.
6. Customers can read published schemes only when the linked property offering is also published.

State changes and their audit entries are committed together. Duplicate codes are unique within each property offering.

## Not yet implemented

- Customer enrolment, unit allocation/reservation, signed agreement generation and cancellation/refund workflows.
- Actual payment collection, UPI mandate, bank reconciliation, payment receipts, ledger posting, tax invoices and outstanding-balance calculations for property schemes.
- Scheme-specific discounts, escalation, late fees, prepayment, rescheduling and early-closure rules.
- Branch ownership and branch-specific scheme permissions.
- Referral attribution, reward rules and profit-share reconciliation.
- Legal review of sale agreements, RERA applicability, consumer disclosures, GST/tax treatment and jurisdiction-specific requirements.

Before enabling customer enrolment or accepting any payment, Sanora must approve the commercial terms and obtain qualified legal, tax and accounting review. Do not market a property payment schedule as an investment or guaranteed-return product.
