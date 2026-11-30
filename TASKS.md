# Active tasks

Shared ledger for agents/developers working on different branches at the same time. See `AGENTS.md`'s "Working with other agents in parallel" for the rules. Add a row before writing any code; remove it (or mark `Done`) in the same change that merges the branch.

| Branch | Task | Files / folders owned | Status | Started |
|---|---|---|---|---|
| feat-pipeline-status-change | Dashboard Status Pipeline item list: a status dropdown + check mark per item (stock steps, or the sale's own cash-out/marketplace steps); Completed asks the paid date in a small window; unsold item to a sold step opens Record Sale | profit-tracker-app/src/components/Dashboard/WorkflowPipeline.jsx + test, new src/components/Dashboard/PipelineStatusPicker.jsx, src/pages/Dashboard.jsx (pass handlers), src/utils/pipelineStatus.js; profit-tracker-api/services/workflowPipeline.js (kind/workflow on items), services/markSalesPaid.js (fromAnyStep option), routes/sales.js (POST /:id/complete), tests | Ready for batch push | 2026-11-29 |
