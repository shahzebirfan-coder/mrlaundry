/* ===================== CUSTOMER PAYMENT LEDGER ===================== */
let ledgerFilter = { search: '', onlyDue: true };

function renderLedger() {
  const content = `
    <h1 class="page-title">💰 Customer Payment Ledger</h1>
    <p class="page-sub">Track every customer's billed amount, payments received, and outstanding dues.</p>

    <div class="filter-bar ledger-filter-bar">
      <input id="ledSearch" class="ledger-search" placeholder="🔍 Search by name, phone, or loyalty card..." value="${escapeHtml(ledgerFilter.search)}"/>
      <label class="ledger-due-toggle">
        <input type="checkbox" id="onlyDue" ${ledgerFilter.onlyDue?'checked':''}/> 🔴 Only customers with dues
      </label>
      <button class="btn btn-secondary ledger-export-btn" id="exportLedger">📥 Export CSV</button>
    </div>

    <div id="ledgerSummary"></div>

    <div class="card ledger-table-card" style="padding:0;">
      <div class="ledger-table-wrap" role="region" aria-label="Customer balance details" tabindex="0">
        <table class="tbl ledger-table">
          <thead><tr>
            <th>Customer</th>
            <th>Phone</th>
            <th>⭐ Loyalty</th>
            <th>Orders</th>
            <th>Total Billed</th>
            <th>Total Paid</th>
            <th>Outstanding</th>
            <th>Last Order</th>
            <th>Actions</th>
          </tr></thead>
          <tbody id="ledgerBody"></tbody>
        </table>
      </div>
    </div>
  `;
  $('#app').innerHTML = renderLayout('ledger', content);
  bindLayout();

  $('#ledSearch').oninput = e => { ledgerFilter.search = e.target.value; renderLedgerBody(); };
  $('#onlyDue').onchange = e => { ledgerFilter.onlyDue = e.target.checked; renderLedgerBody(); };
  $('#exportLedger').onclick = exportLedgerCSV;
  renderLedgerBody();
}

function buildLedgerData() {
  const customers = DB.all('customers');
  const orders = DB.all('orders');
  return customers.map(c => {
    const myOrders = orders.filter(o => o.customerId === c.id);
    const billed = myOrders.reduce((s,o)=>s+(o.total||0), 0);
    const paid = myOrders.reduce((s,o)=>s+(o.paid||0), 0);
    const due = myOrders.reduce((s,o)=>s+(o.due||0), 0);
    const lastOrder = myOrders.length
      ? myOrders.reduce((a,b) => a.createdAt > b.createdAt ? a : b)
      : null;
    return {
      customer: c,
      orderCount: myOrders.length,
      billed, paid, due,
      lastOrderDate: lastOrder ? lastOrder.createdAt : null,
      orders: myOrders.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))
    };
  });
}

