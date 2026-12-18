/* ===================== ORDERS / INVOICES ===================== */
const ORDERS_PAGE_SIZE = 50;
let _ordersSearchTimer = null;
let ordersFilter = { status:'all', search:'', dateFrom:'', dateTo:'', payment:'all', page:0 };

function getOrderPaymentEvents(order) {
  if (!order) return [];
  const logs = Array.isArray(order.paymentsLog) ? order.paymentsLog : [];
  const loggedAmount = logs.reduce((sum, payment) => sum + Math.max(0, +payment.amount || 0), 0);
  const declaredBaseline = Number(order.paymentBaseline);
  const initialAmount = Number.isFinite(declaredBaseline)
    ? Math.max(0, declaredBaseline)
    : Math.max(0, (+order.paid || 0) - loggedAmount);
  const events = logs
    .filter(payment => (+payment.amount || 0) > 0)
    .map(payment => ({
      at: payment.at || payment.createdAt || order.createdAt || '',
      amount: +payment.amount,
      method: payment.method || '',
      note: payment.note || '',
      legacy: !!payment.estimatedDate || !payment.at,
      estimateReason: payment.estimateReason || ''
    }));

  if (initialAmount > 0) {
    events.push({
      at: order.initialPaidAt || order.createdAt || '',
      amount: initialAmount,
      method: order.initialPaymentMethod || order.paymentMethod || '',
      note: 'Initial payment',
      legacy: !order.initialPaidAt
    });
  }
  return events.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}

function renderOrderPaidOnCell(order) {
  const events = getOrderPaymentEvents(order);
  if (!events.length) {
    return `<span style="color:var(--text-soft);" title="No payment received yet">—</span>`;
  }
  const newest = events[events.length - 1];
  const newestDate = fmtDateShort(newest.at);
  const legacyHint = (event) => {
    const reason = event.estimateReason || 'This older payment has no separately saved receipt timestamp; booking date is shown as an estimate.';
    return `<small style="display:block;color:var(--text-soft);" title="${escapeHtml(reason)}">* estimated date</small>`;
  };
  if (events.length === 1) {
    return `<div style="min-width:92px;"><b>${escapeHtml(newestDate)}${newest.legacy ? '*' : ''}</b><small style="display:block;color:var(--text-soft);">${fmtMoney(newest.amount)}</small>${newest.legacy ? legacyHint(newest) : ''}</div>`;
  }

  const reverseEvents = [...events].reverse();
  return `
    <details style="min-width:110px;max-width:185px;">
      <summary style="cursor:pointer;list-style-position:inside;">
        <b>${escapeHtml(newestDate)}${newest.legacy ? '*' : ''}</b>
        <small style="display:block;color:var(--text-soft);padding-left:12px;">${events.length} ${t('ord.receipts')} · ${t('ord.paymentHistory')}</small>
      </summary>
      <div style="margin:5px 0 0 12px;padding:6px 8px;background:var(--surface-alt);border-radius:7px;max-height:170px;overflow:auto;">
        ${reverseEvents.map(event => `
            <div style="padding:4px 0;border-bottom:1px solid var(--border);font-size:11px;" title="${escapeHtml(event.note)}">
            <b>${escapeHtml(fmtDateShort(event.at))}${event.legacy ? '*' : ''}</b>
            <span style="display:block;color:var(--text-soft);">${fmtMoney(event.amount)}${event.method ? ` · ${escapeHtml(event.method)}` : ''}</span>
            ${event.legacy ? legacyHint(event) : ''}
          </div>
        `).join('')}
      </div>
    </details>
  `;
}

function renderOrders() {
  clearTimeout(_ordersSearchTimer);
  _ordersSearchTimer = null;
  const content = `
    <h1 class="page-title">📦 ${t('ord.title')}</h1>
    <p class="page-sub">Search, view, and ${DB.currentUser().role==='admin'?'edit':'track'} all invoices.</p>

    <div class="card" style="margin-bottom:14px;padding:14px;">
      <div style="font-weight:700;margin-bottom:10px;">${t('ord.findInvoice')}</div>
      <div class="filter-bar" style="margin-bottom:8px;">
        <input id="oSearch" placeholder="${t('ord.searchPlaceholder')}" style="flex:1;min-width:280px;" value="${escapeHtml(ordersFilter.search)}"/>
        <select id="oStatus">
          <option value="all">${t('ord.allStatus')}</option>
          <option value="pending">⏳ ${t('status.pending')}</option>
          <option value="washing">🌀 ${t('status.washing')}</option>
          <option value="ready">✅ ${t('status.ready')}</option>
          <option value="delivered">📦 ${t('status.delivered')}</option>
          <option value="cancelled">❌ ${t('status.cancelled')}</option>
        </select>
        <select id="oPayment">
          <option value="all">${t('ord.allPayments')}</option>
          <option value="paid">${t('ord.fullyPaid')}</option>
          <option value="credit">${t('ord.credit')}</option>
          <option value="advance">${t('ord.advance')}</option>
          <option value="partial">${t('ord.partial')}</option>
        </select>
      </div>
      <div class="filter-bar">
        <label style="display:flex;align-items:center;gap:6px;">${t('ord.from')} <input type="date" id="oFrom" value="${ordersFilter.dateFrom}"/></label>
        <label style="display:flex;align-items:center;gap:6px;">${t('ord.to')} <input type="date" id="oTo" value="${ordersFilter.dateTo}"/></label>
        <button class="btn btn-secondary btn-sm" id="oToday">${t('ord.today')}</button>
        <button class="btn btn-secondary btn-sm" id="oWeek">${t('ord.last7')}</button>
        <button class="btn btn-secondary btn-sm" id="oMonth">${t('ord.thisMonth')}</button>
        <button class="btn btn-ghost btn-sm" id="oClear">${t('ord.clearAll')}</button>
        <button class="btn btn-success" id="oQuickPay" style="margin-left:auto;">${t('ord.quickReceive')}</button>
        <button class="btn btn-primary" data-page="pos">${t('ord.newSale')}</button>
      </div>
    </div>

    <div id="ordersSummary"></div>
    <div id="ordersPaginationTop" style="margin:0 0 8px;"></div>

    <div class="card" style="padding:0;overflow:hidden;">
      <table class="tbl">
        <thead><tr>
          <th>${t('ord.invoice')}</th><th>${t('ord.customer')}</th><th>${t('ord.items')}</th><th>${t('ord.total')}</th><th>${t('ord.paid')}</th><th>${t('ord.paidOn')}</th>
          <th>${t('ord.status')}</th><th>${t('ord.booked')}</th><th>${t('ord.delivery')}</th><th>${t('ord.actions')}</th>
        </tr></thead>
        <tbody id="ordersBody"></tbody>
      </table>
    </div>
    <div id="ordersPaginationBottom" style="margin:8px 0 20px;"></div>
  `;
  $('#app').innerHTML = renderLayout('orders', content);
  bindLayout();

  $('#oSearch').oninput = e => {
    ordersFilter.search = e.target.value;
    ordersFilter.page = 0;
    clearTimeout(_ordersSearchTimer);
    _ordersSearchTimer = setTimeout(() => {
      _ordersSearchTimer = null;
      if (document.getElementById('ordersBody')) renderOrdersBody();
    }, 100);
  };
  $('#oStatus').onchange = e => { ordersFilter.status = e.target.value; ordersFilter.page = 0; renderOrdersBody(); };
  $('#oPayment').onchange= e => { ordersFilter.payment = e.target.value; ordersFilter.page = 0; renderOrdersBody(); };
  $('#oFrom').onchange   = e => { ordersFilter.dateFrom = e.target.value; ordersFilter.page = 0; renderOrdersBody(); };
  $('#oTo').onchange     = e => { ordersFilter.dateTo = e.target.value; ordersFilter.page = 0; renderOrdersBody(); };
  $('#oToday').onclick   = () => { ordersFilter.dateFrom = ordersFilter.dateTo = isoDay(); ordersFilter.page = 0; renderOrders(); };
  $('#oWeek').onclick    = () => { const d=new Date(); d.setDate(d.getDate()-6); ordersFilter.dateFrom = isoDay(d); ordersFilter.dateTo = isoDay(); ordersFilter.page = 0; renderOrders(); };
  $('#oMonth').onclick   = () => { const d=new Date(); ordersFilter.dateFrom = isoDay(new Date(d.getFullYear(),d.getMonth(),1)); ordersFilter.dateTo = isoDay(); ordersFilter.page = 0; renderOrders(); };
  $('#oClear').onclick   = () => { ordersFilter = { status:'all', search:'', dateFrom:'', dateTo:'', payment:'all', page:0 }; renderOrders(); };
  $('#oQuickPay').onclick = () => openQuickPay();

  const onPaginationClick = e => {
    const button = e.target.closest('[data-orders-step]');
    if (!button || button.disabled) return;
    ordersFilter.page = Math.max(0, ordersFilter.page + (+button.dataset.ordersStep || 0));
    renderOrdersBody();
  };
  $('#ordersPaginationTop').onclick = onPaginationClick;
  $('#ordersPaginationBottom').onclick = onPaginationClick;

  // Set status/payment dropdowns to current value
  $('#oStatus').value = ordersFilter.status;
  $('#oPayment').value = ordersFilter.payment;
  renderOrdersBody();
}

