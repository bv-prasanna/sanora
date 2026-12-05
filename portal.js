(() => {
  const metaApi = document.querySelector('meta[name="api-base-url"]')?.content?.trim();
  const API = (window.SANORA_API_BASE_URL || metaApi || (window.location.origin + "/api")).replace(/\/+$/, "");
  const $ = (selector) => document.querySelector(selector);
  const tokenKey = "sanora_customer_session";
  let token = sessionStorage.getItem(tokenKey);
  let currentUser = null;
  let projects = [];
  let activeProjectId = null;
  let projectMembers = [];
  let currentSiteUpdates = [];
  let branches = [];
  let branchCandidates = [];
  let branchAttributionCandidates = { projects: [], leads: [] };
  let activeBranchId = "";
  const money = (value) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(value || 0));
  const date = (value) => value ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(new Date(value)) : "—";
  const titleCase = (value) => String(value || "—").toLowerCase().replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  const initials = (name) => String(name || "S").trim().split(/\s+/).slice(0, 2).map(x => x[0]).join("").toUpperCase();
  const setText = (selector, value) => { const node = $(selector); if (node) node.textContent = value ?? "—"; };
  const message = (selector, value, kind = "") => { const node = $(selector); if (node) { node.textContent = value || ""; node.dataset.kind = kind; } };
  const show = (view) => { $("#loginView").hidden = view !== "login"; $("#dashboardView").hidden = view !== "dashboard"; };
  async function api(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(API + path, { ...options, headers });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) signOut(false);
      throw new Error(payload?.error?.message || "We couldn't complete that request. Please try again.");
    }
    return payload;
  }
  function empty(node, text) { node.replaceChildren(); const p = document.createElement("p"); p.className = "empty-state"; p.textContent = text; node.append(p); }
  function row(container, icon, heading, detail, amount, positive = false) {
    const item = document.createElement("div"); item.className = "transaction";
    const badge = document.createElement("span"); badge.className = "tx-icon" + (positive ? " income" : ""); badge.textContent = icon;
    const content = document.createElement("div"); const title = document.createElement("b"); title.textContent = heading;
    const sub = document.createElement("small"); sub.textContent = detail; content.append(title, sub);
    const value = document.createElement("strong"); value.className = positive ? "positive" : ""; value.textContent = amount;
    item.append(badge, content, value); container.append(item);
  }
  function renderTransactions(entries) {
    const container = $("#transactions"); container.replaceChildren();
    if (!entries?.length) return empty(container, "No posted transactions are available for this project yet.");
    entries.slice(0, 8).forEach(entry => {
      const income = entry.type === "TOP_UP";
      const sign = income ? "+ " : "− ";
      row(container, income ? "+" : "₹", titleCase(entry.type), [entry.reference, entry.invoiceNumber, date(entry.postedAt)].filter(Boolean).join(" · "), sign + money(entry.amount), income);
    });
  }
  function renderOrders(orders) {
    const container = $("#purchaseOrders"); container.replaceChildren();
    if (!orders?.length) return empty(container, "No purchase orders have been recorded for this project.");
    orders.slice(0, 6).forEach(po => row(container, "▦", po.orderNumber, (po.vendor?.name || "Vendor") + " · " + titleCase(po.status), money(po.subtotal), false));
  }
  function renderLabour(records) {
    const container = $("#labourRecords"); container.replaceChildren();
    if (!records?.length) return empty(container, "No labour records have been submitted for this project.");
    records.slice(0, 6).forEach(item => row(container, "◷", item.workerName, titleCase(item.workType) + " · " + date(item.workDate) + " · " + titleCase(item.status), money(item.amount), false));
  }
  async function financeAction(path, successMessage, button) {
    const originalLabel = button?.textContent || "";
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      button.textContent = "Working…";
    }
    message("#dashboardMessage", "Processing your Finance action…", "info");
    try {
      const result = await api(path, { method: "POST", body: "{}" });
      message("#dashboardMessage", result.message || successMessage, "info");
      await loadProject(activeProjectId);
      await loadOperationsSummary().catch(() => undefined);
      await loadNotifications().catch(() => undefined);
    } catch (error) {
      message("#dashboardMessage", error.message, "error");
    } finally {
      // A successful refresh replaces the queue row; only restore a button
      // that is still mounted (for example, after a recoverable API error).
      if (button?.isConnected) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
        button.textContent = originalLabel;
      }
    }
  }
  function renderFinanceQueue(queue) {
    const ledger = $("#financeLedgerQueue"); ledger.replaceChildren();
    const labour = $("#financeLabourQueue"); labour.replaceChildren();
    const orders = $("#financePurchaseQueue"); orders.replaceChildren();
    const ledgerEntries = queue.ledgerEntries || [];
    if (!ledgerEntries.length) empty(ledger, "No expense ledger entries are awaiting Finance action.");
    ledgerEntries.forEach(entry => {
      row(ledger, "₹", entry.description, [titleCase(entry.type), entry.createdBy?.name, entry.reference, titleCase(entry.status)].filter(Boolean).join(" · "), money(entry.amount));
      const action = window.document.createElement("button"); action.type = "button"; action.className = "task-action";
      action.textContent = entry.status === "PENDING" ? "Approve expense" : "Post expense";
      action.addEventListener("click", () => financeAction("/ledger/" + encodeURIComponent(entry.id) + (entry.status === "PENDING" ? "/approve" : "/post"), "Expense updated.", action));
      ledger.lastElementChild.append(action);
    });
    const labourRecords = queue.labourRecords || [];
    if (!labourRecords.length) empty(labour, "No labour records are awaiting approval.");
    labourRecords.forEach(record => {
      row(labour, "◷", record.workerName, [record.workType, date(record.workDate), record.recordedBy?.name].filter(Boolean).join(" · "), money(record.amount));
      const action = window.document.createElement("button"); action.type = "button"; action.className = "task-action"; action.textContent = "Approve labour";
      action.addEventListener("click", () => financeAction("/labour/" + encodeURIComponent(record.id) + "/approve", "Labour approved and queued as a pending expense.", action));
      labour.lastElementChild.append(action);
    });
    const purchaseOrders = queue.purchaseOrders || [];
    if (!purchaseOrders.length) empty(orders, "No purchase orders are awaiting approval.");
    purchaseOrders.forEach(po => {
      row(orders, "▦", po.orderNumber, [po.vendor?.name, po.createdBy?.name, (po.lines || []).length + " line(s)"].filter(Boolean).join(" · "), money(po.subtotal));
      const action = window.document.createElement("button"); action.type = "button"; action.className = "task-action"; action.textContent = "Approve PO";
      action.addEventListener("click", () => financeAction("/purchase-orders/" + encodeURIComponent(po.id) + "/approve", "Purchase order approved.", action));
      orders.lastElementChild.append(action);
    });
  }
  async function renderTopUps(projectId) {
    const result = await api("/projects/" + encodeURIComponent(projectId) + "/top-ups");
    const customerContainer = $("#topUpHistory");
    customerContainer.replaceChildren();
    const financeContainer = $("#financeTopUpHistory");
    financeContainer.replaceChildren();
    if (!result.topUps?.length) {
      empty(customerContainer, "No top-up requests have been submitted yet.");
      empty(financeContainer, "No top-up requests are awaiting or have completed reconciliation.");
      return;
    }
    const finance = ["SUPER_ADMIN", "DIRECTOR", "FINANCE"].includes(currentUser?.role);
    result.topUps.forEach(request => {
      const status = titleCase(request.status);
      const detail = [titleCase(request.paymentMode), request.reference, date(request.submittedAt), request.reviewReason].filter(Boolean).join(" · ");
      if (currentUser?.role === "CUSTOMER") {
        row(customerContainer, request.status === "CONFIRMED" ? "✓" : request.status === "REJECTED" ? "!" : "↻", status, detail, money(request.amount), request.status === "CONFIRMED");
      }
      if (finance) {
        row(financeContainer, request.status === "CONFIRMED" ? "✓" : request.status === "REJECTED" ? "!" : "↻", status, (request.requestedBy?.name || "Customer") + " · " + detail, money(request.amount), request.status === "CONFIRMED");
        if (request.status === "SUBMITTED") {
          const line = financeContainer.lastElementChild;
          const actions = window.document.createElement("div"); actions.className = "topup-actions";
          const confirmButton = window.document.createElement("button"); confirmButton.type = "button"; confirmButton.textContent = "Confirm receipt";
          const rejectButton = window.document.createElement("button"); rejectButton.type = "button"; rejectButton.textContent = "Reject";
          confirmButton.addEventListener("click", async () => {
            confirmButton.disabled = true;
            try {
              const response = await api("/top-ups/" + encodeURIComponent(request.id) + "/reconcile", { method: "POST", body: JSON.stringify({ decision: "CONFIRM" }) });
              message("#dashboardMessage", response.message, "info"); await renderTopUps(projectId); await loadProject(projectId);
            } catch (error) { message("#dashboardMessage", error.message, "error"); confirmButton.disabled = false; }
          });
          rejectButton.addEventListener("click", async () => {
            const reason = window.prompt("Enter the reason for rejecting this top-up:");
            if (!reason || reason.trim().length < 3) return;
            rejectButton.disabled = true;
            try {
              const response = await api("/top-ups/" + encodeURIComponent(request.id) + "/reconcile", { method: "POST", body: JSON.stringify({ decision: "REJECT", reason: reason.trim() }) });
              message("#dashboardMessage", response.message, "info"); await renderTopUps(projectId);
            } catch (error) { message("#dashboardMessage", error.message, "error"); rejectButton.disabled = false; }
          });
          actions.append(confirmButton, rejectButton); line.append(actions);
        }
      }
    });
    if (currentUser?.role !== "CUSTOMER") empty(customerContainer, "Top-up submissions are available from the customer account.");
    if (!finance) empty(financeContainer, "Finance reconciliation is available to authorised Finance users.");
  }
  async function renderDocuments(projectId) {
    const container = $("#projectDocuments");
    const result = await api("/projects/" + encodeURIComponent(projectId) + "/documents");
    container.replaceChildren();
    if (!result.documents?.length) return empty(container, currentUser?.role === "CUSTOMER" ? "No customer-shareable project documents have been published yet." : "No documents have been uploaded for this project yet.");
    result.documents.forEach(document => {
      const line = window.document.createElement("div"); line.className = "document-row";
      const info = window.document.createElement("div");
      const name = window.document.createElement("b"); name.textContent = document.originalName;
      const meta = window.document.createElement("small"); meta.textContent = titleCase(document.category) + " · " + date(document.availableAt || document.createdAt) + " · " + Math.max(1, Math.round(document.sizeBytes / 1024)) + " KB" + (document.uploadedBy?.name ? " · " + document.uploadedBy.name : "") + (document.description ? " · " + document.description : "") + (currentUser?.role === "CUSTOMER" ? "" : document.customerVisible ? " · Customer visible" : " · Internal");
      info.append(name, meta);
      const link = window.document.createElement("button"); link.type = "button"; link.textContent = "Download";
      link.addEventListener("click", async () => {
        link.disabled = true; link.textContent = "Preparing…";
        try { const signed = await api("/documents/" + encodeURIComponent(document.id) + "/download-url", { method: "POST", body: "{}" }); window.location.assign(signed.downloadUrl); }
        catch (error) { message("#dashboardMessage", error.message, "error"); }
        finally { link.disabled = false; link.textContent = "Download"; }
      });
      line.append(info, link);
      if (["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER"].includes(currentUser?.role)) {
        const visibility = window.document.createElement("button"); visibility.type = "button"; visibility.className = "task-action"; visibility.textContent = document.customerVisible ? "Make internal" : "Publish";
        visibility.addEventListener("click", async () => {
          visibility.disabled = true;
          try {
            const result = await api("/documents/" + encodeURIComponent(document.id) + "/customer-visibility", { method: "POST", body: JSON.stringify({ customerVisible: !document.customerVisible }) });
            message("#dashboardMessage", result.message, "info"); await renderDocuments(projectId);
          } catch (error) { message("#dashboardMessage", error.message, "error"); visibility.disabled = false; }
        });
        line.append(visibility);
      }
      container.append(line);
    });
  }
  function renderProjectTeam(members, staff) {
    const container = $("#projectTeamList"); container.replaceChildren();
    const select = $("#projectStaffSelect"); select.replaceChildren();
    const placeholder = window.document.createElement("option"); placeholder.value = ""; placeholder.textContent = staff.length ? "Select staff member" : "No active staff accounts"; select.append(placeholder);
    staff.forEach(person => {
      const option = window.document.createElement("option"); option.value = person.id; option.textContent = person.name + " · " + titleCase(person.role); select.append(option);
    });
    if (!members.length) return empty(container, "No staff members have been assigned to this project yet.");
    members.forEach(member => {
      const rowNode = window.document.createElement("div"); rowNode.className = "team-member-row";
      const info = window.document.createElement("div");
      const name = window.document.createElement("b"); name.textContent = member.name;
      const meta = window.document.createElement("small"); meta.textContent = titleCase(member.role) + " · " + titleCase(member.access) + (member.isCreator ? " · Project creator" : "");
      info.append(name, meta); rowNode.append(info);
      if (!member.isCreator) {
        const remove = window.document.createElement("button"); remove.type = "button"; remove.className = "task-action secondary-decline"; remove.textContent = "Remove";
        remove.addEventListener("click", async () => {
          if (!window.confirm("Remove " + member.name + " from this project? Their project access will be revoked.")) return;
          remove.disabled = true;
          try {
            const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/members/" + encodeURIComponent(member.id), { method: "DELETE" });
            message("#projectMemberMessage", result.message, "info"); await loadProject(activeProjectId);
          } catch (error) { message("#projectMemberMessage", error.message, "error"); remove.disabled = false; }
        });
        rowNode.append(remove);
      }
      container.append(rowNode);
    });
  }
  function populateVendorSelect(vendors) {
    const select = $("#poVendor"); select.replaceChildren();
    const placeholder = window.document.createElement("option"); placeholder.value = ""; placeholder.textContent = vendors.length ? "Select vendor" : "Add a vendor first"; select.append(placeholder);
    vendors.forEach(vendor => { const option = window.document.createElement("option"); option.value = vendor.id; option.textContent = vendor.name; select.append(option); });
  }
  function populatePlanningForms(members, milestones) {
    projectMembers = members || [];
    const milestoneSelect = $("#taskMilestone"); milestoneSelect.replaceChildren();
    const none = window.document.createElement("option"); none.value = ""; none.textContent = "No milestone"; milestoneSelect.append(none);
    (milestones || []).forEach(milestone => { const option = window.document.createElement("option"); option.value = milestone.id; option.textContent = milestone.title; milestoneSelect.append(option); });
    const assigneeSelect = $("#taskAssignee"); assigneeSelect.replaceChildren();
    const unassigned = window.document.createElement("option"); unassigned.value = ""; unassigned.textContent = "Unassigned"; assigneeSelect.append(unassigned);
    projectMembers.forEach(member => { const option = window.document.createElement("option"); option.value = member.id; option.textContent = member.name + " · " + titleCase(member.role); assigneeSelect.append(option); });
  }
  async function updateTaskStatus(task, nextStatus) {
    try {
      const result = await api("/tasks/" + encodeURIComponent(task.id), { method: "PATCH", body: JSON.stringify({ status: nextStatus }) });
      message("#dashboardMessage", result.message || "Task updated.", "info");
      await loadProject(activeProjectId);
    } catch (error) { message("#dashboardMessage", error.message, "error"); }
  }
  function renderEstimates(estimates) {
    const container = $("#estimateList"); container.replaceChildren();
    if (!estimates?.length) return empty(container, "No estimates have been created for this project yet.");
    estimates.forEach(estimate => {
      const total = (estimate.lines || []).reduce((sum, line) => sum + Number(line.quantity) * Number(line.unitRate), 0);
      const card = window.document.createElement("article"); card.className = "estimate-item";
      const head = window.document.createElement("div"); head.className = "estimate-item-head";
      const title = window.document.createElement("b"); title.textContent = "Version " + estimate.version + " · " + estimate.title;
      const amount = window.document.createElement("strong"); amount.textContent = money(total);
      head.append(title, amount);
      const meta = window.document.createElement("small"); meta.textContent = titleCase(estimate.status) + " · " + (estimate.lines || []).length + " BOQ line(s)" + (estimate.validUntil ? " · Valid until " + date(estimate.validUntil) : "");
      card.append(head, meta);
      const details = window.document.createElement("details");
      const summary = window.document.createElement("summary"); summary.textContent = "View BOQ and assumptions";
      details.append(summary);
      (estimate.lines || []).forEach(line => {
        const item = window.document.createElement("p"); item.className = "estimate-line";
        item.textContent = line.description + " · " + line.quantity + " " + line.unit + " × " + money(line.unitRate) + " = " + money(Number(line.quantity) * Number(line.unitRate));
        details.append(item);
      });
      if (estimate.assumptions) { const assumptions = window.document.createElement("p"); assumptions.textContent = "Assumptions: " + estimate.assumptions; details.append(assumptions); }
      if (estimate.exclusions) { const exclusions = window.document.createElement("p"); exclusions.textContent = "Exclusions: " + estimate.exclusions; details.append(exclusions); }
      card.append(details);
      if (currentUser?.role === "CUSTOMER" && estimate.status === "APPROVED") {
        if (!estimate.customerDecision) {
          const actions = window.document.createElement("div"); actions.className = "estimate-customer-actions";
          const accept = window.document.createElement("button"); accept.type = "button"; accept.className = "task-action"; accept.textContent = "Acknowledge indicative estimate";
          const decline = window.document.createElement("button"); decline.type = "button"; decline.className = "task-action secondary-decline"; decline.textContent = "Request changes";
          accept.addEventListener("click", async () => {
            accept.disabled = true;
            try {
              const result = await api("/estimates/" + encodeURIComponent(estimate.id) + "/customer-response", { method: "POST", body: JSON.stringify({ decision: "ACCEPTED" }) });
              message("#dashboardMessage", result.message, "info"); await loadProject(activeProjectId);
            } catch (error) { message("#dashboardMessage", error.message, "error"); accept.disabled = false; }
          });
          decline.addEventListener("click", async () => {
            const notes = window.prompt("What would you like Sanora to revise in this estimate?");
            if (!notes || notes.trim().length < 3) return;
            decline.disabled = true;
            try {
              const result = await api("/estimates/" + encodeURIComponent(estimate.id) + "/customer-response", { method: "POST", body: JSON.stringify({ decision: "DECLINED", notes: notes.trim() }) });
              message("#dashboardMessage", result.message, "info"); await loadProject(activeProjectId);
            } catch (error) { message("#dashboardMessage", error.message, "error"); decline.disabled = false; }
          });
          actions.append(accept, decline); card.append(actions);
        } else {
          const decision = window.document.createElement("small"); decision.className = "estimate-decision";
          decision.textContent = "Your response: " + titleCase(estimate.customerDecision) + (estimate.customerDecisionAt ? " · " + date(estimate.customerDecisionAt) : "");
          card.append(decision);
          if (estimate.customerDecisionNotes) { const notes = window.document.createElement("p"); notes.className = "estimate-decision-notes"; notes.textContent = "Your note: " + estimate.customerDecisionNotes; card.append(notes); }
        }
      }
      if (estimate.status === "SUBMITTED" && ["SUPER_ADMIN", "DIRECTOR", "FINANCE"].includes(currentUser?.role)) {
        const approve = window.document.createElement("button"); approve.type = "button"; approve.className = "task-action"; approve.textContent = "Approve estimate";
        approve.addEventListener("click", async () => {
          approve.disabled = true;
          try {
            const result = await api("/estimates/" + encodeURIComponent(estimate.id) + "/approve", { method: "POST", body: "{}" });
            message("#dashboardMessage", result.message || "Estimate approved.", "info"); await loadProject(activeProjectId);
          } catch (error) { message("#dashboardMessage", error.message, "error"); approve.disabled = false; }
        });
        card.append(approve);
      }
      container.append(card);
    });
  }

  function renderScopeChanges(items) {
    const container = $("#scopeChangeList");
    container.replaceChildren();
    if (!items.length) return empty(container, "No scope changes have been recorded for this project.");
    const customer = currentUser?.role === "CUSTOMER";
    items.forEach(item => {
      const card = window.document.createElement("article"); card.className = "scope-change-card";
      const heading = window.document.createElement("div"); heading.className = "scope-change-card-head";
      const title = window.document.createElement("strong"); title.textContent = item.title;
      const status = window.document.createElement("span");
      status.className = "status-pill scope-status";
      status.dataset.status = item.status || "SUBMITTED";
      status.dataset.customerDecision = item.customerDecision || "PENDING";
      const decisionLabel = item.customerDecision === "ACCEPTED" ? "Customer accepted" : item.customerDecision === "DECLINED" ? "Customer declined" : customer ? "Your response needed" : "Awaiting customer";
      const reviewLabel = item.status === "APPROVED" ? "Approved internally" : item.status === "REJECTED" ? "Rejected internally" : item.status === "CANCELLED" ? "Cancelled" : item.customerDecision === "ACCEPTED" ? "Awaiting Sanora approval" : "Submitted";
      status.textContent = item.status === "SUBMITTED" ? decisionLabel + " · " + reviewLabel : reviewLabel;
      heading.append(title, status);
      const description = window.document.createElement("p"); description.textContent = item.description;
      const reason = window.document.createElement("small"); reason.textContent = "Reason: " + item.reason;
      const impact = window.document.createElement("small");
      const cost = item.estimatedCostImpact === null || item.estimatedCostImpact === undefined ? "Cost impact not estimated" : "Estimated cost impact: " + money(item.estimatedCostImpact);
      const days = item.estimatedDaysImpact === null || item.estimatedDaysImpact === undefined ? "Time impact not estimated" : "Estimated time impact: " + item.estimatedDaysImpact + " days";
      impact.textContent = cost + " · " + days;
      const created = window.document.createElement("small"); created.textContent = "Submitted " + date(item.createdAt) + (item.createdBy?.name ? " by " + item.createdBy.name : "");
      card.append(heading, description, reason, impact, created);
      if (customer && item.status === "SUBMITTED" && item.customerDecision === "PENDING") {
        const actions = window.document.createElement("div"); actions.className = "scope-change-actions";
        for (const decision of ["ACCEPTED", "DECLINED"]) {
          const button = window.document.createElement("button"); button.type = "button"; button.className = decision === "ACCEPTED" ? "secondary-action" : "task-action"; button.textContent = decision === "ACCEPTED" ? "Accept change" : "Decline";
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              const result = await api("/scope-changes/" + encodeURIComponent(item.id) + "/customer-decision", { method: "PATCH", body: JSON.stringify({ decision }) });
              message("#scopeChangeMessage", result.message, "info"); await loadProject(activeProjectId);
            } catch (error) { message("#scopeChangeMessage", error.message, "error"); button.disabled = false; }
          });
          actions.append(button);
        }
        card.append(actions);
      }
      const canReview = !customer && ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER"].includes(currentUser?.role) && item.status === "SUBMITTED";
      if (canReview) {
        const actions = window.document.createElement("div"); actions.className = "scope-change-actions";
        for (const decision of ["APPROVED", "REJECTED"]) {
          const button = window.document.createElement("button"); button.type = "button"; button.className = decision === "APPROVED" ? "secondary-action" : "task-action"; button.textContent = decision === "APPROVED" ? "Approve internally" : "Reject";
          button.disabled = decision === "APPROVED" && item.customerDecision !== "ACCEPTED";
          if (button.disabled) button.title = "Customer acceptance is required first";
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              const result = await api("/scope-changes/" + encodeURIComponent(item.id) + "/review", { method: "PATCH", body: JSON.stringify({ status: decision }) });
              message("#scopeChangeMessage", result.message, "info"); await loadProject(activeProjectId);
            } catch (error) { message("#scopeChangeMessage", error.message, "error"); button.disabled = false; }
          });
          actions.append(button);
        }
        card.append(actions);
      }
      container.append(card);
    });
  }
  function renderWorkPlan(plan) {
    const summary = plan.summary || {};
    const percent = Math.max(0, Math.min(100, Number(summary.progressPercent || 0)));
    setText("#workProgressValue", percent + "%");
    $("#workProgressBar").style.width = percent + "%";
    setText("#workProgressMeta", (summary.completedTasks || 0) + " of " + (summary.totalTasks || 0) + " tasks completed · weighted by relative effort" + ((summary.blockedTasks || 0) ? " · " + summary.blockedTasks + " blocked" : ""));
    setText("#overdueTaskCount", (summary.overdueTasks || 0) + " overdue");
    const lookAhead = $("#lookAheadList"); lookAhead.replaceChildren();
    if (!summary.lookAheadTasks?.length) empty(lookAhead, "No upcoming tasks are scheduled in the next 14 days.");
    else summary.lookAheadTasks.forEach(task => {
      const rowNode = window.document.createElement("div"); rowNode.className = "lookahead-row";
      const title = window.document.createElement("b"); title.textContent = task.title;
      const details = window.document.createElement("small"); details.textContent = [task.assignedTo?.name, task.startDate ? "Starts " + date(task.startDate) : null, task.dueDate ? "Due " + date(task.dueDate) : null].filter(Boolean).join(" · ");
      const weight = window.document.createElement("span"); weight.textContent = "Weight " + Number(task.weight || 1).toLocaleString("en-IN", { maximumFractionDigits: 2 });
      rowNode.append(title, details, weight); lookAhead.append(rowNode);
    });
    const gantt = $("#ganttList"); gantt.replaceChildren();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const horizon = new Date(today.getTime() + 28 * 24 * 60 * 60 * 1000);
    const datedTasks = (plan.tasks || []).filter(task => task.startDate || task.dueDate);
    if (!datedTasks.length) empty(gantt, "Add planned start and due dates to tasks to populate the schedule.");
    else {
      const header = window.document.createElement("div"); header.className = "gantt-header";
      for (let week = 0; week < 4; week++) {
        const cell = window.document.createElement("span");
        const weekStart = new Date(today.getTime() + week * 7 * 24 * 60 * 60 * 1000);
        cell.textContent = "W" + (week + 1) + " · " + date(weekStart);
        header.append(cell);
      }
      gantt.append(header);
      datedTasks.forEach(task => {
        const rawStart = task.startDate ? new Date(task.startDate) : new Date(task.dueDate);
        const rawEnd = task.dueDate ? new Date(task.dueDate) : new Date(task.startDate);
        if (rawEnd < today || rawStart > horizon) return;
        const start = Math.max(today.getTime(), rawStart.getTime());
        const end = Math.min(horizon.getTime(), Math.max(start + 24 * 60 * 60 * 1000, rawEnd.getTime()));
        const left = Math.max(0, Math.min(100, ((start - today.getTime()) / (horizon.getTime() - today.getTime())) * 100));
        const width = Math.max(1.5, Math.min(100 - left, ((end - start) / (horizon.getTime() - today.getTime())) * 100));
        const rowNode = window.document.createElement("div"); rowNode.className = "gantt-row";
        const label = window.document.createElement("div"); label.className = "gantt-task-label";
        const title = window.document.createElement("b"); title.textContent = task.title;
        const meta = window.document.createElement("small"); meta.textContent = [task.assignedTo?.name, task.startDate ? date(task.startDate) : "Start TBD", task.dueDate ? "→ " + date(task.dueDate) : ""].filter(Boolean).join(" · ");
        label.append(title, meta);
        const track = window.document.createElement("div"); track.className = "gantt-track";
        const bar = window.document.createElement("span"); bar.className = "gantt-bar " + String(task.status || "TODO").toLowerCase();
        bar.style.left = left + "%"; bar.style.width = width + "%";
        bar.textContent = Math.max(0, Math.min(100, Number(task.progressPercent || 0))) + "%";
        track.append(bar); rowNode.append(label, track); gantt.append(rowNode);
      });
      if (!gantt.querySelector(".gantt-row")) empty(gantt, "No tasks fall within the next four weeks.");
    }
    const milestoneList = $("#milestoneList"); milestoneList.replaceChildren();
    if (!plan.milestones?.length) empty(milestoneList, "No customer-visible milestones have been published yet.");
    else plan.milestones.forEach(milestone => {
      const item = window.document.createElement("article"); item.className = "milestone-item";
      const marker = window.document.createElement("span"); marker.className = "milestone-marker " + String(milestone.status || "PLANNED").toLowerCase();
      const content = window.document.createElement("div");
      const title = window.document.createElement("b"); title.textContent = milestone.title;
      const description = window.document.createElement("p"); description.textContent = milestone.description || "";
      const meta = window.document.createElement("small"); meta.textContent = titleCase(milestone.status) + " · Target " + date(milestone.forecastDate || milestone.targetDate) + " · " + (milestone._count?.tasks || 0) + " tasks";
      content.append(title, description, meta); item.append(marker, content); milestoneList.append(item);
    });
    const taskList = $("#taskList"); taskList.replaceChildren();
    if (!plan.tasks?.length) empty(taskList, "No customer-visible work items have been published yet.");
    else plan.tasks.slice(0, 12).forEach(task => {
      const item = window.document.createElement("article"); item.className = "plan-task";
      const main = window.document.createElement("div");
      const title = window.document.createElement("b"); title.textContent = task.title;
      const meta = window.document.createElement("small"); meta.textContent = [titleCase(task.status), task.assignedTo?.name, task.dueDate ? "Due " + date(task.dueDate) : null, "Weight " + Number(task.weight || 1).toLocaleString("en-IN", { maximumFractionDigits: 2 })].filter(Boolean).join(" · ");
      main.append(title, meta);
      const progress = window.document.createElement("span"); progress.className = "task-percent"; progress.textContent = Math.max(0, Math.min(100, Number(task.progressPercent || 0))) + "%";
      item.append(main, progress);
      if (currentUser?.role !== "CUSTOMER" && ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SITE_ENGINEER"].includes(currentUser?.role)) {
        const action = window.document.createElement("button"); action.type = "button"; action.className = "task-action";
        const nextStatus = task.status === "TODO" || task.status === "BLOCKED" ? "IN_PROGRESS" : task.status === "IN_PROGRESS" || task.status === "IN_REVIEW" ? "COMPLETED" : null;
        if (nextStatus) { action.textContent = nextStatus === "COMPLETED" ? "Complete" : "Start / resume"; action.addEventListener("click", () => updateTaskStatus(task, nextStatus)); item.append(action); }
      }
      if (currentUser?.role !== "CUSTOMER" && task.blockedReason) {
        const reason = window.document.createElement("small"); reason.className = "blocked-reason"; reason.textContent = "Blocked: " + task.blockedReason; item.append(reason);
      }
      taskList.append(item);
    });
  }
  async function renderSiteUpdates(updates) {
    currentSiteUpdates = Array.isArray(updates) ? updates : [];
    const container = $("#siteUpdateList"); container.replaceChildren();
    const search = ($("#siteDiarySearch")?.value || "").trim().toLocaleLowerCase();
    const categoryFilter = $("#siteDiaryCategory")?.value || "";
    const fromValue = $("#siteDiaryFrom")?.value || "";
    const toValue = $("#siteDiaryTo")?.value || "";
    const fromTime = fromValue ? new Date(fromValue + "T00:00:00").getTime() : null;
    const toTime = toValue ? new Date(toValue + "T23:59:59.999").getTime() : null;
    const filtered = currentSiteUpdates.filter(update => {
      if (categoryFilter && update.category !== categoryFilter) return false;
      const recorded = new Date(update.recordedAt).getTime();
      if (fromTime !== null && recorded < fromTime) return false;
      if (toTime !== null && recorded > toTime) return false;
      if (search) {
        const haystack = [update.title, update.description, update.category, update.createdBy?.name].join(" ").toLocaleLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });
    const count = $("#siteDiaryCount");
    if (count) count.textContent = "Showing " + filtered.length + " of " + currentSiteUpdates.length + " updates";
    if (fromValue && toValue && fromValue > toValue) return empty(container, "The start date must be on or before the end date.");
    if (!currentSiteUpdates.length) return empty(container, "No customer-visible site updates have been published yet.");
    if (!filtered.length) return empty(container, "No site updates match these filters.");
    const manager = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER"].includes(currentUser?.role);
    for (const update of filtered.slice(0, 100)) {
      const card = window.document.createElement("article"); card.className = "site-update";
      const category = window.document.createElement("span"); category.className = "eyebrow"; category.textContent = titleCase(update.category);
      const heading = window.document.createElement("b"); heading.textContent = update.title;
      const description = window.document.createElement("p"); description.textContent = update.description;
      const meta = window.document.createElement("small"); meta.textContent = date(update.recordedAt) + " · " + (update.createdBy?.name || "Sanora team") + (update.customerVisible ? " · Published" : " · Internal");
      card.append(category, heading, description, meta);
      if (update.latitude != null && update.longitude != null) {
        const coords = window.document.createElement("a");
        const lat = Number(update.latitude), lon = Number(update.longitude);
        coords.href = "https://www.google.com/maps?q=" + encodeURIComponent(lat + "," + lon);
        coords.target = "_blank"; coords.rel = "noopener noreferrer"; coords.textContent = "View recorded location ↗";
        card.append(coords);
      }
      for (const photo of (update.documents || []).filter(doc => doc.contentType?.startsWith("image/"))) {
        try {
          const signed = await api("/documents/" + encodeURIComponent(photo.id) + "/download-url", { method: "POST", body: JSON.stringify({ inline: true }) });
          const img = window.document.createElement("img"); img.className = "site-photo"; img.src = signed.downloadUrl; img.alt = photo.originalName; img.loading = "lazy"; card.append(img);
        } catch { /* Expired or unavailable photo links do not break the diary. */ }
      }
      if (manager && !update.customerVisible) {
        const publish = window.document.createElement("button"); publish.type = "button"; publish.className = "task-action"; publish.textContent = "Publish to customer";
        publish.addEventListener("click", async () => {
          publish.disabled = true;
          try {
            const result = await api("/project-updates/" + encodeURIComponent(update.id) + "/customer-visibility", { method: "POST", body: JSON.stringify({ customerVisible: true }) });
            message("#dashboardMessage", result.message, "info"); await loadProject(activeProjectId);
          } catch (error) { message("#dashboardMessage", error.message, "error"); publish.disabled = false; }
        });
        card.append(publish);
      }
      container.append(card);
    }
  }
  function renderInspections(inspections) {
    const container = $("#inspectionList"); container.replaceChildren();
    if (!inspections?.length) return empty(container, currentUser?.role === "CUSTOMER" ? "No customer-visible inspections have been published yet." : "No inspections have been recorded for this project.");
    const editable = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SITE_ENGINEER", "FINANCE", "PROCUREMENT"].includes(currentUser?.role);
    inspections.forEach(inspection => {
      const card = window.document.createElement("article"); card.className = "inspection-card";
      const head = window.document.createElement("div"); head.className = "inspection-card-head";
      const titleWrap = window.document.createElement("div");
      const category = window.document.createElement("span"); category.className = "eyebrow"; category.textContent = titleCase(inspection.category) + " · " + date(inspection.scheduledAt);
      const title = window.document.createElement("b"); title.textContent = inspection.title;
      const status = window.document.createElement("span"); status.className = "inspection-status"; status.textContent = titleCase(inspection.status);
      titleWrap.append(category, title); head.append(titleWrap, status); card.append(head);
      if (inspection.description) { const desc = window.document.createElement("p"); desc.className = "inspection-description"; desc.textContent = inspection.description; card.append(desc); }
      const checks = window.document.createElement("div"); checks.className = "inspection-checks";
      inspection.checks.forEach(check => {
        const line = window.document.createElement("div"); line.className = "inspection-check";
        const name = window.document.createElement("span"); name.textContent = check.title + (check.isRequired ? " *" : "");
        const result = window.document.createElement("select"); result.dataset.checkId = check.id;
        [["PENDING","Pending"],["PASS","Pass"],["FAIL","Fail"],["NOT_APPLICABLE","N/A"]].forEach(([value,label]) => {
          const option = window.document.createElement("option"); option.value = value; option.textContent = label; result.append(option);
        });
        result.value = check.result; result.disabled = !editable || ["PASSED","CANCELLED"].includes(inspection.status);
        const note = window.document.createElement("input"); note.type = "text"; note.maxLength = 800; note.placeholder = "Check note (optional)"; note.value = check.notes || "";
        note.dataset.checkNote = check.id; note.disabled = result.disabled;
        line.append(name, result, note); checks.append(line);
      });
      card.append(checks);
      if (inspection.resultSummary) { const summary = window.document.createElement("p"); summary.className = "inspection-summary"; summary.textContent = "Result: " + inspection.resultSummary; card.append(summary); }
      if (inspection.correctiveAction) { const action = window.document.createElement("p"); action.className = "inspection-corrective"; action.textContent = "Corrective action: " + inspection.correctiveAction; card.append(action); }
      const meta = window.document.createElement("small"); meta.className = "inspection-meta";
      meta.textContent = "Created by " + (inspection.createdBy?.name || "Sanora team") + (inspection.inspectedBy?.name ? " · Inspected by " + inspection.inspectedBy.name : "") + (inspection.customerVisible ? " · Customer visible" : " · Internal");
      card.append(meta);
      if (editable && !["PASSED","CANCELLED"].includes(inspection.status)) {
        const summaryInput = window.document.createElement("textarea"); summaryInput.rows = 2; summaryInput.maxLength = 1500; summaryInput.placeholder = "Inspection result summary"; summaryInput.value = inspection.resultSummary || "";
        const actionInput = window.document.createElement("textarea"); actionInput.rows = 2; actionInput.maxLength = 1500; actionInput.placeholder = "Corrective action (required when failed)"; actionInput.value = inspection.correctiveAction || "";
        card.append(summaryInput, actionInput);
        const actions = window.document.createElement("div"); actions.className = "inspection-actions";
        const save = window.document.createElement("button"); save.type = "button"; save.className = "secondary-action"; save.textContent = "Save checklist";
        save.addEventListener("click", async () => {
          save.disabled = true;
          try {
            const values = [...checks.querySelectorAll("select[data-check-id]")].map(select => ({
              id: select.dataset.checkId, result: select.value,
              notes: checks.querySelector('[data-check-note="' + select.dataset.checkId + '"]').value || null
            }));
            const result = await api("/inspections/" + encodeURIComponent(inspection.id), { method: "PATCH", body: JSON.stringify({ checks: values }) });
            message("#inspectionMessage", result.message, "info"); await loadProject(activeProjectId);
          } catch (error) { message("#inspectionMessage", error.message, "error"); }
          finally { save.disabled = false; }
        });
        actions.append(save);
        const addAction = (label, statusValue) => {
          const button = window.document.createElement("button"); button.type = "button"; button.textContent = label;
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              const result = await api("/inspections/" + encodeURIComponent(inspection.id), { method: "PATCH", body: JSON.stringify({
                status: statusValue, resultSummary: summaryInput.value || undefined,
                correctiveAction: actionInput.value || undefined
              }) });
              message("#inspectionMessage", result.message, "info"); await loadProject(activeProjectId);
            } catch (error) { message("#inspectionMessage", error.message, "error"); }
            finally { button.disabled = false; }
          });
          actions.append(button);
        };
        if (inspection.status === "DRAFT") addAction("Schedule", "SCHEDULED");
        if (inspection.status === "SCHEDULED" || inspection.status === "FAILED") addAction("Start inspection", "IN_PROGRESS");
        if (inspection.status === "IN_PROGRESS") { addAction("Mark passed", "PASSED"); addAction("Mark failed", "FAILED"); }
        card.append(actions);
      }
      container.append(card);
    });
  }
  function renderProject(project, ledger, orders, labour, updates, scopeChanges, inspections, workPlan, financeQueue, statement) {
    const summary = ledger.summary || {};
    setText("#projectCode", project.code);
    setText("#projectName", project.name);
    setText("#projectDescription", project.description || "Project information and verified financial activity.");
    setText("#heroProjectName", project.name);
    setText("#projectLocation", project.location || "Location to be updated by the project team");
    setText("#heroProjectCode", project.code);
    setText("#projectStatus", titleCase(project.status));
    setText("#lastUpdated", date(project.updatedAt));
    setText("#approvedEstimate", statement?.estimate ? money(statement.estimate.total) : "Not yet approved");
    const variance = statement?.summary?.estimateVariance;
    setText("#estimateVariance", variance === null || variance === undefined ? "—" : money(Math.abs(Number(variance))));
    setText("#estimateVarianceLabel", variance === null || variance === undefined ? "No approved indicative estimate" : Number(variance) > 0 ? "Above indicative estimate" : "At or below indicative estimate");
    setText("#projectedFunds", money(summary.projectedAfterCommitments));
    setText("#fundsReceived", money(summary.fundsReceived));
    setText("#actualExpenses", money(summary.actualExpenses));
    setText("#availableFunds", money(summary.availableFunds));
    setText("#pendingCommitments", money(summary.pendingCommitments));
    renderTransactions(ledger.entries || []);
    renderOrders(orders.purchaseOrders || []);
    renderLabour(labour.labourRecords || []);
    renderSiteUpdates(updates.updates || []).catch(error => empty($("#siteUpdateList"), error.message));
    renderScopeChanges(scopeChanges.scopeChanges || []);
    renderInspections(inspections.inspections || []);
    renderEstimates(project.estimates || []);
    renderWorkPlan(workPlan);
    renderFinanceQueue(financeQueue || {});
    renderDocuments(project.id).catch(error => empty($("#projectDocuments"), error.message));
    if (currentUser?.role !== "BRANCH_PARTNER") renderTopUps(project.id).catch(error => empty($("#topUpHistory"), error.message));
    message("#dashboardMessage", ledger.note || "Account figures are calculated from posted ledger entries. Pending items remain separate.", "info");
  }
  async function loadProjects(preferredId) {
    const result = await api("/projects");
    projects = result.projects || [];
    const select = $("#projectSelect"); select.replaceChildren();
    if (!projects.length) {
      const option = document.createElement("option"); option.textContent = "No projects assigned"; option.value = ""; select.append(option);
      $("#heroProjectName").textContent = "No project assigned";
      ["#fundsReceived", "#actualExpenses", "#availableFunds", "#pendingCommitments"].forEach(id => setText(id, "—"));
      empty($("#transactions"), "Your project account will appear here when a project is assigned to your account.");
      empty($("#purchaseOrders"), "No project has been assigned.");
      empty($("#labourRecords"), "No project has been assigned.");
      empty($("#siteUpdateList"), "No project has been assigned.");
      empty($("#inspectionList"), "No project has been assigned.");
      empty($("#projectDocuments"), "No project has been assigned.");
      empty($("#milestoneList"), "No project has been assigned.");
      empty($("#taskList"), "No project has been assigned.");
      return;
    }
    projects.forEach(project => { const option = document.createElement("option"); option.value = project.id; option.textContent = project.name + " · " + project.code; select.append(option); });
    const selected = projects.find(p => p.id === preferredId) || projects[0];
    select.value = selected.id;
    await loadProject(selected.id);
  }
  async function loadProject(projectId) {
    if (!projectId) return;
    activeProjectId = projectId;
    message("#dashboardMessage", "Refreshing project information…", "info");
    const partnerReadOnly = currentUser?.role === "BRANCH_PARTNER";
    const projectPath = "/projects/" + encodeURIComponent(projectId);
    const [projectResult, ledger, orders, labour, updates, scopeChanges, inspections, workPlan, members, financeQueue, statementResult, vendorsResult, staffDirectory] = await Promise.all([
      api(projectPath),
      partnerReadOnly ? Promise.resolve({ summary: {}, entries: [], note: "Financial records are not included in the branch partner workspace." }) : api(projectPath + "/ledger"),
      partnerReadOnly ? Promise.resolve({ purchaseOrders: [] }) : api(projectPath + "/purchase-orders"),
      partnerReadOnly ? Promise.resolve({ labourRecords: [] }) : api(projectPath + "/labour"),
      api(projectPath + "/updates"),
      partnerReadOnly ? Promise.resolve({ scopeChanges: [] }) : api(projectPath + "/scope-changes"),
      api(projectPath + "/inspections"),
      api(projectPath + "/work-plan"),
      (["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SITE_ENGINEER"].includes(currentUser?.role) ? api(projectPath + "/members") : Promise.resolve({ members: [] })),
      (["SUPER_ADMIN", "DIRECTOR", "FINANCE"].includes(currentUser?.role) ? api(projectPath + "/finance-queue") : Promise.resolve({})),
      partnerReadOnly ? Promise.resolve({ statement: null }) : api(projectPath + "/statement"),
      (["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "PROCUREMENT"].includes(currentUser?.role) ? api("/vendors") : Promise.resolve({ vendors: [] })),
      (["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER"].includes(currentUser?.role) ? api("/staff") : Promise.resolve({ staff: [] }))
    ]);
    populatePlanningForms(members.members || [], workPlan.milestones || []);
    populateVendorSelect(vendorsResult.vendors || []);
    renderProjectTeam(members.members || [], staffDirectory.staff || []);
    renderProject(projectResult.project, ledger, orders, labour, updates, scopeChanges, inspections, workPlan, financeQueue, statementResult.statement);
  }
  async function loadCustomers() {
    const result = await api("/customers");
    const select = $("#projectCustomer"); select.replaceChildren();
    if (!result.customers?.length) {
      const option = window.document.createElement("option"); option.value = ""; option.textContent = "No activated customer accounts yet"; select.append(option);
      return;
    }
    result.customers.forEach(customer => {
      const option = window.document.createElement("option"); option.value = customer.id; option.textContent = customer.name + " · " + customer.email; select.append(option);
    });
  }
  async function updateLead(id, changes) {
    try {
      const result = await api("/leads/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(changes) });
      message("#opsMessage", result.message || "Enquiry updated.", "info");
      await loadLeads(); await loadOperationsSummary();
    } catch (error) { message("#opsMessage", error.message, "error"); }
  }
  async function loadLeads() {
    const result = await api("/leads");
    const container = $("#leadList"); container.replaceChildren();
    if (!result.leads?.length) return empty(container, "No website enquiries are waiting in your pipeline.");
    const statuses = ["NEW", "CONTACTED", "QUALIFIED", "SITE_VISIT", "PROPOSAL", "CONVERTED", "LOST"];
    result.leads.forEach(lead => {
      const card = window.document.createElement("article"); card.className = "lead-card";
      const header = window.document.createElement("div"); header.className = "lead-card-head";
      const title = window.document.createElement("b"); title.textContent = lead.name;
      const partnerReadOnly = currentUser?.role === "BRANCH_PARTNER";
      const status = window.document.createElement(partnerReadOnly ? "span" : "select"); status.className = "lead-status";
      if (partnerReadOnly) status.textContent = titleCase(lead.status);
      else {
        statuses.forEach(value => { const option = window.document.createElement("option"); option.value = value; option.textContent = titleCase(value); status.append(option); });
        status.value = lead.status;
        status.addEventListener("change", () => updateLead(lead.id, { status: status.value }));
      }
      header.append(title, status);
      const contact = window.document.createElement("div"); contact.className = "lead-contact";
      const phone = window.document.createElement("a"); phone.href = "tel:" + lead.phone; phone.textContent = lead.phone; contact.append(phone);
      if (lead.email) { const email = window.document.createElement("a"); email.href = "mailto:" + lead.email; email.textContent = lead.email; contact.append(email); }
      const interest = window.document.createElement("small"); interest.textContent = lead.interest + " · " + date(lead.createdAt) + (lead.assignedTo?.name ? " · Assigned to " + lead.assignedTo.name : " · Unassigned");
      const messageNode = window.document.createElement("p"); messageNode.textContent = lead.message || "No additional project details supplied.";
      card.append(header, contact, interest, messageNode);
      if (!partnerReadOnly && !lead.assignedToId) {
        const assign = window.document.createElement("button"); assign.type = "button"; assign.className = "task-action"; assign.textContent = "Assign to me";
        assign.addEventListener("click", () => updateLead(lead.id, { assignedToId: currentUser.id }));
        card.append(assign);
      }
      container.append(card);
    });
  }
  async function loadNotifications() {
    const result = await api("/notifications");
    const count = Number(result.unreadCount || 0);
    const countNode = $("#notificationCount"); countNode.textContent = count > 99 ? "99+" : String(count); countNode.hidden = count === 0;
    const container = $("#notificationList"); container.replaceChildren();
    if (!result.notifications?.length) return empty(container, "You're all caught up. New assignments and project updates will appear here.");
    result.notifications.forEach(notification => {
      const item = window.document.createElement("article"); item.className = "notification-item" + (notification.readAt ? "" : " unread");
      const heading = window.document.createElement("b"); heading.textContent = notification.title;
      const body = window.document.createElement("p"); body.textContent = notification.message;
      const meta = window.document.createElement("small"); meta.textContent = [notification.project?.code, date(notification.createdAt)].filter(Boolean).join(" · ");
      item.append(heading, body, meta);
      const action = window.document.createElement("button"); action.type = "button"; action.textContent = notification.projectId ? "Open project" : notification.entityType === "Lead" ? "Open enquiry" : notification.readAt ? "Read" : "Mark read";
      action.addEventListener("click", async () => {
        try {
          if (!notification.readAt) await api("/notifications/" + encodeURIComponent(notification.id) + "/read", { method: "POST", body: "{}" });
          if (notification.projectId) {
            $("#notificationPanel").hidden = true; $("#notificationButton").setAttribute("aria-expanded", "false");
            $("#projectSelect").value = notification.projectId; await loadProject(notification.projectId);
            $("#overview").scrollIntoView({ behavior: "smooth", block: "start" });
          } else if (notification.entityType === "Lead") {
            $("#notificationPanel").hidden = true; $("#notificationButton").setAttribute("aria-expanded", "false");
            await loadLeads(); $("#leadInbox").scrollIntoView({ behavior: "smooth", block: "start" });
          } else await loadNotifications();
        } catch (error) { message("#dashboardMessage", error.message, "error"); }
      });
      item.append(action); container.append(item);
    });
  }
  async function loadOperationsSummary() {
    const result = await api("/operations/summary");
    const metrics = [
      ["Active projects", result.summary.activeProjects],
      ["Pending top-ups", result.summary.pendingTopUps],
      ["Expense reviews", result.summary.pendingExpenseReviews],
      ["PO approvals", result.summary.purchaseOrdersAwaitingApproval],
      ["Labour approvals", result.summary.labourRecordsAwaitingApproval],
      ["Blocked tasks", result.summary.blockedTasks],
      ["Overdue tasks", result.summary.overdueTasks],
      ["Total projects", result.summary.totalProjects],
      ["New enquiries", result.summary.newLeads]
    ];
    const container = $("#opsMetrics"); container.replaceChildren();
    metrics.forEach(([label, value]) => {
      const card = window.document.createElement("article"); card.className = "ops-metric";
      const name = window.document.createElement("small"); name.textContent = label;
      const number = window.document.createElement("strong"); number.textContent = String(value ?? 0);
      card.append(name, number); container.append(card);
    });
    const recent = $("#opsRecentProjects"); recent.replaceChildren();
    if (!result.recentProjects?.length) return empty(recent, "No projects are assigned to this account yet.");
    result.recentProjects.forEach(project => {
      const item = window.document.createElement("article"); item.className = "ops-project";
      const details = window.document.createElement("div");
      const name = window.document.createElement("b"); name.textContent = project.name;
      const meta = window.document.createElement("small"); meta.textContent = project.code + " · " + titleCase(project.status) + (project.location ? " · " + project.location : "");
      details.append(name, meta);
      const open = window.document.createElement("button"); open.type = "button"; open.textContent = "Open project";
      open.addEventListener("click", async () => {
        const select = $("#projectSelect"); select.value = project.id;
        await loadProject(project.id).catch(error => message("#dashboardMessage", error.message, "error"));
        $("#overview").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      item.append(details, open); recent.append(item);
    });
    message("#opsMessage", "Showing " + result.summary.totalProjects + " projects available to your account.", "info");
  }

  const receptionCopy = {
    PROPERTY_BUY: { title: "Explore properties with Sanora Spaces", body: "Thank you for your interest in Sanora Spaces. We can help you explore available plots and properties, understand the location and documentation, and arrange a discussion or site visit. Reply to this message with your preferred location, budget range and requirements so our team can assist you." },
    PROPERTY_SELL: { title: "Property selling assistance | Sanora Spaces", body: "Thank you for contacting Sanora Spaces. Our team can understand your property details and connect with you regarding the selling process. Please share the property location, type, approximate area and your preferred contact time so we can take this forward." },
    CONSTRUCTION: { title: "Construction solutions | Sanora Spaces", body: "Thank you for considering Sanora Spaces. We support PEB structures, factory sheds, warehouses, farm villas and related construction requirements. Share your project location, approximate dimensions, intended use and timeline so our team can arrange an initial discussion. Estimates are indicative and final material and labour costs are based on actual project requirements." },
    GENERAL_INTRO: { title: "Welcome to Sanora Spaces", body: "Thank you for your interest in Sanora Spaces. We work across property, PEB and industrial structures, farm villas and construction support. Our team would be happy to understand what you are looking for and guide you to the right service. Reply with your requirement and preferred contact time." }
  };
  function updateReceptionPreview() {
    const copy = receptionCopy[$("#receptionCategory").value] || receptionCopy.GENERAL_INTRO;
    setText("#receptionPreviewTitle", copy.title);
    setText("#receptionPreviewBody", copy.body);
  }
  async function loadReceptionHistory() {
    const result = await api("/reception/messages");
    const container = $("#receptionHistory"); container.replaceChildren();
    if (!result.messages?.length) return empty(container, "No messages have been sent from the reception desk yet.");
    result.messages.forEach(item => {
      const line = document.createElement("div"); line.className = "transaction";
      const icon = document.createElement("span"); icon.className = "tx-icon" + (item.status === "SENT" ? " income" : ""); icon.textContent = item.status === "SENT" ? "✓" : "!";
      const info = document.createElement("div"); const heading = document.createElement("b"); heading.textContent = item.recipient + " · " + titleCase(item.category);
      const detail = document.createElement("small"); detail.textContent = item.channel + " · " + date(item.createdAt) + " · " + (item.actor?.name || "Staff");
      info.append(heading, detail); const status = document.createElement("strong"); status.textContent = item.status === "SENT" ? "Accepted" : "Failed"; status.className = item.status === "SENT" ? "positive" : "";
      line.append(icon, info, status);
      if (item.errorMessage) { const error = document.createElement("small"); error.textContent = item.errorMessage; error.style.flexBasis = "100%"; line.append(error); }
      container.append(line);
    });
  }
  async function sendReceptionMessage(channel) {
    const recipient = channel === "EMAIL" ? $("#receptionEmail").value.trim() : $("#receptionPhone").value.trim();
    if (!$("#receptionConsent").checked) return message("#receptionMessage", "Please confirm the customer agreed to receive this message on the selected channel.", "error");
    if (!recipient) return message("#receptionMessage", channel === "EMAIL" ? "Enter the customer's email address." : "Enter the WhatsApp number with country code.", "error");
    const button = channel === "EMAIL" ? $("#sendReceptionEmail") : $("#sendReceptionWhatsApp");
    button.disabled = true; const oldText = button.textContent; button.textContent = "Sending…";
    try {
      const result = await api("/reception/messages", { method: "POST", body: JSON.stringify({
        channel, category: $("#receptionCategory").value, recipient,
        recipientName: $("#receptionName").value.trim(), consentConfirmed: $("#receptionConsent").checked
      }) });
      message("#receptionMessage", result.message || "Message sent.", "info");
      await loadReceptionHistory();
    } catch (error) {
      message("#receptionMessage", error.message, "error");
      await loadReceptionHistory().catch(() => undefined);
    } finally { button.disabled = false; button.textContent = oldText; }
  }
  $("#receptionCategory").addEventListener("change", updateReceptionPreview);
  $("#sendReceptionEmail").addEventListener("click", () => sendReceptionMessage("EMAIL"));
  $("#sendReceptionWhatsApp").addEventListener("click", () => sendReceptionMessage("WHATSAPP"));
  $("#refreshReceptionHistory").addEventListener("click", () => loadReceptionHistory().catch(error => message("#receptionMessage", error.message, "error")));
  async function loadProperties() {
    const result = await api("/properties");
    renderProperties(result.properties || []);
  }
  function propertyActionButton(label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-action";
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }
  function renderProperties(properties) {
    const container = $("#propertyList");
    container.replaceChildren();
    setText("#propertyCount", properties.length + " OFFERINGS");
    const adminRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS"].includes(currentUser?.role);
    const draftOfferings = properties.filter(property => ["DRAFT", "REJECTED"].includes(property.status));
    const offeringSelect = $("#propertyUnitOffering");
    offeringSelect.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select draft offering";
    offeringSelect.append(placeholder);
    draftOfferings.forEach(property => {
      const option = document.createElement("option");
      option.value = property.id;
      option.textContent = property.code + " · " + property.name;
      offeringSelect.append(option);
    });
    $("#propertyUnitForm").hidden = !adminRole || draftOfferings.length === 0;
    syncSchemeOfferingOptions(properties);
    if (!properties.length) return empty(container, currentUser?.role === "CUSTOMER" ? "No published property offerings are available right now." : "No property offerings have been created yet.");
    properties.forEach(property => {
      const card = document.createElement("article");
      card.className = "property-card";
      const head = document.createElement("div");
      head.className = "property-card-head";
      const title = document.createElement("h4");
      title.textContent = property.name;
      const status = document.createElement("span");
      status.className = "property-status";
      status.dataset.status = property.status;
      status.textContent = titleCase(property.status);
      head.append(title, status);
      const meta = document.createElement("p");
      meta.className = "property-meta";
      meta.textContent = [property.code, titleCase(property.category), property.locality, property.city, property.state].filter(Boolean).join(" · ");
      card.append(head, meta);
      if (property.description) {
        const description = document.createElement("p");
        description.className = "property-description";
        description.textContent = property.description;
        card.append(description);
      }
      const units = property.units || [];
      const availableCount = units.filter(unit => unit.status === "AVAILABLE").length;
      const summary = document.createElement("p");
      summary.className = "property-unit-summary";
      summary.textContent = units.length + " unit(s) listed · " + availableCount + " available";
      card.append(summary);
      if (units.length) {
        const unitList = document.createElement("div");
        unitList.className = "property-unit-list";
        units.forEach(unit => {
          const item = document.createElement("div");
          item.className = "property-unit-row";
          const details = document.createElement("span");
          details.textContent = unit.unitNumber + (unit.area ? " · " + Number(unit.area).toLocaleString("en-IN") + " " + titleCase(unit.areaUnit) : "") + (unit.facing ? " · " + unit.facing + " facing" : "");
          const price = document.createElement("strong");
          price.textContent = unit.askingPrice === null || unit.askingPrice === undefined ? "Price on request" : money(unit.askingPrice);
          const unitStatus = document.createElement("small");
          unitStatus.textContent = titleCase(unit.status);
          item.append(details, price, unitStatus);
          if (adminRole && property.status === "PUBLISHED") {
            const nextStatuses = {
              AVAILABLE: ["RESERVED", "BLOCKED", "WITHDRAWN"],
              RESERVED: ["AVAILABLE", "BOOKED", "BLOCKED"],
              BOOKED: ["AVAILABLE", "SOLD"],
              BLOCKED: ["AVAILABLE", "WITHDRAWN"],
              SOLD: [],
              WITHDRAWN: []
            };
            const allowed = nextStatuses[unit.status] || [];
            if (allowed.length) {
              const statusForm = document.createElement("form");
              statusForm.className = "property-unit-status-form";
              const statusLabel = document.createElement("label");
              statusLabel.htmlFor = "property-unit-status-" + unit.id;
              statusLabel.textContent = "New status";
              const statusSelect = document.createElement("select");
              statusSelect.id = statusLabel.htmlFor;
              statusSelect.name = "status";
              allowed.forEach(nextStatus => {
                const option = document.createElement("option");
                option.value = nextStatus;
                option.textContent = titleCase(nextStatus);
                statusSelect.append(option);
              });
              const reasonLabel = document.createElement("label");
              reasonLabel.htmlFor = "property-unit-reason-" + unit.id;
              reasonLabel.textContent = "Reason";
              const reasonInput = document.createElement("input");
              reasonInput.id = reasonLabel.htmlFor;
              reasonInput.name = "reason";
              reasonInput.required = true;
              reasonInput.minLength = 3;
              reasonInput.maxLength = 500;
              reasonInput.placeholder = "Enter the reason for this status change";
              const updateButton = document.createElement("button");
              updateButton.type = "submit";
              updateButton.textContent = "Update status";
              statusForm.append(statusLabel, statusSelect, reasonLabel, reasonInput, updateButton);
              statusForm.addEventListener("submit", async event => {
                event.preventDefault();
                const values = new FormData(statusForm);
                updateButton.disabled = true;
                updateButton.textContent = "Updating…";
                try {
                  const result = await api("/property-units/" + encodeURIComponent(unit.id) + "/status", {
                    method: "POST",
                    body: JSON.stringify({ status: values.get("status"), reason: values.get("reason") })
                  });
                  message("#propertyMessage", result.message || "Property unit status updated.", "info");
                  await loadProperties();
                } catch (error) {
                  message("#propertyMessage", error.message, "error");
                  updateButton.disabled = false;
                  updateButton.textContent = "Update status";
                }
              });
              item.append(statusForm);
            }
          }
          unitList.append(item);
        });
        card.append(unitList);
      }
      const actions = document.createElement("div");
      actions.className = "property-actions";
      if (adminRole && ["DRAFT", "REJECTED"].includes(property.status)) actions.append(propertyActionButton("Submit for review", () => propertyAction(property.id, "submit")));
      if (["SUPER_ADMIN", "DIRECTOR"].includes(currentUser?.role) && property.status === "IN_REVIEW") {
        actions.append(propertyActionButton("Approve offering", () => reviewProperty(property.id)));
        const rejectForm = document.createElement("form");
        rejectForm.className = "property-reject-form";
        const rejectLabel = document.createElement("label");
        rejectLabel.htmlFor = "property-rejection-" + property.id;
        rejectLabel.textContent = "Reason to return";
        const rejectNotes = document.createElement("textarea");
        rejectNotes.id = rejectLabel.htmlFor;
        rejectNotes.name = "notes";
        rejectNotes.required = true;
        rejectNotes.minLength = 3;
        rejectNotes.maxLength = 1000;
        rejectNotes.rows = 2;
        rejectNotes.placeholder = "Explain what needs to be corrected";
        const rejectButton = document.createElement("button");
        rejectButton.type = "submit";
        rejectButton.textContent = "Return for correction";
        rejectForm.append(rejectLabel, rejectNotes, rejectButton);
        rejectForm.addEventListener("submit", async event => {
          event.preventDefault();
          rejectButton.disabled = true;
          rejectButton.textContent = "Submitting…";
          try {
            const result = await api("/properties/" + encodeURIComponent(property.id) + "/review", {
              method: "POST", body: JSON.stringify({ decision: "REJECT", notes: rejectNotes.value.trim() })
            });
            message("#propertyMessage", result.message || "Property offering returned for correction.", "info");
            await loadProperties();
          } catch (error) {
            message("#propertyMessage", error.message, "error");
            rejectButton.disabled = false;
            rejectButton.textContent = "Return for correction";
          }
        });
        actions.append(rejectForm);
      }
      if (["SUPER_ADMIN", "DIRECTOR"].includes(currentUser?.role) && property.status === "APPROVED") actions.append(propertyActionButton("Publish offering", () => propertyAction(property.id, "publish")));
      if (actions.childElementCount) card.append(actions);
      container.append(card);
    });
  }
  async function propertyAction(propertyId, action) {
    try {
      const result = await api("/properties/" + encodeURIComponent(propertyId) + "/" + action, { method: "POST", body: "{}" });
      message("#propertyMessage", result.message || "Property offering updated.", "info");
      if (propertyReadRole) await loadProperties();
      if (propertyReadRole) await loadPropertySchemes();
    } catch (error) { message("#propertyMessage", error.message, "error"); }
  }
  async function reviewProperty(propertyId) {
    try {
      const result = await api("/properties/" + encodeURIComponent(propertyId) + "/review", {
        method: "POST", body: JSON.stringify({ decision: "APPROVE" })
      });
      message("#propertyMessage", result.message || "Property offering approved.", "info");
      await loadProperties();
    } catch (error) { message("#propertyMessage", error.message, "error"); }
  }
  function schemeLineField(row, labelText, name, type, options) {
    const wrapper = document.createElement("div");
    wrapper.className = "scheme-line-field";
    const inputId = "scheme-line-" + crypto.randomUUID() + "-" + name;
    const label = document.createElement("label");
    label.htmlFor = inputId;
    label.textContent = labelText;
    let input;
    if (options) {
      input = document.createElement("select");
      options.forEach(optionValue => {
        const option = document.createElement("option");
        option.value = optionValue;
        option.textContent = titleCase(optionValue);
        input.append(option);
      });
    } else {
      input = document.createElement("input");
      input.type = type;
      if (type === "number") { input.min = "0"; input.step = "0.01"; }
    }
    input.id = inputId;
    input.dataset.field = name;
    wrapper.append(label, input);
    row.append(wrapper);
    return input;
  }
  function addSchemeLine(initial = {}) {
    const container = $("#propertySchemeLines");
    const row = document.createElement("div");
    row.className = "scheme-line-row";
    const lineLabel = schemeLineField(row, "Line label", "label", "text");
    lineLabel.required = true;
    const lineType = schemeLineField(row, "Payment type", "lineType", "select", ["RECURRING", "LUMP_SUM"]);
    lineType.required = true;
    const frequency = schemeLineField(row, "Frequency", "frequency", "select", ["MONTHLY", "WEEKLY", "QUARTERLY", "HALF_YEARLY", "YEARLY", "ONCE"]);
    frequency.required = true;
    const count = schemeLineField(row, "Number of instalments", "installmentCount", "number");
    count.min = "1"; count.max = "120"; count.step = "1"; count.value = "12"; count.required = true;
    const offset = schemeLineField(row, "Starts after (days)", "dueOffsetDays", "number");
    offset.max = "3650"; offset.step = "1"; offset.value = "30";
    const fixed = schemeLineField(row, "Fixed amount per instalment (₹)", "fixedAmount", "number");
    fixed.min = "0.01"; fixed.required = true;
    const flexible = document.createElement("div");
    flexible.className = "scheme-flexible-fields";
    const minInput = schemeLineField(flexible, "Minimum contribution (₹)", "minimumAmount", "number");
    minInput.min = "0.01"; minInput.required = true;
    const suggestedInput = schemeLineField(flexible, "Suggested contribution (₹)", "suggestedAmount", "number");
    suggestedInput.min = "0.01";
    const maxInput = schemeLineField(flexible, "Maximum contribution (₹)", "maximumAmount", "number");
    maxInput.min = "0.01";
    lineLabel.value = initial.label || "";
    lineType.value = initial.lineType || "RECURRING";
    frequency.value = initial.frequency || "MONTHLY";
    count.value = String(initial.installmentCount ?? 12);
    offset.value = String(initial.dueOffsetDays ?? 30);
    fixed.value = initial.fixedAmount === null || initial.fixedAmount === undefined ? "" : String(initial.fixedAmount);
    minInput.value = initial.minimumAmount === null || initial.minimumAmount === undefined ? "" : String(initial.minimumAmount);
    suggestedInput.value = initial.suggestedAmount === null || initial.suggestedAmount === undefined ? "" : String(initial.suggestedAmount);
    maxInput.value = initial.maximumAmount === null || initial.maximumAmount === undefined ? "" : String(initial.maximumAmount);
    row.append(flexible);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-scheme-line";
    remove.textContent = "Remove line";
    remove.addEventListener("click", () => row.remove());
    row.append(remove);
    const sync = () => {
      const isLump = lineType.value === "LUMP_SUM";
      if (isLump) { frequency.value = "ONCE"; count.value = "1"; }
      else {
        if (frequency.value === "ONCE") frequency.value = "MONTHLY";
      }
      frequency.disabled = isLump;
      count.disabled = isLump;
      const fixedMode = $("#propertySchemePlanType").value === "FIXED";
      fixed.closest(".scheme-line-field").hidden = !fixedMode;
      fixed.required = fixedMode;
      minInput.required = !fixedMode;
      flexible.hidden = fixedMode;
    };
    lineType.addEventListener("change", sync);
    $("#propertySchemePlanType").addEventListener("change", sync);
    container.append(row);
    sync();
  }
  function syncSchemeOfferingOptions(properties) {
    const select = $("#propertySchemeOffering");
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select approved offering";
    select.append(placeholder);
    properties.filter(property => ["APPROVED", "PUBLISHED"].includes(property.status)).forEach(property => {
      const option = document.createElement("option");
      option.value = property.id;
      option.textContent = property.code + " · " + property.name;
      select.append(option);
    });
    $("#propertySchemeCreateForm").hidden = !["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS"].includes(currentUser?.role) || select.options.length <= 1;
  }
  async function loadPropertySchemes() {
    const result = await api("/property-schemes");
    renderPropertySchemes(result.schemes || []);
  }
  function renderPropertySchemes(schemes) {
    const container = $("#propertySchemeList");
    container.replaceChildren();
    setText("#propertySchemeCount", schemes.length + " PLANS");
    if (!schemes.length) return empty(container, currentUser?.role === "CUSTOMER" ? "No published payment plans are available right now." : "No property payment plans have been configured yet.");
    const reviewerRole = ["SUPER_ADMIN", "DIRECTOR"].includes(currentUser?.role);
    const adminRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS"].includes(currentUser?.role);
    schemes.forEach(scheme => {
      const card = document.createElement("article");
      card.className = "property-card";
      const head = document.createElement("div");
      head.className = "property-card-head";
      const title = document.createElement("h4");
      title.textContent = scheme.name;
      const status = document.createElement("span");
      status.className = "property-status";
      status.dataset.status = scheme.status;
      status.textContent = titleCase(scheme.status);
      head.append(title, status);
      const meta = document.createElement("p");
      meta.className = "property-meta";
      meta.textContent = [scheme.code, scheme.offering?.name, scheme.offering?.city, titleCase(scheme.planType)].filter(Boolean).join(" · ");
      const total = document.createElement("p");
      total.className = "property-unit-summary";
      total.textContent = "Total property price: " + money(scheme.totalPrice);
      card.append(head, meta, total);
      if (scheme.description) {
        const description = document.createElement("p");
        description.className = "property-description";
        description.textContent = scheme.description;
        card.append(description);
      }
      const lines = document.createElement("div");
      lines.className = "scheme-published-lines";
      (scheme.lines || []).forEach(line => {
        const item = document.createElement("div");
        item.className = "scheme-published-line";
        const label = document.createElement("strong");
        label.textContent = line.sequence + ". " + line.label;
        const detail = document.createElement("span");
        const amount = scheme.planType === "FIXED"
          ? money(line.fixedAmount) + " each"
          : "Min " + money(line.minimumAmount) + (line.suggestedAmount ? " · Suggested " + money(line.suggestedAmount) : "") + (line.maximumAmount ? " · Max " + money(line.maximumAmount) : "");
        detail.textContent = titleCase(line.lineType) + " · " + titleCase(line.frequency) + " · " + line.installmentCount + " instalment(s) · " + amount;
        item.append(label, detail);
        lines.append(item);
      });
      card.append(lines);
      const actions = document.createElement("div");
      actions.className = "property-actions";
      if (adminRole && ["DRAFT", "REJECTED"].includes(scheme.status)) {
        actions.append(propertyActionButton("Edit plan", () => editPropertyScheme(scheme)));
        actions.append(propertySchemeActionButton("Submit for review", scheme.id, "submit"));
      }
      if (reviewerRole && scheme.status === "IN_REVIEW") {
        actions.append(propertySchemeReviewButton(scheme.id, "APPROVE"));
        actions.append(propertySchemeRejectForm(scheme.id));
      }
      if (reviewerRole && scheme.status === "APPROVED") actions.append(propertySchemeActionButton("Publish payment plan", scheme.id, "publish"));
      if (actions.childElementCount) card.append(actions);
      container.append(card);
    });
  }
  function editPropertyScheme(scheme) {
    const form = $("#propertySchemeCreateForm");
    form.dataset.editId = scheme.id;
    $("#propertySchemeOffering").value = scheme.offeringId;
    $("#propertySchemeOffering").disabled = true;
    $("#propertySchemeCode").value = scheme.code;
    $("#propertySchemeCode").disabled = true;
    $("#propertySchemeName").value = scheme.name;
    $("#propertySchemePlanType").value = scheme.planType;
    $("#propertySchemeTotalPrice").value = scheme.totalPrice;
    $("#propertySchemeDescription").value = scheme.description || "";
    $("#propertySchemeLines").replaceChildren();
    scheme.lines.forEach(line => addSchemeLine(line));
    $("#propertySchemeSubmit").textContent = "Update scheme draft";
    form.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function propertySchemeActionButton(label, schemeId, action) {
    return propertyActionButton(label, async () => {
      try {
        const result = await api("/property-schemes/" + encodeURIComponent(schemeId) + "/" + action, { method: "POST", body: "{}" });
        message("#propertySchemeMessage", result.message || "Payment plan updated.", "info");
        await loadPropertySchemes();
      } catch (error) { message("#propertySchemeMessage", error.message, "error"); }
    });
  }
  function propertySchemeReviewButton(schemeId, decision) {
    return propertyActionButton("Approve plan", async () => {
      try {
        const result = await api("/property-schemes/" + encodeURIComponent(schemeId) + "/review", {
          method: "POST", body: JSON.stringify({ decision })
        });
        message("#propertySchemeMessage", result.message || "Payment plan approved.", "info");
        await loadPropertySchemes();
      } catch (error) { message("#propertySchemeMessage", error.message, "error"); }
    });
  }
  function propertySchemeRejectForm(schemeId) {
    const form = document.createElement("form");
    form.className = "property-reject-form";
    const label = document.createElement("label");
    label.htmlFor = "property-scheme-rejection-" + schemeId;
    label.textContent = "Reason to return";
    const notes = document.createElement("textarea");
    notes.id = label.htmlFor;
    notes.name = "notes";
    notes.required = true;
    notes.minLength = 3;
    notes.maxLength = 1000;
    notes.rows = 2;
    notes.placeholder = "Explain what needs to be corrected";
    const button = document.createElement("button");
    button.type = "submit";
    button.textContent = "Return plan for correction";
    form.append(label, notes, button);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      button.disabled = true;
      button.textContent = "Submitting…";
      try {
        const result = await api("/property-schemes/" + encodeURIComponent(schemeId) + "/review", {
          method: "POST", body: JSON.stringify({ decision: "REJECT", notes: notes.value.trim() })
        });
        message("#propertySchemeMessage", result.message || "Payment plan returned for correction.", "info");
        await loadPropertySchemes();
      } catch (error) {
        message("#propertySchemeMessage", error.message, "error");
        button.disabled = false;
        button.textContent = "Return plan for correction";
      }
    });
    return form;
  }

  const isBranchAdmin = () => ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS"].includes(currentUser?.role);
  const isBranchReader = () => ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "FINANCE", "AUDITOR", "BRANCH_MANAGER", "BRANCH_PARTNER"].includes(currentUser?.role);
  function setOptions(select, items, placeholder, labelFor) {
    select.replaceChildren();
    const first = window.document.createElement("option"); first.value = ""; first.textContent = placeholder; select.append(first);
    for (const item of items) {
      const option = window.document.createElement("option"); option.value = item.id; option.textContent = labelFor(item); select.append(option);
    }
  }
  function renderBranchRecords(container, records, kind) {
    container.replaceChildren();
    if (!records?.length) return empty(container, kind === "agreement" ? "No partner agreements for this branch." : "No share rules have been configured for this branch.");
    records.forEach(record => {
      const card = window.document.createElement("article"); card.className = "branch-record";
      const heading = window.document.createElement("b");
      const detail = window.document.createElement("p");
      const status = window.document.createElement("span"); status.className = "live-label"; status.textContent = titleCase(record.status);
      if (kind === "agreement") {
        heading.textContent = record.partner?.name || "Branch partner";
        detail.textContent = [record.agreementReference, "Weight " + (record.participationWeightBps / 100).toFixed(2) + "%", record.participationRole, "Starts " + date(record.startDate), record.endDate ? "Ends " + date(record.endDate) : "No end date"].filter(Boolean).join(" · ");
      } else {
        heading.textContent = titleCase(record.businessType) + " · v" + record.version + " · " + (Number(record.rateBasisPoints) / 100).toFixed(2) + "%";
        detail.textContent = [titleCase(record.calculationBase), titleCase(record.allocationMethod), record.previewedAt ? (record.previewSnapshot?.allocationValid ? "Preview ready" : "Preview needs correction") : "Preview required", "From " + date(record.effectiveFrom), record.effectiveTo ? "To " + date(record.effectiveTo) : "Open-ended", record.notes].filter(Boolean).join(" · ");
      }
      card.append(heading, status, detail);
      if (isBranchAdmin() && kind === "rule" && record.status === "DRAFT") {
        const previewButton = window.document.createElement("button"); previewButton.type = "button"; previewButton.className = "secondary-action"; previewButton.textContent = record.previewedAt ? "Refresh preview" : "Generate preview";
        previewButton.addEventListener("click", async () => {
          previewButton.disabled = true;
          try {
            const result = await api("/branch-share-rules/" + encodeURIComponent(record.id) + "/preview", { method: "POST", body: JSON.stringify({ baseAmount: 100000 }) });
            message("#branchMessage", "Worked preview: eligible base ₹" + result.preview.eligibleBase + " · total share ₹" + result.preview.totalShare + (result.preview.allocationValid ? "" : " · partner weights need correction"), result.preview.allocationValid ? "info" : "error");
            await loadBranchDetail();
          } catch (error) { message("#branchMessage", error.message, "error"); previewButton.disabled = false; }
        });
        card.append(previewButton);
      }
      const canApprove = kind === "agreement"
        ? record.status === "DRAFT"
        : record.status === "DRAFT" && record.previewedAt && record.previewSnapshot?.allocationValid;
      if (isBranchAdmin() && canApprove && record.createdBy?.id !== currentUser?.id) {
        const approve = window.document.createElement("button"); approve.type = "button"; approve.className = "secondary-action"; approve.textContent = kind === "agreement" ? "Approve agreement" : "Approve share rule";
        approve.addEventListener("click", async () => {
          approve.disabled = true;
          try {
            await api(kind === "agreement" ? "/branch-partner-agreements/" + encodeURIComponent(record.id) + "/approve" : "/branch-share-rules/" + encodeURIComponent(record.id) + "/approve", { method: "POST", body: "{}" });
            message("#branchMessage", kind === "agreement" ? "Partner agreement approved." : "Share rule approved.", "info");
            await loadBranchDetail();
          } catch (error) { message("#branchMessage", error.message, "error"); approve.disabled = false; }
        });
        card.append(approve);
      }
      const lifecyclePath = kind === "agreement" ? "/branch-partner-agreements/" + encodeURIComponent(record.id) : "/branch-share-rules/" + encodeURIComponent(record.id);
      const canSuspend = kind === "agreement" && record.status === "ACTIVE";
      const canTerminate = kind === "agreement" && ["ACTIVE", "SUSPENDED"].includes(record.status);
      const canRetire = kind === "rule" && record.status === "APPROVED";
      if (isBranchAdmin() && (canSuspend || canTerminate || canRetire) && record.createdBy?.id !== currentUser?.id) {
        const reason = window.document.createElement("input"); reason.type = "text"; reason.minLength = 10; reason.maxLength = 1000; reason.placeholder = "Reason (at least 10 characters)"; reason.setAttribute("aria-label", "Reason for changing " + kind + " status");
        card.append(reason);
        for (const action of [
          ...(canSuspend ? [{ label: "Suspend", suffix: "/suspend" }] : []),
          ...(canTerminate ? [{ label: "Terminate", suffix: "/terminate" }] : []),
          ...(canRetire ? [{ label: "Retire rule", suffix: "/retire" }] : [])
        ]) {
          const button = window.document.createElement("button"); button.type = "button"; button.className = "secondary-action"; button.textContent = action.label;
          button.addEventListener("click", async () => {
            if (reason.value.trim().length < 10) return message("#branchMessage", "Enter a reason of at least 10 characters.", "error");
            button.disabled = true;
            try {
              await api(lifecyclePath + action.suffix, { method: "POST", body: JSON.stringify({ reason: reason.value.trim() }) });
              message("#branchMessage", action.label + " completed.", "info"); await loadBranchDetail();
            } catch (error) { message("#branchMessage", error.message, "error"); button.disabled = false; }
          });
          card.append(button);
        }
      }
      container.append(card);
    });
  }
  function refreshBranchAttributionOptions() {
    const type = $("#branchAttributionType").value;
    const records = type === "PROJECT" ? branchAttributionCandidates.projects : branchAttributionCandidates.leads;
    const select = $("#branchAttributionSource"); select.replaceChildren();
    const placeholder = document.createElement("option"); placeholder.value = "";
    placeholder.textContent = records.length ? "Select an unallocated record" : "No unallocated " + (type === "PROJECT" ? "projects" : "enquiries");
    select.append(placeholder);
    records.forEach(record => {
      const option = document.createElement("option"); option.value = record.id;
      option.textContent = (record.code ? record.code + " · " : "") + record.name + " · " + titleCase(record.status);
      select.append(option);
    });
    select.disabled = records.length === 0;
  }
  function renderBranchAttributions(container, records) {
    container.replaceChildren();
    if (!records?.length) return empty(container, "No projects or leads have been attributed to this branch.");
    records.forEach(record => {
      const card = window.document.createElement("article"); card.className = "branch-record";
      const heading = window.document.createElement("b");
      const source = record.source;
      heading.textContent = source?.name || source?.code || (record.sourceType === "PROJECT" ? "Project record" : "Lead record");
      const status = window.document.createElement("span"); status.className = "live-label"; status.textContent = titleCase(record.sourceType);
      const detail = window.document.createElement("p");
      detail.textContent = [
        source?.code,
        source?.interest ? titleCase(source.interest) : "",
        source?.status ? titleCase(source.status) : "",
        "Attributed " + date(record.createdAt),
        record.assignedBy?.name ? "By " + record.assignedBy.name : ""
      ].filter(Boolean).join(" · ");
      card.append(heading, status, detail);
      container.append(card);
    });
  }
  async function loadBranchDetail() {
    if (!activeBranchId) {
      empty($("#branchAgreementList"), "Select a branch.");
      empty($("#branchShareRuleList"), "Select a branch.");
      empty($("#branchAttributionList"), "Select a branch.");
      setText("#branchSummary", "No branch selected.");
      return;
    }
    const [detail, memberships, agreements, rules, attributionResult] = await Promise.all([
      api("/branches/" + encodeURIComponent(activeBranchId)),
      api("/branches/" + encodeURIComponent(activeBranchId) + "/members"),
      api("/branches/" + encodeURIComponent(activeBranchId) + "/partner-agreements"),
      api("/branches/" + encodeURIComponent(activeBranchId) + "/share-rules"),
      currentUser?.role === "BRANCH_PARTNER" ? Promise.resolve({ attributions: [] }) : api("/branches/" + encodeURIComponent(activeBranchId) + "/attributions")
    ]);
    const b = detail.branch;
    setText("#branchSummary", [b.name, b.locality, b.city + ", " + b.state, b.contactName, b.contactPhone, b.contactEmail, (b.serviceTerritories || []).join(", "), b._count.projects + " projects", b._count.memberships + " memberships"].filter(Boolean).join(" · "));
    const memberContainer = $("#branchMemberList"); memberContainer.replaceChildren();
    if (!memberships.memberships?.length) empty(memberContainer, "No branch members are assigned.");
    else memberships.memberships.forEach(item => {
      const card = window.document.createElement("article"); card.className = "branch-record";
      const heading = window.document.createElement("b"); heading.textContent = item.user.name;
      const status = window.document.createElement("span"); status.className = "live-label"; status.textContent = titleCase(item.status);
      const detailText = window.document.createElement("p"); detailText.textContent = item.user.email + " · " + titleCase(item.user.role);
      card.append(heading, status, detailText);
      if (isBranchAdmin() && item.status === "ACTIVE" && item.user.id !== currentUser?.id) {
        const revoke = window.document.createElement("button"); revoke.type = "button"; revoke.className = "secondary-action"; revoke.textContent = "Revoke membership";
        revoke.addEventListener("click", async () => {
          revoke.disabled = true;
          try {
            await api("/branches/" + encodeURIComponent(activeBranchId) + "/members/" + encodeURIComponent(item.user.id), { method: "DELETE" });
            message("#branchMessage", "Branch membership revoked.", "info"); await loadBranchDetail();
          } catch (error) { message("#branchMessage", error.message, "error"); revoke.disabled = false; }
        });
        card.append(revoke);
      }
      memberContainer.append(card);
    });
    renderBranchAttributions($("#branchAttributionList"), attributionResult.attributions);
    renderBranchRecords($("#branchAgreementList"), agreements.agreements, "agreement");
    renderBranchRecords($("#branchShareRuleList"), rules.rules, "rule");
  }
  async function loadBranches(preferredId = "") {
    if (!isBranchReader()) {
      $("#branchNavLink").hidden = true; $("#branchOperations").hidden = true; $("#projectBranchField").hidden = true; $("#inviteBranchField").hidden = true; return;
    }
    $("#branchNavLink").hidden = false; $("#branchOperations").hidden = false;
    const result = await api("/branches");
    branches = result.branches || [];
    const branchSelect = $("#branchSelect");
    setOptions(branchSelect, branches, branches.length ? "Select a branch" : "No assigned branches", item => item.name + " · " + item.city);
    activeBranchId = preferredId || (branches.some(item => item.id === activeBranchId) ? activeBranchId : (branches.length === 1 ? branches[0].id : ""));
    branchSelect.value = activeBranchId;
    const admin = isBranchAdmin();
    $("#branchCreateForm").hidden = !admin;
    $("#branchMemberForm").hidden = !admin;
    $("#branchAgreementForm").hidden = !admin;
    $("#branchShareRuleForm").hidden = !admin;
    $("#branchAttributionForm").hidden = !admin;
    const projectBranchField = $("#projectBranchField");
    projectBranchField.hidden = !(admin || currentUser?.role === "BRANCH_MANAGER");
    const inviteBranchField = $("#inviteBranchField");
    inviteBranchField.hidden = !(admin || currentUser?.role === "BRANCH_MANAGER");
    const inviteBranchSelect = $("#inviteBranchId");
    setOptions(inviteBranchSelect, branches, currentUser?.role === "BRANCH_MANAGER" ? "Choose your assigned branch" : "No branch assignment", item => item.name + " · " + item.city);
    if (currentUser?.role === "BRANCH_MANAGER") {
      inviteBranchSelect.required = true;
      if (branches.length === 1) inviteBranchSelect.value = branches[0].id;
    } else inviteBranchSelect.required = false;
    const projectBranchSelect = $("#projectBranchId");
    setOptions(projectBranchSelect, branches, currentUser?.role === "BRANCH_MANAGER" ? "Choose your assigned branch" : "No branch assignment", item => item.name + " · " + item.city);
    if (currentUser?.role === "BRANCH_MANAGER") {
      projectBranchSelect.required = true;
      if (branches.length === 1) projectBranchSelect.value = branches[0].id;
    } else projectBranchSelect.required = false;
    if (admin) {
      const [candidateResult, attributionResult] = await Promise.all([
        api("/branch-candidates"),
        api("/branch-attribution-candidates")
      ]);
      branchCandidates = candidateResult.candidates || [];
      branchAttributionCandidates = { projects: attributionResult.projects || [], leads: attributionResult.leads || [] };
      setOptions($("#branchMemberUserId"), branchCandidates, "Select a staff member", item => item.name + " · " + titleCase(item.role));
      setOptions($("#branchPartnerUserId"), branchCandidates.filter(item => item.role === "BRANCH_PARTNER"), "Select a branch partner", item => item.name + " · " + item.email);
      refreshBranchAttributionOptions();
    }
    await loadBranchDetail();
  }

  async function enterWorkspace() {
    show("dashboard");
    document.body.classList.toggle("front-desk-mode", currentUser?.role === "FRONT_DESK");
    setText("#userName", currentUser?.name || "Customer");
    setText("#userEmail", currentUser?.email || "");
    setText("#userInitials", initials(currentUser?.name));
    const partnerReadOnly = currentUser?.role === "BRANCH_PARTNER";
    $("#operationsOverview").hidden = currentUser?.role === "CUSTOMER" || partnerReadOnly;
    $("#topUpPanel").hidden = currentUser?.role !== "CUSTOMER";
    $("#account").hidden = partnerReadOnly;
    $(".account-actions").hidden = partnerReadOnly;
    $("#procurement").hidden = partnerReadOnly;
    $("#labour").hidden = partnerReadOnly;
    $("#scopeChanges").hidden = partnerReadOnly;
    $("#estimateHistory").hidden = partnerReadOnly;
    if (partnerReadOnly) $("#approvedEstimate").parentElement.hidden = true;
    $("#accountNavLink").hidden = partnerReadOnly;
    $("#procurementNavLink").hidden = partnerReadOnly;
    $("#labourNavLink").hidden = partnerReadOnly;
    $("#documentsNavLink").hidden = false;
    const financeRole = ["SUPER_ADMIN", "DIRECTOR", "FINANCE"].includes(currentUser?.role);
    $("#financeTopUpPanel").hidden = !financeRole;
    $("#financeQueuePanel").hidden = !financeRole;
    const planningRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SITE_ENGINEER"].includes(currentUser?.role);
    const managerRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER"].includes(currentUser?.role);
    $("#planningControls").hidden = !planningRole;
    $("#scopeChangeForm").hidden = !planningRole;
    $("#projectTeamPanel").hidden = !managerRole;
    const procurementRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "PROCUREMENT"].includes(currentUser?.role);
    const estimateRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SITE_ENGINEER"].includes(currentUser?.role);
    const labourRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SITE_ENGINEER"].includes(currentUser?.role);
    $("#vendorCreatePanel").hidden = !procurementRole;
    $("#purchaseOrderCreatePanel").hidden = !procurementRole;
    $("#estimateCreatePanel").hidden = !estimateRole;
    $("#labourCreatePanel").hidden = !labourRole;
    $("#staffOperationsForms").hidden = !procurementRole && !estimateRole && !labourRole;
    $("#siteUpdateForm").hidden = !planningRole;
    $("#inspectionForm").hidden = !planningRole;
    $("#inspectionVisibilityLabel").hidden = !managerRole;
    const documentUploadRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "PROCUREMENT", "SITE_ENGINEER", "FINANCE"].includes(currentUser?.role);
    $("#documentUploadForm").hidden = !documentUploadRole;
    $("#documentVisibilityLabel").hidden = !managerRole;
    const propertyReadRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "SALES", "FRONT_DESK", "SITE_ENGINEER", "PROCUREMENT", "FINANCE", "AUDITOR", "CUSTOMER"].includes(currentUser?.role);
    $("#propertyNavLink").hidden = !propertyReadRole;
    $("#propertyInventory").hidden = !propertyReadRole;
    $("#propertySchemeNavLink").hidden = !propertyReadRole;
    $("#propertySchemes").hidden = !propertyReadRole;
    const propertyAdminRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS"].includes(currentUser?.role);
    $("#propertyCreateForm").hidden = !propertyAdminRole;
    $("#propertyUnitForm").hidden = !propertyAdminRole;
    $("#siteUpdateVisibilityLabel").hidden = !managerRole;
    $("#milestoneVisibilityLabel").hidden = !managerRole;
    $("#taskVisibilityLabel").hidden = !managerRole;
    try {
      await loadBranches();
      await loadProjects();
      await loadProperties();
      if (currentUser?.role !== "CUSTOMER" && currentUser?.role !== "FRONT_DESK") await loadOperationsSummary();
      const leadRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SALES"].includes(currentUser?.role);
      $("#leadInbox").hidden = !leadRole;
      if (leadRole) await loadLeads();
      const receptionRole = ["FRONT_DESK", "SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS"].includes(currentUser?.role);
      $("#receptionDesk").hidden = !receptionRole;
      if (receptionRole) { updateReceptionPreview(); await loadReceptionHistory(); }
      const customerAdminRole = ["SUPER_ADMIN", "DIRECTOR", "CORPORATE_OPS", "BRANCH_MANAGER", "SALES"].includes(currentUser?.role);
      $("#customerAdminPanel").hidden = !customerAdminRole;
      if (customerAdminRole) await loadCustomers();
      await loadNotifications();
    } catch (error) { message("#dashboardMessage", error.message, "error"); }
  }
  function signOut(showMessage = true) {
    const activeToken = token;
    if (showMessage && activeToken) {
      // Best-effort server-side revocation before discarding the browser copy.
      void fetch(API + "/auth/logout", {
        method: "POST",
        headers: { Authorization: "Bearer " + activeToken },
        keepalive: true
      }).catch(() => {});
    }
    token = null; currentUser = null; sessionStorage.removeItem(tokenKey);
    $("#notificationPanel").hidden = true;
    show("login");
    if (showMessage) message("#loginMessage", "You have signed out and this session has been revoked.", "info");
  }
  $("#loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("#loginButton"); button.disabled = true; button.textContent = "Signing in…";
    message("#loginMessage", "");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      const result = await api("/auth/login", { method: "POST", body: JSON.stringify({ email: form.get("email"), password: form.get("password") }) });
      token = result.token; sessionStorage.setItem(tokenKey, token); currentUser = result.user;
      await enterWorkspace();
    } catch (error) { message("#loginMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Sign in securely"; }
  });
  $("#projectSelect").addEventListener("change", async event => {
    try { await loadProject(event.target.value); }
    catch (error) { message("#dashboardMessage", error.message, "error"); }
  });
  $("#captureSiteLocation").addEventListener("click", () => {
    if (!navigator.geolocation) return message("#siteUpdateMessage", "Location is not available in this browser.", "error");
    message("#siteUpdateMessage", "Requesting phone location…", "info");
    navigator.geolocation.getCurrentPosition(position => {
      $("#siteLatitude").value = position.coords.latitude.toFixed(7);
      $("#siteLongitude").value = position.coords.longitude.toFixed(7);
      message("#siteUpdateMessage", "Current location captured.", "info");
    }, error => {
      message("#siteUpdateMessage", error.code === 1 ? "Location permission was denied. You can enter coordinates manually." : "Unable to get your location. Try again or enter coordinates manually.", "error");
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
  });
  $("#notificationButton").addEventListener("click", async () => {
    const panel = $("#notificationPanel");
    panel.hidden = !panel.hidden;
    $("#notificationButton").setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
      try { await loadNotifications(); }
      catch (error) { empty($("#notificationList"), error.message); }
    }
  });
  $("#markAllNotificationsRead").addEventListener("click", async () => {
    try {
      await api("/notifications/read-all", { method: "POST", body: "{}" });
      await loadNotifications();
    } catch (error) { message("#dashboardMessage", error.message, "error"); }
  });
  $("#downloadStatementButton").addEventListener("click", async () => {
    if (!activeProjectId || !token) return;
    const button = $("#downloadStatementButton"); button.disabled = true; button.textContent = "Preparing statement…";
    try {
      const response = await fetch(API + "/projects/" + encodeURIComponent(activeProjectId) + "/statement.csv", { headers: { Authorization: "Bearer " + token } });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload?.error?.message || "The project statement could not be downloaded.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a"); anchor.href = url; anchor.download = "sanora-project-statement.csv";
      window.document.body.append(anchor); anchor.click(); anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      message("#statementMessage", "Project statement downloaded.", "info");
    } catch (error) { message("#statementMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Download project statement (CSV)"; }
  });
  $("#documentUploadForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeProjectId) return;
    const formElement = event.currentTarget; const form = new FormData(formElement);
    const file = $("#documentFile").files?.[0];
    if (!file) return message("#documentUploadMessage", "Choose a file to upload.", "error");
    if (file.size < 1 || file.size > 15 * 1024 * 1024) return message("#documentUploadMessage", "File size must be between 1 byte and 15 MiB.", "error");
    const allowedTypes = ["application/pdf", "image/jpeg", "image/png", "image/webp", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"];
    if (!allowedTypes.includes(file.type)) return message("#documentUploadMessage", "This file type is not supported.", "error");
    const button = $("#documentUploadButton"); button.disabled = true; button.textContent = "Uploading…";
    try {
      const ticket = await api("/projects/" + encodeURIComponent(activeProjectId) + "/documents/upload-url", {
        method: "POST",
        body: JSON.stringify({
          fileName: file.name, contentType: file.type, sizeBytes: file.size,
          category: form.get("category"), description: form.get("description") || undefined,
          customerVisible: $("#documentCustomerVisible").checked
        })
      });
      const response = await fetch(ticket.uploadUrl, { method: ticket.method, headers: ticket.requiredHeaders, body: file });
      if (!response.ok) throw new Error("The file upload did not complete. Please retry.");
      const completed = await api("/documents/" + encodeURIComponent(ticket.document.id) + "/complete", { method: "POST", body: "{}" });
      message("#documentUploadMessage", completed.message || "Document uploaded and verified.", "info");
      formElement.reset(); await renderDocuments(activeProjectId);
    } catch (error) { message("#documentUploadMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Upload document"; }
  });
  $("#siteUpdateForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeProjectId) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const files = Array.from($("#sitePhotos").files || []);
    if (files.length > 5) return message("#siteUpdateMessage", "Select up to five photos per update.", "error");
    if (files.some(file => file.size > 15 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type))) return message("#siteUpdateMessage", "Each photo must be JPG, PNG or WebP and no larger than 15 MiB.", "error");
    const button = $("#siteUpdateSubmit"); button.disabled = true; button.textContent = "Saving…";
    try {
      const latitude = form.get("latitude"), longitude = form.get("longitude");
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/updates", {
        method: "POST",
        body: JSON.stringify({
          category: form.get("category"), title: form.get("title"), description: form.get("description"),
          latitude: latitude === "" || latitude === null ? undefined : Number(latitude),
          longitude: longitude === "" || longitude === null ? undefined : Number(longitude),
          customerVisible: $("#siteUpdateVisibility").checked
        })
      });
      const updateId = result.update.id;
      let uploaded = 0;
      for (const file of files) {
        const ticket = await api("/projects/" + encodeURIComponent(activeProjectId) + "/documents/upload-url", {
          method: "POST",
          body: JSON.stringify({ fileName: file.name, contentType: file.type, sizeBytes: file.size, category: "SITE_PHOTO", description: "Site diary photo", projectUpdateId: updateId, customerVisible: $("#siteUpdateVisibility").checked })
        });
        const response = await fetch(ticket.uploadUrl, { method: ticket.method, headers: ticket.requiredHeaders, body: file });
        if (!response.ok) throw new Error("Photo upload failed for " + file.name + ". The site update itself was saved.");
        await api("/documents/" + encodeURIComponent(ticket.document.id) + "/complete", { method: "POST", body: "{}" });
        uploaded += 1;
      }
      message("#siteUpdateMessage", "Site update saved" + (files.length ? " with " + uploaded + " photo(s)." : "."), "info");
      formElement.reset();
      await loadProject(activeProjectId);
    } catch (error) {
      message("#siteUpdateMessage", error.message, "error");
      await loadProject(activeProjectId).catch(() => undefined);
    } finally { button.disabled = false; button.textContent = "Save site update"; }
  });
  $("#inspectionForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeProjectId) return;
    const formElement = event.currentTarget; const form = new FormData(formElement);
    const checks = String(form.get("checks") || "").split(/\r?\n/).map(value => value.trim()).filter(Boolean).map(title => ({ title, isRequired: true }));
    if (!checks.length) return message("#inspectionMessage", "Add at least one checklist item.", "error");
    const scheduled = form.get("scheduledAt");
    const button = formElement.querySelector('button[type="submit"]'); button.disabled = true;
    try {
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/inspections", {
        method: "POST",
        body: JSON.stringify({
          category: form.get("category"), title: form.get("title"),
          description: form.get("description") || undefined,
          scheduledAt: scheduled ? new Date(String(scheduled) + "T09:00:00").toISOString() : undefined,
          customerVisible: $("#inspectionVisibility").checked, checks
        })
      });
      message("#inspectionMessage", result.message || "Inspection checklist created.", "info");
      formElement.reset(); await loadProject(activeProjectId);
    } catch (error) { message("#inspectionMessage", error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("#projectMemberForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeProjectId) return;
    const form = new FormData(event.currentTarget);
    const button = event.currentTarget.querySelector('button[type="submit"]'); button.disabled = true;
    try {
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/members", {
        method: "POST", body: JSON.stringify({ userId: form.get("userId"), access: form.get("access") })
      });
      message("#projectMemberMessage", result.message || "Project team access updated.", "info");
      event.currentTarget.reset(); await loadProject(activeProjectId);
    } catch (error) { message("#projectMemberMessage", error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("#customerInviteForm").addEventListener("submit", async event => {
    event.preventDefault();
    const formElement = event.currentTarget; const form = new FormData(formElement);
    const button = formElement.querySelector('button[type="submit"]'); button.disabled = true; button.textContent = "Creating link…";
    try {
      const result = await api("/customer-invitations", { method: "POST", body: JSON.stringify({
        name: form.get("name"), email: form.get("email"), phone: form.get("phone") || undefined,
        branchId: form.get("branchId") || undefined
      }) });
      $("#invitationUrl").value = /^https?:\/\//i.test(result.invitationUrl) ? result.invitationUrl : (window.location.origin + result.invitationUrl);
      $("#invitationResult").hidden = false;
      message("#customerInviteMessage", result.message, "info");
      formElement.reset();
    } catch (error) { message("#customerInviteMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Create invitation link"; }
  });
  $("#copyInvitationUrl").addEventListener("click", async () => {
    const url = $("#invitationUrl").value;
    try {
      await navigator.clipboard.writeText(url);
      message("#customerInviteMessage", "Invitation link copied. Share it securely with the customer.", "info");
    } catch { $("#invitationUrl").focus(); $("#invitationUrl").select(); message("#customerInviteMessage", "Copy is unavailable here. Select the invitation link and copy it manually.", "error"); }
  });
  $("#branchSelect").addEventListener("change", async event => {
    activeBranchId = event.target.value;
    try { await loadBranchDetail(); } catch (error) { message("#branchMessage", error.message, "error"); }
  });
  $("#branchAttributionType").addEventListener("change", refreshBranchAttributionOptions);
  $("#branchAttributionForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeBranchId) return message("#branchAttributionMessage", "Select a branch first.", "error");
    const type = $("#branchAttributionType").value;
    const sourceId = $("#branchAttributionSource").value;
    if (!sourceId) return message("#branchAttributionMessage", "Select an unallocated record.", "error");
    const button = event.currentTarget.querySelector('button[type="submit"]'); button.disabled = true;
    try {
      const endpoint = type === "PROJECT" ? "/projects/" : "/leads/";
      const result = await api(endpoint + encodeURIComponent(sourceId) + "/branch-attribution", {
        method: "POST",
        body: JSON.stringify({ branchId: activeBranchId, notes: $("#branchAttributionNotes").value.trim() || undefined })
      });
      message("#branchAttributionMessage", result.message || "Record attributed to branch.", "info");
      $("#branchAttributionNotes").value = "";
      const refreshed = await api("/branch-attribution-candidates");
      branchAttributionCandidates = { projects: refreshed.projects || [], leads: refreshed.leads || [] };
      refreshBranchAttributionOptions();
      await loadBranchDetail();
    } catch (error) { message("#branchAttributionMessage", error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("#branchCreateForm").addEventListener("submit", async event => {
    event.preventDefault(); const formElement = event.currentTarget; const form = new FormData(formElement);
    const button = formElement.querySelector('button[type="submit"]'); button.disabled = true;
    try {
      const result = await api("/branches", { method: "POST", body: JSON.stringify({
        code: form.get("code"), name: form.get("name"), city: form.get("city"), state: form.get("state"),
        locality: form.get("locality") || undefined, address: form.get("address") || undefined,
        contactName: form.get("contactName") || undefined, contactPhone: form.get("contactPhone") || undefined,
        contactEmail: form.get("contactEmail") || undefined,
        serviceTerritories: String(form.get("serviceTerritories") || "").split(",").map(value => value.trim()).filter(Boolean),
        endDate: $("#branchEndDate").value ? new Date($("#branchEndDate").value + "T00:00:00.000Z").toISOString() : undefined
      }) });
      formElement.reset(); message("#branchCreateMessage", result.message, "info"); await loadBranches(result.branch.id);
    } catch (error) { message("#branchCreateMessage", error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("#branchMemberForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeBranchId) return message("#branchMemberMessage", "Select a branch first.", "error");
    const button = event.currentTarget.querySelector('button[type="submit"]'); button.disabled = true;
    try {
      const result = await api("/branches/" + encodeURIComponent(activeBranchId) + "/members", { method: "POST", body: JSON.stringify({ userId: $("#branchMemberUserId").value }) });
      message("#branchMemberMessage", result.message, "info"); await loadBranchDetail();
    } catch (error) { message("#branchMemberMessage", error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("#branchAgreementForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeBranchId) return message("#branchAgreementMessage", "Select a branch first.", "error");
    const form = new FormData(event.currentTarget); const button = event.currentTarget.querySelector('button[type="submit"]'); button.disabled = true;
    try {
      const startDate = new Date(String(form.get("startDate") || $("#branchAgreementStart").value) + "T00:00:00.000Z").toISOString();
      const endValue = $("#branchAgreementEnd").value;
      const result = await api("/branches/" + encodeURIComponent(activeBranchId) + "/partner-agreements", { method: "POST", body: JSON.stringify({
        userId: $("#branchPartnerUserId").value, startDate, endDate: endValue ? new Date(endValue + "T00:00:00.000Z").toISOString() : undefined,
        participationWeightBps: Number($("#branchAgreementWeight").value), participationRole: $("#branchAgreementRole").value || undefined,
        agreementReference: $("#branchAgreementReference").value || undefined, notes: $("#branchAgreementNotes").value || undefined
      }) });
      event.currentTarget.reset(); message("#branchAgreementMessage", result.message, "info"); await loadBranchDetail();
    } catch (error) { message("#branchAgreementMessage", error.message, "error"); }
    finally { button.disabled = false; }
  });
  $("#branchShareRuleForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeBranchId) return message("#branchShareRuleMessage", "Select a branch first.", "error");
    const button = event.currentTarget.querySelector('button[type="submit"]'); button.disabled = true;
    try {
      const formElement = event.currentTarget;
      const from = $("#branchShareEffectiveFrom").value, to = $("#branchShareEffectiveTo").value;
      const result = await api("/branches/" + encodeURIComponent(activeBranchId) + "/share-rules", { method: "POST", body: JSON.stringify({
        businessType: $("#branchShareBusinessType").value, rateBasisPoints: Number($("#branchShareRateBps").value),
        calculationBase: $("#branchShareCalculationBase").value, allocationMethod: $("#branchShareAllocation").value,
        capAmount: $("#branchShareCap").value ? Number($("#branchShareCap").value) : undefined,
        floorAmount: $("#branchShareFloor").value ? Number($("#branchShareFloor").value) : undefined,
        roundingScale: Number($("#branchShareRounding").value),
        excludeTaxes: $("#branchShareExcludeTaxes").checked, excludeDiscounts: $("#branchShareExcludeDiscounts").checked,
        excludeRefunds: $("#branchShareExcludeRefunds").checked, excludePassThroughExpenses: $("#branchShareExcludePassThrough").checked,
        excludeMaterialLabourCosts: $("#branchShareExcludeMaterialLabour").checked, excludeFinanceCharges: $("#branchShareExcludeFinance").checked,
        excludeReferralRewards: $("#branchShareExcludeReferral").checked,
        eligibleMilestones: $("#branchShareMilestones").value.split(",").map(value => value.trim()).filter(Boolean),
        effectiveFrom: new Date(from + "T00:00:00.000Z").toISOString(), effectiveTo: to ? new Date(to + "T00:00:00.000Z").toISOString() : undefined,
        notes: $("#branchShareNotes").value || undefined
      }) });
      try {
        const preview = await api("/branch-share-rules/" + encodeURIComponent(result.rule.id) + "/preview", { method: "POST", body: JSON.stringify({ baseAmount: Number($("#branchShareSampleBase").value) }) });
        message("#branchShareRuleMessage", result.message + " Sample eligible base ₹" + preview.preview.eligibleBase + "; estimated share ₹" + preview.preview.totalShare + (preview.preview.allocationValid ? "." : ". Correct partner weights before approval."), preview.preview.allocationValid ? "info" : "error");
      } catch (previewError) {
        message("#branchShareRuleMessage", result.message + " Preview is pending: " + previewError.message, "error");
      }
      formElement.reset(); await loadBranchDetail();
    } catch (error) { message("#branchShareRuleMessage", error.message, "error"); }
    finally { button.disabled = false; }
  });

  $("#projectCreateForm").addEventListener("submit", async event => {
    event.preventDefault();
    const formElement = event.currentTarget; const form = new FormData(formElement);
    const button = formElement.querySelector('button[type="submit"]'); button.disabled = true; button.textContent = "Creating project…";
    try {
      const result = await api("/projects", { method: "POST", body: JSON.stringify({
        customerId: form.get("customerId"), name: form.get("name"),
        location: form.get("location") || undefined, description: form.get("description") || undefined,
        branchId: form.get("branchId") || undefined
      }) });
      message("#projectCreateMessage", "Project " + result.project.code + " created.", "info");
      formElement.reset();
      await loadProjects(result.project.id);
      await loadOperationsSummary();
      $("#overview").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) { message("#projectCreateMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Create project"; }
  });
  $("#vendorCreateForm").addEventListener("submit", async event => {
    event.preventDefault();
    const formElement = event.currentTarget; const form = new FormData(formElement);
    try {
      const result = await api("/vendors", { method: "POST", body: JSON.stringify({
        name: form.get("name"), contactName: form.get("contactName") || undefined,
        phone: form.get("phone") || undefined, email: form.get("email") || undefined,
        gstin: form.get("gstin") || undefined, address: form.get("address") || undefined
      }) });
      message("#vendorFormMessage", "Vendor saved: " + result.vendor.name, "info"); formElement.reset();
      const vendors = await api("/vendors"); populateVendorSelect(vendors.vendors || []);
    } catch (error) { message("#vendorFormMessage", error.message, "error"); }
  });
  $("#purchaseOrderCreateForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeProjectId) return;
    const formElement = event.currentTarget; const form = new FormData(formElement);
    const quantity = Number(form.get("quantity")), unitRate = Number(form.get("unitRate"));
    if (!Number.isFinite(quantity) || !Number.isFinite(unitRate)) return message("#poFormMessage", "Enter a valid quantity and unit rate.", "error");
    try {
      const created = await api("/projects/" + encodeURIComponent(activeProjectId) + "/purchase-orders", {
        method: "POST", body: JSON.stringify({ vendorId: form.get("vendorId"), notes: form.get("notes") || undefined,
          lines: [{ description: form.get("description"), quantity, unit: form.get("unit"), unitRate }] })
      });
      const submitted = await api("/purchase-orders/" + encodeURIComponent(created.purchaseOrder.id) + "/submit", { method: "POST", body: "{}" });
      message("#poFormMessage", submitted.message || "Purchase order submitted for Finance approval.", "info");
      formElement.reset(); await loadProject(activeProjectId); await loadOperationsSummary().catch(() => undefined);
    } catch (error) { message("#poFormMessage", error.message, "error"); }
  });
  $("#estimateCreateForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeProjectId) return;
    const formElement = event.currentTarget; const form = new FormData(formElement);
    const quantity = Number(form.get("quantity")), unitRate = Number(form.get("unitRate"));
    if (!Number.isFinite(quantity) || !Number.isFinite(unitRate)) return message("#estimateFormMessage", "Enter a valid quantity and unit rate.", "error");
    try {
      const created = await api("/projects/" + encodeURIComponent(activeProjectId) + "/estimates", {
        method: "POST", body: JSON.stringify({ title: form.get("title"), assumptions: form.get("assumptions") || undefined,
          exclusions: form.get("exclusions") || undefined,
          lines: [{ category: form.get("category"), description: form.get("description"), quantity, unit: form.get("unit"), unitRate }] })
      });
      const submitted = await api("/estimates/" + encodeURIComponent(created.estimate.id) + "/submit", { method: "POST", body: "{}" });
      message("#estimateFormMessage", "Estimate v" + created.estimate.version + " submitted. Indicative total: " + money(created.indicativeTotal) + ". " + (submitted.message || ""), "info");
      formElement.reset(); await loadProject(activeProjectId);
    } catch (error) { message("#estimateFormMessage", error.message, "error"); }
  });
  $("#labourCreateForm").addEventListener("submit", async event => {
    event.preventDefault(); if (!activeProjectId) return;
    const formElement = event.currentTarget; const form = new FormData(formElement);
    const quantity = Number(form.get("quantity")), rate = Number(form.get("rate"));
    if (!Number.isFinite(quantity) || !Number.isFinite(rate)) return message("#labourFormMessage", "Enter a valid quantity and rate.", "error");
    try {
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/labour", {
        method: "POST", body: JSON.stringify({ workerName: form.get("workerName"), workType: form.get("workType"),
          workDate: new Date(String(form.get("workDate")) + "T00:00:00.000Z").toISOString(),
          description: form.get("description"), quantity, unit: form.get("unit"), rate })
      });
      message("#labourFormMessage", result.message, "info"); formElement.reset();
      await loadProject(activeProjectId); await loadOperationsSummary().catch(() => undefined);
    } catch (error) { message("#labourFormMessage", error.message, "error"); }
  });
  $("#applyAlterationTemplate").addEventListener("click", async () => {
    if (!activeProjectId) return message("#planningMessage", "Select a project first.", "error");
    const button = $("#applyAlterationTemplate");
    button.disabled = true;
    const milestones = [
      { title: "Site survey, measurement & protection", description: "Confirm existing conditions, measurements, access, protection and agreed alteration scope.", tasks: ["Record existing-condition measurements and photos", "Protect occupied areas, utilities and retained finishes"] },
      { title: "Dismantling & debris removal", description: "Carry out only the dismantling and disposal included in the approved scope.", tasks: ["Complete approved dismantling and removal", "Segregate and clear debris; record disposal"] },
      { title: "Civil & structural modifications", description: "Complete approved masonry, openings, repairs and structural work subject to required approvals.", tasks: ["Complete approved civil or structural modifications", "Record measurements and required hold-point inspection"] },
      { title: "Plumbing & electrical services", description: "Complete in-scope concealed and exposed service changes and test before closing.", tasks: ["Complete plumbing changes and pressure/leak checks", "Complete electrical changes and safety tests"] },
      { title: "Waterproofing & surface preparation", description: "Prepare surfaces and complete applicable waterproofing before finishes.", tasks: ["Complete surface preparation and substrate repairs", "Complete applicable waterproofing and water test"] },
      { title: "Fixtures, carpentry & finishes", description: "Install approved fixtures, carpentry, tiles, paint and finishing items.", tasks: ["Install approved fixtures, fittings and carpentry", "Complete tiling, painting and finishing work"] },
      { title: "Testing, snags & handover", description: "Test completed work, close snags, clean the site and hand over records.", tasks: ["Test completed services and close outstanding snags", "Complete final cleaning, customer walkthrough and handover"] }
    ];
    let createdMilestones = 0, createdTasks = 0;
    try {
      const current = await api("/projects/" + encodeURIComponent(activeProjectId) + "/work-plan");
      const existingMilestones = current.milestones || [];
      const existingTasks = current.tasks || [];
      if (!window.confirm("Add any missing items from the alteration starter plan? Existing milestones and tasks with matching titles will be reused, not duplicated. Existing work will not be changed.")) return;
      button.textContent = "Creating plan…";
      let skippedMilestones = 0, skippedTasks = 0;
      for (let index = 0; index < milestones.length; index++) {
        const item = milestones[index];
        const normalizedTitle = item.title.trim().toLocaleLowerCase();
        let milestone = existingMilestones.find(entry => entry.title.trim().toLocaleLowerCase() === normalizedTitle);
        if (milestone) {
          skippedMilestones++;
        } else {
          const created = await api("/projects/" + encodeURIComponent(activeProjectId) + "/milestones", {
            method: "POST",
            body: JSON.stringify({ title: item.title, description: item.description, sequence: index + 1, customerVisible: false })
          });
          milestone = created.milestone;
          existingMilestones.push(milestone);
          createdMilestones++;
        }
        for (const title of item.tasks) {
          const taskTitle = title.trim().toLocaleLowerCase();
          const alreadyExists = existingTasks.some(entry =>
            entry.title.trim().toLocaleLowerCase() === taskTitle &&
            (entry.milestoneId === milestone.id || entry.workPackage === item.title)
          );
          if (alreadyExists) { skippedTasks++; continue; }
          const createdTask = await api("/projects/" + encodeURIComponent(activeProjectId) + "/tasks", {
            method: "POST",
            body: JSON.stringify({ title, workPackage: item.title, milestoneId: milestone.id, weight: 1, customerVisible: false })
          });
          existingTasks.push(createdTask.task);
          createdTasks++;
        }
      }
      message("#planningMessage", "Alteration starter checked: added " + createdMilestones + " milestones and " + createdTasks + " tasks; reused " + skippedMilestones + " milestones and skipped " + skippedTasks + " existing tasks. Review and tailor the plan to the approved alteration scope.", "info");
      await loadProject(activeProjectId);
    } catch (error) {
      message("#planningMessage", "Template partially applied: " + createdMilestones + " milestones and " + createdTasks + " tasks were created. " + error.message + " Refresh the project plan before retrying to avoid duplicates.", "error");
      await loadProject(activeProjectId).catch(() => undefined);
    } finally {
      button.disabled = false;
      button.textContent = "Add alteration template";
    }
  });

  $("#scopeChangeForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeProjectId) return;
    const form = new FormData(event.currentTarget);
    const cost = form.get("estimatedCostImpact"), days = form.get("estimatedDaysImpact");
    const button = $("#scopeChangeSubmit"); button.disabled = true; button.textContent = "Submitting…";
    try {
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/scope-changes", {
        method: "POST",
        body: JSON.stringify({
          title: form.get("title"), reason: form.get("reason"), description: form.get("description"),
          estimatedCostImpact: cost === "" ? undefined : Number(cost),
          estimatedDaysImpact: days === "" ? undefined : Number(days)
        })
      });
      message("#scopeChangeMessage", result.message, "info"); event.currentTarget.reset(); await loadProject(activeProjectId);
    } catch (error) { message("#scopeChangeMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Submit scope change"; }
  });
  $("#milestoneForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeProjectId) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const target = form.get("targetDate");
    try {
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/milestones", {
        method: "POST",
        body: JSON.stringify({
          title: form.get("title"), description: form.get("description") || undefined,
          targetDate: target ? new Date(String(target) + "T23:59:59").toISOString() : undefined,
          customerVisible: $("#milestoneVisibility").checked
        })
      });
      message("#planningMessage", result.message, "info"); formElement.reset(); await loadProject(activeProjectId);
    } catch (error) { message("#planningMessage", error.message, "error"); }
  });
  $("#taskForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeProjectId) return;
    const form = new FormData(event.currentTarget);
    const due = form.get("dueDate"), start = form.get("startDate");
    try {
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/tasks", {
        method: "POST",
        body: JSON.stringify({
          title: form.get("title"), workPackage: form.get("workPackage") || undefined,
          weight: Number(form.get("weight") || 1),
          milestoneId: form.get("milestoneId") || undefined, assignedToId: form.get("assignedToId") || undefined,
          startDate: start ? new Date(String(start) + "T00:00:00").toISOString() : undefined,
          dueDate: due ? new Date(String(due) + "T23:59:59").toISOString() : undefined,
          customerVisible: $("#taskVisibility").checked
        })
      });
      message("#planningMessage", result.message, "info"); event.currentTarget.reset(); await loadProject(activeProjectId);
    } catch (error) { message("#planningMessage", error.message, "error"); }
  });
  $("#topUpForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!activeProjectId) return message("#topUpMessage", "Select a project before submitting a top-up.", "error");
    const button = $("#topUpSubmit"); button.disabled = true; button.textContent = "Submitting…";
    const form = new FormData(event.currentTarget);
    try {
      const result = await api("/projects/" + encodeURIComponent(activeProjectId) + "/top-ups", {
        method: "POST",
        body: JSON.stringify({ amount: String(form.get("amount")), paymentMode: form.get("paymentMode"), reference: form.get("reference"), notes: form.get("notes") || undefined })
      });
      message("#topUpMessage", result.message || "Top-up request submitted for verification.", "info");
      event.currentTarget.reset();
      await renderTopUps(activeProjectId);
    } catch (error) { message("#topUpMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Submit for reconciliation"; }
  });
  $("#siteDiaryFilters").addEventListener("submit", event => {
    event.preventDefault();
    renderSiteUpdates(currentSiteUpdates).catch(error => empty($("#siteUpdateList"), error.message));
  });
  $("#siteDiaryFilters").addEventListener("reset", () => {
    window.setTimeout(() => renderSiteUpdates(currentSiteUpdates).catch(error => empty($("#siteUpdateList"), error.message)), 0);
  });
  $("#addSchemeLineButton").addEventListener("click", () => addSchemeLine());
  $("#propertySchemePlanType").addEventListener("change", () => {
    document.querySelectorAll("#propertySchemeLines .scheme-line-row").forEach(row => {
      const fixed = row.querySelector('[data-field="fixedAmount"]');
      const flexible = row.querySelector(".scheme-flexible-fields");
      const fixedMode = $("#propertySchemePlanType").value === "FIXED";
      fixed.closest(".scheme-line-field").hidden = !fixedMode;
      fixed.required = fixedMode;
      row.querySelector('[data-field="minimumAmount"]').required = !fixedMode;
      flexible.hidden = fixedMode;
    });
  });
  $("#propertySchemeCreateForm").addEventListener("submit", async event => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const numberOrUndefined = value => String(value || "").trim() === "" ? undefined : Number(value);
    const planType = String(form.get("planType"));
    const lines = [...$("#propertySchemeLines").querySelectorAll(".scheme-line-row")].map((row, index) => {
      const value = name => row.querySelector('[data-field="' + name + '"]').value;
      const lineType = value("lineType");
      const line = {
        sequence: index + 1, label: value("label"), lineType,
        frequency: lineType === "LUMP_SUM" ? "ONCE" : value("frequency"),
        installmentCount: lineType === "LUMP_SUM" ? 1 : Number(value("installmentCount")),
        dueOffsetDays: Number(value("dueOffsetDays") || 0)
      };
      if (planType === "FIXED") line.fixedAmount = numberOrUndefined(value("fixedAmount"));
      else {
        line.minimumAmount = numberOrUndefined(value("minimumAmount"));
        line.suggestedAmount = numberOrUndefined(value("suggestedAmount"));
        line.maximumAmount = numberOrUndefined(value("maximumAmount"));
      }
      return line;
    });
    const offeringId = String(form.get("offeringId") || "");
    const editId = formElement.dataset.editId;
    if (!editId && !offeringId) return message("#propertySchemeMessage", "Select an approved property offering.", "error");
    if (!lines.length) return message("#propertySchemeMessage", "Add at least one payment schedule line.", "error");
    const button = $("#propertySchemeSubmit");
    button.disabled = true; button.textContent = editId ? "Updating plan…" : "Saving plan…";
    const payload = {
      name: form.get("name"), description: form.get("description") || undefined,
      planType, totalPrice: Number(form.get("totalPrice")), lines
    };
    if (!editId) payload.code = form.get("code");
    try {
      const result = await api(editId ? "/property-schemes/" + encodeURIComponent(editId) : "/properties/" + encodeURIComponent(offeringId) + "/schemes", {
        method: editId ? "PATCH" : "POST",
        body: JSON.stringify(payload)
      });
      message("#propertySchemeMessage", result.message || "Payment plan draft saved.", "info");
      delete formElement.dataset.editId;
      $("#propertySchemeOffering").disabled = false;
      $("#propertySchemeCode").disabled = false;
      formElement.reset();
      $("#propertySchemeLines").replaceChildren();
      addSchemeLine();
      button.textContent = "Save scheme draft";
      await loadPropertySchemes();
    } catch (error) {
      message("#propertySchemeMessage", error.message, "error");
      button.textContent = editId ? "Update scheme draft" : "Save scheme draft";
    }
    finally { button.disabled = false; }
  });
  addSchemeLine();
  $("#propertyCreateForm").addEventListener("submit", async event => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const latitude = form.get("latitude"), longitude = form.get("longitude");
    if ((String(latitude || "").trim() === "") !== (String(longitude || "").trim() === "")) {
      message("#propertyMessage", "Enter both latitude and longitude, or leave both blank.", "error");
      return;
    }
    const button = $("#propertyCreateButton");
    button.disabled = true; button.textContent = "Saving draft…";
    try {
      const result = await api("/properties", {
        method: "POST",
        body: JSON.stringify({
          code: form.get("code"), name: form.get("name"), category: form.get("category"),
          description: form.get("description") || undefined, address: form.get("address") || undefined,
          locality: form.get("locality") || undefined, city: form.get("city"), state: form.get("state"),
          latitude: String(latitude || "").trim() ? Number(latitude) : undefined,
          longitude: String(longitude || "").trim() ? Number(longitude) : undefined
        })
      });
      message("#propertyMessage", result.message || "Property draft created.", "info");
      formElement.reset();
      await loadProperties();
    } catch (error) { message("#propertyMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Save draft offering"; }
  });
  $("#propertyUnitForm").addEventListener("submit", async event => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const numberOrUndefined = value => String(value || "").trim() === "" ? undefined : Number(value);
    const offeringId = String(form.get("offeringId") || "");
    if (!offeringId) return message("#propertyUnitMessage", "Select a draft offering first.", "error");
    const button = $("#propertyUnitSubmit");
    button.disabled = true; button.textContent = "Adding unit…";
    try {
      const result = await api("/properties/" + encodeURIComponent(offeringId) + "/units", {
        method: "POST",
        body: JSON.stringify({
          unitNumber: form.get("unitNumber"), area: numberOrUndefined(form.get("area")),
          areaUnit: form.get("areaUnit"), facing: form.get("facing") || undefined,
          roadWidth: numberOrUndefined(form.get("roadWidth")), askingPrice: numberOrUndefined(form.get("askingPrice"))
        })
      });
      message("#propertyUnitMessage", result.message || "Property unit added.", "info");
      formElement.reset();
      await loadProperties();
    } catch (error) { message("#propertyUnitMessage", error.message, "error"); }
    finally { button.disabled = false; button.textContent = "Add property unit"; }
  });
  $("#logoutButton").addEventListener("click", () => signOut());
  $("#year").textContent = new Date().getFullYear();
  if (token) {
    api("/auth/me").then(result => { currentUser = result.user; return enterWorkspace(); })
      .catch(() => { signOut(false); });
  } else show("login");
})();