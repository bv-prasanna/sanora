# Sanora Spaces — Branch & Partner Operations

**Status:** Backend foundation implemented; profit-share accrual and settlement remain out of scope for this increment.

## Operating principles
- A branch is a first-class operating unit with a unique code, location and active/inactive lifecycle.
- Branch membership is explicit and revocable. Branch Manager and Branch Partner roles do not imply access to every branch.
- Branch Managers can access and manage projects and leads assigned to their active branch memberships, invite customers into an assigned branch, and view only branch-assigned customers and staff.
- Branch Partners receive a minimised, read-only project overview only when they have both an active branch membership and an approved, currently effective agreement. They do not receive lead, customer, staff, project-member, finance or internal operational-record access. Suspended or terminated agreements immediately remove branch access.
- Corporate Super Admin, Director and Corporate Operations roles administer branch setup and attribution.
- No branch joining deposit, franchise deposit or refundable deposit is collected or modelled.
- A share rule is a draft until a different Super Admin or Director approves it. Self-approval is blocked.
- Attribution is recorded and unique by source type/source ID. Reassignment is deliberately not supported by the initial workflow; it requires a future controlled, audited reassignment process.

## Data model
- Branch: code, name, address/locality/city/state/country and status.
- BranchMembership: branch/user assignment with active/inactive state.
- BranchPartnerAgreement: partner, branch, effective dates, agreement reference, draft/active/suspended/terminated status, creator and independent reviewer.
- BranchShareRule: branch, business type, immutable version, explicit calculation base, percentage rate in basis points, configurable exclusions, caps/floors, rounding, eligible milestones, equal/fixed partner allocation, worked preview snapshot, effective dates and independent approval.
- Partner agreements record participation role and integer weight in basis points. Fixed-weight rules require active partner weights to total 10,000 basis points at the effective date.
- BranchAttribution: immutable lead/project source attribution and assigning actor.
- Project.branchId and Lead.branchId: branch ownership for operational scoping.

## Main API workflows
| Workflow | Endpoint | Access |
|---|---|---|
| List active branches | GET /api/branches | Corporate read roles; branch users see their assigned branches |
| Branch detail | GET /api/branches/:id | Corporate read roles or assigned branch users |
| Create/update branch | POST /api/branches, PATCH /api/branches/:id | Super Admin, Director, Corporate Operations |
| Assign branch member | POST /api/branches/:id/members | Super Admin, Director, Corporate Operations |
| Revoke branch member | DELETE /api/branches/:id/members/:userId | Super Admin, Director, Corporate Operations |
| Draft partner agreement | POST /api/branches/:id/partner-agreements | Corporate branch administrators |
| Invite a customer into a branch | POST /api/customer-invitations with branchId | Branch Manager for own branch; corporate administrators for any active branch |
| Approve partner agreement | POST /api/branch-partner-agreements/:id/approve | Different Super Admin or Director |
| Suspend/terminate agreement | POST /api/branch-partner-agreements/:id/suspend, POST /api/branch-partner-agreements/:id/terminate | Super Admin or Director; creator cannot self-terminate |
| Draft share rule | POST /api/branches/:id/share-rules | Corporate branch administrators |
| Preview share rule | POST /api/branch-share-rules/:id/preview | Corporate branch administrators; saves worked sample and partner allocation snapshot |
| Approve share rule | POST /api/branch-share-rules/:id/approve | Different Super Admin or Director |
| Retire share rule | POST /api/branch-share-rules/:id/retire | Super Admin or Director; creator cannot self-retire |
| Attribute project or lead | POST /api/projects/:id/branch-attribution, POST /api/leads/:id/branch-attribution | Corporate branch administrators |
| Read branch agreements/rules | GET /api/branches/:id/partner-agreements, GET /api/branches/:id/share-rules | Scoped branch/corporate roles |
| List unallocated attribution candidates | GET /api/branch-attribution-candidates | Corporate branch administrators |
| Read branch attribution register | GET /api/branches/:id/attributions | Corporate branch administrators or assigned Branch Manager; partners denied |
| Assign project or lead | POST /api/projects/:id/branch-attribution, POST /api/leads/:id/branch-attribution | Corporate branch administrators; only unassigned records; audited and immutable once attributed |

## Security and financial controls
- Every endpoint is authenticated; corporate mutation routes use explicit role allowlists.
- Project and lead list queries are branch-filtered for branch roles.
- Branch Manager project creation requires an active assigned branch; non-corporate users cannot submit an arbitrary branch ID.
- Branch Partner project access checks both membership and agreement dates/status. Project list/detail responses use explicit field allowlists and omit estimates and commitments.
- Branch Partner access is denied for project ledger, statements/CSV, purchase orders, labour, top-ups, scope changes, finance queue, staff, customers, project members, leads and attribution registers. Only customer-visible work plan, updates, inspections and documents are exposed.
- Branch Manager attribution register access is restricted to their active assigned branches; other branch managers receive not-found for a different branch.
- Branch Partner lead updates are denied; branch partner views are read-only.
- Agreement and share-rule approvals enforce maker-checker, active branch/account checks, overlap checks and serializable transactions.
- Membership revocation and agreement suspension/termination immediately remove branch-scoped access; share-rule retirement preserves original approval metadata.
- Attribution and changes are audited.
- Percentage rates and partner weights use integer basis points (0–10,000), avoiding floating-point rate/weight arithmetic.
- Share-rule approval requires a worked sample calculation preview, current partner-agreement fingerprint and independent approval. Fixed-weight allocation requires active partner weights to total exactly 10,000 basis points.
- Current share-rule calculation supports percentage-of-selected-base only. Per-area, fixed-amount, tiered and custom formula engines, automatic source-event accrual, referral rewards and settlement are not yet implemented. The sample preview is not a payable amount.

## Not yet delivered
1. Share accrual generation from approved construction/property financial events.
2. Separate property and construction referral programmes, eligibility, clawbacks and settlement.
3. Branch share payout, monthly reconciliation, period lock and settlement evidence.
4. Controlled reassignment with dual approval and attribution history.
5. Branch-specific dashboards and export reports, attribution reassignment/split-credit workflows and complete operational reporting. The portal now provides controlled project/lead assignment from an unallocated-candidate list and a read-only attribution register.
6. True concurrent race tests for serializable approvals, exhaustive role matrix and browser E2E.
7. Legal/accounting review of each partner agreement and share basis before any payout.

Do not calculate or pay branch shares from this setup alone. Approved share rules are configuration only until accrual, reconciliation and settlement are implemented and signed off.