function filteredOrders(customerIndex) {
  const customers = customerIndex || new Map(DB.all('customers').map(customer => [customer.id, customer]));
  const orders = [...DB.all('orders')].sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')));
  return orders.filter(o => {
    if (ordersFilter.status !== 'all' && o.status !== ordersFilter.status) return false;
    if (ordersFilter.payment === 'paid'    && (+o.due || 0) > 0) return false;
    if (ordersFilter.payment === 'credit'  && (+o.paid || 0) > 0) return false;
    if (ordersFilter.payment === 'advance' && o.paymentType !== 'advance') return false;
    if (ordersFilter.payment === 'partial' && ((+o.paid || 0) === 0 || (+o.due || 0) === 0 || o.paymentType === 'advance')) return false;
    const d = String(o.createdAt || '').slice(0,10);
    if (ordersFilter.dateFrom && d < ordersFilter.dateFrom) return false;
    if (ordersFilter.dateTo && d > ordersFilter.dateTo) return false;
    if (ordersFilter.search) {
      const q = ordersFilter.search.toLowerCase();
      const c = customers.get(o.customerId) || {};
      const invStr = String(o.invoiceNo || o.id || '');
      if (!invStr.toLowerCase().includes(q)
        && !(c.name||'').toLowerCase().includes(q)
        && !(c.phone||'').includes(q)
        && !(c.loyaltyNo||'').toLowerCase().includes(q)) return false;
    }
    return true;
  });
}

