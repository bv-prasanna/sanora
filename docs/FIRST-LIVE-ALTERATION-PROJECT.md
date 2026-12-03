# First live alteration project — operating checklist

This runbook is the recommended operating sequence for Sanora's first real alteration project. It uses the existing project, estimate, task/milestone, site diary, document, top-up reconciliation and ledger workflows. It does not assume a fixed-price or per-square-foot contract.

## Before creating the project

Collect and verify:
- Customer legal/display name, phone, email and preferred communication channel.
- Full site address and a site contact.
- Existing-condition photos and any available drawings.
- A written alteration scope: included rooms/areas, demolition, civil, plumbing, electrical, carpentry, painting, waterproofing and finishing items as applicable.
- Explicit exclusions, customer-supplied materials, access restrictions, working hours and disposal arrangements.
- Target start date, working-day assumptions and any customer dependencies.
- Estimate assumptions, provisional quantities, rates and validity.

Do not invent scope, quantities, dates or prices. Confirm them with the customer and site team.

## Setup in Sanora

1. Invite the customer from Admin → Customer onboarding.
2. Create a project with a clear name, site location and concise alteration description.
3. Assign the project manager and site engineer. Give each the minimum required project access.
4. Create an indicative estimate with line items grouped by work package. Record assumptions and exclusions. Submit it for review and retain the customer's decision.
5. Create milestones and dated tasks. Suggested work packages are survey/protection, dismantling, civil modifications, concealed services, surface preparation, installation/finishes, testing/snags and handover. Remove irrelevant packages and add project-specific work only after site confirmation.
6. Upload the approved scope, estimate, drawings, agreement and initial-condition photos to the private document centre. Mark customer visibility deliberately.

## Daily site routine

The site engineer should:
- Record a dated site diary entry with work completed, labour/crew, materials received or used, issues and next-day plan.
- Add GPS coordinates when available and permitted.
- Attach site photos and relevant bills/receipts using the configured private document storage.
- Update task status and progress based on measured work, not optimistic estimates.
- Raise a blocker or variation before proceeding with out-of-scope work.
- Record quality/safety inspections at relevant hold points and close corrective actions.

The project manager reviews progress, schedule slippage, blockers and customer-visible updates daily.

## Payment and expense routine

- Customer submits each transfer with amount, payment mode, unique bank/UPI reference and proof.
- Finance independently checks the bank/payment receipt, then confirms or rejects the top-up request. A submitted reference is not a confirmed receipt.
- Record material purchases with vendor, invoice number/date, item, quantity, unit, rate, tax/freight where applicable, delivery evidence and payment status.
- Record labour by work date, worker/contractor, work description, measured quantity/days, unit and agreed rate.
- Approval and posting are separate controls. Only posted ledger entries affect actual available funds.
- Keep purchase-order commitments separate from actual expenses. Do not count the same invoice both as a commitment and as a posted expense.
- Correct posted entries through the supported reversal/adjustment process; do not silently delete or overwrite financial history.

## Weekly customer review

Share the project statement and review:
- Confirmed funds received and receipt references.
- Posted material, labour and other expenses with shareable evidence.
- Pending commitments, separately from actual expenses.
- Available funds and projected balance after commitments.
- Work completed, upcoming tasks, blockers, revised forecast and any scope changes requiring customer approval.

## Go-live limitations to verify

Before relying on this application as the sole financial or statutory record, verify:
- Private object storage, bucket access rules, CORS, malware scanning and backups.
- Database backup/restore and production secrets/session security.
- Finance's bank reconciliation and reversal policy.
- GST/TDS, invoicing and customer-fund custody treatment with qualified accounting/legal advisers.
- A real end-to-end test using test accounts and a non-production project.

The current top-up workflow is manual Finance reconciliation; it is not automatic UPI/bank verification. The project statement is an operational ledger report, not a bank statement, tax invoice or audited statutory account.