function renderLedgerBody() {
  const all = buildLedgerData();
  const q = (ledgerFilter.search || '').toLowerCase();
  let list = all.filter(row => {
    if (ledgerFilter.onlyDue && row.due <= 0) return false;
    if (row.orderCount === 0) return false;
    if (q) {
      const c = row.customer;
      if (!c.name.toLowerCase().includes(q)
        && !(c.phone||'').includes(q)
        && !(c.loyaltyNo||'').toLowerCase().includes(q)) return false;
    }
    return true;
  }).sort((a,b) => b.due - a.due);

  // Summary cards
  const totalDue = list.reduce((s,r)=>s+r.due,0);
  const totalBilled = list.reduce((s,r)=>s+r.billed,0);
  const totalPaid = list.reduce((s,r)=>s+r.paid,0);
  const dueCustomers = list.filter(r => r.due > 0).length;

  $('#ledgerSummary').innerHTML = `
    <div class="grid-stats ledger-summary-grid">
      <div class="stat-card"><div class="ic b4">👥</div><div><div class="lbl">Customers Shown</div><div class="val">${list.length}</div></div></div>
      <div class="stat-card"><div class="ic b1">🧾</div><div><div class="lbl">Total Billed</div><div class="val">${fmtMoney(totalBilled)}</div></div></div>
      <div class="stat-card"><div class="ic b2">✅</div><div><div class="lbl">Total Received</div><div class="val" style="color:var(--success);">${fmtMoney(totalPaid)}</div></div></div>
      <div class="stat-card"><div class="ic b3">🔴</div><div><div class="lbl">Outstanding Dues</div><div class="val" style="color:var(--danger);">${fmtMoney(totalDue)}</div></div></div>
      <div class="stat-card"><div class="ic b5">⚠️</div><div><div class="lbl">Customers w/ Due</div><div class="val">${dueCustomers}</div></div></div>
    </div>
  `;

  if (!list.length) {
    $('#ledgerBody').innerHTML = `<tr><td colspan="9"><div class="empty"><div class="emoji">${ledgerFilter.onlyDue?'✅':'👤'}</div><h4>${ledgerFilter.onlyDue?'No outstanding dues — all clear!':'No customers found'}</h4></div></td></tr>`;
    return;
  }

  $('#ledgerBody').innerHTML = list.map(r => {
    const c = r.customer;
    return `<tr>
      <td data-label="Customer"><b>${escapeHtml(c.name)}</b></td>
      <td data-label="Phone">${escapeHtml(c.phone || '-')}</td>
      <td data-label="Loyalty">${c.loyaltyActive ? `<span class="badge paid">⭐ ${escapeHtml(c.loyaltyNo)}</span>` : '-'}</td>
      <td data-label="Orders">${r.orderCount}</td>
      <td data-label="Total Billed"><b>${fmtMoney(r.billed)}</b></td>
      <td data-label="Total Paid" style="color:var(--success);">${fmtMoney(r.paid)}</td>
      <td data-label="Outstanding"><b style="color:${r.due>0?'var(--danger)':'var(--success)'};font-size:14px;">${fmtMoney(r.due)}</b></td>
      <td data-label="Last Order">${r.lastOrderDate ? fmtDateShort(r.lastOrderDate) : '-'}</td>
      <td data-label="Actions" class="ledger-row-actions">
        <div class="ledger-action-buttons">
          <button class="btn btn-secondary btn-sm" data-act="view" data-id="${c.id}">📜 Ledger</button>
          ${r.due > 0 ? `<button class="btn btn-success btn-sm" data-act="collect" data-id="${c.id}">💰 Collect</button>` : ''}
          ${c.phone ? `<button class="btn btn-secondary btn-sm" data-act="remind" data-id="${c.id}">📱 Remind</button>` : ''}
        </div>
      </td>
    </tr>`;
  }).join('');

  $$('[data-act]').forEach(b => b.onclick = () => {
    const id = b.dataset.id;
    const act = b.dataset.act;
    if (act === 'view') openCustomerLedger(id);
    else if (act === 'collect') openCollectPayment(id);
    else if (act === 'remind') sendDueReminder(id);
  });
}