function renderOrdersPagination(total, page, pageCount) {
  if (total <= ORDERS_PAGE_SIZE) return '';
  const first = page * ORDERS_PAGE_SIZE + 1;
  const last = Math.min(total, (page + 1) * ORDERS_PAGE_SIZE);
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;background:var(--surface);border:1px solid var(--border);border-radius:9px;font-size:12px;">
      <span>Showing <b>${first}–${last}</b> of <b>${total}</b> invoices</span>
      <div style="display:flex;align-items:center;gap:8px;">
        <button type="button" class="btn btn-secondary btn-sm" data-orders-step="-1" ${page <= 0 ? 'disabled' : ''}>← Previous</button>
        <span>Page <b>${page + 1}</b> of ${pageCount}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-orders-step="1" ${page + 1 >= pageCount ? 'disabled' : ''}>Next →</button>
      </div>
    </div>
  `;
}

function renderOrdersBody() {
  if (!document.getElementById('ordersBody')) return;
  const customerIndex = new Map(DB.all('customers').map(customer => [customer.id, customer]));
  const filtered = filteredOrders(customerIndex);
  const pageCount = Math.max(1, Math.ceil(filtered.length / ORDERS_PAGE_SIZE));
  ordersFilter.page = Math.max(0, Math.min(pageCount - 1, +ordersFilter.page || 0));
  const start = ordersFilter.page * ORDERS_PAGE_SIZE;
  const pageOrders = filtered.slice(start, start + ORDERS_PAGE_SIZE);
  const pagination = renderOrdersPagination(filtered.length, ordersFilter.page, pageCount);
  $('#ordersPaginationTop').innerHTML = pagination;
  $('#ordersPaginationBottom').innerHTML = pagination;

  // Summary totals are for all currently filtered invoices, not just this page.
  const totalRevenue = filtered.reduce((s,o)=>s+(+o.total||0),0);
  const totalPaid = filtered.reduce((s,o)=>s+(+o.paid||0),0);
  const totalDue = filtered.reduce((s,o)=>s+(+o.due||0),0);
  $('#ordersSummary').innerHTML = `
    <div class="grid-stats" style="grid-template-columns:repeat(auto-fit,minmax(180px,1fr));margin-bottom:14px;">
      <div class="stat-card"><div class="ic b1">🧾</div><div><div class="lbl">Showing</div><div class="val">${filtered.length} invoices</div></div></div>
      <div class="stat-card"><div class="ic b2">💰</div><div><div class="lbl">${t('ord.total')}</div><div class="val">${fmtMoney(totalRevenue)}</div></div></div>
      <div class="stat-card"><div class="ic b3">✅</div><div><div class="lbl">${t('ord.collected')}</div><div class="val">${fmtMoney(totalPaid)}</div></div></div>
      <div class="stat-card"><div class="ic b4">⏰</div><div><div class="lbl">${t('ord.outstandingDue')}</div><div class="val" style="color:var(--danger);">${fmtMoney(totalDue)}</div></div></div>
    </div>
  `;

  if (!pageOrders.length) {
    $('#ordersBody').innerHTML = `<tr><td colspan="10"><div class="empty"><div class="emoji">📦</div><h4>${t('ord.noOrders')}</h4><p>${t('ord.tryClearing')}</p></div></td></tr>`;
    return;
  }

  $('#ordersBody').innerHTML = pageOrders.map(o => {
    const c = customerIndex.get(o.customerId) || { name: 'Walk-in' };
    const items = Array.isArray(o.items) ? o.items : [];
    const invNo = o.invoiceNo ? `INV-${o.invoiceNo}` : '#' + String(o.id || '').slice(-6).toUpperCase();
    return `<tr>
      <td data-label="${t('ord.invoice')}"><b>${escapeHtml(invNo)}</b>${o.isCredit?`<br><span class="badge due">CREDIT</span>`:''}${o.paymentType==='advance'?`<br><span class="badge" style="background:#dcfce7;color:#065f46;">🟢 ADVANCE</span>`:''}</td>
      <td data-label="${t('ord.customer')}"><b>${escapeHtml(c.name)}</b><br><small style="color:var(--text-soft);">${escapeHtml(c.phone||'')}</small></td>
      <td data-label="${t('ord.items')}">${items.length} items<br><b style='color:var(--primary);'>${getOrderTotalPieces(items)} pcs</b>${o.deliveryType?` <span class='badge' style='background:#f3f4f6;color:#374151;'>${o.deliveryType==='hanger'?'🧥':o.deliveryType==='fold'?'📦':'🧺'} ${o.deliveryType}</span>`:''}</td>
      <td data-label="${t('ord.total')}"><b>${fmtMoney(o.total)}</b></td>
      <td data-label="${t('ord.paid')}">${fmtMoney(o.paid)} ${o.due>0?`<br><span class="badge due">Due ${fmtMoney(o.due)}</span>`:`<br><span class="badge paid">Paid</span>`}</td>
      <td data-label="${t('ord.paidOn')}">${renderOrderPaidOnCell(o)}</td>
      <td data-label="${t('ord.status')}">
        <span class="badge ${o.status}">${o.status}</span>
        ${(o.status === 'ready' && o.location) ? `<br><span style="font-size:10px;font-weight:700;color:#000;background:#fef08a;padding:2px 6px;border-radius:6px;border:1px solid #f59e0b;margin-top:4px;display:inline-block;">📍 ${escapeHtml(o.location)}</span>` : ''}
      </td>
      <td data-label="${t('ord.booked')}">${fmtDateShort(o.createdAt)}</td>
      <td data-label="${t('ord.delivery')}">${escapeHtml(o.deliveryDate || '-')}</td>
      <td data-label="${t('ord.actions')}">
        <button class="btn btn-secondary btn-sm" data-act="view" data-id="${o.id}" title="${t('ord.viewInv')}">👁️</button>
        <button class="btn btn-secondary btn-sm" data-act="status" data-id="${o.id}" title="${t('ord.updateStatus')}">🔄</button>
        <button class="btn btn-secondary btn-sm" data-act="partial" data-id="${o.id}" title="Partial Delivery">🛍️</button>
        ${(o.due||0) > 0 ? `<button class="btn btn-success btn-sm" data-act="receive" data-id="${o.id}" title="${t('rcv.title')}">💰</button>` : ''}
        ${c.phone ? `<button class="btn btn-success btn-sm" data-act="wa" data-id="${o.id}" title="${t('ord.sendWa')}">📱${(o.whatsappLog && o.whatsappLog.length) ? ` ${o.whatsappLog.length}` : ""}</button>` : ''}
        <button class="btn btn-secondary btn-sm" data-act="photos" data-id="${o.id}" title="${t('ord.photos')}">📷${(o.photos&&o.photos.length)?` ${o.photos.length}`:''}</button>
        <button class="btn btn-secondary btn-sm" data-act="print" data-id="${o.id}" title="${t('ord.printInv')}">🖨️</button>
        ${c.isB2B ? `<button class="btn btn-secondary btn-sm" data-act="challan" data-id="${o.id}" title="Print Delivery Challan" style="border-color:#1e40af;color:#1e40af;background:#eff6ff;">📄 Challan</button>` : ''}
        ${DB.currentUser().role==='admin' && !(typeof isAppExpired === 'function' && isAppExpired()) ? `<button class="btn btn-warning btn-sm" data-act="edit" data-id="${o.id}" title="${t('ord.edit')}">✏️</button><button class="btn btn-danger btn-sm" data-act="del" data-id="${o.id}" title="${t('ord.delete')}">🗑️</button>` : ''}
      </td>
    </tr>`;
  }).join('');

  const ordersBody = $('#ordersBody');
  ordersBody.onclick = e => {
    const button = e.target.closest('[data-act]');
    if (!button || !ordersBody.contains(button)) return;
    const id = button.dataset.id;
    const action = button.dataset.act;
    if (action === 'view' || action === 'print') openInvoice(id, action === 'print');
    else if (action === 'challan') printChallan(id);
    else if (action === 'status') openStatusChange(id);
    else if (action === 'partial') openPartialDelivery(id);
    else if (action === 'receive') openReceivePayment(id);
    else if (action === 'wa') openWhatsAppPicker(id);
    else if (action === 'edit') openEditInvoice(id);
    else if (action === 'photos') openOrderPhotos(id);
    else if (action === 'del') {
      if (typeof confirmVoidWithReason === 'function') {
        confirmVoidWithReason(id, 'delete', () => {
          const orderToDel = DB.get('orders', id);
          if (orderToDel && typeof restoreInventory === 'function') restoreInventory(orderToDel);
          DB.remove('orders', id);
          renderOrdersBody();
        });
      } else {
        confirmDialog('Delete this invoice permanently?', () => {
          if (typeof logAction === 'function') logAction('order.delete', `Order ${id.slice(-6)}`);
          const orderToDel = DB.get('orders', id);
          if (orderToDel && typeof restoreInventory === 'function') restoreInventory(orderToDel);
          DB.remove('orders', id); toast('Deleted','success'); renderOrdersBody();
        });
      }
    }
  };
}

function openStatusChange(orderId) {
  const o = DB.get('orders', orderId);
  if (!o) return;
  const c = DB.get('customers', o.customerId) || {};
  const html = `
    <h3>🔄 Update Order — INV-${o.invoiceNo || o.id.slice(-6).toUpperCase()}</h3>
    <p class="sub">Customer: ${escapeHtml(c.name)} • ${escapeHtml(c.phone||'')}</p>
    <div class="form-row cols-1">
      <div class="field">
        <label>Order Status</label>
        <select id="newStatus">
          <option value="pending"   ${o.status==='pending'?'selected':''}>⏳ Pending</option>
          <option value="washing"   ${o.status==='washing'?'selected':''}>🌀 Washing</option>
          <option value="ready"     ${o.status==='ready'?'selected':''}>✅ Ready for Pickup</option>
          <option value="delivered" ${o.status==='delivered'?'selected':''}>📦 Delivered</option>
          <option value="cancelled" ${o.status==='cancelled'?'selected':''}>❌ Cancelled</option>
        </select>
      </div>
      <div class="field" id="rackField" style="display:${o.status==='ready'?'block':'none'};">
        <label>📍 Rack/Shelf Location (Optional)</label>
        <input type="text" id="newRack" placeholder="e.g. Rack A1, Shelf 3" value="${escapeHtml(o.location||'')}"/>
        <small style="color:var(--text-soft);">Helps you find clothes instantly when customer arrives.</small>
      </div>
      <div class="field">
        <label>Receive Additional Payment</label>
        <input type="number" id="addPay" value="${o.due}" min="0" max="${o.due}"/>
        <small style="color:var(--text-soft);">Current Paid: <b>${fmtMoney(o.paid)}</b> • Remaining Due: <b style="color:var(--danger);">${fmtMoney(o.due)}</b></small>
      </div>
      <div class="field">
        <label>Payment Method</label>
        <select id="addPayMethod">
          <option value="cash" ${!o.paymentMethod || o.paymentMethod==='cash'?'selected':''}>${t('rcv.cash')}</option>
          <option value="card" ${o.paymentMethod==='card'?'selected':''}>${t('rcv.card')}</option>
          <option value="bank" ${o.paymentMethod==='bank'?'selected':''}>${t('rcv.bank')}</option>
          <option value="online" ${o.paymentMethod==='online'?'selected':''}>${t('rcv.online')}</option>
          <option value="jazzcash" ${o.paymentMethod==='jazzcash'?'selected':''}>${t('rcv.jazzcash')}</option>
          <option value="easypaisa" ${o.paymentMethod==='easypaisa'?'selected':''}>${t('rcv.easypaisa')}</option>
          <option value="cheque" ${o.paymentMethod==='cheque'?'selected':''}>${t('rcv.cheque')}</option>
        </select>
      </div>
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancelBtn">Cancel</button>
      <button class="btn btn-primary" id="saveBtn">💾 Save</button>
    </div>
  `;
  openModal(html, { onOpen(m){
    $('#newStatus', m).onchange = (e) => {
      $('#rackField', m).style.display = e.target.value === 'ready' ? 'block' : 'none';
      if (e.target.value === 'ready') setTimeout(()=>$('#newRack', m).focus(), 100);
    };
    $('#cancelBtn', m).onclick = closeModal;
    $('#saveBtn', m).onclick = () => {
      const current = DB.get('orders', orderId);
      if (!current) { toast('Invoice not found', 'error'); return; }
      const newStatus = $('#newStatus', m).value;
      const addPay = Math.max(0, +$('#addPay', m).value || 0);
      const liveDue = Math.max(0, (+current.total || 0) - (+current.paid || 0));
      if (addPay > liveDue) {
        toast('This invoice balance changed on another device. Reopen the form and confirm the current balance.', 'warning');
        return;
      }
      const receivedNow = addPay;
      const oldStatus = current.status;
      const patch = { status: newStatus };
      if (receivedNow > 0) {
        const method = $('#addPayMethod', m).value || 'cash';
        patch.paymentMethod = method;
        patch.paymentsLog = appendPaymentReceipt(current, receivedNow, method, 'Received during order status update');
      }
      if (newStatus === 'ready') patch.location = $('#newRack', m).value.trim();
      
      DB.update('orders', orderId, patch);
      if (typeof maybePromptWhatsAppOnStatus === 'function' && oldStatus !== newStatus && !sessionStorage.getItem('mrLaundryWaPause')) {
        setTimeout(() => maybePromptWhatsAppOnStatus(orderId, newStatus, oldStatus), 300);
      }
      closeModal(); toast('Order updated','success'); renderOrdersBody();
    };
  }});
}

/* ===== EDIT INVOICE — Admin only ===== */
function openEditInvoice(orderId) {
  if (DB.currentUser().role !== 'admin') { toast('Admin access only','error'); return; }
  const o = DB.get('orders', orderId);
  if (!o) return;
  const c = DB.get('customers', o.customerId) || {};

  const itemsHtml = (items) => items.map((it,i) => `
    <tr data-i="${i}" data-pieces-per-item="${getPiecesPerItem(it)}">
      <td><input type="text" value="${escapeHtml(it.name)}" data-fld="name" style="width:100%;padding:6px;border:1px solid var(--border);border-radius:6px;"/></td>
      <td><input type="number" value="${it.price}" min="0" data-fld="price" style="width:90px;padding:6px;border:1px solid var(--border);border-radius:6px;"/></td>
      <td><input type="number" value="${it.qty}" min="1" data-fld="qty" style="width:70px;padding:6px;border:1px solid var(--border);border-radius:6px;"/></td>
      <td class="line-total"><b>${fmtMoney(it.price*it.qty)}</b></td>
      <td><button class="btn btn-danger btn-sm" data-rm="${i}">🗑️</button></td>
    </tr>
  `).join('');

  const html = `
    <h3>✏️ Edit Invoice — INV-${o.invoiceNo || o.id.slice(-6).toUpperCase()}</h3>
    <p class="sub">⚠️ Admin-only. Changes are logged with your username.</p>

    <div style="padding:10px;background:var(--surface-alt);border-radius:8px;margin-bottom:14px;font-size:13px;">
      Customer: <b>${escapeHtml(c.name)}</b> • ${escapeHtml(c.phone||'')} • Booked: ${fmtDate(o.createdAt)}
    </div>

    <div style="font-weight:700;margin-bottom:8px;">Items</div>
    <table class="tbl" style="margin-bottom:12px;">
      <thead><tr><th>Item</th><th>Price</th><th>Qty</th><th>Line Total</th><th></th></tr></thead>
      <tbody id="editItems">${itemsHtml(o.items)}</tbody>
    </table>
    <button class="btn btn-secondary btn-sm" id="addRowBtn">+ Add Item Row</button>

    <div class="form-row" style="margin-top:14px;">
      <div class="field">
        <label>Discount Type</label>
        <select id="eDiscType">
          <option value="fixed" ${(o.discountType||'fixed')==='fixed'?'selected':''}>Fixed</option>
          <option value="percent" ${o.discountType==='percent'?'selected':''}>Percent (%)</option>
        </select>
      </div>
      <div class="field">
        <label>Discount Value</label>
        <input type="number" id="eDiscVal" value="${o.discountValue||0}" min="0"/>
      </div>
    </div>
    <div class="form-row">
      <div class="field">
        <label>Paid Amount</label>
        <input type="number" id="ePaid" value="${o.paid}" min="0"/>
        <small style="color:var(--text-soft);">Any increase is recorded as a payment received now. A decrease is a balance correction, not a cash refund. Use Receive Payment for later instalments.</small>
      </div>
      <div class="field">
        <label>Status</label>
        <select id="eStatus">
          ${['pending','washing','ready','delivered','cancelled'].map(s=>`<option value="${s}" ${o.status===s?'selected':''}>${s}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-row">
      <div class="field">
        <label>Delivery Date</label>
        <input type="date" id="eDelivery" value="${o.deliveryDate||''}"/>
      </div>
      <div class="field">
        <label>Payment Method</label>
        <select id="ePayMethod">
          ${['cash','card','bank','online','credit'].map(p=>`<option value="${p}" ${o.paymentMethod===p?'selected':''}>${p}</option>`).join('')}
        </select>
      </div>
    </div>

    <div id="eTotals" style="background:var(--primary-light);padding:12px;border-radius:8px;margin:10px 0;font-weight:600;"></div>

    <div class="modal-footer">
      <button class="btn btn-ghost" id="cancelBtn">Cancel</button>
      <button class="btn btn-success" id="saveBtn">💾 Save Changes</button>
    </div>
  `;
  openModal(html, { large: true, onOpen(m) {
    const calcAndShow = () => {
      const rows = $$('#editItems tr', m);
      let subtotal = 0;
      rows.forEach(tr => {
        const price = +tr.querySelector('[data-fld="price"]').value || 0;
        const qty = +tr.querySelector('[data-fld="qty"]').value || 0;
        const line = price * qty;
        tr.querySelector('.line-total').innerHTML = `<b>${fmtMoney(line)}</b>`;
        subtotal += line;
      });
      const discType = $('#eDiscType', m).value;
      const discVal = +$('#eDiscVal', m).value || 0;
      const disc = discType === 'percent' ? Math.round(subtotal * discVal / 100) : discVal;
      const total = Math.max(0, subtotal - disc);
      const paid = Math.min(total, +$('#ePaid', m).value || 0);
      const due = total - paid;
      $('#eTotals', m).innerHTML = `
        Subtotal: ${fmtMoney(subtotal)} •
        Discount: − ${fmtMoney(disc)} •
        <b>Total: ${fmtMoney(total)}</b> •
        Paid: ${fmtMoney(paid)} •
        ${due>0?`<span style="color:var(--danger);">Due: ${fmtMoney(due)}</span>`:'<span style="color:var(--success);">Paid in Full ✅</span>'}
      `;
    };

    const bindRow = (tr) => {
      tr.querySelectorAll('input').forEach(i => i.oninput = calcAndShow);
      const rm = tr.querySelector('[data-rm]'); if (rm) rm.onclick = () => { tr.remove(); calcAndShow(); };
    };
    $$('#editItems tr', m).forEach(bindRow);

    $('#addRowBtn', m).onclick = () => {
      const tr = document.createElement('tr');
      const i = $$('#editItems tr', m).length;
      tr.dataset.i = i;
      tr.dataset.piecesPerItem = '1';
      tr.innerHTML = `
        <td><input type="text" value="Custom Item" data-fld="name" style="width:100%;padding:6px;border:1px solid var(--border);border-radius:6px;"/></td>
        <td><input type="number" value="100" min="0" data-fld="price" style="width:90px;padding:6px;border:1px solid var(--border);border-radius:6px;"/></td>
        <td><input type="number" value="1" min="1" data-fld="qty" style="width:70px;padding:6px;border:1px solid var(--border);border-radius:6px;"/></td>
        <td class="line-total"><b>${fmtMoney(100)}</b></td>
        <td><button class="btn btn-danger btn-sm" data-rm="${i}">🗑️</button></td>
      `;
      $('#editItems', m).appendChild(tr);
      bindRow(tr);
      calcAndShow();
    };

    [$('#eDiscType', m), $('#eDiscVal', m), $('#ePaid', m)].forEach(el => el.oninput = calcAndShow);
    $('#eDiscType', m).onchange = calcAndShow;
    calcAndShow();

    $('#cancelBtn', m).onclick = closeModal;
    $('#saveBtn', m).onclick = () => {
      if (!requireOrderSnapshot(orderId, o)) return;
      const current = DB.get('orders', orderId);
      const rows = $$('#editItems tr', m);
      const items = rows.map(tr => {
        const name = tr.querySelector('[data-fld="name"]').value.trim();
        const price = +tr.querySelector('[data-fld="price"]').value || 0;
        const qty = +tr.querySelector('[data-fld="qty"]').value || 0;
        return { name, price, qty, lineTotal: price * qty, image: '🧺', piecesPerItem: Math.max(1, parseInt(tr.dataset.piecesPerItem, 10) || 1) };
      }).filter(i => i.name && i.price > 0 && i.qty > 0);
      if (!items.length) { toast('At least one item required','error'); return; }

      const subtotal = items.reduce((s,i)=>s+i.lineTotal,0);
      const discType = $('#eDiscType', m).value;
      const discVal = +$('#eDiscVal', m).value || 0;
      const disc = discType === 'percent' ? Math.round(subtotal * discVal / 100) : Math.min(subtotal, discVal);
      const total = Math.max(0, subtotal - disc);
      const oldPaid = Math.max(0, +current.paid || 0);
      const requestedPaid = Math.max(0, +$('#ePaid', m).value || 0);
      const paid = Math.min(total, requestedPaid);
      const due = total - paid;
      const paymentMethod = $('#ePayMethod', m).value || 'cash';
      const additionalPayment = Math.max(0, paid - oldPaid);
      if (additionalPayment > 0 && paymentMethod === 'credit') {
        toast('Choose a payment method for the additional amount received', 'error');
        return;
      }
      const paymentsLog = appendPaymentReceipt(current, additionalPayment, paymentMethod, 'Additional payment recorded while editing invoice', { source: 'invoice-edit' });
      const paymentAdjustments = requestedPaid < oldPaid
        ? appendPaymentAdjustment(current, requestedPaid - oldPaid, 'Paid balance corrected while editing invoice', { source: 'invoice-edit' })
        : (current.paymentAdjustments || []);

      const editLog = [...(current.editLog || [])];
      editLog.push({ by: DB.currentUser().username, at: new Date().toISOString() });

      if (typeof logAction === 'function') logAction('order.edit', `INV-${current.invoiceNo||orderId.slice(-6)}: items changed`);
      const _oldStatus = current.status;
      DB.update('orders', orderId, {
        items, subtotal, discountType: discType, discountValue: discVal,
        discount: disc, manualDiscount: disc, loyaltyDiscount: 0, loyaltyPercent: 0,
        tax: 0, total, paid, due, isCredit: due > 0,
        status: $('#eStatus', m).value,
        deliveryDate: $('#eDelivery', m).value,
        paymentMethod,
        paymentsLog,
        paymentAdjustments,
        editLog
      });
      closeModal(); toast('Invoice updated','success'); renderOrdersBody();
      const _newStatus = $('#eStatus', m).value;
      if (typeof maybePromptWhatsAppOnStatus === 'function' && _oldStatus !== _newStatus) {
        setTimeout(() => maybePromptWhatsAppOnStatus(orderId, _newStatus, _oldStatus), 300);
      }
    };
  }});
}

/* ===================== DEDICATED RECEIVE PAYMENT ===================== */
/* Customer ek invoice slip lekar shop pe aaya, payment deni hai
   - Search by invoice OR phone
   - Choose payment method (Cash / Card / Bank / JazzCash / Easypaisa / Cheque)
   - Optionally mark as Delivered (auto if fully paid + status is "ready")
   - Log to paymentsLog[] for audit trail
   - Print payment receipt option
*/

function openReceivePayment(orderId) {
  const o = DB.get('orders', orderId);
  if (!o) { toast('Order not found', 'error'); return; }
  if ((o.due || 0) <= 0) { toast(t('rcv.noDue') + ' ✅', 'success'); return; }

  const c = DB.get('customers', o.customerId) || { name: 'Walk-in', phone: '' };
  const invNo = o.invoiceNo ? `INV-${o.invoiceNo}` : '#' + o.id.slice(-6).toUpperCase();
  const s = DB.settings();

  const html = `
    <h3>💰 ${t('rcv.title')} — ${escapeHtml(invNo)}</h3>
    <div style="background:#f0f9ff;border-left:4px solid #0ea5e9;padding:12px;border-radius:8px;margin-bottom:14px;">
      <div style="font-size:14px;"><b>${escapeHtml(c.name)}</b> ${c.phone?`• ${escapeHtml(c.phone)}`:''}</div>
      <div style="display:flex;gap:18px;margin-top:8px;flex-wrap:wrap;font-size:13px;">
        <div>${t('rcv.total')}: <b>${fmtMoney(o.total)}</b></div>
        <div>${t('rcv.paidSoFar')}: <b style="color:var(--success);">${fmtMoney(o.paid)}</b></div>
        <div>${t('rcv.due')}: <b style="color:var(--danger);font-size:18px;">${fmtMoney(o.due)}</b></div>
      </div>
    </div>

    <div class="form-row cols-2">
      <div class="field">
        <label>💵 ${t('rcv.amountNow')}</label>
        <input type="number" id="rcvAmt" value="${o.due}" min="0" max="${o.due}" style="font-size:18px;font-weight:700;"/>
        <small style="color:var(--text-soft);">Max: ${fmtMoney(o.due)}</small>
        <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-sm" data-quick="full">${t('rcv.full')} ${fmtMoney(o.due)}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-quick="half">${t('rcv.half')} ${fmtMoney(Math.round(o.due/2))}</button>
        </div>
      </div>
      <div class="field">
        <label>💳 ${t('rcv.method')}</label>
        <select id="rcvMethod" style="font-size:15px;font-weight:600;">
          <option value="cash">${t('rcv.cash')}</option>
          <option value="card">${t('rcv.card')}</option>
          <option value="bank">${t('rcv.bank')}</option>
          <option value="jazzcash">${t('rcv.jazzcash')}</option>
          <option value="easypaisa">${t('rcv.easypaisa')}</option>
          <option value="cheque">${t('rcv.cheque')}</option>
        </select>
      </div>
    </div>

    <div class="form-row cols-1">
      <div class="field">
        <label>📝 ${t('rcv.refNote')}</label>
        <input type="text" id="rcvNote" placeholder="${t('rcv.refPlaceholder')}"/>
      </div>
    </div>

    <div class="field" style="background:#f8fafc;padding:10px;border-radius:8px;">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
        <input type="checkbox" id="rcvDeliver" ${o.status === 'ready' ? 'checked' : ''}/>
        📦 ${t('rcv.markDelivered')}
      </label>
      <small style="color:var(--text-soft);">Auto-checked if order is Ready for Pickup</small>
    </div>

    <div class="field" style="background:#fffbeb;padding:10px;border-radius:8px;">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
        <input type="checkbox" id="rcvPrint"/>
        🖨️ ${t('rcv.printReceipt')}
      </label>
    </div>

    <div id="rcvSaveError" role="alert" aria-live="polite" style="display:none;margin:10px 0;padding:10px 12px;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:13px;font-weight:600;"></div>
    <div class="modal-footer">
      <button type="button" class="btn btn-ghost" onclick="closeModal()">Cancel</button>
      <button type="button" class="btn btn-success btn-lg" id="rcvSave">${t('rcv.confirmBtn')}</button>
    </div>
  `;

  openModal(html, { large: true, onOpen(m) {
    $$('[data-quick]', m).forEach(b => b.onclick = () => {
      const v = b.dataset.quick;
      $('#rcvAmt', m).value = v === 'full' ? o.due : Math.round(o.due/2);
    });

    const saveBtn = $('#rcvSave', m);
    const saveBtnLabel = saveBtn.innerHTML;
    const saveError = $('#rcvSaveError', m);
    saveBtn.onclick = () => {
      if (saveBtn.disabled) return;
      const current = DB.get('orders', orderId);
      if (!current) { toast('Invoice not found', 'error'); return; }
      const amt = Math.max(0, +$('#rcvAmt', m).value || 0);
      const liveDue = Math.max(0, (+current.total || 0) - (+current.paid || 0));
      if (amt <= 0) { toast('Enter a valid amount', 'error'); return; }
      if (amt > liveDue) {
        toast('This invoice balance changed on another device. Reopen it and confirm the current amount due.', 'warning');
        return;
      }

      const method = $('#rcvMethod', m).value;
      const note = $('#rcvNote', m).value.trim();
      const alsoDeliver = $('#rcvDeliver', m).checked;
      const wantPrint = $('#rcvPrint', m).checked;

      const newPaid = (+current.paid || 0) + amt;
      const newDue = Math.max(0, (+current.total || 0) - newPaid);
      const oldStatus = current.status;
      const newStatus = (alsoDeliver || (newDue === 0 && current.status === 'ready')) ? 'delivered' : current.status;

      const paymentsLog = appendPaymentReceipt(current, amt, method, note, { source: 'receive-payment' });
      const payRecord = paymentsLog[paymentsLog.length - 1];

      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving payment…';
      saveError.style.display = 'none';
      saveError.textContent = '';
      const auditDetails = `${invNo}: ${fmtMoney(amt)} via ${method}${note?' ('+note+')':''}`;
      let auditSaved = true;
      try {
        const patch = {
          paid: newPaid,
          due: newDue,
          isCredit: newDue > 0,
          paymentMethod: method, // latest method
          status: newStatus,
          paymentsLog
        };
        let updated;
        if (typeof DB.updateWithAudit === 'function') {
          const result = DB.updateWithAudit('orders', orderId, patch, 'payment.receive', auditDetails);
          updated = result && result.record;
          auditSaved = !!(result && result.auditRecorded);
        } else {
          // Compatibility with older DB builds. The audit write is secondary;
          // never strand the cashier after the payment itself has committed.
          updated = DB.update('orders', orderId, patch);
          if (updated && typeof logAction === 'function') {
            try { auditSaved = logAction('payment.receive', auditDetails) !== false; }
            catch (auditError) {
              auditSaved = false;
              console.warn('[Orders] Payment was saved, but the audit entry failed:', auditError);
            }
          }
        }
        if (!updated) throw new Error('Payment update did not save');
      } catch (error) {
        console.error('[Orders] Could not save received payment:', error);
        saveBtn.disabled = false;
        saveBtn.innerHTML = saveBtnLabel;
        saveError.textContent = DB.isStorageQuotaError && DB.isStorageQuotaError(error)
          ? 'Device storage is full. This payment and receipt were not saved; the invoice balance is unchanged. Keep this window open. Do not retry or clear browser data. Ask an administrator to download a backup and check Settings → Check Storage before any retry.'
          : 'This payment could not be saved; the invoice balance is unchanged. Keep this window open and contact the administrator.';
        saveError.style.display = 'block';
        try { saveError.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
        return;
      }

      // The financial write is complete. A missing audit record is secondary
      // and must never leave the cashier with an ambiguous, disabled dialog.
      if (typeof SoundFX !== 'undefined') try { SoundFX.play('cash'); } catch(e){}
      toast(`✅ ${t('rcv.received')} ${fmtMoney(amt)} ${t('rcv.via')} ${method}`, 'success');
      if (!auditSaved) {
        toast('Payment is saved, but its activity log could not be saved. Do not submit this payment again; contact the administrator.', 'warning');
      }

      // WhatsApp prompt if status changed
      if (newStatus !== oldStatus && typeof maybePromptWhatsAppOnStatus === 'function' && !sessionStorage.getItem('mrLaundryWaPause')) {
        setTimeout(() => maybePromptWhatsAppOnStatus(orderId, newStatus, oldStatus), 400);
      }

      closeModal();
      if (typeof renderOrdersBody === 'function' && document.querySelector('#ordersBody')) renderOrdersBody();
      if (typeof app !== 'undefined' && app.current === 'dashboard') app.go('dashboard');

      if (wantPrint) {
        setTimeout(() => printPaymentReceipt(orderId, payRecord), 300);
      }
    };

    // Focus amount field
    setTimeout(() => $('#rcvAmt', m)?.focus(), 100);
  }});
}

/* Print a small payment receipt slip */
function printPaymentReceipt(orderId, payRecord) {
  const o = DB.get('orders', orderId);
  if (!o) return;
  const c = DB.get('customers', o.customerId) || { name: 'Walk-in', phone: '' };
  const s = DB.settings();
  const invNo = o.invoiceNo ? `INV-${o.invoiceNo}` : '#' + o.id.slice(-6).toUpperCase();
  const width = s.invoiceWidth || 360;

  const div = document.createElement('div');
  div.id = '__payReceipt__';
  div.style.cssText = `position:fixed;left:-9999px;top:0;width:${width}px;font-family:Arial,sans-serif;font-size:13px;color:#000;background:#fff;padding:12px;`;
  div.innerHTML = `
    <div style="text-align:center;border-bottom:2px dashed #000;padding-bottom:8px;margin-bottom:8px;">
      ${s.logoImage ? `<img src="${s.logoImage}" style="max-width:80px;max-height:60px;background:#000;padding:4px;border-radius:6px;"/>` : ''}
      <div style="font-size:18px;font-weight:800;margin-top:6px;">${escapeHtml(s.shopName || 'Laundry POS')}</div>
      <div style="font-size:11px;">${escapeHtml(s.address || '')}</div>
      <div style="font-size:11px;">${escapeHtml(s.phone || '')}</div>
    </div>
    <div style="text-align:center;font-size:16px;font-weight:800;margin:6px 0;padding:6px;background:#000;color:#fff;">PAYMENT RECEIPT</div>
    <table style="width:100%;font-size:12px;border-collapse:collapse;">
      <tr><td>Receipt #:</td><td style="text-align:right;"><b>${payRecord.id.slice(-8).toUpperCase()}</b></td></tr>
      <tr><td>Invoice:</td><td style="text-align:right;"><b>${escapeHtml(invNo)}</b></td></tr>
      <tr><td>Date:</td><td style="text-align:right;">${new Date(payRecord.at).toLocaleString()}</td></tr>
      <tr><td>Customer:</td><td style="text-align:right;"><b>${escapeHtml(c.name)}</b></td></tr>
      ${c.phone?`<tr><td>Phone:</td><td style="text-align:right;">${escapeHtml(c.phone)}</td></tr>`:''}
      <tr><td>Cashier:</td><td style="text-align:right;">${escapeHtml(payRecord.byName || payRecord.by)}</td></tr>
    </table>
    <div style="border-top:1px dashed #000;margin:8px 0;"></div>
    <table style="width:100%;font-size:13px;">
      <tr><td>Bill Total:</td><td style="text-align:right;">${fmtMoney(o.total)}</td></tr>
      <tr><td>Previously Paid:</td><td style="text-align:right;">${fmtMoney(o.paid - payRecord.amount)}</td></tr>
      <tr style="font-size:16px;font-weight:800;background:#dcfce7;"><td style="padding:6px;">RECEIVED NOW:</td><td style="text-align:right;padding:6px;">${fmtMoney(payRecord.amount)}</td></tr>
      <tr><td>Method:</td><td style="text-align:right;text-transform:uppercase;"><b>${escapeHtml(payRecord.method)}</b></td></tr>
      ${payRecord.note?`<tr><td>Note:</td><td style="text-align:right;">${escapeHtml(payRecord.note)}</td></tr>`:''}
      <tr style="font-size:14px;font-weight:800;${o.due > 0 ? 'background:#fee2e2;color:#991b1b;':'background:#dbeafe;color:#1e3a8a;'}"><td style="padding:6px;">${o.due > 0 ? 'STILL DUE:' : 'STATUS:'}</td><td style="text-align:right;padding:6px;">${o.due > 0 ? fmtMoney(o.due) : 'FULLY PAID ✅'}</td></tr>
    </table>
    <div style="text-align:center;margin-top:10px;font-size:11px;border-top:2px dashed #000;padding-top:8px;">
      Thank you! 🙏<br>
      ${escapeHtml(s.shopName || 'Laundry POS')}
    </div>
  `;
  document.body.appendChild(div);
  if (typeof printElement === 'function') {
    printElement(div, { title: 'Payment Receipt' }).finally(() => div.remove());
  } else {
    window.print();
    setTimeout(() => div.remove(), 500);
  }
}

/* ===================== QUICK PAY DIALOG ===================== */
/* Customer aata hai slip lekar — invoice # ya phone se search karo, fast pay screen kholo */
function openQuickPay() {
  const html = `
    <h3>💰 ${t('qp.title')}</h3>
    <p class="sub">${t('qp.searchHint')}</p>

    <div class="field">
      <label>🔍 Search by Invoice # or Phone</label>
      <input id="qpSearch" placeholder="${t('qp.placeholder')}" autocomplete="off" style="font-size:16px;padding:14px;" autofocus/>
    </div>

    <div id="qpResults" style="min-height:200px;"></div>

    <div class="modal-footer">
      <button class="btn btn-ghost" onclick="closeModal()">Close</button>
    </div>
  `;
  openModal(html, { large: true, onOpen(m) {
    const inp = $('#qpSearch', m);
    const out = $('#qpResults', m);

    function renderResults() {
      const q = inp.value.trim().toLowerCase();
      if (!q) {
        // Show all orders with due > 0
        const dueOrders = DB.all('orders').filter(o => (o.due||0) > 0).sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
        if (!dueOrders.length) {
          out.innerHTML = '<div class="empty" style="padding:30px;"><div class="emoji">✅</div><h4>' + t('qp.noOutstanding') + '</h4><p>' + t('qp.allPaid') + '</p></div>';
          return;
        }
        out.innerHTML = `<div style="font-size:12px;color:var(--text-soft);margin-bottom:8px;">${t('qp.recentUnpaid')}</div>` + renderRows(dueOrders);
        return;
      }
      const digits = q.replace(/\D/g, '');
      const orders = DB.all('orders').filter(o => {
        const inv = String(o.invoiceNo || '');
        const c = DB.get('customers', o.customerId) || {};
        const phone = String(c.phone || '').replace(/\D/g, '');
        return inv.includes(digits) || phone.includes(digits) || (c.name||'').toLowerCase().includes(q);
      }).sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);

      if (!orders.length) {
        out.innerHTML = '<div class="empty" style="padding:30px;"><div class="emoji">🔍</div><h4>' + t('qp.noMatches') + '</h4><p>' + t('qp.tryDifferent') + '</p></div>';
        return;
      }
      out.innerHTML = renderRows(orders);
    }

    function renderRows(orders) {
      return `<table class="tbl" style="margin-top:6px;"><thead><tr><th>Invoice</th><th>Customer</th><th>Total</th><th>Paid</th><th>Due</th><th>Status</th><th>Action</th></tr></thead><tbody>` +
        orders.map(o => {
          const c = DB.get('customers', o.customerId) || { name:'Walk-in', phone:'' };
          const inv = o.invoiceNo ? `INV-${o.invoiceNo}` : '#'+o.id.slice(-6).toUpperCase();
          const due = o.due || 0;
          return `<tr>
            <td><b>${escapeHtml(inv)}</b></td>
            <td>${escapeHtml(c.name)}<br><small>${escapeHtml(c.phone||'')}</small></td>
            <td>${fmtMoney(o.total)}</td>
            <td style="color:var(--success);">${fmtMoney(o.paid)}</td>
            <td style="color:${due>0?'var(--danger)':'var(--success)'};font-weight:700;">${fmtMoney(due)}</td>
            <td>
        <span class="badge ${o.status}">${o.status}</span>
        ${(o.status === 'ready' && o.location) ? `<br><span style="font-size:10px;font-weight:700;color:#000;background:#fef08a;padding:2px 6px;border-radius:6px;border:1px solid #f59e0b;margin-top:4px;display:inline-block;">📍 ${escapeHtml(o.location)}</span>` : ''}
      </td>
            <td>
              ${due > 0
                ? `<button class="btn btn-success btn-sm" data-qpay="${o.id}">💰 ${t('rcv.title')}</button>`
                : `<span style="color:var(--success);font-weight:700;">✅ ${t('ord.paid')}</span>`
              }
              <button class="btn btn-secondary btn-sm" data-qview="${o.id}">👁️</button>
            </td>
          </tr>`;
        }).join('') + '</tbody></table>';
    }

    inp.oninput = renderResults;
    out.addEventListener('click', (e) => {
      const payBtn = e.target.closest('[data-qpay]');
      const viewBtn = e.target.closest('[data-qview]');
      if (payBtn) { closeModal(); setTimeout(() => openReceivePayment(payBtn.dataset.qpay), 150); }
      if (viewBtn) { closeModal(); setTimeout(() => openInvoice(viewBtn.dataset.qview), 150); }
    });

    renderResults();
  }});
}

/* Make globally available */
window.openReceivePayment = openReceivePayment;
window.openQuickPay = openQuickPay;
window.printPaymentReceipt = printPaymentReceipt;

function openPartialDelivery(orderId) {
  const o = DB.get('orders', orderId);
  if (!o) return;
  const c = DB.get('customers', o.customerId) || {};
  
  const items = (o.items || []).map(item => ({ ...item }));
  // Work on a modal-local copy; do not mutate DB._data if the cashier cancels.
  items.forEach(it => {
    if (typeof it.deliveredQty === 'undefined') {
      it.deliveredQty = it.delivered ? it.qty : 0;
    }
    if (typeof it.rewashQty === 'undefined') {
      it.rewashQty = (!it.delivered && it.redryclean) ? it.qty : 0;
    }
  });

  const html = `
    <h3>🛍️ Partial Delivery — INV-${o.invoiceNo || o.id.slice(-6).toUpperCase()}</h3>
    <p class="sub">Customer: ${escapeHtml(c.name)}</p>
    <div style="background:var(--surface-alt);padding:14px;border-radius:10px;margin-bottom:14px;">
      <p style="margin:0 0 10px 0;font-size:13px;color:var(--text-soft);">Enter the exact quantity being delivered or sent for free re-wash today.</p>
      <table class="tbl" style="width:100%;font-size:13px;">
        <thead><tr><th>Item</th><th style="text-align:center;">Delivered</th><th style="text-align:center;">Re-Wash</th></tr></thead>
        <tbody>
          ${items.map((it, idx) => `
            <tr>
              <td style="padding:8px 4px;"><b>${escapeHtml(it.name)}</b><br><small style="color:var(--text-soft);">Total Qty: ${it.qty}</small></td>
              <td style="text-align:center;padding:8px 4px;">
                <input type="number" id="pd_del_${idx}" value="${it.deliveredQty}" min="0" max="${it.qty}" style="width:60px;text-align:center;padding:6px;border:1px solid var(--border);border-radius:6px;font-weight:bold;" onchange="const max=${it.qty}; let v=parseInt(this.value)||0; if(v>max)this.value=max; else if(v<0)this.value=0;"/>
              </td>
              <td style="text-align:center;padding:8px 4px;">
                <input type="number" id="pd_rewash_${idx}" value="${it.rewashQty}" min="0" max="${it.qty}" style="width:60px;text-align:center;padding:6px;border:1px solid var(--border);border-radius:6px;font-weight:bold;" onchange="const max=${it.qty}; let v=parseInt(this.value)||0; if(v>max)this.value=max; else if(v<0)this.value=0;"/>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    
    <div class="form-row cols-2" id="pdPaySec">
      <div class="field">
        <label>Receive Payment (Remaining Due: <b style="color:var(--danger);">${fmtMoney(o.due)}</b>)</label>
        <input type="number" id="pdAddPay" value="0" min="0" max="${o.due}"/>
      </div>
      <div class="field">
        <label>Payment Method</label>
        <select id="pdPayMethod">
          <option value="cash" ${!o.paymentMethod || o.paymentMethod==='cash'?'selected':''}>${t('rcv.cash')}</option>
          <option value="card" ${o.paymentMethod==='card'?'selected':''}>${t('rcv.card')}</option>
          <option value="bank" ${o.paymentMethod==='bank'?'selected':''}>${t('rcv.bank')}</option>
          <option value="online" ${o.paymentMethod==='online'?'selected':''}>${t('rcv.online')}</option>
          <option value="jazzcash" ${o.paymentMethod==='jazzcash'?'selected':''}>${t('rcv.jazzcash')}</option>
          <option value="easypaisa" ${o.paymentMethod==='easypaisa'?'selected':''}>${t('rcv.easypaisa')}</option>
          <option value="cheque" ${o.paymentMethod==='cheque'?'selected':''}>${t('rcv.cheque')}</option>
        </select>
      </div>
    </div>
    
    <div class="modal-footer">
      <button class="btn btn-ghost" id="pdCancelBtn">Cancel</button>
      <button class="btn btn-warning" id="pdPrintBtn">🖨️ Print Partial Slip</button>
      <button class="btn btn-primary" id="pdSaveBtn">💾 Save Delivery</button>
    </div>
  `;

  openModal(html, { onOpen(m) {
    if (o.due === 0) $('#pdPaySec', m).style.display = 'none';

    $('#pdCancelBtn', m).onclick = closeModal;
    
    const collectData = () => {
      let totalDelivered = 0;
      let totalQty = 0;
      
      items.forEach((it, idx) => {
        totalQty += it.qty;
        let dQty = parseInt($('#pd_del_' + idx, m).value) || 0;
        let rQty = parseInt($('#pd_rewash_' + idx, m).value) || 0;
        
        // Prevent exceeding total quantity
        if (dQty + rQty > it.qty) {
          rQty = it.qty - dQty; // prioritize delivered, clamp rewash
        }
        
        it.deliveredQty = dQty;
        it.rewashQty = rQty;
        // Keep legacy flags synced for backward compatibility
        it.delivered = (dQty === it.qty);
        it.redryclean = (rQty > 0);
        
        totalDelivered += dQty;
      });
      
      let newStatus = o.status;
      if (totalDelivered === 0) newStatus = 'ready';
      else if (totalDelivered === totalQty) newStatus = 'delivered';
      else newStatus = 'partial'; // custom status

      const current = DB.get('orders', orderId);
      if (!current) { toast('Invoice not found', 'error'); return null; }
      const addPay = Math.max(0, +$('#pdAddPay', m)?.value || 0);
      const liveDue = Math.max(0, (+current.total || 0) - (+current.paid || 0));
      if (addPay > liveDue) {
        toast('This invoice balance changed on another device. Reopen the form before recording payment.', 'warning');
        return null;
      }
      const patch = { status: newStatus, items };
      if (addPay > 0) {
        const method = $('#pdPayMethod', m).value || 'cash';
        patch.paymentMethod = method;
        patch.paymentsLog = appendPaymentReceipt(current, addPay, method, 'Received during partial delivery');
      }
      return patch;
    };

    $('#pdSaveBtn', m).onclick = () => {
      if (!requireOrderSnapshot(orderId, o)) return;
      const patch = collectData();
      if (!patch) return;
      DB.update('orders', orderId, patch);
      closeModal(); toast('Partial delivery saved','success'); renderOrdersBody();
    };

    $('#pdPrintBtn', m).onclick = () => {
      if (!requireOrderSnapshot(orderId, o)) return;
      const patch = collectData();
      if (!patch) return;
      DB.update('orders', orderId, patch);
      closeModal();
      printPartialSlip(orderId);
      renderOrdersBody();
    };
  }});
}

function printPartialSlip(orderId) {
  const o = DB.get('orders', orderId);
  const c = DB.get('customers', o.customerId) || { name: 'Customer' };
  const s = DB.settings();
  const invoiceNo = o.invoiceNo ? `INV-${o.invoiceNo}` : '#' + o.id.slice(-6).toUpperCase();
  
  const deliveredItems = [];
  const pendingItems = [];
  const redryItems = [];

  o.items.forEach(it => {
    const dQty = it.deliveredQty || 0;
    const rQty = it.rewashQty || 0;
    const pQty = it.qty - dQty - rQty;
    
    if (dQty > 0) deliveredItems.push({ name: it.name, qty: dQty });
    if (pQty > 0) pendingItems.push({ name: it.name, qty: pQty });
    if (rQty > 0) redryItems.push({ name: it.name, qty: rQty });
  });

  const html = `
    <div style="font-family:sans-serif;width:280px;padding:10px;color:#000;">
      <h2 style="text-align:center;margin:0;font-size:20px;">${escapeHtml(s.shopName)}</h2>
      <div style="text-align:center;font-size:12px;font-weight:bold;margin:4px 0 10px;border-bottom:2px dashed #000;padding-bottom:4px;">
        PARTIAL DELIVERY SLIP
      </div>
      <div style="margin-bottom:12px; line-height:1.5;">
        <div style="font-size:20px;font-weight:900;">INV: ${invoiceNo}</div>
        <div style="font-size:18px;font-weight:bold;">${escapeHtml(c.name)}</div>
        <div style="font-size:16px;font-weight:bold;color:#333;">${new Date().toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' })}</div>
      </div>
      
      ${deliveredItems.length ? `
        <div style="border:1px solid #000;padding:4px;margin-bottom:8px;">
          <b style="font-size:12px;">✅ GIVEN TO CUSTOMER:</b>
          <div style="font-size:14px;margin-top:4px;font-weight:bold;">
            ${deliveredItems.map(it => `• ${escapeHtml(it.name)} ×${it.qty}`).join('<br>')}
          </div>
        </div>
      ` : ''}
      
      ${pendingItems.length ? `
        <div style="border:1px dashed #000;padding:4px;margin-bottom:8px;">
          <b style="font-size:12px;">⏳ PENDING (Still in shop):</b>
          <div style="font-size:14px;margin-top:4px;">
            ${pendingItems.map(it => `• ${escapeHtml(it.name)} ×${it.qty}`).join('<br>')}
          </div>
        </div>
      ` : ''}

      ${redryItems.length ? `
        <div style="border:2px solid #000;padding:4px;margin-bottom:8px;">
          <b style="font-size:12px;">🌀 RE-WASH (Free):</b>
          <div style="font-size:14px;margin-top:4px;">
            ${redryItems.map(it => `• ${escapeHtml(it.name)} ×${it.qty}`).join('<br>')}
          </div>
        </div>
      ` : ''}

      <div style="text-align:center;margin-top:10px;font-size:14px;font-weight:bold;border-top:1px dashed #000;padding-top:6px;">
        Remaining Balance: ${fmtMoney(o.due)}
      </div>
    </div>
  `;
  
  const wrap = document.createElement('div');
  wrap.innerHTML = html;
  if (typeof printElement === 'function') printElement(wrap, { title: 'Partial Delivery' });
}
