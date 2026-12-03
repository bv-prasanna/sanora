# Scope change register

The scope change register records work requested outside the currently agreed project scope. It is intended to prevent verbal or informal changes from silently becoming chargeable work.

## Workflow

1. An authorised project staff member submits a change with a title, description, reason, and optional estimated cost/time impact.
2. The customer records an explicit acceptance or decline in the customer portal API.
3. A project manager reviews the request. Internal approval is blocked until the customer has accepted.
4. After internal approval, the team must update the estimate and work plan separately before starting the changed work.

Customer acceptance is not a final quote, invoice, payment instruction, or construction approval. Cost/time impact fields are estimates only. The system does not automatically change the project budget, ledger, schedule, or task progress.

## API

- `GET /api/projects/:id/scope-changes` — list requests for a project; customer responses omit internal review notes and reviewer details.
- `POST /api/projects/:id/scope-changes` — staff submits a request. Optional impact fields are signed values so reductions can be recorded.
- `PATCH /api/scope-changes/:id/customer-decision` — the project's registered customer submits `ACCEPTED` or `DECLINED` once while the request is submitted.
- `PATCH /api/scope-changes/:id/review` — authorised manager submits `APPROVED` or `REJECTED`; approval requires customer acceptance.

Every state change is written to the audit log. Customer decisions are restricted to the project customer, and manager review requires project MANAGE access.

## Operational limitation

This first increment provides the persistent model, access-controlled API and workflow policy tests. A dedicated portal interface, notification delivery, estimate/work-plan linking, and end-to-end database tests remain follow-up work. Do not use the feature as the sole legal record of a variation until the customer-facing terms and approval process have been reviewed.