/* ===== Detailed ledger for one customer ===== */
function openCustomerLedger(custId) {
  const c = DB.get('customers', custId);
  const orders = DB.all('orders')
    .filter(o => o.customerId === custId)
    .sort((a,b)=>a.createdAt.localeCompare(b.createdAt));

  let runningBalance = 0;
  const rows = orders.map(o => {
    const debit = o.total || 0;
    const credit = o.paid || 0;
    runningBalance += debit - credit;
    const invNo = o.invoiceNo ? `INV-${o.invoiceNo}` : '#' + o.id.slice(-6).toUpperCase();
    const itemCount = Array.isArray(o.items) ? o.items.length : 0;
    return `<tr>
      <td data-label="Date">${fmtDateShort(o.createdAt)}</td>
      <td data-label="Invoice"><b>${escapeHtml(invNo)}</b></td>
      <td data-label="Items">${itemCount} items / ${getOrderTotalPieces(o)} pcs</td>
      <td data-label="Status"><span class="badge ${escapeHtml(o.status || 'pending')}">${escapeHtml(o.status || 'pending')}</span></td>
      <td data-label="Debit (Billed)" style="text-align:right;color:var(--danger);">${fmtMoney(debit)}</td>
      <td data-label="Credit (Paid)" style="text-align:right;color:var(--success);">${fmtMoney(credit)}</td>
      <td data-label="Balance" style="text-align:right;"><b style="color:${runningBalance>0?'var(--danger)':'var(--success)'};">${fmtMoney(runningBalance)}</b></td>
      <td data-label="View Invoice"><button class="btn btn-secondary btn-sm" onclick="closeModal();openInvoice('${o.id}')">👁️ View</button></td>
    </tr>`;
  }).join('') || `<tr><td colspan="8" class="empty"><div class="emoji">📭</div><p>No orders yet</p></td></tr>`;

  const totalDue = orders.reduce((s,o)=>s+(o.due||0),0);
  const totalBilled = orders.reduce((s,o)=>s+(o.total||0),0);
  const totalPaid = orders.reduce((s,o)=>s+(o.paid||0),0);

  openModal(`
    <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px;">
      <div>
        <h3>📜 ${escapeHtml(c.name)} — Full Ledger ${c.isB2B ? `<span style="font-size:12px;background:#2563eb;color:#fff;padding:2px 6px;border-radius:4px;vertical-align:middle;margin-left:6px;">B2B</span>` : ''}</h3>
        <div style="display:flex;flex-wrap:wrap;gap:10px;font-size:13px;color:var(--text-soft);margin-bottom:10px;">
          <div>📞 ${escapeHtml(c.phone||'-')}</div>
          ${c.loyaltyActive?`<div>⭐ ${escapeHtml(c.loyaltyNo)} (${c.loyaltyDiscountPercent}%)</div>`:''}
          ${c.isB2B?`<div style="color:#2563eb;">🏢 Corporate Discount: ${c.b2bDiscount||0}%</div>`:''}
          ${c.address?`<div>🏠 ${escapeHtml(c.address)}</div>`:''}
        </div>
      </div>
      <div class="ledger-header-actions">
        <button class="btn btn-primary" id="btnPrintLedger" type="button">🖨️ Print Thermal Statement</button>
        ${totalDue > 0 ? `<button class="btn btn-warning" id="btnConsolidated" style="padding:6px 12px;font-size:13px;font-weight:bold;">🧾 Print Consolidated Bill</button>` : ''}
        ${c.isB2B ? `<button class="btn btn-primary" id="btnGenB2B" style="padding:6px 12px;font-size:13px;font-weight:bold;">📄 Generate Monthly Statement</button>` : ''}
      </div>
    </div>

    <div class="grid-stats" style="grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px;">
      <div class="stat-card" style="padding:12px;"><div><div class="lbl">Orders</div><div class="val" style="font-size:18px;">${orders.length}</div></div></div>
      <div class="stat-card" style="padding:12px;"><div><div class="lbl">Billed</div><div class="val" style="font-size:16px;">${fmtMoney(totalBilled)}</div></div></div>
      <div class="stat-card" style="padding:12px;"><div><div class="lbl">Paid</div><div class="val" style="font-size:16px;color:var(--success);">${fmtMoney(totalPaid)}</div></div></div>
      <div class="stat-card" style="padding:12px;"><div><div class="lbl">Outstanding</div><div class="val" style="font-size:16px;color:${totalDue>0?'var(--danger)':'var(--success)'};">${fmtMoney(totalDue)}</div></div></div>
    </div>

    <div class="ledger-detail-table-wrap" role="region" aria-label="Customer invoice history" tabindex="0">
      <table class="tbl ledger-detail-table">
        <thead><tr>
          <th>Date</th><th>Invoice</th><th>Items</th><th>Status</th>
          <th style="text-align:right;">Debit (Billed)</th>
          <th style="text-align:right;">Credit (Paid)</th>
          <th style="text-align:right;">Balance</th>
          <th></th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>

    <div class="modal-footer">
      ${totalDue > 0 ? `<button class="btn btn-success" onclick="closeModal();openCollectPayment('${custId}')">💰 Collect Payment</button>` : ''}
      ${c.phone ? `<button class="btn btn-secondary" onclick="closeModal();sendDueReminder('${custId}')">📱 WhatsApp Reminder</button>` : ''}
      <button class="btn btn-ghost" onclick="closeModal()">Close</button>
    </div>
  `, { large: true, onOpen(m) {
    const printBtn = $('#btnPrintLedger', m);
    if (printBtn) printBtn.onclick = () => openCustomerLedgerPrintOptions(custId);
  }});
}

function ledgerOrderDue(order) {
  const total = Number(order && order.total) || 0;
  const paid = Number(order && order.paid) || 0;
  const rawDue = order && order.due != null ? Number(order.due) : total - paid;
  return Math.max(0, Number.isFinite(rawDue) ? rawDue : total - paid);
}

function ledgerOrderDateKey(order) {
  const value = order && (order.createdAt || order.bookingDate);
  if (!value) return '';
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (!Number.isFinite(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function ledgerPrintDateLabel(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!match) return String(dateKey || '');
  return fmtDateShort(new Date(+match[1], +match[2] - 1, +match[3], 12, 0, 0));
}

function openCustomerLedgerPrintOptions(custId) {
  const customer = DB.get('customers', custId);
  if (!customer) { toast('Customer not found', 'error'); return; }
  const orders = DB.all('orders').filter(order => order.customerId === custId);
  const unpaidCount = orders.filter(order => ledgerOrderDue(order) > 0).length;

  openModal(`
    <h3>🖨️ Print Customer Ledger</h3>
    <p class="sub">Choose which invoices to include for <b>${escapeHtml(customer.name || 'Customer')}</b>.</p>
    <div class="ledger-print-options">
      <label class="ledger-print-option">
        <input type="radio" name="ledgerPrintMode" value="all" checked/>
        <span><b>All invoices</b><small>Paid and unpaid · ${orders.length} invoice(s)</small></span>
      </label>
      <label class="ledger-print-option">
        <input type="radio" name="ledgerPrintMode" value="unpaid"/>
        <span><b>Unpaid invoices only</b><small>Invoices with a balance due · ${unpaidCount} invoice(s)</small></span>
      </label>
      <label class="ledger-print-option">
        <input type="radio" name="ledgerPrintMode" value="range"/>
        <span><b>Custom date range</b><small>Print invoices booked between the selected dates, including both dates.</small></span>
      </label>
      <div id="ledgerPrintDateFields" class="ledger-print-date-fields" hidden>
        <div class="form-row">
          <div class="field"><label for="ledgerPrintFrom">From date</label><input type="date" id="ledgerPrintFrom"/></div>
          <div class="field"><label for="ledgerPrintTo">To date</label><input type="date" id="ledgerPrintTo"/></div>
        </div>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancelLedgerPrint">Back to Ledger</button>
      <button class="btn btn-primary" id="confirmLedgerPrint">🖨️ Print 80 mm Statement</button>
    </div>
  `, { large: true, onOpen(m) {
    const dateFields = $('#ledgerPrintDateFields', m);
    const modes = $$('input[name="ledgerPrintMode"]', m);
    const selectedMode = () => (m.querySelector('input[name="ledgerPrintMode"]:checked') || {}).value || 'all';
    const updateDateFields = () => {
      const isRange = selectedMode() === 'range';
      dateFields.hidden = !isRange;
      m.querySelectorAll('.ledger-print-option').forEach(label => {
        const radio = label.querySelector('input[type="radio"]');
        label.classList.toggle('is-selected', !!radio && radio.checked);
      });
      const from = $('#ledgerPrintFrom', m);
      const to = $('#ledgerPrintTo', m);
      if (from) from.required = isRange;
      if (to) to.required = isRange;
    };
    modes.forEach(input => input.addEventListener('change', updateDateFields));
    updateDateFields();

    $('#cancelLedgerPrint', m).onclick = () => { closeModal(); openCustomerLedger(custId); };
    $('#confirmLedgerPrint', m).onclick = () => {
      const mode = selectedMode();
      const filter = { mode };
      if (mode === 'range') {
        filter.from = $('#ledgerPrintFrom', m).value;
        filter.to = $('#ledgerPrintTo', m).value;
        if (!filter.from || !filter.to) { toast('Select both start and end dates', 'error'); return; }
        if (filter.from > filter.to) { toast('Start date must be before or equal to end date', 'error'); return; }
      }
      closeModal();
      printCustomerLedgerStatement(custId, filter);
      openCustomerLedger(custId);
    };
  }});
}

/* ===== Thermal customer account statement ===== */
function buildLedgerPrintInvoice(order) {
  const items = Array.isArray(order && order.items) ? order.items : [];
  const invoiceNo = order && order.invoiceNo
    ? `INV-${order.invoiceNo}`
    : '#' + String(order && order.id || '').slice(-6).toUpperCase();
  const total = Number(order && order.total) || 0;
  const paid = Math.max(0, Number(order && order.paid) || 0);
  const due = Math.max(0, order && order.due != null
    ? Number(order.due) || 0
    : total - paid);
  const subtotal = Number(order && order.subtotal);
  const discount = Math.max(0, Number(order && order.discount) || 0);
  const tax = Math.max(0, Number(order && order.tax) || 0);
  const serviceTypes = { hanger: 'Hanger', fold: 'Fold', both: 'Hanger / Fold' };
  const service = serviceTypes[String(order && order.deliveryType || '').toLowerCase()] || '';
  const status = String(order && order.status || 'pending').replace(/[_-]+/g, ' ');
  const itemHtml = items.length ? items.map(item => {
    const qty = Math.max(0, Number(item && item.qty) || 0);
    const price = Math.max(0, Number(item && item.price) || 0);
    const lineTotal = item && item.lineTotal != null && Number.isFinite(Number(item.lineTotal))
      ? Number(item.lineTotal)
      : qty * price;
    const pieces = getPiecesPerItem(item);
    const piecesNote = pieces > 1 ? ` · ${qty * pieces} pcs` : '';
    return `
      <div style="padding:4px 0;border-bottom:1px dotted #aaa;">
        <div style="font-weight:700;overflow-wrap:anywhere;">${escapeHtml(item && item.name || 'Item')}</div>
        <div style="display:flex;justify-content:space-between;gap:6px;font-size:10px;">
          <span style="min-width:0;overflow-wrap:anywhere;">${qty} × ${fmtMoney(price)}${piecesNote}</span>
          <b style="white-space:nowrap;">${fmtMoney(lineTotal)}</b>
        </div>
      </div>`;
  }).join('') : '<div style="padding:4px 0;color:#555;">No item details saved</div>';

  return `
    <section style="padding:7px 0;border-bottom:1px dashed #000;page-break-inside:avoid;break-inside:avoid;">
      <div style="display:flex;justify-content:space-between;gap:6px;font-weight:900;">
        <span style="overflow-wrap:anywhere;">${escapeHtml(invoiceNo)}</span>
        <span style="white-space:nowrap;">${escapeHtml(fmtDateShort(order && (order.createdAt || order.bookingDate)))}</span>
      </div>
      <div style="font-size:10px;margin:2px 0 4px;color:#222;">
        ${service ? `Service: ${escapeHtml(service)} · ` : ''}${escapeHtml(status)} · ${items.length} item(s) · ${getOrderTotalPieces(order)} pcs
        ${order && order.deliveryDate ? `<br>Delivery: ${escapeHtml(fmtDateShort(order.deliveryDate))}` : ''}
      </div>
      ${itemHtml}
      <div style="margin-top:4px;font-size:10px;">
        ${Number.isFinite(subtotal) && subtotal !== total ? `<div style="display:flex;justify-content:space-between;gap:6px;"><span>Subtotal</span><span>${fmtMoney(subtotal)}</span></div>` : ''}
        ${discount > 0 ? `<div style="display:flex;justify-content:space-between;gap:6px;"><span>Discount</span><span>-${fmtMoney(discount)}</span></div>` : ''}
        ${tax > 0 ? `<div style="display:flex;justify-content:space-between;gap:6px;"><span>Tax</span><span>${fmtMoney(tax)}</span></div>` : ''}
        <div style="display:flex;justify-content:space-between;gap:6px;font-weight:800;border-top:1px dotted #777;padding-top:3px;margin-top:2px;">
          <span>Invoice Total</span><span>${fmtMoney(total)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;gap:6px;"><span>Paid</span><span>${fmtMoney(paid)}</span></div>
        <div style="display:flex;justify-content:space-between;gap:6px;font-weight:800;"><span>Balance Due</span><span>${fmtMoney(due)}</span></div>
      </div>
    </section>`;
}

function printCustomerLedgerStatement(custId, filter) {
  const customer = DB.get('customers', custId);
  if (!customer) { toast('Customer not found', 'error'); return; }
  if (typeof printElement !== 'function') { toast('Print helper not loaded. Refresh page.', 'error'); return; }

  filter = filter || { mode: 'all' };
  const mode = ['all', 'unpaid', 'range'].includes(filter.mode) ? filter.mode : 'all';
  const allOrders = DB.all('orders').filter(order => order.customerId === custId);
  let orders = allOrders;
  let rangeLabel = '';
  if (mode === 'unpaid') {
    orders = allOrders.filter(order => ledgerOrderDue(order) > 0);
  } else if (mode === 'range') {
    const from = String(filter.from || '');
    const to = String(filter.to || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
      toast('Choose a valid start and end date', 'error');
      return;
    }
    orders = allOrders.filter(order => {
      const dateKey = ledgerOrderDateKey(order);
      return dateKey && dateKey >= from && dateKey <= to;
    });
    rangeLabel = `${ledgerPrintDateLabel(from)} — ${ledgerPrintDateLabel(to)}`;
  }
  orders = orders.sort((a, b) => (Date.parse(a.createdAt || a.bookingDate) || 0) - (Date.parse(b.createdAt || b.bookingDate) || 0));
  if (!orders.length) {
    toast(mode === 'unpaid' ? 'No unpaid invoices to print' : mode === 'range' ? 'No invoices found in that date range' : 'No invoices to print', 'warning');
    return;
  }

  const settings = DB.settings() || {};
  const shopName = settings.shopName || 'Laundry';
  const totalBilled = orders.reduce((sum, order) => sum + (Number(order.total) || 0), 0);
  const totalPaid = orders.reduce((sum, order) => sum + Math.max(0, Number(order.paid) || 0), 0);
  const totalDue = orders.reduce((sum, order) => sum + ledgerOrderDue(order), 0);
  const generatedOn = fmtDateShort(new Date().toISOString());
  const filterCaption = mode === 'unpaid'
    ? 'Unpaid invoices only'
    : mode === 'range' ? `Date range: ${rangeLabel}` : 'All invoices';
  const invoiceSections = orders.length
    ? orders.map(buildLedgerPrintInvoice).join('')
    : '<div style="padding:12px 0;text-align:center;">No invoices recorded for this customer.</div>';

  const printRoot = document.createElement('div');
  printRoot.innerHTML = `
    <div class="print-slip">
      <div class="invoice-page thermal-ledger-statement" style="width:100%;max-width:100%;font-family:Arial,'Helvetica Neue',sans-serif;font-size:11px;line-height:1.3;color:#000;background:#fff;overflow-wrap:anywhere;">
        <header style="text-align:center;border-bottom:1.5px dashed #000;padding:0 0 6px;margin-bottom:6px;">
          <div style="font-size:16px;font-weight:900;line-height:1.2;">${escapeHtml(shopName)}</div>
          ${settings.address ? `<div style="font-size:10px;margin-top:2px;">${escapeHtml(settings.address)}</div>` : ''}
          ${settings.phone ? `<div style="font-size:10px;margin-top:2px;">${escapeHtml(settings.phone)}</div>` : ''}
          <div style="font-size:12px;font-weight:900;letter-spacing:.4px;margin-top:5px;">CUSTOMER ACCOUNT STATEMENT</div>
        </header>
        <div style="font-size:10px;margin-bottom:6px;">
          <div><b>Customer:</b> ${escapeHtml(customer.name || 'Customer')}</div>
          <div><b>Phone:</b> ${escapeHtml(customer.phone || '-')}</div>
          ${customer.loyaltyNo ? `<div><b>Loyalty:</b> ${escapeHtml(customer.loyaltyNo)}</div>` : ''}
          <div><b>Printed:</b> ${escapeHtml(generatedOn)} · <b>Invoices:</b> ${orders.length}</div>
          <div><b>Selection:</b> ${escapeHtml(filterCaption)}</div>
        </div>
        <div style="border-top:1px dashed #000;border-bottom:1px dashed #000;padding:5px 0;margin-bottom:2px;font-size:10px;">
          <div style="display:flex;justify-content:space-between;gap:6px;"><b>Total Billed</b><b>${fmtMoney(totalBilled)}</b></div>
          <div style="display:flex;justify-content:space-between;gap:6px;"><b>Total Received</b><b>${fmtMoney(totalPaid)}</b></div>
          <div style="display:flex;justify-content:space-between;gap:6px;font-size:12px;"><b>Outstanding Balance</b><b>${fmtMoney(totalDue)}</b></div>
        </div>
        ${invoiceSections}
        <footer style="border-top:1px dashed #000;padding-top:6px;margin-top:4px;text-align:center;font-size:9px;">
          This statement lists recorded invoices, payments, and current balances.
        </footer>
      </div>
    </div>`;

  // Open synchronously from the button click so Chrome does not block the
  // print window after the async thermal-measurement step begins.
  const printWindow = window.open('', '_blank', 'width=420,height=700');
  if (!printWindow || printWindow.closed) { toast('Please allow popups for printing', 'error'); return; }

  try {
    const printResult = printElement(printRoot, {
      title: `Customer Statement - ${customer.name || 'Customer'}`,
      thermalRoll: true,
      forceThermalRoll: true,
      thermalPaper: '80',
      targetWindow: printWindow
    });
    if (printResult && typeof printResult.catch === 'function') {
      printResult.catch(error => {
        if (!printWindow.closed) printWindow.close();
        console.error('[Ledger] Thermal statement print failed:', error);
        toast('Could not prepare the customer statement for printing', 'error');
      });
    }
  } catch (error) {
    if (!printWindow.closed) printWindow.close();
    console.error('[Ledger] Thermal statement print failed:', error);
    toast('Could not prepare the customer statement for printing', 'error');
  }
}

/* ===== Collect payment — applies to oldest dues first ===== */
function openCollectPayment(custId) {
  const c = DB.get('customers', custId);
  const dueOrders = DB.all('orders')
    .filter(o => o.customerId === custId && (o.due||0) > 0)
    .sort((a,b)=>a.createdAt.localeCompare(b.createdAt))
    .map(order => JSON.parse(JSON.stringify(order)));
  const totalDue = dueOrders.reduce((s,o)=>s+(o.due||0),0);

  if (totalDue === 0) { toast('No outstanding dues for this customer','warning'); return; }

  openModal(`
    <h3>💰 Collect Payment — ${escapeHtml(c.name)}</h3>
    <p class="sub">Total outstanding: <b style="color:var(--danger);font-size:18px;">${fmtMoney(totalDue)}</b> across ${dueOrders.length} invoice(s)</p>

    <div class="form-row">
      <div class="field">
        <label>Amount Received Now (Rs.) *</label>
        <input type="number" id="payAmt" value="${totalDue}" min="0" max="${totalDue}" style="font-size:18px;font-weight:700;"/>
      </div>
      <div class="field">
        <label>Payment Method</label>
        <select id="payMethod">
          <option value="cash">💵 Cash</option>
          <option value="card">💳 Card</option>
          <option value="bank">🏦 Bank Transfer</option>
          <option value="online">📱 JazzCash/Easypaisa</option>
        </select>
      </div>
    </div>

    <div style="background:var(--surface-alt);border-radius:8px;padding:10px;font-size:12px;margin-bottom:10px;">
      <b>How it applies:</b> Payment is automatically distributed to the <b>oldest unpaid invoices first</b>.
    </div>

    <div style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;">
      <table class="tbl" style="font-size:12px;">
        <thead><tr><th>Date</th><th>Invoice</th><th>Total</th><th>Paid</th><th>Due</th></tr></thead>
        <tbody>
          ${dueOrders.map(o => {
            const invNo = o.invoiceNo ? `INV-${o.invoiceNo}` : '#' + o.id.slice(-6).toUpperCase();
            return `<tr>
              <td>${fmtDateShort(o.createdAt)}</td>
              <td><b>${escapeHtml(invNo)}</b></td>
              <td>${fmtMoney(o.total)}</td>
              <td>${fmtMoney(o.paid)}</td>
              <td><b style="color:var(--danger);">${fmtMoney(o.due)}</b></td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>

    <div class="modal-footer">
      <button class="btn btn-ghost" onclick="closeModal()">Cancel</button>
      <button class="btn btn-success" id="collectBtn">✅ Record Payment</button>
    </div>
  `, { large: true, onOpen(m) {
    $('#collectBtn', m).onclick = () => {
      let remaining = Math.max(0, +$('#payAmt', m).value || 0);
      if (remaining === 0) { toast('Enter amount','error'); return; }
      if (remaining > totalDue) { toast('Amount exceeds the displayed outstanding balance', 'error'); return; }
      if (dueOrders.some(snapshot => !orderSnapshotIsCurrent(snapshot.id, snapshot))) {
        toast('An invoice balance changed on another device. Refresh the ledger and try again.', 'warning');
        return;
      }
      const initialAmount = remaining;

      const method = $('#payMethod', m).value || 'cash';
      const nowIso = new Date().toISOString();
      let invoicesApplied = 0;

      dueOrders.forEach(snapshot => {
        if (remaining <= 0) return;
        const current = DB.get('orders', snapshot.id);
        if (!current) return;
        const liveDue = Math.max(0, (+current.total || 0) - (+current.paid || 0));
        const apply = Math.min(remaining, liveDue);
        if (apply <= 0) return;
        const newPaid = (+current.paid || 0) + apply;
        const newDue = Math.max(0, (+current.total || 0) - newPaid);

        // Keep the same audit trail the Orders page writes, so the money shows
        // up in the cash book / dashboard on the day it was actually collected.
        const paymentsLog = appendPaymentReceipt(current, apply, method, 'Collected from ledger', {
          at: nowIso,
          recordedAt: nowIso,
          source: 'ledger'
        });

        DB.update('orders', current.id, {
          paid: newPaid,
          due: newDue,
          isCredit: newDue > 0,
          paymentMethod: method,
          paymentsLog
        });
        remaining -= apply;
        invoicesApplied++;
      });

      closeModal();
      if (typeof logAction === 'function') logAction('payment.receive', `${c.name}: ${fmtMoney(initialAmount)} across ${invoicesApplied} invoices`);
      toast(`Payment of ${fmtMoney(initialAmount)} recorded across ${invoicesApplied} invoice(s)`, 'success');
      renderLedgerBody();
    };
  }});
}

/* ===== WhatsApp Due Reminder ===== */
function sendDueReminder(custId) {
  const c = DB.get('customers', custId);
  if (!c.phone) { toast('Customer has no phone number', 'error'); return; }

  const dueOrders = DB.all('orders')
    .filter(o => o.customerId === custId && (o.due||0) > 0)
    .sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  const totalDue = dueOrders.reduce((s,o)=>s+(o.due||0),0);
  if (totalDue === 0) { toast('Customer has no outstanding dues','warning'); return; }

  const s = DB.settings();
  let phone = c.phone.replace(/[^\d+]/g, '');
  if (phone.startsWith('+')) phone = phone.substring(1);
  if (phone.startsWith('0') && phone.length === 11) phone = '92' + phone.substring(1);

  const invList = dueOrders.map(o => {
    const invNo = o.invoiceNo ? `INV-${o.invoiceNo}` : '#' + o.id.slice(-6).toUpperCase();
    return `• ${invNo} (${fmtDateShort(o.createdAt)}) — ${fmtMoney(o.due)}`;
  }).join('\n');

  const msg = `Dear ${c.name},

This is a friendly payment reminder from ${s.shopName}.

You have an outstanding balance of *${fmtMoney(totalDue)}* across ${dueOrders.length} invoice(s):

${invList}

Kindly clear the dues at your earliest convenience.

Thank you!
${s.shopName}
📞 ${s.phone || ''}`;

  openModal(`
    <h3>📱 Payment Reminder — ${escapeHtml(c.name)}</h3>
    <p class="sub">Sending to: <b>${escapeHtml(c.phone)}</b> (WhatsApp: <code>+${phone}</code>)</p>
    <div class="field">
      <label>Message (you can edit before sending)</label>
      <textarea id="remMsg" rows="14" style="width:100%;padding:12px;border:1px solid var(--border);border-radius:8px;font-family:inherit;font-size:13px;">${escapeHtml(msg)}</textarea>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" onclick="closeModal()">Cancel</button>
      <button class="btn btn-secondary" id="copyBtn">📋 Copy</button>
      <button class="btn btn-success" id="sendBtn">📱 Open WhatsApp</button>
    </div>
  `, { large: true, onOpen(m) {
    $('#copyBtn', m).onclick = () => {
      navigator.clipboard.writeText($('#remMsg', m).value)
        .then(() => toast('Message copied','success'));
    };
    $('#sendBtn', m).onclick = () => {
      const text = $('#remMsg', m).value;
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank');
      toast('Opening WhatsApp...', 'success');
      closeModal();
    };
  }});
}

/* ===== Export Ledger as CSV ===== */
function exportLedgerCSV() {
  const data = buildLedgerData().filter(r => r.orderCount > 0);
  const rows = [['Customer','Phone','LoyaltyNo','Orders','Total Billed','Total Paid','Outstanding','Last Order Date']];
  data.forEach(r => {
    const c = r.customer;
    rows.push([
      c.name, c.phone||'', c.loyaltyNo||'',
      r.orderCount, r.billed, r.paid, r.due,
      r.lastOrderDate ? fmtDateShort(r.lastOrderDate) : ''
    ]);
  });
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g,'""')}"`).join(',')).join('\n');
  downloadFile(`mr-laundry-ledger-${isoDay()}.csv`, csv, 'text/csv');
  toast('Ledger exported','success');
}
