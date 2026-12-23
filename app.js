// ==========================================
// INISIALISASI SUPABASE & STATE GLOBAL
// ==========================================
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, supplySso.options);

function requestedCompanySlug() {
  const params = new URLSearchParams(location.search);
  const slugs = [...params.getAll('c'), ...params.getAll('company')];
  if (!slugs.length) return null;
  return slugs.length === 1 && /^[a-z0-9-]+$/.test(slugs[0]) ? slugs[0] : '';
}

const loginSlug = requestedCompanySlug();
const ssoLink = document.getElementById('login-sso');
if (loginSlug === '') {
  ssoLink.removeAttribute('href');
  ssoLink.textContent = 'Tautan perusahaan tidak valid. Periksa kode perusahaan.';
} else {
  const destination = location.origin + (loginSlug ? '?c=' + loginSlug : '');
  ssoLink.href = 'https://account.veropsa.com/?next=' + encodeURIComponent(destination);
}

let state = {
  user: null,
  company: null,
  profile: null,
  driveConfig: null,
  settings: {},
  categories: [],
  partners: [],
  items: [],
  transactions: [],
  dashboardTransactions: [],
  recentTransactions: [],
  partnerPrices: []
};

// ==========================================
// UTILITAS & FORMATTER
// ==========================================
function getActiveCompanyId() {
  return state.company?.id || null;
}

function requireCompanyId() {
  const companyId = getActiveCompanyId();
  if (!companyId) showToast('Perusahaan aktif tidak ditemukan. Silakan login ulang.', 'error');
  return companyId;
}

function requireModuleCompany(tab) {
  if (!userCanAccessTab(tab)) {
    showToast('Anda tidak memiliki akses ke modul ini.', 'error');
    return null;
  }
  return requireCompanyId();
}

function assertActiveCompany(companyId) {
  if (!companyId || companyId !== getActiveCompanyId()) throw new Error('Perusahaan aktif berubah. Muat ulang data.');
}

function companyRead(table, columns) {
  const companyId = getActiveCompanyId();
  if (!companyId) throw new Error('Perusahaan aktif tidak ditemukan.');
  return db.from(table).select(columns).eq('company_id', companyId);
}

async function fetchAllPaged(queryBuilderFn, { pageSize = 1000, maxPages = 100 } = {}) {
  const companyId = getActiveCompanyId();
  const version = loginVersion;
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    // Buat builder baru agar filter dan urutan tidak terduplikasi di halaman selanjutnya.
    const { data, error } = await queryBuilderFn()
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    if (version !== loginVersion || companyId !== getActiveCompanyId()) throw new Error('Sesi atau perusahaan aktif berubah.');
    if (!Array.isArray(data)) throw new Error('Respons data tidak lengkap.');
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
  throw new Error('Batas halaman tercapai. Persempit periode agar data tidak terpotong.');
}

function filterMonth(query, month, field = 'transaction_date') {
  if (!month) return query;
  const [year, number] = month.split('-').map(Number);
  const nextMonth = getLocalDateString(new Date(year, number, 1));
  return query.gte(field, month + '-01').lt(field, nextMonth);
}

function isCompanyAdmin() {
  const p = state.profile;
  if (!p || p.is_active === false) return false;
  const roles = ['owner', 'admin', 'super_admin', 'company_admin', 'superadmin'];
  return p.is_super_admin === true || roles.includes(state.companyRole) || roles.includes(p.role);
}

function canDeleteTransaction() {
  return isCompanyAdmin() ||
    (state.profile?.is_active !== false && state.profile?.can_delete_tx === true);
}

function canViewPrices() {
  return state.profile?.is_active !== false &&
    (state.profile?.is_super_admin === true || state.profile?.can_view_prices === true);
}

function formatRupiah(num) {
  if (!canViewPrices()) return '-';
  return 'Rp ' + Math.round(Number(num) || 0).toLocaleString('id-ID');
}

function getLocalDateString(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  const bg = type === 'error' ? 'bg-swiss-red text-white' : 'bg-swiss-ink text-white';
  el.className = `${bg} px-4 py-3 text-xs font-mono border border-swiss-ink shadow-sm transition-opacity duration-300`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, 3500);
}

function formatStockBreakdown(item, plain = false) {
  const total = Number(item.current_stock) || 0;
  const baseUnit = item.base_unit || 'PCS';
  const units = (item.item_units || [])
    .filter(u => Number(u.conversion_factor) > 1)
    .sort((a, b) => Number(b.conversion_factor) - Number(a.conversion_factor));

  if (total === 0 || units.length === 0) {
    const label = `${total} ${baseUnit}`;
    return plain ? label : escapeHtml(label);
  }

  const isNegative = total < 0;
  let remaining = Math.abs(total);
  const parts = [];

  for (const u of units) {
    const factor = Number(u.conversion_factor);
    const count = Math.floor(remaining / factor);
    if (count > 0) {
      parts.push(`${count} ${u.unit_name}`);
      remaining = Math.round((remaining - count * factor) * 1000) / 1000;
    }
  }

  if (remaining > 0 || parts.length === 0) {
    parts.push(`${remaining} ${baseUnit}`);
  }

  const formatted = (isNegative ? '-' : '') + parts.join(', ');
  const base = `${total} ${baseUnit}`;
  if (plain) return formatted === base ? formatted : `${formatted} (${base})`;
  return formatted === base ? escapeHtml(formatted)
    : `${escapeHtml(formatted)} <span class="text-swiss-muted font-normal">(${escapeHtml(base)})</span>`;
}

function formatStockPlain(item) {
  return formatStockBreakdown(item, true);
}

function contractPrice(itemId, partnerId, unit, contracts = state.partnerPrices) {
  if (!partnerId || !unit) return null;
  const match = contracts.find(p => p.partner_id === partnerId && p.item_id === itemId &&
    String(p.unit_name || '').trim().toUpperCase() === unit.trim().toUpperCase());
  if (match?.custom_price == null || match.custom_price === '') return null;
  const price = Number(match.custom_price);
  return Number.isFinite(price) && price >= 0 ? price : null;
}

// Harga manual dijaga oleh autoFillRowPrice. Kontrak berlaku per satuan, riwayat per base.
function calculateAutoSellSubtotal(itemId, partnerId, inputQty, inputUnit, factor, recalled = null,
    item = state.items.find(i => i.id === itemId), contracts = state.partnerPrices) {
  if (!item || !inputQty) return 0;
  const qty = Number(inputQty);
  const baseQty = qty * Number(factor || 1);
  const contract = contractPrice(itemId, partnerId, inputUnit, contracts);
  if (contract !== null) return qty * contract;
  if (recalled > 0) return baseQty * recalled;
  const unit = (item.item_units || []).find(u =>
    String(u.unit_name).toUpperCase() === String(inputUnit).toUpperCase());
  if (Number(unit?.sell_price) > 0) return qty * Number(unit.sell_price);
  return baseQty * (Number(item.default_sell_price) || 0);
}

// ==========================================
// AUTENTIKASI (LOGIN / LOGOUT)
// ==========================================
async function checkSession() {
  const { data: { session } } = await db.auth.getSession();
  if (session) {
    await showApp();
  } else {
    showLogin();
  }
}

function showLogin() {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app-screen').classList.add('hidden');
}

let loginVersion = 0;

async function showApp() {
  const version = ++loginVersion;
  try {
    if (!await loadActiveSupplyTenant(version) || version !== loginVersion) return;
    const first = ALL_TABS_META.find(tab => userCanAccessTab(tab.id));
    applyUserPermissions();
    applyWhiteLabel();
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('user-email-display').textContent = state.user.email;
    document.getElementById('no-module-access').classList.toggle('hidden', Boolean(first));
    document.getElementById('app-screen').classList.remove('hidden');
    if (!first) return;

    const today = getLocalDateString();
    document.getElementById('tx-date').value = today;
    document.getElementById('filter-tx-month').value = today.substring(0, 7);
    document.getElementById('filter-receipt-month').value = today.substring(0, 7);
    await loadAllData(true);
    if (version !== loginVersion) return;
    if (userCanAccessTab('transactions')) {
      injectARFormControls();
      injectShippingControls();
      onTxTypeChange();
      resetCart();
    }
    switchTab(first.id);
    if (first.id === 'dashboard' && arCanAccess()) await loadARData();
  } catch (err) {
    if (version === loginVersion) showSupplyBlockedOverlay('Akses Supply Dibatasi', 'Gagal memeriksa akses. Muat ulang halaman untuk mencoba lagi.');
  }
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('login-btn');
  const errEl = document.getElementById('login-error');
  errEl.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Memeriksa akun...';

  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;

  const { error } = await db.auth.signInWithPassword({ email, password });
  btn.disabled = false;
  btn.textContent = 'Masuk ke Sistem →';

  if (error) {
    errEl.textContent = 'Login gagal: ' + error.message;
    errEl.classList.remove('hidden');
    return;
  }
  await showApp();
});

async function logout() {
  const draftKey = getSODraftKey();
  loginVersion++;
  resetSupplySession();
  try {
    await db.auth.signOut();
  } finally {
    removeSODraft(draftKey);
    removeSODraft('atk_so_draft_v1');
    supplySso.clearSession(SUPABASE_URL);
    window.location.reload();
  }
}

document.getElementById('mobile-menu-toggle').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('hidden');
});

// ==========================================
// NAVIGASI TAB
// ==========================================
function switchTab(tabName) {
  if (!userCanAccessTab(tabName)) {
    return showToast('Anda tidak memiliki izin mengakses menu tersebut.', 'error');
  }
  document.querySelectorAll('.tab-section').forEach(s => s.classList.add('hidden'));
  document.getElementById(`tab-${tabName}`).classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });

  if (window.innerWidth < 768) {
    document.getElementById('sidebar').classList.add('hidden');
  }

  if (tabName === 'reports') {
    loadStockCard();
    loadReceiptGallery();
  } else if (tabName === 'stockopname') loadStockOpname();
  else if (tabName === 'recap') {
    injectLembagaExportBtn();
    injectNotaBeliExportBtn();
    loadRecapData();
    if (arCanAccess()) loadARData();
  } else if (tabName === 'prices') loadPriceAnalysis();
  else if (tabName === 'pricing') loadPricingAndProfit();
  else if (tabName === 'settings' && state.profile.is_super_admin) loadUserManagement();
}

// ==========================================
// IDENTITAS PERUSAHAAN
// ==========================================
function applyWhiteLabel() {
  if (!state.company) return;
  applySupplyBranding(state.company);
  const s = state.settings;
  const integrations = userCanAccessTab('settings') && state.driveConfig?.company_id === getActiveCompanyId()
    ? state.driveConfig.integrations : {};
  document.getElementById('set-company').value = s.company_name || '';
  document.getElementById('set-subtitle').value = s.subtitle || '';
  document.getElementById('set-address').value = s.address || '';
  document.getElementById('set-admin-wa').value = s.admin_wa || '';
  document.getElementById('set-gdrive-url').value = integrations.supply_drive_webhook || '';
  document.getElementById('set-gdrive-key').value = integrations.supply_drive_secret || '';
}

function populateDropdowns() {
  const filterCat = document.getElementById('filter-item-cat');
  const prevCat = filterCat.value;
  filterCat.innerHTML = '<option value="">Semua Kategori</option>' +
    state.categories.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
  filterCat.value = prevCat;

  const itemCategory = document.getElementById('item-category');
  const selectedCategory = itemCategory.value;
  itemCategory.innerHTML = '<option value="">-- Tanpa Kategori --</option>' +
    state.categories.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
  if (selectedCategory) itemCategory.value = selectedCategory;

  const repItem = document.getElementById('report-item-select');
  const prevRep = repItem.value;
  repItem.innerHTML = '<option value="">-- Pilih Barang --</option>' +
    state.items.map(i => `<option value="${escapeHtml(i.id)}">[${escapeHtml(i.sku)}] ${escapeHtml(i.name)}</option>`).join('');
  if (prevRep) repItem.value = prevRep;

  updatePartnerDropdown();
  populatePricingDropdowns();
}

// ==========================================
// 1. DASHBOARD
// ==========================================
async function fetchDashboardData() {
  const now = new Date();
  // Satu himpunan minimal untuk KPI bulan ini dan kedua rentang grafik.
  const start = getLocalDateString(new Date(now.getFullYear(), now.getMonth() - 5, 1));
  const end = getLocalDateString(new Date(now.getFullYear(), now.getMonth() + 1, 1));
  const [activity, recent] = await Promise.all([
    fetchAllPaged(() => companyRead('transactions', 'transaction_date, type')
      .gte('transaction_date', start).lt('transaction_date', end).order('transaction_date')),
    companyRead('transactions', 'id, transaction_date, reference_no, type, partners(name)')
      .order('transaction_date', { ascending: false }).order('created_at', { ascending: false })
      .order('id', { ascending: true }).limit(8)
  ]);
  if (recent.error) throw recent.error;
  if (!Array.isArray(recent.data)) throw new Error('Daftar transaksi terbaru tidak lengkap.');
  return { activity, recent: recent.data };
}

function renderDashboard() {
  const lowItems = state.items.filter(i => Number(i.current_stock) <= Number(i.min_stock));
  const currentMonth = getLocalDateString().substring(0, 7);
  const monthTx = state.dashboardTransactions.filter(t => (t.transaction_date || '').startsWith(currentMonth));
  const totalValue = state.items.reduce((sum, i) => sum + (Math.max(0, Number(i.current_stock)) * Number(i.avg_cost || 0)), 0);

  document.getElementById('kpi-total-items').textContent = state.items.length;
  document.getElementById('kpi-low-stock').textContent = lowItems.length;
  document.getElementById('kpi-month-tx').textContent = monthTx.length;
  document.getElementById('kpi-stock-value').textContent = formatRupiah(totalValue);

  const lowBody = document.getElementById('dash-low-stock-body');
  if (lowItems.length === 0) {
    lowBody.innerHTML = '<tr><td colspan="3" class="p-4 text-center text-swiss-muted font-mono">Semua stok dalam batas aman.</td></tr>';
  } else {
    lowBody.innerHTML = lowItems.slice(0, 8).map(i => `
      <tr>
        <td class="p-3"><div class="font-semibold">${escapeHtml(i.name)}</div><div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(i.sku)}</div></td>
        <td class="p-3 font-mono font-bold text-swiss-red">${formatStockBreakdown(i)}</td>
        <td class="p-3 font-mono text-swiss-muted">${i.min_stock} ${escapeHtml(i.base_unit)}</td>
      </tr>
    `).join('');
  }
  renderDashboardChart();

  const recentBody = document.getElementById('dash-recent-tx-body');
  if (state.recentTransactions.length === 0) {
    recentBody.innerHTML = '<tr><td colspan="3" class="p-4 text-center text-swiss-muted font-mono">Belum ada transaksi.</td></tr>';
  } else {
    recentBody.innerHTML = state.recentTransactions.map(t => `
      <tr class="hover:bg-neutral-50 cursor-pointer" data-action="detail" data-tx-id="${escapeHtml(t.id)}">
        <td class="p-3"><div class="font-mono font-semibold">${escapeHtml(t.reference_no)}</div><div class="text-[10px] text-swiss-muted font-mono">${escapeHtml(t.transaction_date)}</div></td>
        <td class="p-3">${renderTypeBadge(t.type)}</td>
        <td class="p-3">${escapeHtml(t.partners?.name || '-')}</td>
      </tr>
    `).join('');
  }
}

function renderTypeBadge(type) {
  if (type === 'IN') return '<span class="px-2 py-0.5 bg-swiss-ink text-white font-mono text-[10px] uppercase">MASUK</span>';
  if (type === 'OUT') return '<span class="px-2 py-0.5 bg-swiss-red text-white font-mono text-[10px] uppercase">KELUAR</span>';
  return '<span class="px-2 py-0.5 border border-swiss-ink font-mono text-[10px] uppercase">OPNAME</span>';
}

// ==========================================
// 2. TRANSAKSI (MODE KERANJANG + AUTO-FILL HARGA + FOTO NOTA)
// ==========================================
function generateRefNo(type) {
  const prefix = type === 'IN' ? 'IN' : type === 'OUT' ? 'OUT' : 'ADJ';
  const now = new Date();
  const ym = String(now.getFullYear()).slice(-2) + String(now.getMonth() + 1).padStart(2, '0');
  const rand = String(Math.floor(100 + Math.random() * 900));
  return `${prefix}-${ym}-${rand}`;
}

function cartHasContent() {
  return Array.from(document.querySelectorAll('#cart-rows .cart-row')).some(row =>
    row.querySelector('.cart-item').value || Number(row.querySelector('.cart-subtotal').value) ||
    row.dataset.missingItem || row.dataset.ocrFile) ||
    Boolean(Number(document.getElementById('tx-shipping-cost')?.value));
}

function changeTransactionType() {
  const select = document.getElementById('tx-type');
  const previous = select.dataset.activeType || 'IN';
  if (select.value === previous) return;
  if (document.getElementById('btn-save-tx').disabled || (cartHasContent() &&
      !confirm('Ganti jenis transaksi? Barang dan jumlah tetap ada. Harga, partner, ongkir, dan pembayaran akan diatur ulang.'))) {
    select.value = previous;
    return;
  }
  document.getElementById('tx-partner').value = '';
  setPaymentFields();
  for (const id of ['tx-shipping-cost', 'tx-shipping-note']) {
    const input = document.getElementById(id);
    if (input) input.value = id === 'tx-shipping-cost' ? '0' : '';
  }
  for (const row of document.querySelectorAll('#cart-rows .cart-row')) {
    delete row.dataset.manualPrice;
    row.dataset.priceReset = '1';
    row.querySelector('.cart-subtotal').value = '0';
  }
  onTxTypeChange();
}

function onTxTypeChange() {
  const select = document.getElementById('tx-type');
  const type = select.value;
  select.dataset.activeType = type;
  document.getElementById('tx-ref').value = generateRefNo(type);
  const label = document.getElementById('tx-partner-label');
  if (type === 'IN') label.textContent = 'Supplier / Toko';
  else if (type === 'OUT') label.textContent = 'Divisi / Customer';
  else label.textContent = 'Unit / Keterangan (Opsional)';
  updatePartnerDropdown();
  refreshPartnerPrices();
  document.dispatchEvent(new Event('tx-mode-change'));
}

function updatePartnerDropdown() {
  const type = document.getElementById('tx-type').value;
  const select = document.getElementById('tx-partner');
  const prevVal = select.value;
  const filtered = state.partners.filter(p => {
    if (type === 'IN') return p.type === 'SUPPLIER';
    if (type === 'OUT') return p.type === 'INTERNAL' || p.type === 'CUSTOMER';
    return true;
  });

  select.innerHTML = '<option value="">-- Pilih / Opsional --</option>' +
    filtered.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.type)})</option>`).join('');
  if (filtered.some(p => p.id === prevVal)) select.value = prevVal;
}

document.getElementById('tx-partner').addEventListener('change', refreshPartnerPrices);

function autoFillRowPrice(rowId) {
  if (!canViewPrices()) return;
  const type = document.getElementById('tx-type').value;
  if (type !== 'OUT') return;

  const row = document.getElementById(rowId);
  if (!row || row.dataset.manualPrice === '1') return;
  const itemId = row.querySelector('.cart-item').value;
  if (!itemId) return;

  const partnerId = document.getElementById('tx-partner').value || null;
  const qty = Number(row.querySelector('.cart-qty').value) || 0;
  const [factor, inputUnit] = row.querySelector('.cart-unit').value.split('|');
  const info = !historicalLine(row) && contractPrice(itemId, partnerId, inputUnit) === null
    ? window._partnerLastPrices[partnerCacheKey(partnerId)]?.[itemId] : null;
  setRowPriceHint(row, info
    ? `★ Harga terakhir instansi (${formatRupiah(info.unitPrice)}/satuan dasar • ${info.date})` : '');
  const autoSub = calculateAutoSellSubtotal(itemId, partnerId, qty, inputUnit, factor, info?.unitPrice);
  row.querySelector('.cart-subtotal').value = Math.round(autoSub);
}

function resetCart() {
  setPaymentFields();
  partnerPriceSequence++;
  document.dispatchEvent(new Event('tx-draft-reset'));
  document.getElementById('cart-rows').innerHTML = '';
  document.getElementById('tx-notes').value = '';
  document.getElementById('tx-receipt-file').value = '';
  addCartRow();
  recalcGrandTotal();
}

function cartItemOptions() {
  return '<option value="">-- Pilih Barang --</option>' +
    state.items.map(i => `<option value="${escapeHtml(i.id)}">[${escapeHtml(i.sku)}] ${escapeHtml(i.name)} (Stok: ${escapeHtml(i.current_stock)} ${escapeHtml(i.base_unit)})</option>`).join('');
}

function markMissingItem(row) {
  if (row.dataset.missingItem === '1') return;
  row.dataset.missingItem = '1';
  const warning = document.createElement('p');
  warning.className = 'missing-item-warning mt-1 text-xs font-semibold text-red-700';
  warning.textContent = 'Barang tidak ditemukan di Master Barang. Pilih barang pengganti atau hapus baris ini.';
  row.firstElementChild.appendChild(warning);
}

function setItemsAndRefreshCart(itemRes) {
  if (itemRes.error) throw itemRes.error;
  state.items = itemRes.data || [];
  const options = cartItemOptions();
  for (const row of document.querySelectorAll('#cart-rows .cart-row')) {
    const select = row.querySelector('.cart-item');
    const selectedId = select.value;
    // Muat ulang satuan tanpa menganggapnya sebagai penggantian barang.
    select.innerHTML = options;
    select.value = selectedId;
    if (!selectedId) continue;
    const item = state.items.find(i => i.id === selectedId);
    if (item && select.value) refreshCartUnits(row, item);
    else markMissingItem(row);
  }
  recalcGrandTotal();
}

function addCartRow() {
  const container = document.getElementById('cart-rows');
  const rowId = 'row-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
  const div = document.createElement('div');
  div.id = rowId;
  div.className = 'cart-row grid grid-cols-1 md:grid-cols-12 gap-2 p-3 border border-swiss-line bg-neutral-50 items-end';

  div.innerHTML = `
    <div class="md:col-span-4">
      <label class="block font-mono text-[10px] uppercase text-swiss-muted mb-1">Barang</label>
      <select class="cart-item swiss-input text-xs" onchange="onCartItemChange('${rowId}')">${cartItemOptions()}</select>
    </div>
    <div class="md:col-span-2">
      <label class="block font-mono text-[10px] uppercase text-swiss-muted mb-1">Qty</label>
      <input type="number" step="any" value="1" class="cart-qty swiss-input text-xs font-mono" oninput="recalcRow('${rowId}')" />
    </div>
    <div class="md:col-span-2">
      <label class="block font-mono text-[10px] uppercase text-swiss-muted mb-1">Satuan</label>
      <select class="cart-unit swiss-input text-xs font-mono" onchange="onCartUnitChange('${rowId}')">
        <option value="1|PCS">PCS</option>
      </select>
    </div>
    <div class="price-sensitive md:col-span-3">
      <label class="block font-mono text-[10px] uppercase text-swiss-muted mb-1">Total Harga Baris (Rp)</label>
      <input type="number" min="0" value="0" class="cart-subtotal swiss-input text-xs font-mono" oninput="recalcGrandTotal()" placeholder="0" />
    </div>
    <div class="md:col-span-1 flex items-center justify-between md:justify-end gap-2">
      <span class="cart-base-preview font-mono text-[10px] text-swiss-muted md:hidden"></span>
      <button type="button" onclick="removeCartRow('${rowId}')" class="border border-swiss-ink px-2.5 py-2 text-xs font-mono hover:bg-swiss-red hover:text-white hover:border-swiss-red">✕</button>
    </div>
  `;
  container.appendChild(div);
}

function removeCartRow(rowId) {
  const rows = document.querySelectorAll('.cart-row');
  if (rows.length <= 1) {
    const row = document.getElementById(rowId);
    if (!row?.dataset.ocrFile && !row?.dataset.missingItem) return;
    addCartRow();
  }
  document.getElementById(rowId)?.remove();
  recalcGrandTotal();
}

function onCartItemChange(rowId) {
  const row = document.getElementById(rowId);
  const itemId = row.querySelector('.cart-item').value;
  const itemChanged = row.dataset.priceItemId !== itemId;
  if (itemChanged) {
    delete row.dataset.historicalUnit;
    delete row.dataset.historicalFactor;
    row.dataset.priceItemId = itemId;
    delete row.dataset.manualPrice;
    clearPartnerPrice(row);
  }
  const item = state.items.find(i => i.id === itemId);

  if (!item) {
    if (row.dataset.editDetail === '1') markMissingItem(row);
    recalcGrandTotal();
    row.querySelector('.cart-unit').innerHTML = '<option value="1|PCS">PCS</option>';
    return;
  }
  delete row.dataset.missingItem;
  row.querySelector('.missing-item-warning')?.remove();
  refreshCartUnits(row, item, itemChanged);
}

function onCartUnitChange(rowId) {
  const row = document.getElementById(rowId);
  if (row.dataset.historicalUnit) {
    delete row.dataset.historicalUnit;
    delete row.dataset.historicalFactor;
    row.querySelector('.cart-unit option[data-historical]')?.remove();
  }
  recalcRow(rowId);
  recallRowPrice(row);
}

function selectHistoricalUnit(row) {
  const select = row.querySelector('.cart-unit');
  const { historicalFactor: factor, historicalUnit: unit } = row.dataset;
  const value = `${factor}|${unit}`;
  if (!Array.from(select.options).some(o => o.value === value)) {
    const option = new Option(`${unit} (x${factor}, historis)`, value);
    option.dataset.historical = '1';
    select.appendChild(option);
  }
  select.value = value;
}

function refreshCartUnits(row, item, itemChanged = false) {
  const unitSelect = row.querySelector('.cart-unit');
  const previousValue = unitSelect.value;
  const previousUnit = previousValue.split('|')[1]?.trim().toUpperCase();
  let opts = `<option value="1|${escapeHtml(item.base_unit)}">${escapeHtml(item.base_unit)} (x1)</option>`;
  (item.item_units || []).forEach(u => {
    const priceTag = canViewPrices() && Number(u.sell_price) > 0 ? ` — ${formatRupiah(u.sell_price)}` : '';
    opts += `<option value="${escapeHtml(u.conversion_factor)}|${escapeHtml(u.unit_name)}">${escapeHtml(u.unit_name)} (x${escapeHtml(u.conversion_factor)}${priceTag})</option>`;
  });
  unitSelect.innerHTML = opts;
  if (window._editingTxId && row.dataset.historicalUnit) {
    selectHistoricalUnit(row);
    recalcRow(row.id, false);
    return;
  }
  // Nama satuan tetap sama meski faktor konversi di Master Barang berubah.
  const retained = !itemChanged && Array.from(unitSelect.options).find(
    option => option.value.split('|')[1].trim().toUpperCase() === previousUnit
  );
  if (retained) unitSelect.value = retained.value;

  // Beri OCR kesempatan mencocokkan satuan sebelum menghitung jumlah dasar.
  row.dispatchEvent(new CustomEvent('cart-units-updated', { detail: { unitRetained: Boolean(retained) } }));
  recalcRow(row.id, itemChanged || !window._editingTxId);
  if (itemChanged || previousValue !== unitSelect.value) recallRowPrice(row);
}

function historicalLine(row) {
  if (!row.dataset.historicalUnit || row.dataset.priceReset) return null;
  return window._editingTxOrig?.transaction_items?.[row.dataset.detailIndex] || null;
}

function historicalQuantity(detail, type) {
  if (detail.input_qty != null) return Number(detail.input_qty);
  // Nota lama dapat menyimpan hanya jumlah dasar dan faktor konversi.
  const qty = Number(detail.base_qty) / (Number(detail.conversion_factor) || 1);
  return type === 'ADJUSTMENT' ? qty : Math.abs(qty);
}

function historicalSubtotal(detail, qty) {
  const initial = Math.abs(historicalQuantity(detail, window._editingTxOrig?.type));
  const value = Number(detail.subtotal ?? 0);
  if (!initial || Math.abs(qty) === initial) return value;
  return Math.round(value * Math.abs(qty) / initial);
}

function recalcRow(rowId, updatePrice = true) {
  const row = document.getElementById(rowId);
  const qty = Number(row.querySelector('.cart-qty').value) || 0;
  const [factor] = row.querySelector('.cart-unit').value.split('|');
  const baseQty = qty * (Number(factor) || 1);
  const preview = row.querySelector('.cart-base-preview');
  if (preview) preview.textContent = `= ${baseQty} base`;
  if (!updatePrice) return;
  const detail = historicalLine(row);
  if (detail && row.dataset.manualPrice !== '1') {
    row.querySelector('.cart-subtotal').value = historicalSubtotal(detail, qty);
  } else {
    autoFillRowPrice(rowId);
  }
  recalcGrandTotal();
}

// Satu sumber untuk pratinjau total dan rincian yang dikirim saat simpan.
function validateCart() {
  const type = document.getElementById('tx-type').value;
  const purchase = type === 'IN';
  const adjustment = type === 'ADJUSTMENT' && userCanAccessTab('stockopname');
  const ship = document.getElementById('tx-shipping-cost');
  const shipping = adjustment ? 0 : Number(ship?.value || 0);
  let issue = '';
  if (!adjustment && (ship?.validity.badInput || !Number.isFinite(shipping) || shipping < 0)) {
    issue = 'Ongkir harus berupa angka nol atau lebih.';
  }
  const items = [];
  const outgoing = [];
  let subtotal = 0;
  for (const row of document.querySelectorAll('#cart-rows .cart-row')) {
    const itemId = row.querySelector('.cart-item').value;
    const inputQty = Number(row.querySelector('.cart-qty').value);
    const [factorStr, inputUnit] = row.querySelector('.cart-unit').value.split('|');
    const factor = Number(factorStr);
    const price = row.querySelector('.cart-subtotal');
    const value = Number(price.value);
    if (!itemId) {
      if (row.dataset.missingItem) issue ||= 'Pilih barang pengganti atau hapus baris bertanda merah.';
      else if (row.dataset.ocrUnmatched) issue ||= 'Pilih barang atau hapus baris kuning hasil scan sebelum menyimpan.';
      else if (price.validity.badInput || value !== 0) issue ||= 'Pilih barang untuk baris berharga atau kosongkan nominalnya.';
      continue;
    }
    if (!Number.isFinite(inputQty) || !inputQty || (inputQty < 0 && !adjustment)) {
      issue ||= 'Jumlah harus lebih dari nol, kecuali pengurangan stok saat penyesuaian.';
      continue;
    }
    if (!inputUnit || !Number.isFinite(factor) || factor <= 0 || !Number.isFinite(inputQty * factor)) {
      issue ||= 'Periksa satuan dan faktor konversi barang.';
      continue;
    }
    const line = { item_id: itemId, input_qty: inputQty, input_unit: inputUnit, conversion_factor: factor, subtotal: value };
    if (type === 'OUT' && !canViewPrices()) {
      const old = historicalLine(row);
      if (old) line.subtotal = historicalSubtotal(old, inputQty);
      else outgoing.push(line);
    }
    if (price.validity.badInput || !Number.isFinite(line.subtotal) || line.subtotal < 0) {
      issue ||= 'Subtotal barang harus berupa angka nol atau lebih.';
      continue;
    }
    subtotal += line.subtotal;
    items.push(line);
  }
  const total = subtotal + (purchase ? shipping : 0);
  if (!Number.isFinite(total)) issue ||= 'Total nota tidak valid.';
  return { purchase, items, outgoing, shipping, subtotal, total, issue };
}

function recalcGrandTotal() {
  const cart = validateCart();
  const { purchase, subtotal, total, shipping, issue } = cart;
  document.getElementById('tx-validation').textContent = issue;
  const breakdown = document.getElementById('tx-purchase-totals');
  breakdown.classList.toggle('hidden', !purchase || !canViewPrices());
  breakdown.textContent = `Subtotal Barang: ${formatRupiah(subtotal)} • Ongkir: ${formatRupiah(shipping)}`;
  document.getElementById('tx-total-label').textContent = purchase ? 'TOTAL AKHIR' : 'TOTAL NILAI NOTA';
  document.getElementById('tx-grand-total').textContent = issue ? '—' : formatRupiah(total);
  return cart;
}

function compressImageToBase64(file, maxWidth = 1280, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let w = img.width, h = img.height;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl.split(',')[1]);
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function safeExternalUrl(url) {
  if (typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

function receiptLinks(raw) {
  return parseReceiptUrls(raw).map(safeExternalUrl).filter(Boolean);
}

function parseReceiptUrls(raw) {
  if (!raw) return [];
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr)) return arr.filter(Boolean);
    } catch (_) {}
  }
  return str.split(/[\n|]+/).map(s => s.trim()).filter(Boolean);
}

async function uploadReceiptToDrive(file, dateStr, refNo, indexSuffix = '', companyId = getActiveCompanyId()) {
  const config = state.driveConfig;
  const matches = () => companyId && companyId === getActiveCompanyId() &&
    config === state.driveConfig && config?.company_id === companyId;
  if (!matches()) throw new Error('Konfigurasi Google Drive tidak sesuai dengan perusahaan aktif. Unggahan dibatalkan.');
  const url = (config.integrations?.supply_drive_webhook || '').trim();
  const secretKey = (config.integrations?.supply_drive_secret || '').trim();
  if (!url || !secretKey) {
    throw new Error('URL Apps Script atau Secret Key belum diisi di menu 06 / Pengaturan.');
  }

  const base64 = await compressImageToBase64(file);
  if (!matches()) throw new Error('Perusahaan atau konfigurasi Drive berubah. Unggahan dibatalkan.');
  const cleanRef = refNo.replace(/[^a-zA-Z0-9-_]/g, '');
  const fileName = `${dateStr}_${cleanRef}${indexSuffix}.jpg`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      secretKey,
      date: dateStr,
      fileName,
      mimeType: 'image/jpeg',
      base64
    })
  });

  const result = await response.json();
  if (result.status !== 'ok') {
    throw new Error(result.message || 'Gagal upload ke Google Drive.');
  }
  return result.url;
}

async function saveTransaction() {
  return window._editingTxId ? updateExistingTransaction(window._editingTxId) : submitTransaction(null);
}

async function submitTransaction(txId) {
  const btn = document.getElementById('btn-save-tx');
  if (btn.disabled) return;
  const companyId = requireCompanyId();
  if (!companyId) return;
  btn.disabled = true;
  try {
    checkTransactionAccess(document.getElementById('tx-type').value);
    if (txId && !window._editingTxUpdatedAt) throw new Error('Versi nota tidak tersedia. Muat ulang nota sebelum mengedit.');
    const { issue } = recalcGrandTotal();
    if (issue) return showToast(issue, 'error');
    const sequence = partnerPriceSequence;
    const partner = document.getElementById('tx-partner').value;
    if (canRecallPrice(partner, sequence)) {
      btn.textContent = 'Memeriksa harga...';
      const rows = Array.from(document.querySelectorAll('#cart-rows .cart-row'));
      const pending = rows.map(recallRowPrice);
      const versions = rows.map(row => row.dataset.priceVersion);
      const ready = await Promise.all(pending);
      const current = document.querySelectorAll('#cart-rows .cart-row');
      if (!canRecallPrice(partner, sequence) || ready.includes(false) ||
          current.length !== rows.length || rows.some((row, i) =>
            row !== current[i] || row.dataset.priceVersion !== versions[i])) {
        return showToast('Harga belum terverifikasi atau keranjang berubah. Periksa dan simpan ulang.', 'error');
      }
    }
    if (companyId !== getActiveCompanyId() || window._editingTxId !== txId) return;
    await persistTransaction(txId, companyId, btn);
  } catch (err) {
    if (err.message?.includes('Konflik edit:')) {
      return showToast('Konflik edit: nota sudah berubah. Draft tetap terbuka. Periksa perubahan sebelum memuat ulang nota.', 'error');
    }
    showToast('Gagal menyimpan: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = window._editingTxId ? 'Simpan Perubahan Nota' : 'Simpan Transaksi';
  }
}

// Harga untuk operasional staf hanya diambil untuk barang yang akan dikirim ke RPC.
// Hasil perhitungan tidak dimasukkan ke formulir, tabel master atau cache Auto-Recall.
async function priceOutgoingLines(lines, partnerId, companyId) {
  const ids = [...new Set(lines.map(line => line.item_id))];
  for (let offset = 0; offset < ids.length; offset += 100) {
    assertActiveCompany(companyId);
    const batch = ids.slice(offset, offset + 100);
    const [items, contracts] = await Promise.all([
      fetchAllPaged(() => companyRead('items', 'id, default_sell_price, item_units(unit_name, sell_price)')
        .in('id', batch).eq('item_units.company_id', companyId)),
      partnerId ? fetchAllPaged(() => companyRead('partner_prices', 'item_id, partner_id, unit_name, custom_price')
        .eq('partner_id', partnerId).in('item_id', batch)) : []
    ]);
    const selected = lines.filter(line => batch.includes(line.item_id));
    const missing = selected.filter(line => contractPrice(line.item_id, partnerId, line.input_unit, contracts) === null);
    const prices = partnerId && missing.length
      ? await fetchPartnerPrices(partnerId, [...new Set(missing.map(line => line.item_id))]) : {};
    if (!prices) throw new Error('Gagal memeriksa riwayat harga. Silakan coba lagi.');
    for (const line of selected) {
      const item = items.find(i => i.id === line.item_id);
      if (!item) throw new Error('Barang tidak ditemukan di perusahaan aktif.');
      line.subtotal = Math.round(calculateAutoSellSubtotal(line.item_id, partnerId, line.input_qty,
        line.input_unit, line.conversion_factor, prices[line.item_id]?.unitPrice, item, contracts));
    }
  }
}

function checkTransactionAccess(type) {
  if (!userCanAccessTab('transactions')) throw new Error('Anda tidak memiliki akses transaksi.');
  if (!['IN', 'OUT', 'ADJUSTMENT'].includes(type)) throw new Error('Jenis transaksi tidak valid.');
  if (type === 'ADJUSTMENT' && !userCanAccessTab('stockopname')) {
    throw new Error('Stock Opname tidak aktif atau Anda tidak memiliki akses.');
  }
}

async function persistTransaction(txId, companyId, btn) {
  const rows = Array.from(document.querySelectorAll('#cart-rows .cart-row'));
  if (rows.some(row => row.dataset.missingItem === '1')) {
    return showToast('Barang tidak ditemukan. Pilih barang pengganti atau hapus baris bertanda merah sebelum menyimpan.', 'error');
  }
  const unresolved = rows.some(row =>
    row.dataset.ocrUnmatched === '1' ||
    (row.querySelector('.ocr-note') && !row.querySelector('.cart-item').value)
  );
  if (unresolved) {
    return showToast('Pilih barang atau hapus baris kuning hasil scan sebelum menyimpan.', 'error');
  }
  if (rows.some(row => row.dataset.ocrUnitUnmatched === '1')) {
    return showToast('Periksa dan konfirmasi satuan pada baris bertanda kuning hasil scan sebelum menyimpan.', 'error');
  }

  const original = txId ? window._editingTxOrig : null;
  const type = document.getElementById('tx-type').value;
  const txDate = document.getElementById('tx-date').value;
  const refNo = document.getElementById('tx-ref').value.trim();
  const partnerId = document.getElementById('tx-partner').value || null;
  const notes = document.getElementById('tx-notes').value.trim();
  const receiptFiles = Array.from(document.getElementById('tx-receipt-file').files || []);

  if (!txDate || !refNo) {
    return showToast('Tanggal dan No. Bukti wajib diisi.', 'error');
  }

  checkTransactionAccess(type);
  const { items: itemsPayload, outgoing, shipping, issue } = recalcGrandTotal();
  if (issue) return showToast(issue, 'error');
  if (itemsPayload.length === 0) {
    return showToast('Pilih minimal 1 barang di daftar keranjang.', 'error');
  }

  const useAR = arCanAccess();
  if (!useAR && original?.type === 'OUT' && ['UNPAID', 'PARTIAL'].includes(original.payment_status)) {
    return showToast('Nota masih memiliki piutang. Minta pengguna dengan akses piutang untuk mengeditnya.', 'error');
  }
  const status = type !== 'OUT' ? null : useAR ? document.getElementById('tx-ar-status')?.value || 'PAID' : 'PAID';
  const shippingNote = document.getElementById('tx-shipping-note')?.value.trim();
  const args = {
    p_company_id: companyId, p_reference_no: refNo, p_transaction_date: txDate,
    p_type: type, p_partner_id: partnerId, p_notes: notes,
    p_payment_status: status,
    p_due_date: status && status !== 'PAID' ? document.getElementById('tx-ar-due-date')?.value || null : null,
    p_shipping_cost: shipping,
    p_shipping_note: type === 'ADJUSTMENT' ? null : shippingNote || (type === 'OUT' && shipping > 0 ? 'GRAB' : ''),
    p_items: itemsPayload
  };
  if (txId) {
    args.p_transaction_id = txId;
    if (!window._editingTxUpdatedAt || window._editingTxUpdatedAt !== original?.updated_at) {
      throw new Error('Versi nota tidak sesuai. Muat ulang nota sebelum mengedit.');
    }
    args.p_expected_updated_at = window._editingTxUpdatedAt;
  }

  if (outgoing.length) {
    await priceOutgoingLines(outgoing, partnerId, companyId);
    if (outgoing.some(line => !Number.isFinite(line.subtotal) || line.subtotal < 0)) throw new Error('Harga jual tidak valid.');
  }
  const urls = parseReceiptUrls(original?.receipt_url);
  for (const file of receiptFiles) {
    btn.textContent = 'Mengupload foto nota...';
    const suffix = txId || receiptFiles.length > 1 ? `_${urls.length + 1}` : '';
    urls.push(await uploadReceiptToDrive(file, txDate, refNo, suffix, companyId));
  }
  args.p_receipt_url = urls.join(' | ') || null;
  if (getActiveCompanyId() !== companyId || window._editingTxId !== txId ||
      (txId && original !== window._editingTxOrig)) {
    return showToast('Perusahaan atau mode transaksi berubah. Periksa kembali draft.', 'error');
  }
  checkTransactionAccess(type);
  if (type === 'OUT' && useAR !== arCanAccess()) throw new Error('Izin piutang berubah. Periksa kembali nota.');
  btn.textContent = 'Menyimpan transaksi...';
  const { data: res, error } = txId
    ? await db.rpc('supply_update_transaction', args)
    : await db.rpc('supply_create_transaction', args);
  if (error) throw error;

  invalidatePartnerPrices(res?.old_partner_id || original?.partner_id, res?.partner_id || partnerId);
  showToast(`Transaksi ${refNo} berhasil disimpan!`);
  if (res?.overpaid === true) {
    showToast('Peringatan: total cicilan tercatat melebihi total nota baru. Periksa riwayat pembayaran.', 'error');
  }
  if (window._editingTxId === txId && (!txId || original === window._editingTxOrig)) {
    if (txId) cancelEditTransaction();
    else {
      resetCart();
      onTxTypeChange();
    }
  }
  await loadAllData();
  if (type === 'OUT' || original?.type === 'OUT') await loadARData();
}

function delegateActions(container, handlers) {
  container.addEventListener('click', event => {
    const target = event.target.closest('[data-action]');
    if (!target || !container.contains(target) || target.disabled) return;
    const action = target.dataset.action;
    if (Object.hasOwn(handlers, action)) handlers[action](target.dataset, target);
  });
}

delegateActions(document.getElementById('categories-list'), {
  deleteCategory: ({ id }) => deleteCategory(id)
});
delegateActions(document.getElementById('partners-list'), {
  deletePartner: ({ id }) => deletePartner(id)
});
delegateActions(document.getElementById('price-analysis-body'), {
  openPriceDetail: ({ id }) => openPriceDetail(id)
});
delegateActions(document.getElementById('partner-prices-body'), {
  deletePartnerPrice: ({ id }) => deletePartnerPrice(id)
});
delegateActions(document.getElementById('admin-users-list'), {
  saveUserPermissions: ({ id }) => saveUserPermissions(id)
});
delegateActions(document.getElementById('recap-supplier-body'), {
  openRecapDetail: ({ id }) => openRecapDetail('IN', id)
});
delegateActions(document.getElementById('recap-division-body'), {
  openRecapDetail: ({ id }) => openRecapDetail('OUT', id)
});

delegateActions(document.getElementById('dash-recent-tx-body'), {
  detail: ({ txId }) => openTxDetail(txId)
});

delegateActions(document.getElementById('tx-history-body'), {
  detail: ({ txId }) => openTxDetail(txId),
  edit: ({ txId }) => startEditTransaction(txId),
  copy: ({ txId }, button) => appendInTxToOutCart(txId, button),
  delete: ({ txId, ref }) => deleteTransaction(txId, ref)
});

let historyRequest = 0;

function fetchHistory(month) {
  return fetchAllPaged(() => filterMonth(companyRead('transactions',
    'id, updated_at, transaction_date, type, reference_no, partner_id, receipt_url, partners(name)'), month)
    .order('transaction_date', { ascending: false }).order('created_at', { ascending: false }));
}

async function loadTransactionHistory() {
  const request = ++historyRequest;
  const month = document.getElementById('filter-tx-month').value;
  const tbody = document.getElementById('tx-history-body');
  tbody.innerHTML = '<tr><td colspan="6" class="p-4">Memuat transaksi...</td></tr>';
  try {
    const rows = await fetchHistory(month);
    if (request !== historyRequest) return;
    state.transactions = rows;
    renderTransactionsTable();
  } catch (err) {
    if (request !== historyRequest) return;
    renderTransactionsTable();
    showToast('Gagal memuat riwayat. Data sebelumnya dipertahankan. ' + err.message, 'error');
  }
}

function renderTransactionsTable() {
  const typeFilter = document.getElementById('filter-tx-type').value;
  const monthFilter = document.getElementById('filter-tx-month').value;

  const filtered = state.transactions.filter(t => {
    const matchType = typeFilter === 'ALL' || t.type === typeFilter;
    const matchMonth = !monthFilter || (t.transaction_date || '').startsWith(monthFilter);
    return matchType && matchMonth;
  });

  const tbody = document.getElementById('tx-history-body');
  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="p-6 text-center text-swiss-muted font-mono">Tidak ada transaksi pada periode ini.</td></tr>';
    return;
  }

  const canEdit = canEditTransaction();
  const canDelete = canDeleteTransaction();
  tbody.innerHTML = filtered.map(t => {
    const id = escapeHtml(t.id);
    const urls = receiptLinks(t.receipt_url);
    const receiptHtml = urls.length === 0
      ? '<span class="text-swiss-muted">-</span>'
      : urls.length === 1
        ? `<a href="${escapeHtml(urls[0])}" target="_blank" rel="noopener noreferrer" class="font-mono text-[11px] underline text-swiss-red">Lihat Nota ↗</a>`
        : `<div class="flex flex-wrap gap-x-2 gap-y-1">${urls.map((u, idx) => `<a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer" class="font-mono text-[11px] underline text-swiss-red">Nota ${idx + 1} ↗</a>`).join('')}</div>`;

    return `
      <tr class="hover:bg-neutral-50">
        <td class="p-3 font-mono">${escapeHtml(t.transaction_date)}</td>
        <td class="p-3 font-mono font-semibold">${escapeHtml(t.reference_no)}</td>
        <td class="p-3">${renderTypeBadge(t.type)}</td>
        <td class="p-3">${escapeHtml(t.partners?.name || '-')}</td>
        <td class="p-3">${receiptHtml}</td>
        <td class="p-3 text-right space-x-2">
          ${t.type === 'IN' ? `<button type="button" data-action="copy" data-tx-id="${id}" title="Salin barang dari nota masuk ini ke draft Stok Keluar" class="btn-copy-out font-mono text-[11px] font-semibold underline text-teal-700 disabled:opacity-50">+ Keluar</button>` : ''}
          ${canEdit ? `<button type="button" data-action="edit" data-tx-id="${id}" class="btn-edit-tx font-mono text-[11px] font-semibold underline text-amber-600">Edit</button>` : ''}
          <button type="button" data-action="detail" data-tx-id="${id}" class="font-mono text-[11px] underline">Detail / Cetak</button>
          ${canDelete ? `<button type="button" data-action="delete" data-tx-id="${id}" data-ref="${escapeHtml(t.reference_no)}" class="font-mono text-[11px] text-swiss-red underline">Hapus</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

async function openTxDetail(txId) {
  const companyId = requireCompanyId();
  if (!companyId) return;
  let tx, details;
  try {
    const [header, rows] = await Promise.all([
      companyRead('transactions', `id, reference_no, transaction_date, type, notes, receipt_url, ${canViewPrices() ? 'shipping_cost, shipping_note,' : ''} partners(name)`)
        .eq('id', txId).single(),
      fetchAllPaged(() => companyRead('transaction_items', `input_qty, input_unit, base_qty, ${canViewPrices() ? 'subtotal,' : ''} items(sku, name, base_unit)`)
        .eq('transaction_id', txId).order('created_at'))
    ]);
    if (header.error) throw header.error;
    tx = header.data;
    details = rows;
  } catch (err) {
    return showToast('Gagal memuat detail nota: ' + err.message, 'error');
  }

  if (companyId !== getActiveCompanyId()) return;
  document.getElementById('detail-tx-ref').textContent = `${tx.reference_no} — ${tx.transaction_date}`;
  const subtotal = details.reduce((s, d) => s + Number(d.subtotal || 0), 0);
  const shipping = Number(tx.shipping_cost) || 0;
  const purchase = tx.type === 'IN';
  const receiptUrls = receiptLinks(tx.receipt_url);

  document.getElementById('detail-tx-content').innerHTML = `
    <div class="grid grid-cols-2 gap-2 border-b border-swiss-line pb-3">
      <div><span class="text-swiss-muted font-mono">JENIS:</span> ${renderTypeBadge(tx.type)}</div>
      <div><span class="text-swiss-muted font-mono">PARTNER:</span> <strong>${escapeHtml(tx.partners?.name || '-')}</strong></div>
      <div class="col-span-2"><span class="text-swiss-muted font-mono">CATATAN:</span> ${escapeHtml(tx.notes || '-')}</div>
      ${receiptUrls.length > 0 ? `
        <div class="col-span-2 no-print flex flex-wrap gap-2 pt-1">
          ${receiptUrls.map((u, idx) => `
            <a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer" class="border border-swiss-red text-swiss-red px-2.5 py-1 text-[11px] font-mono hover:bg-swiss-red hover:text-white transition-colors">
              ${receiptUrls.length > 1 ? `Buka Foto Nota ${idx + 1} ↗` : 'Buka Foto Nota di Google Drive ↗'}
            </a>
          `).join('')}
        </div>
      ` : ''}
    </div>
    <table class="w-full text-left border border-swiss-line">
      <thead class="bg-neutral-50 border-b border-swiss-line font-mono text-[10px] uppercase">
        <tr>
          <th class="p-2">Barang</th>
          <th class="p-2">Input</th>
          <th class="p-2">Aktual</th>
          <th class="p-2 text-right">Subtotal</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-swiss-line">
        ${(details || []).map(d => `
          <tr>
            <td class="p-2"><strong>${escapeHtml(d.items?.name)}</strong><div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(d.items?.sku)}</div></td>
            <td class="p-2 font-mono">${d.input_qty} ${escapeHtml(d.input_unit)}</td>
            <td class="p-2 font-mono">${d.base_qty} ${escapeHtml(d.items?.base_unit)}</td>
            <td class="p-2 font-mono text-right">${formatRupiah(d.subtotal)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    <div class="text-right font-mono space-y-1">
      ${purchase ? `<div>Subtotal Barang: ${formatRupiah(subtotal)}</div>` : ''}
      ${purchase || shipping || tx.shipping_note ? `
        <div>${purchase ? 'Ongkir' : 'Biaya kirim penjual'}${tx.shipping_note ? ' (' + escapeHtml(tx.shipping_note) + ')' : ''}: ${formatRupiah(shipping)}</div>
      ` : ''}
      <div class="font-bold text-sm">${purchase ? 'Total Akhir' : 'Total Nota'}: ${formatRupiah(purchase ? subtotal + shipping : subtotal)}</div>
    </div>
  `;

  document.getElementById('modal-tx-detail').classList.remove('hidden');
}

function closeTxDetailModal() {
  document.getElementById('modal-tx-detail').classList.add('hidden');
}

async function deleteTransaction(txId, refNo) {
  if (!canDeleteTransaction()) return showToast('Anda tidak memiliki izin menghapus transaksi.', 'error');
  const companyId = requireCompanyId();
  if (!companyId) return;
  if (!confirm(`Hapus transaksi ${refNo}? Stok barang akan otomatis dikembalikan seperti semula.`)) return;
  const tx = state.transactions.find(t => t.id === txId);
  if (!tx?.updated_at) return showToast('Versi nota tidak tersedia. Segarkan daftar transaksi terlebih dahulu.', 'error');
  const latest = await companyRead('transactions', 'updated_at').eq('id', txId).maybeSingle();
  if (companyId !== getActiveCompanyId() || !canDeleteTransaction()) return;
  if (latest.error || latest.data?.updated_at !== tx.updated_at) {
    return showToast('Versi nota berubah atau tidak dapat diverifikasi. Segarkan daftar sebelum menghapus.', 'error');
  }
  const { data, error } = await db.rpc('supply_delete_transaction', {
    p_company_id: companyId, p_transaction_id: txId
  });
  if (error) return showToast('Gagal menghapus: ' + error.message, 'error');
  invalidatePartnerPrices(tx?.partner_id, data?.partner_id, data?.old_partner_id);
  showToast(`Transaksi ${refNo} dihapus & stok dikembalikan.`);
  await loadAllData();
  if (tx?.type === 'OUT') await loadARData();
}

// ==========================================
// 3. MASTER BARANG, KONVERSI & KALKULATOR MARGIN
// ==========================================
function updatePriceWarning(cost, sell) {
  const warn = document.getElementById('item-price-warning');
  if (!warn) return;
  warn.classList.toggle('hidden', !(sell > 0 && cost > 0 && sell < cost));
}

function marginPercent(cost, sell) {
  if (!(cost > 0 && sell > 0)) return null;
  const pct = (sell - cost) / sell * 100;
  // Pembulatan satu desimal tidak boleh membuat margin sah menjadi 100%.
  return pct.toFixed(1) === '100.0' ? String(pct) : pct.toFixed(1);
}

function validMargin() {
  const field = document.getElementById('item-margin-pct');
  const valid = !field.validity.badInput && (field.value === '' || (Number.isFinite(field.valueAsNumber) && field.valueAsNumber < 100));
  field.setCustomValidity(valid ? '' : 'Target margin harus kurang dari 100%.');
  return valid;
}

function onMarginInput() {
  const cost = Number(document.getElementById('item-avg-cost').value) || 0;
  const target = document.getElementById('item-margin-pct');
  if (!validMargin()) {
    target.reportValidity();
    return;
  }
  const sell = document.getElementById('item-sell-price');
  if (target.value !== '' && cost > 0) sell.value = Math.round(cost / (1 - target.valueAsNumber / 100));
  updatePriceWarning(cost, Number(sell.value));
}

function onSellPriceInput() {
  const cost = Number(document.getElementById('item-avg-cost').value);
  const sell = Number(document.getElementById('item-sell-price').value);
  document.getElementById('item-margin-pct').value = marginPercent(cost, sell) ?? '';
  validMargin();
  updatePriceWarning(cost, sell);
}

let itemModalGeneration = 0;
let modalUnitNames = new Set();

function openItemModal(itemId = null) {
  itemModalGeneration++;
  modalUnitNames = new Set();
  document.getElementById('form-item').reset();
  document.getElementById('item-id').value = '';
  document.getElementById('item-units-container').innerHTML = '';
  document.getElementById('item-price-warning')?.classList.add('hidden');

  if (itemId) {
    const item = state.items.find(i => i.id === itemId);
    if (!item) return;
    document.getElementById('modal-item-title').textContent = 'Edit Barang';
    document.getElementById('item-id').value = item.id;
    document.getElementById('item-sku').value = item.sku;
    document.getElementById('item-category').value = item.category_id || '';
    document.getElementById('item-name').value = item.name;
    document.getElementById('item-base-unit').value = item.base_unit;
    document.getElementById('item-min-stock').value = item.min_stock;
    document.getElementById('item-location').value = item.location || '';
    document.getElementById('item-avg-cost').value = canViewPrices() ? item.avg_cost ?? '' : '';
    document.getElementById('item-sell-price').value = canViewPrices() ? item.default_sell_price ?? '' : '';
    onSellPriceInput();
    (item.item_units || []).forEach(u => {
      modalUnitNames.add(u.unit_name);
      addUnitRow(u.unit_name, u.conversion_factor, u.sell_price);
    });
  } else {
    document.getElementById('modal-item-title').textContent = 'Tambah Barang Baru';
  }

  document.querySelectorAll('#form-item .price-sensitive input').forEach(el => { el.disabled = !canViewPrices(); });
  const cost = document.getElementById('item-avg-cost');
  cost.dataset.initialCost = cost.value;
  validMargin();
  document.getElementById('modal-item').classList.remove('hidden');
  loadItemSellPriceHistory(itemId);
}

function closeItemModal() {
  itemModalGeneration++;
  modalUnitNames.clear();
  document.getElementById('modal-item').classList.add('hidden');
}

function addUnitRow(unitName = '', factor = '', sellPrice = '') {
  const container = document.getElementById('item-units-container');
  const div = document.createElement('div');
  div.className = 'unit-row grid grid-cols-12 gap-1.5 items-center';
  div.dataset.originalUnit = unitName;
  const priceVal = canViewPrices() && Number(sellPrice) > 0 ? Number(sellPrice) : '';
  div.innerHTML = `
    <input type="text" placeholder="BOX/PAK" value="${escapeHtml(unitName)}" class="unit-name swiss-input text-xs font-mono uppercase col-span-4" required />
    <input type="number" min="2" step="any" placeholder="Isi (5/12)" value="${escapeHtml(factor)}" class="unit-factor swiss-input text-xs font-mono col-span-3" required />
    <input type="number" min="0" step="any" placeholder="Harga Jual (Ops)" value="${priceVal}" class="unit-sell-price swiss-input text-xs font-mono col-span-4" title="Kosongkan jika ikut harga eceran x isi" />
    <button type="button" onclick="this.parentElement.remove()" class="border border-swiss-ink py-2 text-xs font-mono col-span-1 text-center hover:bg-swiss-red hover:text-white">✕</button>
  `;
  div.querySelector('.unit-sell-price').disabled = !canViewPrices();
  container.appendChild(div);
}

document.getElementById('form-item').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const btn = form.querySelector('[type="submit"]');
  if (btn.disabled) return;
  const companyId = requireModuleCompany('items');
  if (!companyId) return;
  const priced = canViewPrices();
  if (priced && !validMargin()) return showToast('Target margin harus kurang dari 100%.', 'error');
  const generation = itemModalGeneration;
  const id = document.getElementById('item-id').value;
  const initialNames = new Set(modalUnitNames);
  const cost = document.getElementById('item-avg-cost');
  const payload = {
    sku: document.getElementById('item-sku').value.trim().toUpperCase(),
    category_id: document.getElementById('item-category').value || null,
    name: document.getElementById('item-name').value.trim(),
    base_unit: document.getElementById('item-base-unit').value.trim().toUpperCase(),
    min_stock: Number(document.getElementById('item-min-stock').value) || 0,
    location: document.getElementById('item-location').value.trim()
  };
  if (priced) {
    if (!id || Number(cost.value) !== Number(cost.dataset.initialCost)) {
      payload.avg_cost = Number(cost.value);
    }
    payload.default_sell_price = Number(document.getElementById('item-sell-price').value) || 0;
  }
  const units = Array.from(form.querySelectorAll('.unit-row'), row => ({
    unit_name: row.querySelector('.unit-name').value.trim().toUpperCase(),
    conversion_factor: Number(row.querySelector('.unit-factor').value),
    ...(priced ? { sell_price: Number(row.querySelector('.unit-sell-price').value) || 0 }
      : { originalUnit: row.dataset.originalUnit })
  }));
  if (new Set(units.map(u => u.unit_name)).size !== units.length) {
    return showToast('Nama satuan tidak boleh ganda.', 'error');
  }
  if (units.some(u => !u.unit_name || !Number.isFinite(u.conversion_factor) || u.conversion_factor <= 1)) {
    return showToast('Periksa nama dan isi satuan sebelum menyimpan.', 'error');
  }

  btn.disabled = true;
  try {
    let savedId = id;
    if (id) {
      const { data, error } = await db.from('items').update(payload)
        .eq('company_id', companyId).eq('id', id).select('id').single();
      if (error) throw error;
      if (data?.id !== id) throw new Error('Barang tidak diperbarui. Satuan tidak diubah.');
    } else {
      const { data, error } = await db.from('items').insert([{ ...payload, company_id: companyId }]).select('id').single();
      if (error) throw error;
      savedId = data.id;
      if (generation === itemModalGeneration) document.getElementById('item-id').value = savedId;
    }

    await saveItemUnits(companyId, savedId, units, priced, id ? initialNames : null);
    assertActiveCompany(companyId);
    if (generation === itemModalGeneration) closeItemModal();
    showToast('Barang ' + payload.sku + ' dan satuannya berhasil disimpan.');
    await loadAllData();
  } catch (err) {
    showToast('Gagal menyimpan ' + payload.sku + ': ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

async function saveItemUnits(companyId, itemId, units, priced, initialNames) {
  assertActiveCompany(companyId);
  const scoped = query => query.eq('company_id', companyId).eq('item_id', itemId);
  const withOwner = unit => ({ ...unit, company_id: companyId, item_id: itemId });
  let previous = [];
  if (initialNames) {
    const result = await scoped(db.from('item_units').select(priced ? '*' : 'unit_name, conversion_factor'));
    if (result.error) throw result.error;
    if (!Array.isArray(result.data)) throw new Error('Satuan lama gagal dibaca. Satuan tidak diubah.');
    previous = result.data;
    assertActiveCompany(companyId);
  }

  // Perbarui baris di tempat agar harga tersembunyi tetap utuh, termasuk saat nama satuan diganti.
  if (!priced) {
    const remaining = new Map(previous.map(u => [u.unit_name.toUpperCase(), u]));
    const additions = [];
    for (const { originalUnit, unit_name, conversion_factor } of units) {
      const key = (originalUnit || unit_name).toUpperCase();
      const old = remaining.get(key);
      if (!old) {
        additions.push(withOwner({ unit_name, conversion_factor }));
        continue;
      }
      remaining.delete(key);
      if (old.unit_name === unit_name && Number(old.conversion_factor) === conversion_factor) continue;
      assertActiveCompany(companyId);
      const { error } = await scoped(db.from('item_units').update({ unit_name, conversion_factor }))
        .eq('unit_name', old.unit_name).select('unit_name').single();
      if (error) throw error;
    }
    if (additions.length) {
      assertActiveCompany(companyId);
      const { error } = await db.from('item_units').insert(additions);
      if (error) throw error;
    }
    const removed = [...remaining.values()].map(u => u.unit_name).filter(name => initialNames?.has(name));
    if (removed.length) {
      assertActiveCompany(companyId);
      const { error } = await scoped(db.from('item_units').delete()).in('unit_name', removed);
      if (error) throw error;
    }
    return;
  }

  if (previous.length) {
    const { error } = await scoped(db.from('item_units').delete());
    if (error) throw new Error('Satuan lama gagal dihapus. ' + error.message);
  }
  if (!units.length) return;
  try {
    assertActiveCompany(companyId);
    const { error } = await db.from('item_units').insert(units.map(withOwner));
    if (error) throw error;
  } catch (err) {
    let status = 'Periksa satuan dan simpan ulang.';
    if (previous.length) {
      try {
        const restore = await db.from('item_units').insert(previous.map(withOwner));
        if (restore.error) throw restore.error;
        status = 'Satuan lama berhasil dipulihkan.';
      } catch (restoreError) {
        status = 'Pemulihan satuan lama gagal. Periksa data barang segera. ' + restoreError.message;
      }
    }
    throw new Error('Barang tersimpan, tetapi satuan baru gagal disimpan. ' + status + ' ' + err.message);
  }
}

async function deleteItem(id, name) {
  const companyId = requireModuleCompany('items');
  if (!companyId) return;
  if (!confirm(`Hapus barang "${name}"? Barang yang sudah punya riwayat transaksi tidak bisa dihapus.`)) return;
  const { error } = await db.from('items').delete().eq('company_id', companyId).eq('id', id).select('id').single();
  if (error) return showToast('Tidak bisa dihapus (kemungkinan sudah dipakai di transaksi).', 'error');
  showToast('Barang dihapus.');
  await loadAllData();
}

// ==========================================
// 4. KARTU STOK, ARSIP NOTA & EXPORT CSV
// ==========================================
let stockCardRequest = 0;
async function loadStockCard() {
  const request = ++stockCardRequest;
  const itemId = document.getElementById('report-item-select').value;
  const tbody = document.getElementById('stock-card-body');
  if (!itemId) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-swiss-muted font-mono">Pilih barang di atas untuk melihat kartu stok.</td></tr>';
    return;
  }

  tbody.innerHTML = '<tr><td colspan="7" class="p-4">Memuat kartu stok...</td></tr>';
  let data;
  try {
    data = await fetchAllPaged(() => companyRead('transaction_items',
      `transaction_type, input_qty, input_unit, base_qty, ${canViewPrices() ? 'subtotal,' : ''} transactions(reference_no, transaction_date, partners(name))`)
      .eq('item_id', itemId).order('created_at', { ascending: false }));
    if (request !== stockCardRequest || document.getElementById('report-item-select').value !== itemId) return;
  } catch (err) {
    if (request !== stockCardRequest || document.getElementById('report-item-select').value !== itemId) return;
    tbody.innerHTML = '<tr><td colspan="7" class="p-4">Kartu stok gagal dimuat.</td></tr>';
    return showToast(err.message, 'error');
  }
  if (!data || data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-swiss-muted font-mono">Belum ada mutasi untuk barang ini.</td></tr>';
    return;
  }

  tbody.innerHTML = data.map(d => {
    const sign = d.transaction_type === 'OUT' ? '-' : (d.base_qty >= 0 ? '+' : '');
    return `
      <tr>
        <td class="p-3 font-mono">${d.transactions?.transaction_date || '-'}</td>
        <td class="p-3 font-mono font-semibold">${escapeHtml(d.transactions?.reference_no || '-')}</td>
        <td class="p-3">${renderTypeBadge(d.transaction_type)}</td>
        <td class="p-3">${escapeHtml(d.transactions?.partners?.name || '-')}</td>
        <td class="p-3 font-mono">${d.input_qty} ${escapeHtml(d.input_unit)}</td>
        <td class="p-3 font-mono font-bold">${sign}${d.base_qty}</td>
        <td class="p-3 font-mono text-right">${formatRupiah(d.subtotal)}</td>
      </tr>
    `;
  }).join('');
}

let receiptRequest = 0;
async function loadReceiptGallery() {
  const request = ++receiptRequest;
  const gallery = document.getElementById('receipt-gallery');
  const month = document.getElementById('filter-receipt-month').value;
  gallery.textContent = 'Memuat arsip nota...';
  try {
    const rows = await fetchAllPaged(() => filterMonth(companyRead('transactions',
      'transaction_date, type, reference_no, receipt_url, partners(name)'), month)
      .not('receipt_url', 'is', null).order('transaction_date', { ascending: false })
      .order('created_at', { ascending: false }));
    if (request === receiptRequest) renderReceiptGallery(rows);
  } catch (err) {
    if (request !== receiptRequest) return;
    gallery.textContent = 'Arsip nota gagal dimuat.';
    showToast(err.message, 'error');
  }
}

function renderReceiptGallery(rows) {
  const gallery = document.getElementById('receipt-gallery');
  const withReceipts = rows.map(t => ({ t, urls: receiptLinks(t.receipt_url) }))
    .filter(entry => entry.urls.length > 0);
  if (withReceipts.length === 0) {
    gallery.innerHTML = '<p class="text-xs font-mono text-swiss-muted col-span-full">Belum ada foto nota yang diunggah.</p>';
    return;
  }

  gallery.innerHTML = withReceipts.map(({ t, urls }) => {
    const buttonsHtml = urls.length === 1
      ? `<a href="${escapeHtml(urls[0])}" target="_blank" rel="noopener noreferrer" class="block text-center bg-swiss-ink text-white py-2 text-xs font-mono uppercase hover:bg-swiss-red transition-colors">Buka Foto Nota ↗</a>`
      : `<div class="grid grid-cols-2 gap-1.5">${urls.map((u, idx) => `<a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer" class="block text-center bg-swiss-ink text-white py-1.5 text-[11px] font-mono uppercase hover:bg-swiss-red transition-colors">Foto ${idx + 1} ↗</a>`).join('')}</div>`;

    return `
      <div class="border border-swiss-ink p-4 bg-neutral-50 flex flex-col justify-between gap-3">
        <div>
          <div class="flex items-center justify-between mb-1">
            <span class="font-mono text-xs font-bold">${escapeHtml(t.reference_no)}</span>
            ${renderTypeBadge(t.type)}
          </div>
          <p class="font-mono text-[11px] text-swiss-muted">${escapeHtml(t.transaction_date)}${urls.length > 1 ? ` • ${urls.length} foto` : ''}</p>
          <p class="text-xs font-semibold mt-1">${escapeHtml(t.partners?.name || 'Tanpa Partner')}</p>
        </div>
        ${buttonsHtml}
      </div>
    `;
  }).join('');
}

function sanitizeCsvCell(val) {
  const text = String(val ?? '');
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return text;
  return /^(?:[\t\r\n]|\s*[=+@-])/.test(text) ? "'" + text : text;
}

function downloadCSV(filename, rows) {
  const csvContent = '\uFEFF' + rows.map(row =>
    row.map(val => `"${sanitizeCsvCell(val).replace(/"/g, '""')}"`).join(',')
  ).join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportStockSummaryCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  const header = ['SKU', 'Nama Barang', 'Kategori', 'Stok (Base)', 'Satuan Terkecil', 'Stok Pecahan', 'Stok Min', 'HPP (Rp)', 'Harga Jual (Rp)', 'Lokasi'];
  const rows = state.items.map(i => [
    i.sku, i.name, i.categories?.name || '', i.current_stock, i.base_unit, formatStockPlain(i), i.min_stock, Math.round(i.avg_cost || 0), Math.round(i.default_sell_price || 0), i.location || ''
  ]);
  downloadCSV(`Rekap_Stok_${new Date().toISOString().split('T')[0]}.csv`, [header, ...rows]);
}

async function exportTransactionsCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  let data;
  try {
    data = await fetchAllPaged(() => companyRead('transaction_items',
      'transaction_type, input_qty, input_unit, base_qty, subtotal, items(sku, name, base_unit), transactions(reference_no, transaction_date, notes, receipt_url, partners(name))')
      .order('created_at', { ascending: false }));
  } catch (err) {
    return showToast('Gagal ekspor jurnal: ' + err.message, 'error');
  }
  const header = ['Tanggal', 'No Bukti', 'Jenis', 'Partner', 'SKU', 'Nama Barang', 'Qty Input', 'Satuan Input', 'Qty Aktual', 'Satuan Base', 'Subtotal', 'Catatan', 'Link Nota'];
  const rows = (data || []).map(d => [
    d.transactions?.transaction_date, d.transactions?.reference_no, d.transaction_type,
    d.transactions?.partners?.name || '', d.items?.sku, d.items?.name,
    d.input_qty, d.input_unit, d.base_qty, d.items?.base_unit, d.subtotal,
    d.transactions?.notes || '', d.transactions?.receipt_url || ''
  ]);
  downloadCSV(`Jurnal_Transaksi_${new Date().toISOString().split('T')[0]}.csv`, [header, ...rows]);
}

// ==========================================
// 5. KATEGORI & PARTNER
// ==========================================
function renderMasterData() {
  document.getElementById('categories-list').innerHTML = state.categories.length === 0
    ? '<li class="py-3 text-swiss-muted font-mono">Belum ada kategori.</li>'
    : state.categories.map(c => `
      <li class="py-2.5 flex items-center justify-between">
        <span><strong class="font-mono">${escapeHtml(c.code_prefix || '-')}</strong> — ${escapeHtml(c.name)}</span>
        <button data-action="deleteCategory" data-id="${escapeHtml(c.id)}" class="font-mono text-[11px] text-swiss-red underline">Hapus</button>
      </li>
    `).join('');

  document.getElementById('partners-list').innerHTML = state.partners.length === 0
    ? '<li class="py-3 text-swiss-muted font-mono">Belum ada partner.</li>'
    : state.partners.map(p => `
      <li class="py-2.5 flex items-center justify-between">
        <div>
          <span class="px-1.5 py-0.5 border border-swiss-ink font-mono text-[10px] mr-1">${escapeHtml(p.type)}</span>
          <strong>${escapeHtml(p.name)}</strong>
          ${p.phone ? `<span class="text-swiss-muted font-mono text-[11px] ml-1">(${escapeHtml(p.phone)})</span>` : ''}
        </div>
        <button data-action="deletePartner" data-id="${escapeHtml(p.id)}" class="font-mono text-[11px] text-swiss-red underline">Hapus</button>
      </li>
    `).join('');
}

document.getElementById('form-category').addEventListener('submit', async (e) => {
  e.preventDefault();
  const companyId = requireModuleCompany('master');
  if (!companyId) return;
  const code_prefix = document.getElementById('cat-prefix').value.trim().toUpperCase();
  const name = document.getElementById('cat-name').value.trim();
  const { error } = await db.from('categories').insert([{ company_id: companyId, code_prefix, name }]);
  if (error) return showToast(error.message, 'error');
  e.target.reset();
  showToast('Kategori ditambahkan.');
  await loadAllData();
});

async function deleteCategory(id) {
  const companyId = requireModuleCompany('master');
  if (!companyId) return;
  if (!confirm('Hapus kategori ini?')) return;
  const { error } = await db.from('categories').delete().eq('company_id', companyId).eq('id', id).select('id').single();
  if (error) return showToast(error.message, 'error');
  await loadAllData();
}

document.getElementById('form-partner').addEventListener('submit', async (e) => {
  e.preventDefault();
  const companyId = requireModuleCompany('master');
  if (!companyId) return;
  const type = document.getElementById('partner-type').value;
  const name = document.getElementById('partner-name').value.trim();
  const phone = document.getElementById('partner-phone').value.trim();
  const { error } = await db.from('partners').insert([{ company_id: companyId, type, name, phone }]);
  if (error) return showToast(error.message, 'error');
  e.target.reset();
  showToast('Partner ditambahkan.');
  await loadAllData();
});

async function deletePartner(id) {
  const companyId = requireModuleCompany('master');
  if (!companyId) return;
  if (!confirm('Hapus partner ini?')) return;
  const { error } = await db.from('partners').delete().eq('company_id', companyId).eq('id', id).select('id').single();
  if (error) return showToast(error.message, 'error');
  await loadAllData();
}

// ==========================================
// 6. PENGATURAN WHITE-LABEL
// ==========================================
document.getElementById('form-settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!userCanAccessTab('settings') || !isCompanyAdmin()) return showToast('Hanya admin perusahaan yang dapat mengubah pengaturan.', 'error');
  const companyId = requireCompanyId();
  const version = loginVersion;
  if (!companyId || state.driveConfig?.company_id !== companyId) {
    return showToast('Konfigurasi perusahaan belum termuat. Muat ulang sebelum menyimpan.', 'error');
  }
  const btn = e.currentTarget.querySelector('[type="submit"]');
  if (btn.disabled) return;
  const payload = {
    branding: {
      ...state.company.branding,
      company_name: document.getElementById('set-company').value.trim(),
      app_subtitle: document.getElementById('set-subtitle').value.trim(),
      address: document.getElementById('set-address').value.trim(),
      admin_wa: document.getElementById('set-admin-wa').value.trim()
    },
    integrations: {
      ...state.driveConfig.integrations,
      supply_drive_webhook: document.getElementById('set-gdrive-url').value.trim(),
      supply_drive_secret: document.getElementById('set-gdrive-key').value.trim()
    }
  };

  btn.disabled = true;
  try {
    const { data, error } = await db.from('companies').update(payload).eq('id', companyId).select();
    if (error) throw error;
    if (data?.length !== 1 || data[0].id !== companyId) {
      throw new Error('Tidak ada perusahaan yang diperbarui. Periksa izin admin.');
    }
    if (version !== loginVersion || getActiveCompanyId() !== companyId) return;
    const { integrations, ...company } = data[0];
    state.company = company;
    state.driveConfig = { company_id: companyId, integrations: integrations || {} };
    applyWhiteLabel();
    showToast('Pengaturan perusahaan berhasil disimpan.');
  } catch (err) {
    showToast('Gagal menyimpan pengaturan: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ==========================================
// 7. IMPORT MASSAL MASTER BARANG (EXCEL / CSV)
// ==========================================
let pendingImportRows = [];
let importVersion = 0;
let importCompanyId = null;

function openImportModal() {
  importVersion++;
  importCompanyId = requireModuleCompany('items');
  if (!importCompanyId) return;
  document.getElementById('import-price-warning').classList.toggle('hidden', canViewPrices());
  pendingImportRows = [];
  reportImportErrors('item-import-errors', []);
  document.getElementById('import-file-input').value = '';
  document.getElementById('import-preview-wrapper').classList.add('hidden');
  document.getElementById('import-preview-body').innerHTML = '';
  document.getElementById('btn-run-import').disabled = true;
  document.getElementById('btn-run-import').textContent = 'Mulai Import ke Database';
  document.getElementById('modal-import-items').classList.remove('hidden');
}

function closeImportModal() {
  importVersion++;
  importCompanyId = null;
  document.getElementById('modal-import-items').classList.add('hidden');
}

function downloadImportTemplate() {
  const sampleData = [
    {
      SKU: 'ATK-001',
      NAMA_BARANG: 'Kertas HVS A4 70gr',
      KATEGORI: 'Alat Tulis Kantor',
      SATUAN_TERKECIL: 'RIM',
      STOK_MIN: 5,
      LOKASI: 'Rak A1',
      HPP_MODAL: 42000,
      HARGA_JUAL: 50000,
      SATUAN_BESAR: 'BOX',
      ISI_SATUAN_BESAR: 5,
      HARGA_JUAL_SATUAN_BESAR: 240000
    },
    {
      SKU: 'KLT-001',
      NAMA_BARANG: 'Tisu Kamar Mandi Roll',
      KATEGORI: 'Kebersihan',
      SATUAN_TERKECIL: 'PCS',
      STOK_MIN: 20,
      LOKASI: 'Gudang B',
      HPP_MODAL: 4300,
      HARGA_JUAL: 5500,
      SATUAN_BESAR: 'PACK',
      ISI_SATUAN_BESAR: 10,
      HARGA_JUAL_SATUAN_BESAR: ''
    }
  ];

  const ws = XLSX.utils.json_to_sheet(sampleData);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Template_Master_Barang');
  XLSX.writeFile(wb, 'Template_Import_Master_ATK.xlsx');
}

function normalizeRowKeys(rawRow) {
  const normalized = {};
  Object.keys(rawRow).forEach(k => {
    const cleanKey = String(k).trim().toUpperCase().replace(/\s+/g, '_');
    normalized[cleanKey] = rawRow[k];
  });
  return normalized;
}

function parseIndonesianNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw !== 'string') return NaN;
  const text = raw.trim().replace(/^Rp\.?\s*/i, '');
  // Titik dengan kelompok tiga digit adalah pemisah ribuan Indonesia.
  const local = /^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
  if (!local.test(text) && !/^[+-]?\d+\.\d+$/.test(text)) return NaN;
  const value = Number(local.test(text) ? text.replaceAll('.', '').replace(',', '.') : text);
  return Number.isFinite(value) ? value : NaN;
}

function importNumber(raw, column, line, errors) {
  if (raw == null || String(raw).trim() === '') return null;
  const value = parseIndonesianNumber(raw);
  if (!Number.isFinite(value) || value < 0) {
    errors.push('Baris ' + line + ' (' + column + '): "' + raw + '" bukan angka nonnegatif yang valid.');
    return NaN;
  }
  return value;
}

function reportImportErrors(id, errors) {
  const el = document.getElementById(id);
  el.textContent = errors.join('\n');
  if (errors.length) showToast('Ada angka tidak valid. Baris terkait dilewati. Periksa daftar kesalahan.', 'error');
}

function handleImportFile(event) {
  if (!importCompanyId || importCompanyId !== getActiveCompanyId()) return;
  const version = ++importVersion;
  const priced = canViewPrices();
  document.getElementById('import-price-warning').classList.toggle('hidden', priced);
  const file = event.target.files[0];
  if (!file) return;
  pendingImportRows = [];
  document.getElementById('btn-run-import').disabled = true;
  document.getElementById('import-preview-wrapper').classList.add('hidden');
  reportImportErrors('item-import-errors', []);

  const reader = new FileReader();
  reader.onload = (e) => {
    if (version !== importVersion || importCompanyId !== getActiveCompanyId()) return;
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array', raw: true });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });

      const skuMap = new Map();
      const errors = [];
      rawRows.forEach((raw, index) => {
        const r = normalizeRowKeys(raw);
        const sku = String(r.SKU || '').trim().toUpperCase();
        const name = String(r.NAMA_BARANG || r.NAMA_PRODUK || r.NAMA || '').trim();
        if (!sku || !name) return;

        const line = (raw.__rowNum__ ?? index + 1) + 1;
        const read = (column, value) => importNumber(value, column, line, errors);
        const before = errors.length;
        const item = {
          sku,
          name,
          categoryName: String(r.KATEGORI || '').trim(),
          base_unit: String(r.SATUAN_TERKECIL || r.SATUAN || 'PCS').trim().toUpperCase() || 'PCS',
          min_stock: read('STOK_MIN', r.STOK_MIN ?? r.MIN_STOCK) ?? 0,
          location: String(r.LOKASI || '').trim(),
          avg_cost: priced ? read('HPP_MODAL', r.HPP_MODAL ?? r.HPP ?? r.MODAL) : null,
          default_sell_price: priced ? read('HARGA_JUAL', r.HARGA_JUAL ?? r.HARGA_JUAL_STANDAR) : null,
          big_unit: String(r.SATUAN_BESAR || '').trim().toUpperCase(),
          big_factor: read('ISI_SATUAN_BESAR', r.ISI_SATUAN_BESAR ?? r.ISI_PER_SATUAN) ?? 0,
          big_sell_price: priced ? read('HARGA_JUAL_SATUAN_BESAR', r.HARGA_JUAL_SATUAN_BESAR ?? r.HARGA_GROSIR ?? r.HARGA_SATUAN_BESAR) : null
        };
        if (before === errors.length) skuMap.set(sku, item);
      });
      reportImportErrors('item-import-errors', errors);

      pendingImportRows = Array.from(skuMap.values());

      if (pendingImportRows.length === 0) {
        if (!errors.length) showToast('Tidak ada baris valid. Pastikan kolom SKU dan NAMA_BARANG terisi.', 'error');
        document.getElementById('import-preview-wrapper').classList.add('hidden');
        document.getElementById('btn-run-import').disabled = true;
        return;
      }

      document.getElementById('import-summary-text').textContent = `Siap diimport: ${pendingImportRows.length} barang unik.`;
      document.getElementById('import-preview-body').innerHTML = pendingImportRows.slice(0, 10).map(r => {
        const priceNote = (r.avg_cost !== null || r.default_sell_price !== null)
          ? `<div class="text-[10px] text-swiss-muted">HPP: ${r.avg_cost !== null ? formatRupiah(r.avg_cost) : '-'} | Jual: ${r.default_sell_price !== null ? formatRupiah(r.default_sell_price) : '-'}</div>`
          : '';
        const bigPriceNote = (r.big_sell_price !== null && r.big_sell_price > 0)
          ? `<div class="text-[10px] text-swiss-ink font-semibold">Jual: ${formatRupiah(r.big_sell_price)}</div>`
          : '';

        return `
          <tr>
            <td class="p-2 font-mono font-semibold">${escapeHtml(r.sku)}</td>
            <td class="p-2">${escapeHtml(r.name)}</td>
            <td class="p-2">${escapeHtml(r.categoryName || '-')}</td>
            <td class="p-2 font-mono">${escapeHtml(r.base_unit)}${priceNote}</td>
            <td class="p-2 font-mono text-swiss-muted">
              ${r.big_unit && r.big_factor > 1 ? `1 ${escapeHtml(r.big_unit)} = ${r.big_factor} ${escapeHtml(r.base_unit)}${bigPriceNote}` : '-'}
            </td>
          </tr>
        `;
      }).join('');

      document.getElementById('import-preview-wrapper').classList.remove('hidden');
      document.getElementById('btn-run-import').disabled = false;
    } catch (err) {
      showToast('Gagal membaca file: ' + err.message, 'error');
    }
  };
  reader.readAsArrayBuffer(file);
}

async function executeBulkImport() {
  const btn = document.getElementById('btn-run-import');
  const companyId = requireModuleCompany('items');
  if (!companyId || btn.disabled || !pendingImportRows.length) return;
  if (companyId !== importCompanyId) return showToast('Pilih ulang file untuk perusahaan aktif.', 'error');
  const version = importVersion;
  const rows = pendingImportRows.slice();
  const priced = canViewPrices();
  const check = () => {
    assertActiveCompany(companyId);
    if (version !== importVersion || !userCanAccessTab('items') || (priced && !canViewPrices())) {
      throw new Error('Sesi impor berubah. Periksa hasil sebelum melanjutkan.');
    }
  };
  btn.disabled = true;
  btn.textContent = 'Mengimpor data...';
  try {
    const [existing, categories] = await Promise.all([
      fetchAllPaged(() => companyRead('items', 'id, sku, category_id').order('sku')),
      fetchAllPaged(() => companyRead('categories', 'id, name').order('name'))
    ]);
    check();
    const bySku = new Map(existing.map(i => [i.sku.trim().toUpperCase(), i]));
    const categoryIds = new Map(categories.map(c => [c.name.toLowerCase(), c.id]));
    const newCategories = new Map();
    for (const row of rows) {
      const key = row.categoryName.toLowerCase();
      if (!key || categoryIds.has(key)) continue;
      const prefix = row.sku.includes('-') ? row.sku.split('-')[0].slice(0, 5) : row.categoryName.slice(0, 3).toUpperCase();
      newCategories.set(key, { company_id: companyId, name: row.categoryName, code_prefix: prefix });
    }

    async function insertBatches(table, records, columns, remember) {
      for (let i = 0; i < records.length; i += 100) {
        check();
        const chunk = records.slice(i, i + 100);
        const { data, error } = await db.from(table).insert(chunk).select(columns);
        if (error) throw error;
        if (data?.length !== chunk.length) throw new Error('Server tidak mengembalikan semua baris tersimpan.');
        data.forEach(remember);
      }
    }
    await insertBatches('categories', [...newCategories.values()], 'id, name',
      c => categoryIds.set(c.name.toLowerCase(), c.id));

    const additions = [];
    for (const r of rows) {
      const old = bySku.get(r.sku);
      const values = {
        sku: r.sku, name: r.name, base_unit: r.base_unit, min_stock: r.min_stock, location: r.location,
        category_id: categoryIds.get(r.categoryName.toLowerCase()) || old?.category_id || null
      };
      if (priced && r.avg_cost != null) values.avg_cost = r.avg_cost;
      if (priced && r.default_sell_price != null) values.default_sell_price = r.default_sell_price;
      if (!old) {
        additions.push({ company_id: companyId, ...values });
        continue;
      }
      check();
      const { error } = await db.from('items').update(values)
        .eq('company_id', companyId).eq('id', old.id).select('id').single();
      if (error) throw error;
    }
    // SKU yang berbenturan dengan constraint global harus gagal, tanpa mengubah pemilik SKU.
    await insertBatches('items', additions, 'id, sku', item => bySku.set(item.sku.trim().toUpperCase(), item));

    const units = [];
    for (const r of rows) {
      if (!r.big_unit || r.big_factor <= 1 || r.big_unit === r.base_unit) continue;
      const unit = { company_id: companyId, item_id: bySku.get(r.sku).id,
        unit_name: r.big_unit, conversion_factor: r.big_factor };
      if (priced && r.big_sell_price != null) unit.sell_price = r.big_sell_price;
      units.push(unit);
    }
    // PostgREST menyamakan kolom satu batch. Pisahkan unit tanpa harga agar tidak menulis null.
    for (const withPrice of [false, true]) {
      const batch = units.filter(unit => Object.hasOwn(unit, 'sell_price') === withPrice);
      for (let i = 0; i < batch.length; i += 100) {
        check();
        const { error } = await db.from('item_units')
          .upsert(batch.slice(i, i + 100), { onConflict: 'item_id,unit_name' });
        if (error) throw error;
      }
    }
    check();
    closeImportModal();
    showToast(`Berhasil mengimpor ${rows.length} barang.${priced ? '' : ' Kolom harga diabaikan sesuai izin.'}`);
    await loadAllData();
  } catch (err) {
    if (version !== importVersion) return;
    showToast('Gagal impor. Periksa baris yang sudah tersimpan. ' + err.message, 'error');
    btn.disabled = false;
    btn.textContent = 'Mulai Import ke Database';
  }
}

// ==========================================
// 8. REKAP OTOMATIS PER DIVISI & SUPPLIER
// ==========================================
let recapState = {
  rawItems: [],
  suppliers: [],
  divisions: [],
  selectedDetail: null
};

function onRecapModeChange() {
  const mode = document.getElementById('recap-period-mode').value;
  const monthInput = document.getElementById('recap-month');
  monthInput.classList.toggle('hidden', mode === 'ALL');
  loadRecapData();
}

let recapRequest = 0;
async function loadRecapData() {
  const request = ++recapRequest;
  recapState.suppliers = [];
  recapState.divisions = [];
  const monthInput = document.getElementById('recap-month');
  if (!monthInput.value) {
    monthInput.value = getLocalDateString().substring(0, 7);
  }

  const mode = document.getElementById('recap-period-mode').value;
  const monthVal = monthInput.value;

  document.getElementById('recap-supplier-body').innerHTML = '<tr><td colspan="3" class="p-4 text-center font-mono text-swiss-muted">Memuat data...</td></tr>';
  document.getElementById('recap-division-body').innerHTML = '<tr><td colspan="3" class="p-4 text-center font-mono text-swiss-muted">Memuat data...</td></tr>';
  closeRecapDetail();

  try {
    const data = await fetchAllPaged(() => filterMonth(companyRead('transaction_items',
      `transaction_type, item_id, base_qty, ${canViewPrices() ? 'subtotal,' : ''}
       items(sku, name, base_unit${canViewPrices() ? ', avg_cost' : ''}), transactions!inner(id, transaction_date, partner_id, partners(name))`)
      .in('transaction_type', ['IN', 'OUT']), mode === 'MONTH' ? monthVal : '', 'transactions.transaction_date')
      .order('created_at'));
    if (request !== recapRequest) return;

    recapState.rawItems = data || [];
    processAndRenderRecap();
  } catch (err) {
    if (request !== recapRequest) return;
    showToast('Gagal memuat rekap: ' + err.message, 'error');
  }
}

function processAndRenderRecap() {
  const supMap = new Map();
  const divMap = new Map();
  const inTxSet = new Set();
  const outTxSet = new Set();
  let totalInVal = 0;
  let totalOutVal = 0;

  recapState.rawItems.forEach(row => {
    const tx = row.transactions;
    const item = row.items;
    if (!tx || !item) return;

    const partnerKey = tx.partner_id || 'NONE';
    const partnerName = tx.partners?.name || (row.transaction_type === 'IN' ? 'Tanpa Supplier / Umum' : 'Tanpa Divisi / Umum');

    const rawSub = Number(row.subtotal) || 0;
    const estVal = rawSub > 0 ? rawSub : (Math.abs(Number(row.base_qty) || 0) * (Number(item.avg_cost) || 0));

    if (row.transaction_type === 'IN') {
      inTxSet.add(tx.id);
      totalInVal += rawSub;

      if (!supMap.has(partnerKey)) {
        supMap.set(partnerKey, { key: partnerKey, name: partnerName, txIds: new Set(), totalValue: 0, itemCount: 0, itemsMap: new Map() });
      }
      const entry = supMap.get(partnerKey);
      entry.txIds.add(tx.id);
      entry.totalValue += rawSub;
      entry.itemCount += 1;

      if (!entry.itemsMap.has(row.item_id)) {
        entry.itemsMap.set(row.item_id, { sku: item.sku, name: item.name, base_unit: item.base_unit, freq: 0, totalBaseQty: 0, totalVal: 0 });
      }
      const itEntry = entry.itemsMap.get(row.item_id);
      itEntry.freq += 1;
      itEntry.totalBaseQty += Number(row.base_qty) || 0;
      itEntry.totalVal += rawSub;
    } else if (row.transaction_type === 'OUT') {
      outTxSet.add(tx.id);
      totalOutVal += estVal;

      if (!divMap.has(partnerKey)) {
        divMap.set(partnerKey, { key: partnerKey, name: partnerName, txIds: new Set(), totalValue: 0, itemCount: 0, itemsMap: new Map() });
      }
      const entry = divMap.get(partnerKey);
      entry.txIds.add(tx.id);
      entry.totalValue += estVal;
      entry.itemCount += 1;

      if (!entry.itemsMap.has(row.item_id)) {
        entry.itemsMap.set(row.item_id, { sku: item.sku, name: item.name, base_unit: item.base_unit, freq: 0, totalBaseQty: 0, totalVal: 0 });
      }
      const itEntry = entry.itemsMap.get(row.item_id);
      itEntry.freq += 1;
      itEntry.totalBaseQty += Number(row.base_qty) || 0;
      itEntry.totalVal += estVal;
    }
  });

  recapState.suppliers = Array.from(supMap.values()).sort((a, b) => b.totalValue - a.totalValue);
  recapState.divisions = Array.from(divMap.values()).sort((a, b) => b.totalValue - a.totalValue);

  document.getElementById('recap-kpi-in-val').textContent = formatRupiah(totalInVal);
  document.getElementById('recap-kpi-in-tx').textContent = `${inTxSet.size} nota masuk`;
  document.getElementById('recap-kpi-out-val').textContent = formatRupiah(totalOutVal);
  document.getElementById('recap-kpi-out-tx').textContent = `${outTxSet.size} nota keluar`;

  const topSup = recapState.suppliers[0];
  document.getElementById('recap-kpi-top-sup').textContent = topSup ? topSup.name : '-';
  document.getElementById('recap-kpi-top-sup-val').textContent = topSup ? formatRupiah(topSup.totalValue) : 'Rp 0';

  const topDiv = recapState.divisions[0];
  document.getElementById('recap-kpi-top-div').textContent = topDiv ? topDiv.name : '-';
  document.getElementById('recap-kpi-top-div-val').textContent = topDiv ? formatRupiah(topDiv.totalValue) : 'Rp 0';

  const supBody = document.getElementById('recap-supplier-body');
  if (recapState.suppliers.length === 0) {
    supBody.innerHTML = '<tr><td colspan="3" class="p-5 text-center font-mono text-swiss-muted">Belum ada transaksi masuk di periode ini.</td></tr>';
  } else {
    supBody.innerHTML = recapState.suppliers.map(s => `
      <tr data-action="openRecapDetail" data-id="${escapeHtml(s.key)}" class="hover:bg-neutral-100 cursor-pointer">
        <td class="p-3 font-semibold">${escapeHtml(s.name)}</td>
        <td class="p-3 text-center font-mono">${s.txIds.size}</td>
        <td class="p-3 text-right font-mono font-bold">${formatRupiah(s.totalValue)}</td>
      </tr>
    `).join('');
  }

  const divBody = document.getElementById('recap-division-body');
  if (recapState.divisions.length === 0) {
    divBody.innerHTML = '<tr><td colspan="3" class="p-5 text-center font-mono text-swiss-muted">Belum ada transaksi keluar di periode ini.</td></tr>';
  } else {
    divBody.innerHTML = recapState.divisions.map(d => `
      <tr data-action="openRecapDetail" data-id="${escapeHtml(d.key)}" class="hover:bg-neutral-100 cursor-pointer">
        <td class="p-3 font-semibold">${escapeHtml(d.name)}</td>
        <td class="p-3 text-center font-mono">${d.txIds.size}</td>
        <td class="p-3 text-right font-mono font-bold text-swiss-red">${formatRupiah(d.totalValue)}</td>
      </tr>
    `).join('');
  }
}

function openRecapDetail(type, partnerKey) {
  const list = type === 'IN' ? recapState.suppliers : recapState.divisions;
  const entry = list.find(x => x.key === partnerKey);
  if (!entry) return;

  const items = Array.from(entry.itemsMap.values()).sort((a, b) => b.totalVal - a.totalVal);
  recapState.selectedDetail = { type, name: entry.name, items };

  document.getElementById('recap-detail-type').textContent = type === 'IN' ? 'RINCIAN BELANJA SUPPLIER' : 'RINCIAN PEMAKAIAN DIVISI / UNIT';
  document.getElementById('recap-detail-title').textContent = `${entry.name} (${entry.txIds.size} Nota)`;
  document.getElementById('recap-detail-body').innerHTML = items.map(it => `
    <tr>
      <td class="p-2.5 font-mono font-semibold">${escapeHtml(it.sku)}</td>
      <td class="p-2.5">${escapeHtml(it.name)}</td>
      <td class="p-2.5 text-center font-mono">${it.freq}x</td>
      <td class="p-2.5 text-right font-mono font-semibold">${it.totalBaseQty} ${escapeHtml(it.base_unit)}</td>
      <td class="p-2.5 text-right font-mono font-bold">${formatRupiah(it.totalVal)}</td>
    </tr>
  `).join('');

  const panel = document.getElementById('recap-detail-panel');
  panel.classList.remove('hidden');
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeRecapDetail() {
  recapState.selectedDetail = null;
  document.getElementById('recap-detail-panel')?.classList.add('hidden');
}

function exportRecapCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  const mode = document.getElementById('recap-period-mode').value;
  const label = mode === 'MONTH' ? document.getElementById('recap-month').value : 'Semua_Periode';
  const header = ['Kategori Rekap', 'Nama Partner / Divisi', 'Jumlah Nota', 'Total Nilai / Estimasi (Rp)'];
  const rows = [
    ...recapState.suppliers.map(s => ['SUPPLIER (MASUK)', s.name, s.txIds.size, Math.round(s.totalValue)]),
    ...recapState.divisions.map(d => ['DIVISI (KELUAR)', d.name, d.txIds.size, Math.round(d.totalValue)])
  ];
  if (rows.length === 0) return showToast('Tidak ada data rekap untuk diekspor.', 'error');
  downloadCSV(`Rekap_Divisi_Supplier_${label}.csv`, [header, ...rows]);
}

function exportRecapDetailCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  const d = recapState.selectedDetail;
  if (!d) return;
  const header = ['Jenis', 'Partner / Divisi', 'SKU', 'Nama Barang', 'Frekuensi', 'Total Qty', 'Satuan Base', 'Total Nilai (Rp)'];
  const rows = d.items.map(it => [
    d.type === 'IN' ? 'MASUK' : 'KELUAR', d.name, it.sku, it.name, it.freq, it.totalBaseQty, it.base_unit, Math.round(it.totalVal)
  ]);
  downloadCSV(`Rincian_${d.name.replace(/[^a-zA-Z0-9]/g, '_')}.csv`, [header, ...rows]);
}

// ==========================================
// 9. ANALISA PERBANDINGAN HARGA SUPPLIER
// ==========================================
let priceAnalysisList = [];

let analysisRequest = 0;
async function loadPriceAnalysis() {
  if (!userCanAccessTab('prices')) return;
  const request = ++analysisRequest;
  priceAnalysisList = [];
  const tbody = document.getElementById('price-analysis-body');
  tbody.innerHTML = '<tr><td colspan="6" class="p-6 text-center font-mono text-swiss-muted">Menganalisa riwayat harga beli...</td></tr>';
  closePriceDetail();

  try {
    const rangeVal = document.getElementById('filter-price-range')?.value || '30';
    const cutoff = new Date();
    if (rangeVal !== 'ALL') cutoff.setDate(cutoff.getDate() - Number(rangeVal));
    const data = await fetchAllPaged(() => {
      const query = companyRead('transaction_items',
        'input_qty, input_unit, base_qty, unit_price, subtotal, created_at, items(id, sku, name, base_unit), transactions!inner(reference_no, transaction_date, partner_id, partners(name))')
        .eq('transaction_type', 'IN').gt('subtotal', 0).gt('base_qty', 0).order('created_at');
      return rangeVal === 'ALL' ? query : query.gte('transactions.transaction_date', getLocalDateString(cutoff));
    });
    if (request !== analysisRequest) return;

    const rows = (data || []).sort((a, b) => {
      const da = a.transactions?.transaction_date || '';
      const dbDate = b.transactions?.transaction_date || '';
      if (dbDate !== da) return dbDate.localeCompare(da);
      return (b.created_at || '').localeCompare(a.created_at || '');
    });

    const itemMap = new Map();

    rows.forEach(r => {
      const item = r.items;
      const tx = r.transactions;
      if (!item || !tx) return;

      const baseUnitPrice = Number(r.unit_price) > 0
        ? Number(r.unit_price)
        : (Number(r.subtotal) / Math.abs(Number(r.base_qty)));

      const supKey = tx.partner_id || 'UMUM';
      const supName = tx.partners?.name || 'Supplier Umum / Tanpa Nama';

      if (!itemMap.has(item.id)) {
        itemMap.set(item.id, {
          itemId: item.id,
          sku: item.sku,
          name: item.name,
          base_unit: item.base_unit,
          suppliersMap: new Map(),
          history: []
        });
      }

      const entry = itemMap.get(item.id);
      entry.history.push({
        date: tx.transaction_date,
        refNo: tx.reference_no,
        supplierName: supName,
        inputLabel: `${r.input_qty} ${r.input_unit}`,
        basePrice: baseUnitPrice,
        subtotal: Number(r.subtotal)
      });

      if (!entry.suppliersMap.has(supKey)) {
        entry.suppliersMap.set(supKey, {
          key: supKey,
          name: supName,
          latestPrice: baseUnitPrice,
          latestDate: tx.transaction_date,
          minPrice: baseUnitPrice,
          maxPrice: baseUnitPrice,
          count: 1
        });
      } else {
        const s = entry.suppliersMap.get(supKey);
        s.minPrice = Math.min(s.minPrice, baseUnitPrice);
        s.maxPrice = Math.max(s.maxPrice, baseUnitPrice);
        s.count += 1;
      }
    });

    priceAnalysisList = Array.from(itemMap.values()).map(entry => {
      const suppliers = Array.from(entry.suppliersMap.values()).sort((a, b) => a.latestPrice - b.latestPrice);
      const cheapest = suppliers[0];
      const mostExpensive = suppliers[suppliers.length - 1];
      const gapRp = suppliers.length > 1 ? (mostExpensive.latestPrice - cheapest.latestPrice) : 0;
      const gapPct = (suppliers.length > 1 && cheapest.latestPrice > 0)
        ? ((gapRp / cheapest.latestPrice) * 100)
        : 0;

      return {
        ...entry,
        suppliers,
        cheapest,
        mostExpensive,
        gapRp,
        gapPct
      };
    }).sort((a, b) => b.gapPct - a.gapPct || b.suppliers.length - a.suppliers.length);

    updatePriceKPIs();
    renderPriceAnalysisTable();
  } catch (err) {
    if (request !== analysisRequest) return;
    showToast('Gagal memuat analisa harga: ' + err.message, 'error');
  }
}

function updatePriceKPIs() {
  const comparable = priceAnalysisList.filter(x => x.suppliers.length >= 2);
  document.getElementById('price-kpi-total').textContent = priceAnalysisList.length;
  document.getElementById('price-kpi-comparable').textContent = comparable.length;

  const topGap = comparable[0];
  if (topGap && topGap.gapPct > 0) {
    document.getElementById('price-kpi-max-gap').textContent = `+${topGap.gapPct.toFixed(1)}%`;
    document.getElementById('price-kpi-max-item').textContent = `${topGap.name} (selisih ${formatRupiah(topGap.gapRp)}/${topGap.base_unit})`;
  } else {
    document.getElementById('price-kpi-max-gap').textContent = '0%';
    document.getElementById('price-kpi-max-item').textContent = 'Belum ada perbandingan ≥ 2 toko';
  }
}

function renderPriceAnalysisTable() {
  const q = (document.getElementById('search-price-item').value || '').toLowerCase();
  const onlyMulti = document.getElementById('filter-only-multi-supplier').checked;

  const filtered = priceAnalysisList.filter(x => {
    const matchText = x.name.toLowerCase().includes(q) || x.sku.toLowerCase().includes(q);
    const matchMulti = !onlyMulti || x.suppliers.length >= 2;
    return matchText && matchMulti;
  });

  const tbody = document.getElementById('price-analysis-body');
  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="p-6 text-center font-mono text-swiss-muted">Belum ada data harga pembelian yang sesuai filter.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(x => `
    <tr data-action="openPriceDetail" data-id="${escapeHtml(x.itemId)}" class="hover:bg-neutral-50 cursor-pointer">
      <td class="p-3">
        <div class="font-semibold">${escapeHtml(x.name)}</div>
        <div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(x.sku)} • per ${escapeHtml(x.base_unit)}</div>
      </td>
      <td class="p-3">
        <div class="font-mono font-bold">${formatRupiah(x.cheapest.latestPrice)}</div>
        <div class="text-[11px] text-swiss-muted">${escapeHtml(x.cheapest.name)} <span class="font-mono text-[10px]">(${x.cheapest.latestDate})</span></div>
      </td>
      <td class="p-3">
        ${x.suppliers.length > 1
          ? `<div class="font-mono font-semibold text-swiss-red">${formatRupiah(x.mostExpensive.latestPrice)}</div><div class="text-[11px] text-swiss-muted">${escapeHtml(x.mostExpensive.name)} <span class="font-mono text-[10px]">(${x.mostExpensive.latestDate})</span></div>`
          : '<span class="font-mono text-[11px] text-swiss-muted">- (1 toko)</span>'}
      </td>
      <td class="p-3 text-right font-mono">
        ${x.suppliers.length > 1 && x.gapRp > 0
          ? `<div class="font-bold text-swiss-red">+${x.gapPct.toFixed(1)}%</div><div class="text-[10px] text-swiss-muted">${formatRupiah(x.gapRp)}</div>`
          : '<span class="text-swiss-muted">-</span>'}
      </td>
      <td class="p-3 text-center font-mono font-semibold">${x.suppliers.length}</td>
      <td class="p-3 text-right">
        <button type="button" class="font-mono text-[11px] underline">Bandingkan</button>
      </td>
    </tr>
  `).join('');
}

let selectedPriceItem = null;

function openPriceDetail(itemId) {
  const entry = priceAnalysisList.find(x => x.itemId === itemId);
  if (!entry) return;
  selectedPriceItem = entry;

  document.getElementById('price-detail-title').textContent = `[${entry.sku}] ${entry.name} — Per ${entry.base_unit}`;

  document.getElementById('price-detail-suppliers').innerHTML = entry.suppliers.map((s, idx) => `
    <tr class="${idx === 0 ? 'bg-neutral-50' : ''}">
      <td class="p-2.5 font-semibold">${escapeHtml(s.name)} <span class="font-mono text-[10px] text-swiss-muted">(${s.count}x beli)</span></td>
      <td class="p-2.5 text-right font-mono font-bold">${formatRupiah(s.latestPrice)}</td>
      <td class="p-2.5 text-right font-mono">${formatRupiah(s.minPrice)}</td>
      <td class="p-2.5 text-right font-mono">${formatRupiah(s.maxPrice)}</td>
      <td class="p-2.5 text-center font-mono">${s.latestDate}</td>
      <td class="p-2.5 text-center">
        ${idx === 0
          ? '<span class="px-2 py-0.5 bg-swiss-ink text-white font-mono text-[10px] uppercase">TERMURAH</span>'
          : `<span class="font-mono text-[10px] text-swiss-red">+${(((s.latestPrice - entry.cheapest.latestPrice) / entry.cheapest.latestPrice) * 100).toFixed(1)}%</span>`}
      </td>
    </tr>
  `).join('');

  document.getElementById('price-detail-history').innerHTML = entry.history.map(h => `
    <tr>
      <td class="p-2.5 font-mono">${h.date}</td>
      <td class="p-2.5 font-mono font-semibold">${escapeHtml(h.refNo)}</td>
      <td class="p-2.5">${escapeHtml(h.supplierName)}</td>
      <td class="p-2.5 font-mono">${escapeHtml(h.inputLabel)}</td>
      <td class="p-2.5 text-right font-mono font-bold">${formatRupiah(h.basePrice)}</td>
      <td class="p-2.5 text-right font-mono">${formatRupiah(h.subtotal)}</td>
    </tr>
  `).join('');

  const panel = document.getElementById('price-detail-panel');
  panel.classList.remove('hidden');
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closePriceDetail() {
  selectedPriceItem = null;
  document.getElementById('price-detail-panel')?.classList.add('hidden');
}

function exportPriceAnalysisCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  if (priceAnalysisList.length === 0) return showToast('Belum ada data harga untuk diekspor.', 'error');
  const header = ['SKU', 'Nama Barang', 'Satuan Base', 'Jumlah Supplier', 'Supplier Termurah', 'Harga Termurah', 'Supplier Termahal', 'Harga Termahal', 'Selisih (Rp)', 'Selisih (%)'];
  const rows = priceAnalysisList.map(x => [
    x.sku, x.name, x.base_unit, x.suppliers.length,
    x.cheapest.name, Math.round(x.cheapest.latestPrice),
    x.suppliers.length > 1 ? x.mostExpensive.name : '-',
    x.suppliers.length > 1 ? Math.round(x.mostExpensive.latestPrice) : 0,
    Math.round(x.gapRp),
    x.gapPct.toFixed(1) + '%'
  ]);
  downloadCSV(`Analisa_Harga_Supplier_${new Date().toISOString().split('T')[0]}.csv`, [header, ...rows]);
}

function exportItemPurchaseHistoryCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  if (!selectedPriceItem || selectedPriceItem.history.length === 0) {
    return showToast('Pilih barang terlebih dahulu.', 'error');
  }
  const x = selectedPriceItem;
  const header = ['SKU', 'Nama Barang', 'Tanggal', 'No Bukti', 'Supplier', 'Qty & Satuan Nota', 'Satuan Base', 'Harga / Base (Rp)', 'Total Nota Baris (Rp)'];
  const rows = x.history.map(h => [
    x.sku, x.name, h.date, h.refNo, h.supplierName, h.inputLabel, x.base_unit, Math.round(h.basePrice), Math.round(h.subtotal)
  ]);
  const safeSku = x.sku.replace(/[^a-zA-Z0-9-_]/g, '_');
  downloadCSV(`Riwayat_Pembelian_${safeSku}_${new Date().toISOString().split('T')[0]}.csv`, [header, ...rows]);
}

function exportAllPurchasesByItemCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  if (priceAnalysisList.length === 0) {
    return showToast('Belum ada data pembelian pada rentang waktu ini.', 'error');
  }
  const rangeVal = document.getElementById('filter-price-range')?.value || '30';
  const sortedItems = [...priceAnalysisList].sort((a, b) => a.name.localeCompare(b.name));
  const header = ['SKU', 'Nama Barang', 'Tanggal', 'No Bukti', 'Supplier', 'Qty & Satuan Nota', 'Satuan Base', 'Harga / Base (Rp)', 'Total Nota Baris (Rp)'];
  const rows = [];

  sortedItems.forEach(x => {
    x.history.forEach(h => {
      rows.push([
        x.sku, x.name, h.date, h.refNo, h.supplierName, h.inputLabel, x.base_unit, Math.round(h.basePrice), Math.round(h.subtotal)
      ]);
    });
  });

  downloadCSV(`Daftar_Pembelian_Per_Item_${rangeVal === 'ALL' ? 'Semua' : rangeVal + 'Hari'}_${new Date().toISOString().split('T')[0]}.csv`, [header, ...rows]);
}

// ==========================================
// 10. MANAJEMEN HARGA KHUSUS PER SATUAN & ANALISA LABA
// ==========================================
let profitState = {
  byItem: [],
  byPartner: []
};

function populatePricingDropdowns() {
  const outPartners = state.partners.filter(p => p.type === 'CUSTOMER' || p.type === 'INTERNAL');

  const ppPartner = document.getElementById('pp-partner');
  const filterPpPartner = document.getElementById('filter-pp-partner');
  const ppItem = document.getElementById('pp-item');
  if (!ppPartner || !filterPpPartner || !ppItem) return;

  const prevFilter = filterPpPartner.value;

  ppPartner.innerHTML = '<option value="">-- Pilih Customer / Divisi --</option>' +
    outPartners.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.type)})</option>`).join('');

  filterPpPartner.innerHTML = '<option value="">Semua Customer / Partner</option>' +
    outPartners.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.type)})</option>`).join('');
  filterPpPartner.value = prevFilter;

  ppItem.innerHTML = '<option value="">-- Pilih Barang --</option>' +
    state.items.map(i => `<option value="${escapeHtml(i.id)}">[${escapeHtml(i.sku)}] ${escapeHtml(i.name)} (${escapeHtml(i.base_unit)})</option>`).join('');
}

function loadPricingAndProfit() {
  if (!userCanAccessTab('pricing')) return;
  populatePricingDropdowns();
  renderPartnerPricesTable();
  loadProfitAnalysis();
}

function onPartnerPriceItemChange() {
  const itemId = document.getElementById('pp-item').value;
  const unitSelect = document.getElementById('pp-unit');
  const infoEl = document.getElementById('pp-info-base');
  const item = state.items.find(i => i.id === itemId);

  if (!item) {
    if (unitSelect) unitSelect.innerHTML = '<option value="">-- Pilih --</option>';
    infoEl.classList.add('hidden');
    return;
  }

  if (unitSelect) {
    let opts = `<option value="${escapeHtml(item.base_unit)}">${escapeHtml(item.base_unit)} (x1)</option>`;
    (item.item_units || []).forEach(u => {
      opts += `<option value="${escapeHtml(u.unit_name)}">${escapeHtml(u.unit_name)} (x${u.conversion_factor})</option>`;
    });
    unitSelect.innerHTML = opts;
  }

  const bigUnitInfo = (item.item_units || []).map(u => {
    const p = Number(u.sell_price) > 0 ? formatRupiah(u.sell_price) : formatRupiah((Number(item.default_sell_price) || 0) * u.conversion_factor);
    return `1 ${u.unit_name} (${u.conversion_factor} ${item.base_unit}): ${p}`;
  }).join(' | ');

  infoEl.textContent = `HPP: ${formatRupiah(item.avg_cost)}/${item.base_unit} | Standar: ${formatRupiah(item.default_sell_price)}/${item.base_unit}${bigUnitInfo ? ' | ' + bigUnitInfo : ''}`;
  infoEl.classList.remove('hidden');
}

document.getElementById('form-partner-price')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const companyId = requireModuleCompany('pricing');
  if (!companyId) return;
  const partner_id = document.getElementById('pp-partner').value;
  const item_id = document.getElementById('pp-item').value;
  const unit_name = document.getElementById('pp-unit')?.value;
  const custom_price = Number(document.getElementById('pp-custom-price').value);
  const notes = document.getElementById('pp-notes').value.trim();

  if (!state.partners.some(p => p.id === partner_id) || !state.items.some(i => i.id === item_id) ||
      !unit_name || !Number.isFinite(custom_price) || custom_price < 0) {
    return showToast('Lengkapi Customer, Barang, Satuan, dan Harga Khusus.', 'error');
  }

  const { error } = await db
    .from('partner_prices')
    .upsert([{ company_id: companyId, partner_id, item_id, unit_name, custom_price, notes, updated_at: new Date().toISOString() }], { onConflict: 'partner_id,item_id,unit_name' });

  if (error) return showToast('Gagal menyimpan harga khusus: ' + error.message, 'error');

  e.target.reset();
  if (document.getElementById('pp-unit')) {
    document.getElementById('pp-unit').innerHTML = '<option value="">-- Pilih --</option>';
  }
  document.getElementById('pp-info-base').classList.add('hidden');
  showToast('Harga khusus partner berhasil disimpan.');
  await loadAllData();
  renderPartnerPricesTable();
});

function renderPartnerPricesTable() {
  const filterId = document.getElementById('filter-pp-partner')?.value || '';
  const tbody = document.getElementById('partner-prices-body');
  if (!tbody) return;

  const itemsById = new Map(state.items.map(item => [item.id, item]));
  const partnersById = new Map(state.partners.map(partner => [partner.id, partner]));
  const filtered = state.partnerPrices.filter(pp => !filterId || pp.partner_id === filterId);
  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-5 text-center font-mono text-swiss-muted">Belum ada harga khusus yang diatur.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map(pp => {
    const item = itemsById.get(pp.item_id) || {};
    const partner = partnersById.get(pp.partner_id);
    const unitName = pp.unit_name || item.base_unit || 'PCS';
    const matchedUnit = (item.item_units || []).find(u => String(u.unit_name).toUpperCase() === String(unitName).toUpperCase());
    const factor = matchedUnit ? Number(matchedUnit.conversion_factor) : 1;

    const unitCost = (Number(item.avg_cost) || 0) * factor;
    const unitStd = (matchedUnit && Number(matchedUnit.sell_price) > 0)
      ? Number(matchedUnit.sell_price)
      : ((Number(item.default_sell_price) || 0) * factor);
    const custom = Number(pp.custom_price) || 0;
    const margin = marginPercent(unitCost, custom);
    const isLoss = unitCost > 0 && custom < unitCost;

    return `
      <tr class="hover:bg-neutral-50">
        <td class="p-2.5">
          <div class="font-semibold">${escapeHtml(partner?.name || '-')}</div>
          <div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(pp.notes || partner?.type || '')}</div>
        </td>
        <td class="p-2.5">
          <div class="font-semibold">${escapeHtml(item.name || '-')}</div>
          <div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(item.sku || '')} • per <strong class="text-swiss-ink">${escapeHtml(unitName)}</strong>${factor > 1 ? ` (x${factor})` : ''}</div>
        </td>
        <td class="p-2.5 text-right font-mono text-swiss-muted">${formatRupiah(unitCost)}</td>
        <td class="p-2.5 text-right font-mono text-swiss-muted">${unitStd > 0 ? formatRupiah(unitStd) : '-'}</td>
        <td class="p-2.5 text-right font-mono font-bold ${isLoss ? 'text-swiss-red' : ''}">${formatRupiah(custom)}</td>
        <td class="p-2.5 text-right font-mono ${isLoss ? 'text-swiss-red font-bold' : ''}">
          ${margin !== null ? `${margin}%` : '-'}
        </td>
        <td class="p-2.5 text-right">
          <button data-action="deletePartnerPrice" data-id="${escapeHtml(pp.id)}" class="font-mono text-[11px] text-swiss-red underline">Hapus</button>
        </td>
      </tr>
    `;
  }).join('');
}

async function deletePartnerPrice(id) {
  const companyId = requireModuleCompany('pricing');
  if (!companyId) return;
  if (!confirm('Hapus harga khusus ini? Transaksi berikutnya akan kembali ke harga standar.')) return;
  const { error } = await db.from('partner_prices').delete().eq('company_id', companyId).eq('id', id).select('id').single();
  if (error) return showToast(error.message, 'error');
  showToast('Harga khusus dihapus.');
  await loadAllData();
  renderPartnerPricesTable();
}

function onProfitModeChange() {
  const mode = document.getElementById('profit-period-mode').value;
  document.getElementById('profit-month').classList.toggle('hidden', mode === 'ALL');
  loadProfitAnalysis();
}

function historicalCost(detail) {
  return Number(detail.cost_price ?? detail.items?.avg_cost ?? 0);
}

let profitRequest = 0;
async function loadProfitAnalysis() {
  if (!userCanAccessTab('pricing')) return;
  const request = ++profitRequest;
  profitState = { byItem: [], byPartner: [] };
  const monthInput = document.getElementById('profit-month');
  if (!monthInput) return;
  if (!monthInput.value) {
    monthInput.value = getLocalDateString().substring(0, 7);
  }

  const mode = document.getElementById('profit-period-mode').value;
  const monthVal = monthInput.value;

  document.getElementById('profit-by-item-body').innerHTML = '<tr><td colspan="4" class="p-4 text-center font-mono text-swiss-muted">Menghitung laba...</td></tr>';
  document.getElementById('profit-by-partner-body').innerHTML = '<tr><td colspan="4" class="p-4 text-center font-mono text-swiss-muted">Menghitung laba...</td></tr>';

  try {
    const data = await fetchAllPaged(() => filterMonth(companyRead('transaction_items',
      'item_id, base_qty, subtotal, cost_price, items(sku, name, base_unit, avg_cost), transactions!inner(transaction_date, partner_id, partners(name))')
      .eq('transaction_type', 'OUT').gt('subtotal', 0), mode === 'MONTH' ? monthVal : '', 'transactions.transaction_date')
      .order('created_at'));
    if (request !== profitRequest) return;

    let totalRev = 0;
    let totalCogs = 0;
    const itemMap = new Map();
    const partMap = new Map();

    (data || []).forEach(r => {
      const item = r.items;
      const tx = r.transactions;
      if (!item || !tx) return;

      const qty = Math.abs(Number(r.base_qty) || 0);
      const rev = Number(r.subtotal) || 0;
      const unitCost = historicalCost(r);
      const cogs = qty * unitCost;
      const gross = rev - cogs;

      totalRev += rev;
      totalCogs += cogs;

      if (!itemMap.has(r.item_id)) {
        itemMap.set(r.item_id, { sku: item.sku, name: item.name, base_unit: item.base_unit, qty: 0, rev: 0, cogs: 0, gross: 0 });
      }
      const it = itemMap.get(r.item_id);
      it.qty += qty;
      it.rev += rev;
      it.cogs += cogs;
      it.gross += gross;

      const pKey = tx.partner_id || 'UMUM';
      const pName = tx.partners?.name || 'Umum / Tanpa Partner';
      if (!partMap.has(pKey)) {
        partMap.set(pKey, { name: pName, rev: 0, cogs: 0, gross: 0 });
      }
      const pt = partMap.get(pKey);
      pt.rev += rev;
      pt.cogs += cogs;
      pt.gross += gross;
    });

    const totalGross = totalRev - totalCogs;
    const avgMargin = totalRev > 0 ? ((totalGross / totalRev) * 100) : 0;

    document.getElementById('profit-kpi-rev').textContent = formatRupiah(totalRev);
    document.getElementById('profit-kpi-cogs').textContent = formatRupiah(totalCogs);
    document.getElementById('profit-kpi-gross').textContent = formatRupiah(totalGross);
    document.getElementById('profit-kpi-margin').textContent = `${avgMargin.toFixed(1)}%`;

    profitState.byItem = Array.from(itemMap.values()).sort((a, b) => b.gross - a.gross);
    profitState.byPartner = Array.from(partMap.values()).sort((a, b) => b.gross - a.gross);

    const itemBody = document.getElementById('profit-by-item-body');
    if (profitState.byItem.length === 0) {
      itemBody.innerHTML = '<tr><td colspan="4" class="p-5 text-center font-mono text-swiss-muted">Belum ada transaksi keluar bernilai jual di periode ini.</td></tr>';
    } else {
      itemBody.innerHTML = profitState.byItem.map(it => {
        const m = it.rev > 0 ? ((it.gross / it.rev) * 100).toFixed(1) : '0.0';
        return `
          <tr>
            <td class="p-3"><div class="font-semibold">${escapeHtml(it.name)}</div><div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(it.sku)}</div></td>
            <td class="p-3 text-right font-mono">${it.qty} ${escapeHtml(it.base_unit)}</td>
            <td class="p-3 text-right font-mono">${formatRupiah(it.rev)}</td>
            <td class="p-3 text-right font-mono">
              <div class="font-bold ${it.gross < 0 ? 'text-swiss-red' : ''}">${formatRupiah(it.gross)}</div>
              <div class="text-[10px] text-swiss-muted">${m}%</div>
            </td>
          </tr>
        `;
      }).join('');
    }

    const partBody = document.getElementById('profit-by-partner-body');
    if (profitState.byPartner.length === 0) {
      partBody.innerHTML = '<tr><td colspan="4" class="p-5 text-center font-mono text-swiss-muted">Belum ada data laba per customer di periode ini.</td></tr>';
    } else {
      partBody.innerHTML = profitState.byPartner.map(pt => {
        const m = pt.rev > 0 ? ((pt.gross / pt.rev) * 100).toFixed(1) : '0.0';
        return `
          <tr>
            <td class="p-3 font-semibold">${escapeHtml(pt.name)}</td>
            <td class="p-3 text-right font-mono">${formatRupiah(pt.rev)}</td>
            <td class="p-3 text-right font-mono text-swiss-muted">${formatRupiah(pt.cogs)}</td>
            <td class="p-3 text-right font-mono">
              <div class="font-bold ${pt.gross < 0 ? 'text-swiss-red' : ''}">${formatRupiah(pt.gross)}</div>
              <div class="text-[10px] text-swiss-muted">${m}%</div>
            </td>
          </tr>
        `;
      }).join('');
    }
  } catch (err) {
    if (request !== profitRequest) return;
    showToast('Gagal menghitung analisa laba: ' + err.message, 'error');
  }
}

function exportProfitCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  if (profitState.byItem.length === 0) return showToast('Tidak ada data laba untuk diekspor.', 'error');
  const mode = document.getElementById('profit-period-mode').value;
  const label = mode === 'MONTH' ? document.getElementById('profit-month').value : 'Semua_Periode';
  const header = ['SKU', 'Nama Produk', 'Qty Keluar', 'Satuan Base', 'Total Omzet (Rp)', 'Total HPP (Rp)', 'Laba Kotor (Rp)', 'Margin (%)'];
  const rows = profitState.byItem.map(it => [
    it.sku, it.name, it.qty, it.base_unit,
    Math.round(it.rev), Math.round(it.cogs), Math.round(it.gross),
    (it.rev > 0 ? ((it.gross / it.rev) * 100).toFixed(1) : '0.0') + '%'
  ]);
  downloadCSV(`Analisa_Laba_Produk_${label}.csv`, [header, ...rows]);
}
// ==========================================
// 11. BLIND STOCK OPNAME & DRAFT REKONSILIASI
// ==========================================
function getSODraftKey() {
  const companyId = getActiveCompanyId();
  const userId = state.user?.id;
  return companyId && userId ? `atk_so_draft_v2:${companyId}:${userId}` : null;
}

function emptySODraft() {
  return { mode: 'BLIND', date: getLocalDateString(), notes: '', counts: {}, expected: {}, conflict: false };
}

let soDraft = emptySODraft();
let soDraftOwner = null;

function snapshotSOStock(items) {
  return Object.fromEntries(items.map(item => [item.id, Number(item.current_stock ?? 0)]));
}

function expectedSOStock(item) {
  return soDraft.expected[item.id] ?? Number(item.current_stock ?? 0);
}

function loadSODraftFromStorage() {
  soDraftOwner = getSODraftKey();
  soDraft = emptySODraft();
  if (!soDraftOwner) return;
  soDraft.expected = snapshotSOStock(state.items);
  try {
    const parsed = JSON.parse(localStorage.getItem(soDraftOwner));
    if (!parsed) return;
    soDraft = {
      mode: parsed.mode === 'RECONCILE' ? 'RECONCILE' : 'BLIND',
      date: parsed.date || getLocalDateString(),
      notes: parsed.notes || '',
      counts: parsed.counts || {},
      expected: { ...soDraft.expected, ...parsed.expected },
      conflict: Boolean(parsed.conflict || (!parsed.expected && Object.keys(parsed.counts || {}).length))
    };
  } catch {
    showToast('Draft Stock Opname tidak dapat dibaca.', 'error');
  }
}

function persistSODraft() {
  const key = getSODraftKey();
  if (!key || key !== soDraftOwner) return;
  try {
    localStorage.setItem(key, JSON.stringify(soDraft));
  } catch {
    showToast('Draft Stock Opname gagal disimpan di perangkat ini.', 'error');
  }
}

function removeSODraft(key) {
  if (!key) return false;
  try {
    localStorage.removeItem(key);
    return true;
  } catch {
    showToast('Draft Stock Opname gagal dihapus dari perangkat ini.', 'error');
  }
}

function saveSODraftMeta() {
  soDraft.date = document.getElementById('so-date')?.value || getLocalDateString();
  soDraft.notes = document.getElementById('so-notes')?.value || '';
  persistSODraft();
}

function loadStockOpname() {
  if (!userCanAccessTab('stockopname')) return;
  if (soDraftOwner !== getSODraftKey()) loadSODraftFromStorage();
  for (const item of state.items) {
    if (!Object.hasOwn(soDraft.expected, item.id)) soDraft.expected[item.id] = Number(item.current_stock ?? 0);
  }
  document.getElementById('so-conflict').classList.toggle('hidden', !soDraft.conflict);

  const catSelect = document.getElementById('so-filter-cat');
  if (catSelect) {
    const prev = catSelect.value;
    catSelect.innerHTML = '<option value="">Semua Kategori</option>' +
      state.categories.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
    catSelect.value = prev;
  }

  const dateEl = document.getElementById('so-date');
  const notesEl = document.getElementById('so-notes');
  if (dateEl) dateEl.value = soDraft.date || getLocalDateString();
  if (notesEl) notesEl.value = soDraft.notes || '';

  updateSOModeUI();
  renderSOTable();
}

function setSOMode(mode) {
  soDraft.mode = mode;
  persistSODraft();
  updateSOModeUI();
  renderSOTable();
}

function updateSOModeUI() {
  const isRec = soDraft.mode === 'RECONCILE';
  const badge = document.getElementById('so-mode-badge');
  const btnBlind = document.getElementById('btn-so-blind');
  const btnRec = document.getElementById('btn-so-reconcile');
  const summary = document.getElementById('so-reconcile-summary');
  const onlyDiffWrap = document.getElementById('so-only-diff-wrap');

  if (badge) {
    badge.textContent = isRec ? 'DRAFT REKONSILIASI (PREVIEW)' : 'MODE BLIND COUNT';
    badge.className = isRec
      ? 'px-2 py-0.5 bg-swiss-red text-white font-mono text-[10px] uppercase'
      : 'px-2 py-0.5 bg-swiss-ink text-white font-mono text-[10px] uppercase';
  }

  if (btnBlind && btnRec) {
    btnBlind.className = isRec
      ? 'border border-swiss-ink px-3 py-2 text-xs font-mono font-bold bg-white hover:bg-neutral-100'
      : 'border border-swiss-ink px-3 py-2 text-xs font-mono font-bold bg-swiss-ink text-white';
    btnRec.className = isRec
      ? 'border border-swiss-red px-3 py-2 text-xs font-mono font-bold bg-swiss-red text-white'
      : 'border border-swiss-ink px-3 py-2 text-xs font-mono font-bold bg-white hover:bg-neutral-100';
  }

  summary?.classList.toggle('hidden', !isRec);
  onlyDiffWrap?.classList.toggle('hidden', !isRec);
}

function getSOFilteredItems() {
  const q = (document.getElementById('so-search')?.value || '').toLowerCase();
  const catId = document.getElementById('so-filter-cat')?.value || '';
  const onlyCounted = document.getElementById('so-only-counted')?.checked || false;
  const onlyDiff = (soDraft.mode === 'RECONCILE') && (document.getElementById('so-only-diff')?.checked || false);

  return state.items.filter(item => {
    const matchText = item.name.toLowerCase().includes(q)
      || item.sku.toLowerCase().includes(q)
      || (item.location || '').toLowerCase().includes(q);
    const matchCat = !catId || item.category_id === catId;
    if (!matchText || !matchCat) return false;

    const entry = soDraft.counts[item.id];
    const hasCount = entry && entry.qty !== '' && entry.qty !== null && entry.qty !== undefined;
    if (onlyCounted && !hasCount) return false;

    if (onlyDiff) {
      if (!hasCount) return false;
      const diff = Number(entry.qty) - expectedSOStock(item);
      if (diff === 0) return false;
    }
    return true;
  });
}

function updateSOKPIs() {
  let counted = 0, matched = 0, diffCount = 0, netVal = 0;

  state.items.forEach(item => {
    const entry = soDraft.counts[item.id];
    if (entry && entry.qty !== '' && entry.qty !== null && entry.qty !== undefined) {
      counted++;
      const diff = Number(entry.qty) - expectedSOStock(item);
      if (diff === 0) {
        matched++;
      } else {
        diffCount++;
        netVal += diff * (Number(item.avg_cost) || 0);
      }
    }
  });

  const statusEl = document.getElementById('so-draft-status');
  if (statusEl) {
    statusEl.textContent = counted > 0
      ? `Draft lokal tersimpan (${counted} barang dihitung) — belum mengubah stok sistem.`
      : 'Draft lokal kosong — mulai ketik hasil fisik atau upload Excel SO.';
  }

  const elCounted = document.getElementById('so-kpi-counted');
  if (elCounted) elCounted.textContent = counted;
  const elMatch = document.getElementById('so-kpi-match');
  if (elMatch) elMatch.textContent = matched;
  const elDiff = document.getElementById('so-kpi-diff');
  if (elDiff) elDiff.textContent = diffCount;
  const elVal = document.getElementById('so-kpi-val');
  if (elVal) {
    elVal.textContent = canViewPrices() ? (netVal > 0 ? '+' : netVal < 0 ? '-' : '') + formatRupiah(Math.abs(netVal)) : '-';
    elVal.className = `text-lg md:text-xl font-extrabold font-mono mt-1 truncate ${canViewPrices() && netVal < 0 ? 'text-swiss-red' : ''}`;
  }
}

function renderSOTable() {
  const isRec = soDraft.mode === 'RECONCILE';
  const thead = document.getElementById('so-table-head');
  const tbody = document.getElementById('so-table-body');
  if (!thead || !tbody) return;

  updateSOKPIs();

  if (isRec) {
    thead.innerHTML = `
      <tr>
        <th class="p-3">Barang & Lokasi</th>
        <th class="p-3 text-right">Stok Sistem</th>
        <th class="p-3 w-36">Stok Fisik (Base)</th>
        <th class="p-3 text-right">Selisih</th>
        <th class="p-3 text-right">Nilai Selisih</th>
        <th class="p-3">Catatan</th>
      </tr>
    `;
  } else {
    thead.innerHTML = `
      <tr>
        <th class="p-3">Barang</th>
        <th class="p-3">Lokasi</th>
        <th class="p-3">Satuan Base</th>
        <th class="p-3 w-40">Hitungan Fisik</th>
        <th class="p-3">Catatan Lapangan</th>
      </tr>
    `;
  }

  const items = getSOFilteredItems();
  if (items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${isRec ? 6 : 5}" class="p-6 text-center font-mono text-swiss-muted">Tidak ada barang yang sesuai filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = items.map(item => {
    const entry = soDraft.counts[item.id] || { qty: '', note: '' };
    const hasCount = entry.qty !== '' && entry.qty !== null && entry.qty !== undefined;
    const sysStock = expectedSOStock(item);
    const diff = hasCount ? (Number(entry.qty) - sysStock) : null;
    const diffVal = diff !== null ? diff * (Number(item.avg_cost) || 0) : 0;

    if (!isRec) {
      return `
        <tr class="hover:bg-neutral-50 ${hasCount ? 'bg-neutral-50/70' : ''}">
          <td class="p-3">
            <div class="font-semibold">${escapeHtml(item.name)}</div>
            <div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(item.sku)}</div>
          </td>
          <td class="p-3 font-mono text-[11px] text-swiss-muted">${escapeHtml(item.location || '-')}</td>
          <td class="p-3 font-mono font-semibold">${escapeHtml(item.base_unit)}</td>
          <td class="p-2.5">
            <input type="number" step="any" min="0" value="${hasCount ? escapeHtml(entry.qty) : ''}"
              placeholder="Kosong..."
              data-item-id="${escapeHtml(item.id)}" oninput="onSOInputChange(this.dataset.itemId, 'qty', this.value)"
              class="swiss-input py-1.5 text-xs font-mono font-bold" />
          </td>
          <td class="p-2.5">
            <input type="text" value="${escapeHtml(entry.note || '')}"
              placeholder="Opsional (rusak/selip)"
              data-item-id="${escapeHtml(item.id)}" oninput="onSOInputChange(this.dataset.itemId, 'note', this.value)"
              class="swiss-input py-1.5 text-xs" />
          </td>
        </tr>
      `;
    }

    const diffClass = diff === null ? 'text-swiss-muted' : diff === 0 ? 'text-swiss-muted' : 'text-swiss-red font-bold';
    const diffLabel = diff === null ? '-' : diff > 0 ? `+${diff}` : `${diff}`;

    return `
      <tr class="hover:bg-neutral-50 ${diff && diff !== 0 ? 'bg-red-50/40' : ''}">
        <td class="p-3">
          <div class="font-semibold">${escapeHtml(item.name)}</div>
          <div class="font-mono text-[10px] text-swiss-muted">${escapeHtml(item.sku)} • ${escapeHtml(item.location || 'Tanpa Lokasi')}</div>
        </td>
        <td class="p-3 text-right font-mono">${sysStock} ${escapeHtml(item.base_unit)}</td>
        <td class="p-2.5">
          <input type="number" step="any" min="0" value="${hasCount ? escapeHtml(entry.qty) : ''}"
            placeholder="Belum dihitung"
            data-item-id="${escapeHtml(item.id)}" onchange="onSOInputChange(this.dataset.itemId, 'qty', this.value, true)"
            class="swiss-input py-1.5 text-xs font-mono font-bold" />
        </td>
        <td class="p-3 text-right font-mono ${diffClass}">${diffLabel} ${diff !== null ? escapeHtml(item.base_unit) : ''}</td>
        <td class="p-3 text-right font-mono ${diffClass}">
          ${canViewPrices() && diff !== null && diff !== 0 ? `${diffVal > 0 ? '+' : '-'}${formatRupiah(Math.abs(diffVal))}` : '-'}
        </td>
        <td class="p-2.5">
          <input type="text" value="${escapeHtml(entry.note || '')}"
            placeholder="Catatan recount..."
            data-item-id="${escapeHtml(item.id)}" oninput="onSOInputChange(this.dataset.itemId, 'note', this.value)"
            class="swiss-input py-1.5 text-xs" />
        </td>
      </tr>
    `;
  }).join('');
}

function onSOInputChange(itemId, field, value, reRender = false) {
  if (!soDraft.counts[itemId]) {
    soDraft.counts[itemId] = { qty: '', note: '' };
  }
  soDraft.counts[itemId][field] = value;

  if (soDraft.counts[itemId].qty === '' && !soDraft.counts[itemId].note) {
    delete soDraft.counts[itemId];
  }

  persistSODraft();
  updateSOKPIs();
  if (reRender) renderSOTable();
}

function clearSODraft() {
  if (!confirm('Hapus seluruh isi Draft Stock Opname lokal? Data stok di sistem tidak akan terpengaruh.')) return;
  if (!removeSODraft(getSODraftKey())) return;
  soDraftOwner = null;
  document.getElementById('so-excel-upload').value = '';
  loadStockOpname();
  showToast('Draft Stock Opname berhasil dihapus.');
}

function downloadSOBlankSheet() {
  const items = getSOFilteredItems();
  if (items.length === 0) return showToast('Tidak ada barang untuk dicetak ke lembar SO.', 'error');

  const rows = items.map(i => ({
    SKU: i.sku,
    NAMA_BARANG: i.name,
    KATEGORI: i.categories?.name || '',
    LOKASI: i.location || '',
    SATUAN_BASE: i.base_unit,
    STOK_FISIK: '',
    CATATAN: ''
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Lembar_SO_Kosong');
  XLSX.writeFile(wb, `Lembar_Blind_SO_${new Date().toISOString().split('T')[0]}.xlsx`);
}

function handleSOExcelUpload(event) {
  const file = event.target.files[0];
  if (!file) return;
  const owner = getSODraftKey();
  if (!owner || owner !== soDraftOwner) return showToast('Buka ulang Stock Opname untuk memuat draf aktif.', 'error');
  reportImportErrors('so-import-errors', []);

  const reader = new FileReader();
  reader.onload = (e) => {
    if (owner !== getSODraftKey() || owner !== soDraftOwner) return;
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array', raw: true });
      const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json(firstSheet, { defval: '' });

      const skuToItem = new Map(state.items.map(i => [i.sku.toUpperCase(), i]));
      let loadedCount = 0;

      const errors = [];
      rawRows.forEach((raw, index) => {
        const r = normalizeRowKeys(raw);
        const sku = String(r.SKU || '').trim().toUpperCase();
        const item = skuToItem.get(sku);
        if (!item) return;

        const line = (raw.__rowNum__ ?? index + 1) + 1;
        const phys = importNumber(r.STOK_FISIK ?? r.FISIK ?? r.QTY_FISIK, 'STOK_FISIK', line, errors);
        if (!Number.isFinite(phys)) return;

        soDraft.counts[item.id] = {
          qty: phys,
          note: String(r.CATATAN || r.KETERANGAN || '').trim()
        };
        loadedCount++;
      });

      reportImportErrors('so-import-errors', errors);
      if (loadedCount === 0) {
        if (errors.length) return;
        return showToast('Tidak ada angka STOK_FISIK yang cocok dengan SKU master.', 'error');
      }

      persistSODraft();
      setSOMode('RECONCILE');
      showToast(`${loadedCount} hasil hitung fisik berhasil dimuat ke Draft Rekonsiliasi.`);
    } catch (err) {
      showToast('Gagal membaca file SO: ' + err.message, 'error');
    } finally {
      event.target.value = '';
    }
  };
  reader.readAsArrayBuffer(file);
}

function exportSOReconcileCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  const rows = [];
  state.items.forEach(item => {
    const entry = soDraft.counts[item.id];
    if (!entry || entry.qty === '' || entry.qty === null || entry.qty === undefined) return;
    const sys = expectedSOStock(item);
    const phys = Number(entry.qty);
    const diff = phys - sys;
    const val = diff * (Number(item.avg_cost) || 0);
    rows.push([
      item.sku, item.name, item.location || '', item.base_unit,
      sys, phys, diff, Math.round(val), entry.note || ''
    ]);
  });

  if (rows.length === 0) return showToast('Belum ada barang yang dihitung di draft.', 'error');
  const header = ['SKU', 'Nama Barang', 'Lokasi', 'Satuan Base', 'Stok Sistem', 'Stok Fisik', 'Selisih', 'Nilai Selisih (Rp)', 'Catatan'];
  downloadCSV(`Draft_Rekonsiliasi_SO_${soDraft.date || new Date().toISOString().split('T')[0]}.csv`, [header, ...rows]);
}

async function refreshSOStock() {
  const key = getSODraftKey();
  const btn = document.getElementById('btn-so-refresh');
  if (!key || key !== soDraftOwner || !userCanAccessTab('stockopname') || btn.disabled) return;
  const draft = soDraft;
  btn.disabled = true;
  try {
    const rows = await fetchAllPaged(() => companyRead('items', 'id, current_stock').order('sku'));
    if (key !== getSODraftKey() || draft !== soDraft) return;
    const refreshed = snapshotSOStock(rows);
    if (Object.keys(draft.counts).some(id => !Number.isFinite(refreshed[id]))) {
      throw new Error('Ada barang draf yang tidak ditemukan. Periksa Master Barang.');
    }
    draft.expected = refreshed;
    draft.conflict = false;
    draft.mode = 'RECONCILE';
    persistSODraft();
    loadStockOpname();
    showToast('Stok sistem diperbarui. Periksa kembali selisih sebelum mengesahkan.');
  } catch (err) {
    if (draft === soDraft) showToast('Gagal menyegarkan stok: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function finalizeStockOpname() {
  const companyId = requireModuleCompany('stockopname');
  const btn = document.getElementById('btn-so-finalize');
  if (!companyId || btn.disabled || document.getElementById('btn-so-refresh').disabled) return;
  const key = getSODraftKey();
  const draft = soDraft;
  if (!key || key !== soDraftOwner) return showToast('Buka ulang draf Stock Opname pengguna aktif.', 'error');
  if (draft.conflict) return showToast('Segarkan stok sistem dan periksa selisih terlebih dahulu.', 'error');

  const items = [];
  for (const [id, entry] of Object.entries(draft.counts)) {
    if (entry.qty === '' || entry.qty == null) continue;
    const expected = draft.expected[id];
    const physical = Number(entry.qty);
    if (!Number.isFinite(expected)) return showToast('Segarkan stok sistem sebelum mengesahkan.', 'error');
    if (!Number.isFinite(physical) || physical < 0) {
      return showToast('Jumlah stok fisik harus berupa angka nol atau lebih.', 'error');
    }
    items.push({ item_id: id, expected_stock: expected, physical_stock: physical });
  }
  if (!items.length) return showToast('Belum ada barang yang dihitung.', 'error');
  if (!confirm(`Sahkan hasil Stock Opname untuk ${items.length} barang? Stok akan diperiksa kembali oleh sistem.`)) return;
  const tab = document.getElementById('tab-stockopname');
  btn.disabled = tab.inert = true;
  btn.textContent = 'Menyimpan SO...';
  try {
    const { error } = await db.rpc('supply_finalize_stock_opname', {
      p_company_id: companyId,
      p_reference_no: generateRefNo('ADJUSTMENT').replace('ADJ-', 'SO-'),
      p_transaction_date: document.getElementById('so-date').value || getLocalDateString(),
      p_notes: document.getElementById('so-notes').value.trim() || 'Penyesuaian Hasil Stock Opname',
      p_items: items
    });
    if (error) throw error;
    if (key !== getSODraftKey() || draft !== soDraft) return;
    removeSODraft(key);
    soDraft = emptySODraft();
    soDraftOwner = null;
    showToast('Stock Opname berhasil disahkan.');
    await loadAllData();
    if (key === getSODraftKey()) loadStockOpname();
  } catch (err) {
    if (key !== getSODraftKey() || draft !== soDraft) return;
    if (String(err.code) === '40001' || /STOCK_CONFLICT/i.test([err.code, err.message, err.details].join(' '))) {
      draft.conflict = true;
      persistSODraft();
      document.getElementById('so-conflict').classList.remove('hidden');
      return showToast('Stok sistem berubah. Segarkan stok sistem dan periksa selisih. Input fisik tetap tersimpan.', 'error');
    }
    showToast('Gagal mengesahkan SO: ' + err.message, 'error');
  } finally {
    btn.disabled = tab.inert = false;
    btn.textContent = 'Sahkan & Sesuaikan Stok →';
  }
}
// ==========================================
// 12. GRAFIK DASHBOARD, DARK MODE & EFEK KURSOR
// ==========================================
let dashChartInstance = null;
let dashChartMode = '14D';

function setChartMode(mode) {
  dashChartMode = mode;
  const b14 = document.getElementById('btn-chart-14d');
  const b6m = document.getElementById('btn-chart-6m');
  if (b14 && b6m) {
    b14.className = mode === '14D'
      ? 'border border-swiss-ink bg-swiss-ink text-white px-2.5 py-1 text-[11px] font-mono font-semibold'
      : 'border border-swiss-ink bg-white px-2.5 py-1 text-[11px] font-mono font-semibold';
    b6m.className = mode === '6M'
      ? 'border border-swiss-ink bg-swiss-ink text-white px-2.5 py-1 text-[11px] font-mono font-semibold'
      : 'border border-swiss-ink bg-white px-2.5 py-1 text-[11px] font-mono font-semibold';
  }
  renderDashboardChart();
}

function renderDashboardChart() {
  const canvas = document.getElementById('dash-trend-chart');
  if (!canvas || typeof Chart === 'undefined') return;

  const isDark = document.documentElement.classList.contains('dark');
  const labels = [];
  const keys = [];
  const now = new Date();

  if (dashChartMode === '6M') {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      keys.push(ym);
      labels.push(`${monthNames[d.getMonth()]} ${String(d.getFullYear()).slice(-2)}`);
    }
    const sub = document.getElementById('dash-chart-subtitle');
    if (sub) sub.textContent = 'Jumlah transaksi 6 bulan terakhir';
  } else {
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const iso = getLocalDateString(d);
      keys.push(iso);
      labels.push(`${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    const sub = document.getElementById('dash-chart-subtitle');
    if (sub) sub.textContent = 'Jumlah transaksi 14 hari terakhir';
  }

  const inCounts = keys.map(() => 0);
  const outCounts = keys.map(() => 0);

  (state.dashboardTransactions || []).forEach(tx => {
    const dt = tx.transaction_date || '';
    const key = dashChartMode === '6M' ? dt.substring(0, 7) : dt.substring(0, 10);
    const idx = keys.indexOf(key);
    if (idx === -1) return;
    if (tx.type === 'IN') inCounts[idx]++;
    if (tx.type === 'OUT') outCounts[idx]++;
  });

  if (dashChartInstance) {
    dashChartInstance.destroy();
  }

  const textColor = isDark ? '#9B9B93' : '#6B6B66';
  const gridColor = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(20, 20, 19, 0.06)';
  const greenColor = isDark ? '#10B981' : '#059669';
  const orangeColor = isDark ? '#F97316' : '#EA580C';

  dashChartInstance = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Barang Masuk (IN)',
          data: inCounts,
          backgroundColor: greenColor,
          borderRadius: 5,
          maxBarThickness: 22
        },
        {
          label: 'Barang Keluar (OUT)',
          data: outCounts,
          backgroundColor: orangeColor,
          borderRadius: 5,
          maxBarThickness: 22
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: {
            color: textColor,
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            pointStyle: 'circle',
            font: { family: "'JetBrains Mono', monospace", size: 11 }
          }
        },
        tooltip: {
          backgroundColor: isDark ? '#262622' : '#141413',
          titleFont: { family: "'JetBrains Mono', monospace", size: 11 },
          bodyFont: { family: "'Plus Jakarta Sans', sans-serif", size: 12 },
          padding: 10,
          cornerRadius: 8
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: textColor, font: { family: "'JetBrains Mono', monospace", size: 10 } }
        },
        y: {
          beginAtZero: true,
          grid: { color: gridColor },
          ticks: {
            stepSize: 1,
            precision: 0,
            color: textColor,
            font: { family: "'JetBrains Mono', monospace", size: 10 }
          }
        }
      }
    }
  });
}

// Dark Mode
function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  const label = document.getElementById('theme-toggle-label');
  if (label) label.textContent = isDark ? '☀ Light Mode' : '☾ Dark Mode';
}

function toggleDarkMode() {
  const next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
  try { localStorage.setItem('atk_theme', next); } catch { /* Tema sesi ini tetap bisa diubah. */ }
  applyTheme(next);
  renderDashboardChart();
}

function initTheme() {
  let saved = 'light';
  try { saved = localStorage.getItem('atk_theme') || 'light'; } catch { /* Gunakan tema bawaan. */ }
  applyTheme(saved);
}

// Efek Kursor Bergerak (Ambient Aura + Spotlight Kartu)
function initCursorEffects() {
  if (window.matchMedia('(pointer: coarse)').matches) return;

  const aura = document.createElement('div');
  aura.id = 'cursor-aura';
  document.body.appendChild(aura);

  let targetX = -500, targetY = -500;
  let currentX = -500, currentY = -500;

  document.addEventListener('mousemove', (e) => {
    targetX = e.clientX;
    targetY = e.clientY;

    const card = e.target.closest('.grid > .bg-white.p-4, #dash-chart-card, #login-screen > div');
    if (card) {
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    }
  }, { passive: true });

  document.addEventListener('mouseleave', () => {
    aura.style.opacity = '0';
  });
  document.addEventListener('mouseenter', () => {
    aura.style.opacity = '1';
  });

  function animateAura() {
    currentX += (targetX - currentX) * 0.14;
    currentY += (targetY - currentY) * 0.14;
    aura.style.transform = `translate3d(${currentX - 170}px, ${currentY - 170}px, 0)`;
    requestAnimationFrame(animateAura);
  }
  requestAnimationFrame(animateAura);
}

initTheme();
// initCursorEffects();
// ==========================================
// 13. IKON OTOMATIS & COMMAND PALETTE (CTRL+K)
// ==========================================
function injectSidebarIcons() {
  const iconMap = {
    dashboard: 'layout-grid',
    transactions: 'arrow-left-right',
    items: 'package',
    stockopname: 'clipboard-check',
    reports: 'history',
    recap: 'bar-chart-3',
    prices: 'tags',
    pricing: 'trending-up',
    master: 'users',
    settings: 'sliders'
  };

  document.querySelectorAll('.nav-btn[data-tab]').forEach(btn => {
    if (btn.querySelector('[data-lucide]')) return;
    const iconName = iconMap[btn.dataset.tab];
    if (!iconName) return;

    btn.classList.remove('justify-between');
    btn.classList.add('gap-2.5');

    const iconEl = document.createElement('i');
    iconEl.setAttribute('data-lucide', iconName);
    iconEl.className = 'lucide-nav';
    btn.prepend(iconEl);
  });

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

let cmdSelectedIndex = 0;
let cmdCurrentActions = [];

function ensureCommandPaletteDOM() {
  if (document.getElementById('cmd-palette')) return;
  const el = document.createElement('div');
  el.id = 'cmd-palette';
  el.innerHTML = `
    <div class="cmd-box" onclick="event.stopPropagation()">
      <div class="cmd-input-wrap">
        <span class="font-mono text-xs font-bold text-swiss-red">&gt;_</span>
        <input id="cmd-search-input" type="text" placeholder="Ketik nama menu, aksi, atau cari stok barang..." oninput="renderCommandResults()" />
        <span class="cmd-kbd">ESC</span>
      </div>
      <div id="cmd-results"></div>
    </div>
  `;
  el.addEventListener('click', closeCommandPalette);
  document.body.appendChild(el);

  document.getElementById('cmd-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeCommandPalette();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (cmdCurrentActions.length > 0) {
        cmdSelectedIndex = (cmdSelectedIndex + 1) % cmdCurrentActions.length;
        highlightCommandItem();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (cmdCurrentActions.length > 0) {
        cmdSelectedIndex = (cmdSelectedIndex - 1 + cmdCurrentActions.length) % cmdCurrentActions.length;
        highlightCommandItem();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = cmdCurrentActions[cmdSelectedIndex];
      if (chosen) chosen.run();
    }
  });
}

function openCommandPalette() {
  if (document.getElementById('app-screen')?.classList.contains('hidden') ||
      !ALL_TABS_META.some(tab => userCanAccessTab(tab.id))) return;
  ensureCommandPaletteDOM();
  const palette = document.getElementById('cmd-palette');
  const input = document.getElementById('cmd-search-input');
  cmdSelectedIndex = 0;
  input.value = '';
  palette.classList.add('open');
  renderCommandResults();
  setTimeout(() => input.focus(), 20);
}

function closeCommandPalette() {
  document.getElementById('cmd-palette')?.classList.remove('open');
}

function buildCommandList(query) {
  const q = (query || '').trim().toLowerCase();

  const tabs = ALL_TABS_META.filter(tab => userCanAccessTab(tab.id));
  if (!tabs.length) return [];
  const navItems = tabs.map(tab => ({
    group: 'Navigasi Cepat', label: tab.label, meta: tab.meta,
    run: () => { switchTab(tab.id); closeCommandPalette(); }
  }));

  const quickActions = [
    { group: 'Aksi Cepat', tab: 'items', label: '+ Tambah Barang Baru', meta: 'Modal Master', run: () => { switchTab('items'); openItemModal(); closeCommandPalette(); } },
    { group: 'Aksi Cepat', tab: 'items', label: '↑ Import Massal Master Barang', meta: 'Excel / CSV', run: () => { switchTab('items'); openImportModal(); closeCommandPalette(); } },
    { group: 'Aksi Cepat', label: '◐ Ganti Light / Dark Mode', meta: 'Tema UI', run: () => { toggleDarkMode(); closeCommandPalette(); } }
  ];

  const stockMatches = q && userCanAccessTab('reports')
    ? (state.items || [])
        .filter(i => i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q))
        .slice(0, 6)
        .map(i => ({
          group: 'Cek Stok Instan',
          label: `[${i.sku}] ${i.name}`,
          meta: `Stok: ${formatStockPlain(i)}`,
          run: () => {
            const sel = document.getElementById('report-item-select');
            sel.value = i.id;
            const input = sel.closest('.ss-wrap')?.querySelector('.ss-input');
            if (input) input.value = sel.selectedOptions[0]?.textContent.trim() || '';
            switchTab('reports');
            closeCommandPalette();
          }
        }))
    : [];

  const all = [...navItems, ...quickActions.filter(a => !a.tab || userCanAccessTab(a.tab)), ...stockMatches];
  if (!q) return all;

  return all.filter(item =>
    item.group === 'Cek Stok Instan' ||
    item.label.toLowerCase().includes(q) ||
    item.meta.toLowerCase().includes(q)
  );
}

function renderCommandResults() {
  const q = document.getElementById('cmd-search-input')?.value || '';
  cmdCurrentActions = buildCommandList(q);
  cmdSelectedIndex = 0;

  const container = document.getElementById('cmd-results');
  if (!container) return;

  if (cmdCurrentActions.length === 0) {
    container.innerHTML = '<div class="p-6 text-center font-mono text-xs text-swiss-muted">Tidak ada hasil yang cocok.</div>';
    return;
  }

  let html = '';
  let lastGroup = '';
  cmdCurrentActions.forEach((act, idx) => {
    if (act.group !== lastGroup) {
      lastGroup = act.group;
      html += `<div class="cmd-group-label">${escapeHtml(act.group)}</div>`;
    }
    html += `
      <div class="cmd-item ${idx === cmdSelectedIndex ? 'selected' : ''}" data-cmd-idx="${idx}" onclick="cmdCurrentActions[${idx}].run()">
        <span>${escapeHtml(act.label)}</span>
        <span class="cmd-kbd">${escapeHtml(act.meta)}</span>
      </div>
    `;
  });
  container.innerHTML = html;
}

function highlightCommandItem() {
  const items = document.querySelectorAll('#cmd-results .cmd-item');
  items.forEach((el, idx) => {
    const active = idx === cmdSelectedIndex;
    el.classList.toggle('selected', active);
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
}

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const palette = document.getElementById('cmd-palette');
    if (palette && palette.classList.contains('open')) {
      closeCommandPalette();
    } else {
      openCommandPalette();
    }
  }
});

injectSidebarIcons();
// ==========================================
// 14. MANAJEMEN AKUN, REGISTRASI & RBAC
// ==========================================
const ALL_TABS_META = [
  { id: 'dashboard', label: '01 Dashboard', meta: 'Ringkasan & Grafik' },
  { id: 'transactions', label: '02 Transaksi', meta: 'Masuk, Keluar, Opname' },
  { id: 'items', label: '03 Master Barang', meta: 'Kelola SKU & Satuan' },
  { id: 'stockopname', label: '04 Stock Opname', meta: 'Blind Count & Draft' },
  { id: 'reports', label: '05 Kartu Stok', meta: 'Mutasi & Foto Nota' },
  { id: 'recap', label: '06 Rekap Divisi', meta: 'Belanja & Pemakaian' },
  { id: 'prices', label: '07 Analisa Harga', meta: 'Bandingkan Supplier' },
  { id: 'pricing', label: '08 Harga & Laba', meta: 'Kontrak & Margin' },
  { id: 'master', label: '09 Kategori & Partner', meta: 'Master Relasi' },
  { id: 'settings', label: '10 Pengaturan', meta: 'White-Label & Drive' }
];

function openRegisterModal() {
  document.getElementById('modal-register')?.classList.remove('hidden');
}

function closeRegisterModal() {
  document.getElementById('modal-register')?.classList.add('hidden');
  document.getElementById('register-form')?.reset();
}

async function handleRegister(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-register-submit');
  const fullName = document.getElementById('reg-name').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const password = document.getElementById('reg-password').value;

  btn.disabled = true;
  btn.textContent = 'Mendaftarkan...';

  try {
    const { error } = await db.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName } }
    });
    if (error) throw error;

    await db.auth.signOut();
    closeRegisterModal();
    showToast('Pendaftaran berhasil! Hubungi Admin untuk aktivasi & pengaturan akses.');
  } catch (err) {
    showToast('Gagal mendaftar: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Kirim Permintaan Akun';
  }
}

function userCanAccessTab(tabId) {
  const p = state.profile;
  if (!getActiveCompanyId() || p?.is_active !== true || !ALL_TABS_META.some(t => t.id === tabId)) return false;
  if (!supplyTabAllowed(tabId)) return false;
  if (tabId === 'settings' && !isCompanyAdmin()) return false;
  if (!canViewPrices() && (tabId === 'prices' || tabId === 'pricing')) return false;
  return Array.isArray(p.allowed_tabs) ? p.allowed_tabs.includes(tabId) : p.is_super_admin === true;
}

function applyUserPermissions() {
  document.body.classList.toggle('hide-prices', !canViewPrices());
  document.body.classList.toggle('no-delete-tx', !canDeleteTransaction());
  document.querySelectorAll('.nav-btn[data-tab]').forEach(btn => {
    btn.classList.toggle('hidden', !userCanAccessTab(btn.dataset.tab));
  });
  document.querySelectorAll('[data-requires-tab]').forEach(el => {
    el.hidden = !userCanAccessTab(el.dataset.requiresTab);
  });
  document.getElementById('admin-users-section').classList.toggle('hidden', !state.profile?.is_super_admin);
  const adjustment = document.querySelector('#tx-type option[value="ADJUSTMENT"]');
  adjustment.hidden = adjustment.disabled = !userCanAccessTab('stockopname');
  if (adjustment.disabled && adjustment.selected) document.getElementById('tx-type').value = 'IN';
  toggleARFormBox();
}

async function loadUserManagement() {
  const container = document.getElementById('admin-users-list');
  if (!container || !state.profile?.is_super_admin || !userCanAccessTab('settings')) return;
  const version = loginVersion;

  const { data: users, error } = await db
    .from('user_profiles')
    .select('*')
    .order('created_at', { ascending: true });
  if (version !== loginVersion) return;

  if (error) {
    container.innerHTML = `<p class="text-xs font-mono text-swiss-red">Gagal memuat: ${escapeHtml(error.message)}</p>`;
    return;
  }

  if (!users || users.length === 0) {
    container.innerHTML = '<p class="text-xs font-mono text-swiss-muted">Belum ada akun terdaftar.</p>';
    return;
  }

  container.innerHTML = users.map(u => {
    const isMe = u.id === state.user.id;
    const tabs = Array.isArray(u.allowed_tabs) ? u.allowed_tabs : [];

    return `
      <div class="border border-swiss-line rounded-lg p-4 space-y-3 ${!u.is_active ? 'bg-red-50/40' : 'bg-neutral-50/50'}" data-user-card="${escapeHtml(u.id)}">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-bold text-sm">${escapeHtml(u.full_name || u.email)}</span>
              ${u.is_super_admin
                ? '<span class="px-2 py-0.5 bg-swiss-ink text-white font-mono text-[10px] uppercase">SUPER ADMIN</span>'
                : u.is_active
                  ? '<span class="px-2 py-0.5 bg-swiss-ink text-white font-mono text-[10px] uppercase">AKTIF</span>'
                  : '<span class="px-2 py-0.5 bg-swiss-red text-white font-mono text-[10px] uppercase">PENDING / NONAKTIF</span>'}
            </div>
            <p class="font-mono text-[11px] text-swiss-muted">${escapeHtml(u.email)}</p>
          </div>
          ${isMe ? '<span class="font-mono text-[10px] text-swiss-muted">Akun Anda (Akses Penuh)</span>' : `
            <div class="flex items-center gap-2">
              <button type="button" data-action="saveUserPermissions" data-id="${escapeHtml(u.id)}" class="bg-swiss-ink text-white px-3 py-1.5 text-xs font-mono font-semibold hover:bg-swiss-red">
                Simpan Izin
              </button>
            </div>
          `}
        </div>

        ${isMe ? '' : `
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-swiss-line text-xs font-mono">
            <label class="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" class="u-active w-4 h-4 accent-black" ${u.is_active ? 'checked' : ''} />
              <span class="font-semibold">Aktifkan Akun</span>
            </label>
            <label class="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" class="u-prices w-4 h-4 accent-black" ${u.can_view_prices ? 'checked' : ''} />
              <span>Boleh Lihat Harga / HPP</span>
            </label>
            <label class="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" class="u-deltx w-4 h-4 accent-red-600" ${u.can_delete_tx ? 'checked' : ''} />
              <span>Boleh Hapus Transaksi</span>
            </label>
          </div>

          <div class="pt-2 border-t border-swiss-line">
            <p class="font-mono text-[10px] uppercase text-swiss-muted mb-2">Akses Menu Diizinkan:</p>
            <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono">
              ${ALL_TABS_META.map(t => `
                <label class="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" class="u-tab w-3.5 h-3.5 accent-black" value="${t.id}" ${tabs.includes(t.id) ? 'checked' : ''} />
                  <span>${t.label}</span>
                </label>
              `).join('')}
            </div>
          </div>
        `}
      </div>
    `;
  }).join('');
}

async function saveUserPermissions(userId) {
  if (!state.profile?.is_super_admin || !userCanAccessTab('settings')) return;
  const card = document.querySelector(`[data-user-card="${CSS.escape(userId)}"]`);
  if (!card) return;

  const isActive = card.querySelector('.u-active')?.checked || false;
  const canViewPrices = card.querySelector('.u-prices')?.checked || false;
  const canDeleteTx = card.querySelector('.u-deltx')?.checked || false;
  const allowedTabs = Array.from(card.querySelectorAll('.u-tab:checked')).map(el => el.value);

  const { error } = await db
    .from('user_profiles')
    .update({
      is_active: isActive,
      can_view_prices: canViewPrices,
      can_delete_tx: canDeleteTx,
      allowed_tabs: allowedTabs
    })
    .eq('id', userId);

  if (error) return showToast('Gagal menyimpan izin: ' + error.message, 'error');
  showToast('Hak akses akun berhasil diperbarui!');
  loadUserManagement();
}

// ==========================================
// 15. SEARCHABLE DROPDOWN UNTUK PILIH BARANG
// ==========================================
(function initSearchableItemSelects() {
  let activeSelect = null;
  let activeInput = null;
  let filteredOpts = [];
  let highlightIdx = 0;

  function getFloatingMenu() {
    let menu = document.getElementById('ss-floating-menu');
    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'ss-floating-menu';
      document.body.appendChild(menu);
    }
    return menu;
  }

  function isItemSelect(sel) {
    if (!sel || sel.tagName !== 'SELECT') return false;
    if (sel.dataset.searchableInit === '1') return false;
    const firstText = sel.options[0]?.textContent || '';
    return /pilih barang/i.test(firstText) || sel.id === 'report-item-select' || sel.options.length > 20;
  }

  function syncInputFromSelect(sel, input) {
    const chosen = sel.options[sel.selectedIndex];
    if (chosen && (chosen.value || /^semua\b/i.test(chosen.textContent.trim()))) {
      input.value = chosen.textContent.trim();
    } else {
      input.value = '';
    }
  }

  function positionMenu(input) {
    const menu = getFloatingMenu();
    const rect = input.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const viewport = document.documentElement.clientWidth || window.innerWidth;
    const gutter = Math.min(12, viewport / 2);
    const width = Math.min(Math.max(rect.width, 320), viewport - 2 * gutter);
    const left = Math.max(gutter, Math.min(rect.left, viewport - width - gutter));
    menu.style.boxSizing = 'border-box';
    menu.style.width = `${width}px`;
    menu.style.left = `${left}px`;

    if (spaceBelow < 220 && rect.top > 240) {
      menu.style.top = 'auto';
      menu.style.bottom = `${window.innerHeight - rect.top + 4}px`;
    } else {
      menu.style.bottom = 'auto';
      menu.style.top = `${rect.bottom + 4}px`;
    }
  }

  function renderMenu(query) {
    if (!activeSelect || !activeInput) return;
    const menu = getFloatingMenu();
    const terms = (query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);

    filteredOpts = Array.from(activeSelect.options).filter(opt => {
      if (opt.disabled || opt.hidden) return false;
      if (!opt.value && !/^semua\b/i.test(opt.textContent.trim())) return false;
      if (terms.length === 0) return true;
      const text = opt.textContent.toLowerCase();
      return terms.every(t => text.includes(t));
    });

    highlightIdx = 0;

    if (filteredOpts.length === 0) {
      menu.innerHTML = '<div class="ss-empty">Barang tidak ditemukan.</div>';
    } else {
      const limit = filteredOpts.slice(0, 80);
      menu.innerHTML = limit.map((opt, idx) => `
        <div class="ss-option ${idx === 0 ? 'active' : ''}" data-ss-idx="${idx}">
          ${escapeHtml(opt.textContent.trim())}
        </div>
      `).join('') + (filteredOpts.length > 80
        ? `<div class="ss-empty">Menampilkan 80 dari ${filteredOpts.length} barang — ketik lebih spesifik...</div>`
        : '');

      menu.querySelectorAll('.ss-option').forEach(el => {
        el.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const idx = Number(el.dataset.ssIdx);
          chooseOption(limit[idx]);
        });
      });
    }

    positionMenu(activeInput);
    menu.style.display = 'block';
  }

  function chooseOption(opt) {
    if (!activeSelect || !activeInput || !opt) return;
    activeSelect.value = opt.value;
    activeInput.value = opt.textContent.trim();
    activeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    closeMenu();
  }

  function closeMenu() {
    const menu = getFloatingMenu();
    menu.style.display = 'none';
    if (activeSelect && activeInput) {
      syncInputFromSelect(activeSelect, activeInput);
    }
    activeSelect = null;
    activeInput = null;
  }

  function highlightOption() {
    const menu = getFloatingMenu();
    const items = menu.querySelectorAll('.ss-option');
    items.forEach((el, idx) => {
      const on = idx === highlightIdx;
      el.classList.toggle('active', on);
      if (on) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function enhanceSelect(sel) {
    sel.dataset.searchableInit = '1';

    const wrap = document.createElement('div');
    wrap.className = 'ss-wrap';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = (sel.className || 'swiss-input text-xs').replace(/\bcart-item\b/g, '').trim() + ' ss-input';
    input.placeholder = 'Ketik nama / SKU barang...';
    input.autocomplete = 'off';

    const arrow = document.createElement('span');
    arrow.className = 'ss-arrow';
    arrow.textContent = '▼';

    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(input);
    wrap.appendChild(arrow);
    wrap.appendChild(sel);
    sel.style.display = 'none';

    syncInputFromSelect(sel, input);

    // Sinkronkan tampilan jika nilai select berubah dari kode (misal Ctrl+K atau reset form)
    sel.addEventListener('change', () => {
      if (activeSelect !== sel) syncInputFromSelect(sel, input);
    });

    const form = sel.closest('form');
    if (form) {
      form.addEventListener('reset', () => {
        setTimeout(() => syncInputFromSelect(sel, input), 10);
      });
    }

    input.addEventListener('focus', () => {
      activeSelect = sel;
      activeInput = input;
      input.select();
      renderMenu('');
    });

    input.addEventListener('input', () => {
      activeSelect = sel;
      activeInput = input;
      renderMenu(input.value);
    });

    input.addEventListener('keydown', (e) => {
      const menu = getFloatingMenu();
      const maxLen = Math.min(filteredOpts.length, 80);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (maxLen > 0) {
          highlightIdx = (highlightIdx + 1) % maxLen;
          highlightOption();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (maxLen > 0) {
          highlightIdx = (highlightIdx - 1 + maxLen) % maxLen;
          highlightOption();
        }
      } else if (e.key === 'Enter' && menu.style.display === 'block') {
        e.preventDefault();
        if (filteredOpts[highlightIdx]) {
          chooseOption(filteredOpts[highlightIdx]);
        }
      } else if (e.key === 'Escape') {
        closeMenu();
        input.blur();
      }
    });

    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (activeInput === input) closeMenu();
      }, 120);
    });
  }

  const main = document.querySelector('#app-screen main');
  if (!main) return;
  function enhanceIfNeeded(sel) {
    if (isItemSelect(sel)) enhanceSelect(sel);
  }

  // Modal barang di luar main. Form direset setiap kali modal dibuka.
  document.getElementById('form-item').addEventListener('reset', () => {
    enhanceIfNeeded(document.getElementById('item-category'));
  });
  main.querySelectorAll('select').forEach(enhanceIfNeeded);
  const observer = new MutationObserver(records => {
    const candidates = new Set();
    for (const { target, addedNodes } of records) {
      if (target.tagName === 'SELECT') {
        candidates.add(target);
        continue;
      }
      for (const node of addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === 'SELECT') candidates.add(node);
        else if (node.childElementCount) node.querySelectorAll('select').forEach(sel => candidates.add(sel));
      }
    }
    for (const sel of candidates) {
      if (!main.contains(sel)) continue;
      if (sel.dataset.searchableInit === '1') {
        const input = sel.parentElement.querySelector('.ss-input');
        if (sel === activeSelect && sel.classList.contains('cart-item')) renderMenu(activeInput.value);
        else if (input && input !== activeInput) syncInputFromSelect(sel, input);
      } else {
        enhanceIfNeeded(sel);
      }
    }
  });
  observer.observe(main, { childList: true, subtree: true });

  window.addEventListener('resize', () => {
    if (activeInput) positionMenu(activeInput);
  });
  window.addEventListener('scroll', (e) => {
    if (activeInput && e.target?.id !== 'ss-floating-menu') {
      positionMenu(activeInput);
    }
  }, true);

})();
// ==========================================
// 16. PELACAKAN PIUTANG & CICILAN CUSTOMER
// ==========================================
let arCache = [];
let arSummary = {};
let arRequest = 0;
let arModalRequest = 0;
let arOffset = 0;
const AR_PAGE_SIZE = 200;
let arCurrentTxId = null;

function arCanAccess() {
  return supplyHasFeature('supply_piutang') && canViewPrices();
}

function arFmtRp(val) {
  return formatRupiah(val);
}

function arGetRef(tx) {
  return tx.reference_no || tx.invoice_no || tx.tx_number || tx.code || ('OUT-' + String(tx.id).slice(0, 6).toUpperCase());
}

function arGetCustomer(tx) {
  if (tx.partners?.name) return tx.partners.name;
  if (tx.partner_name) return tx.partner_name;
  const p = (state.partners || []).find(x => x.id === tx.partner_id);
  return p ? p.name : 'Customer Umum';
}

// 1) Sisipkan pilihan Status Pembayaran & Jatuh Tempo saat memilih STOK KELUAR
function setPaymentFields(tx = {}) {
  const status = document.getElementById('tx-ar-status');
  if (!status) return;
  if (!arCanAccess()) {
    status.disabled = true;
    status.value = 'PAID';
    document.getElementById('tx-ar-due-date').value = '';
    document.getElementById('tx-ar-partial').textContent = '';
    return;
  }
  const partial = tx.payment_status === 'PARTIAL';
  status.disabled = partial;
  status.value = partial ? 'PARTIAL' : tx.payment_status === 'PAID' ? 'PAID' : 'UNPAID';
  document.getElementById('tx-ar-partial').textContent = partial
    ? `PARTIAL • Cicilan tercatat ${formatRupiah(tx.paid_amount)}. Status otomatis mengikuti riwayat pembayaran.`
    : '';
  document.getElementById('tx-ar-due-date').value = tx.due_date?.substring(0, 10) || '';
}

function toggleARFormBox() {
  const box = document.getElementById('tx-ar-box');
  const typeSelect = document.getElementById('tx-type');
  if (!box || !typeSelect) return;
  const isOut = typeSelect.value === 'OUT';
  box.classList.toggle('hidden', !isOut || !arCanAccess());
}

function injectARFormControls() {
  const tabTx = document.getElementById('tab-transactions');
  if (!tabTx) return;

  if (document.getElementById('tx-ar-box')) {
    toggleARFormBox();
    return;
  }

  const typeSelect = document.getElementById('tx-type')
    || Array.from(tabTx.querySelectorAll('select')).find(s => Array.from(s.options).some(o => o.value === 'OUT'));
  if (!typeSelect) return;

  const box = document.createElement('div');
  box.id = 'tx-ar-box';
  box.className = 'hidden grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 border border-swiss-ink bg-neutral-50 rounded-lg my-3';
  box.innerHTML = `
    <div>
      <label class="block font-mono text-[10px] uppercase mb-1 text-swiss-muted">Status Pembayaran Customer</label>
      <select id="tx-ar-status" class="swiss-input text-xs font-semibold">
        <option value="UNPAID">PIUTANG (Belum Lunas / Tempo)</option>
        <option value="PAID">LUNAS (Tunai / Transfer Langsung)</option>
        <option value="PARTIAL" disabled hidden>PARTIAL (Sebagian)</option>
      </select>
      <p id="tx-ar-partial" class="mt-1 text-xs text-amber-800" role="status"></p>
    </div>
    <div>
      <label class="block font-mono text-[10px] uppercase mb-1 text-swiss-muted">Jatuh Tempo (Opsional)</label>
      <input type="date" id="tx-ar-due-date" class="swiss-input text-xs" />
    </div>
  `;

  // Sisipkan tepat di bawah baris pertama (Jenis Transaksi / Tanggal / No Bukti)
  const firstGrid = typeSelect.closest('.grid');
  if (firstGrid && firstGrid.parentNode) {
    firstGrid.parentNode.insertBefore(box, firstGrid.nextSibling);
  } else {
    const cartRows = document.getElementById('cart-rows');
    if (cartRows && cartRows.parentNode) {
      cartRows.parentNode.insertBefore(box, cartRows);
    }
  }

  typeSelect.addEventListener('change', toggleARFormBox);
  toggleARFormBox();
}

function arRow(tx) {
  const total = Number(tx.total_amount ?? tx.grand_total ?? tx.total ?? 0);
  const paid = Number(tx.paid_amount ?? tx.total_paid ?? tx.paid ?? 0);
  const remaining = Math.max(0, Number(tx.remaining_amount ?? tx.remaining ?? tx.balance ?? total - paid));
  return {
    ...tx, id: tx.id ?? tx.transaction_id,
    _ref: arGetRef(tx), _customer: tx.customer_name || arGetCustomer(tx),
    _total: total, _paid: paid, _remaining: remaining,
    _status: tx.payment_status || tx.status || (remaining <= 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID')
  };
}

async function getARPage(companyId, offset) {
  const { data, error } = await db.rpc('supply_get_ar_summary', {
    p_company_id: companyId, p_status: 'ALL', p_date_from: null, p_date_to: null,
    p_limit: AR_PAGE_SIZE, p_offset: offset
  });
  if (error) throw error;
  if (!data?.summary || !Array.isArray(data.rows)) throw new Error('Format ringkasan piutang tidak sesuai.');
  return data;
}

async function loadARData(offset = 0) {
  if (!arCanAccess() || !(userCanAccessTab('recap') || userCanAccessTab('dashboard'))) return false;
  const companyId = requireCompanyId();
  if (!companyId) return false;
  const request = ++arRequest;
  try {
    const data = await getARPage(companyId, offset);
    if (request !== arRequest || companyId !== getActiveCompanyId()) return false;
    if (offset && !data.rows.length) {
      showToast('Tidak ada nota lagi.');
      return false;
    }
    arOffset = offset;
    arSummary = data.summary;
    arCache = data.rows.map(arRow);
    renderARKpiCard();
    renderARPanel();
    return true;
  } catch (err) {
    if (request === arRequest) showToast('Gagal memuat piutang: ' + err.message, 'error');
    return false;
  }
}

// 4) Kartu KPI Piutang di Dashboard
function renderARKpiCard() {
  if (!arCanAccess() || !userCanAccessTab('dashboard')) return;
  const dash = document.getElementById('tab-dashboard');
  if (!dash) return;

  const kpiGrid = dash.querySelector('.grid');
  if (!kpiGrid) return;

  let card = document.getElementById('kpi-ar-card');
  if (!card) {
    card = document.createElement('div');
    card.id = 'kpi-ar-card';
    card.className = 'bg-white border border-swiss-ink p-4 cursor-pointer';
    card.title = 'Klik untuk membuka Rekap Piutang Instansi';
    card.onclick = () => {
      switchTab('recap');
      setTimeout(() => document.getElementById('ar-panel-section')?.scrollIntoView({ behavior: 'smooth' }), 100);
    };
    kpiGrid.appendChild(card);
  }

  const totalPiutang = arSummary.total_remaining ?? arSummary.total_outstanding ??
    arSummary.outstanding_amount ?? arSummary.open_amount ?? arSummary.total_piutang ?? arSummary.remaining_amount ?? arSummary.outstanding;
  const openCount = arSummary.open_count ?? arSummary.outstanding_count ?? arSummary.active_count ??
    (arSummary.unpaid_count == null ? null : Number(arSummary.unpaid_count) + Number(arSummary.partial_count || 0));

  card.innerHTML = `
    <p class="font-mono text-[10px] uppercase tracking-wider text-swiss-red font-semibold">Piutang Belum Lunas</p>
    <p class="text-2xl font-extrabold font-mono mt-1 text-swiss-red">${totalPiutang == null ? "—" : arFmtRp(totalPiutang)}</p>
    <p class="font-mono text-[10px] text-swiss-muted mt-1">${openCount == null ? '—' : Number(openCount)} nota aktif • Klik kelola →</p>
  `;
}

// 5) Panel Rekap Piutang & Cicilan di Tab 06 / Rekap Divisi & Toko
function ensureARPanelDOM() {
  const recapTab = document.getElementById('tab-recap');
  if (!recapTab || document.getElementById('ar-panel-section')) return;

  const sec = document.createElement('div');
  sec.id = 'ar-panel-section';
  sec.className = 'bg-white border border-swiss-ink p-5 space-y-4 mb-6';
  sec.innerHTML = `
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-swiss-line pb-3">
      <div>
        <p class="font-mono text-[10px] uppercase text-swiss-red font-semibold">Kontrol Tagihan & Termin</p>
        <h3 class="font-bold text-sm uppercase tracking-wider">Pelacakan Piutang Customer / Instansi</h3>
      </div>
      <div class="flex flex-wrap gap-2">
        <select id="ar-filter-status" onchange="renderARPanel()" class="swiss-input text-xs py-1.5 w-auto">
          <option value="OPEN">Belum Lunas (Piutang & Sebagian)</option>
          <option value="ALL">Semua Nota Keluar</option>
          <option value="PAID">Sudah Lunas</option>
        </select>
        <select id="ar-filter-customer" onchange="renderARPanel()" class="swiss-input text-xs py-1.5 w-auto">
          <option value="">Semua Instansi / Customer</option>
        </select>
        <button type="button" onclick="exportARCSV()" class="border border-swiss-ink bg-white px-3 py-1.5 text-xs font-mono font-semibold hover:bg-neutral-100">
          ↓ Export Piutang CSV
        </button>
      </div>
    </div>

    <div id="ar-pages" class="flex gap-3 items-center text-xs">
      <button type="button" id="ar-prev" class="underline disabled:opacity-40" onclick="loadARData(arOffset - AR_PAGE_SIZE)">Sebelumnya</button>
      <span id="ar-page-label"></span>
      <button type="button" id="ar-next" class="underline disabled:opacity-40" onclick="loadARData(arOffset + AR_PAGE_SIZE)">Berikutnya</button>
    </div>
    <div id="ar-customer-chips" class="flex flex-wrap gap-2"></div>

    <div class="overflow-x-auto">
      <table class="w-full text-left border-collapse text-xs">
        <thead>
          <tr class="border-b border-swiss-ink bg-neutral-50 font-mono text-[10px] uppercase">
            <th class="p-2.5">Tanggal & Nota</th>
            <th class="p-2.5">Instansi / Customer</th>
            <th class="p-2.5 text-right">Total Nota</th>
            <th class="p-2.5 text-right">Terbayar</th>
            <th class="p-2.5 text-right">Sisa Piutang</th>
            <th class="p-2.5 text-center">Status</th>
            <th class="p-2.5 text-right">Aksi</th>
          </tr>
        </thead>
        <tbody id="ar-table-body" class="divide-y divide-swiss-line"></tbody>
      </table>
    </div>
  `;

  delegateActions(sec.querySelector('#ar-customer-chips'), {
    customer: ({ customer }) => selectARCustomer(customer)
  });
  delegateActions(sec.querySelector('#ar-table-body'), {
    payment: ({ txId }) => openARModal(txId)
  });

  // Sisipkan tepat setelah judul halaman di tab-recap
  const firstChild = recapTab.firstElementChild;
  if (firstChild && firstChild.nextSibling) {
    recapTab.insertBefore(sec, firstChild.nextSibling);
  } else {
    recapTab.prepend(sec);
  }
}

function renderARPanel() {
  if (!arCanAccess() || !userCanAccessTab('recap')) return;
  ensureARPanelDOM();
  const pages = document.getElementById('ar-pages');
  if (pages) {
    pages.classList.toggle('hidden', !arOffset && arCache.length < AR_PAGE_SIZE);
    document.getElementById('ar-prev').disabled = arOffset === 0;
    document.getElementById('ar-next').disabled = arCache.length < AR_PAGE_SIZE;
    document.getElementById('ar-page-label').textContent =
      `Nota ${arOffset + 1}–${arOffset + arCache.length} • Filter dan rekap instansi berlaku di halaman ini`;
  }

  const statusFilter = document.getElementById('ar-filter-status')?.value || 'OPEN';
  const custSelect = document.getElementById('ar-filter-customer');
  let currentCust = custSelect?.value || '';

  // Isi opsi dropdown instansi
  if (custSelect) {
    const names = Array.from(new Set(arCache.map(x => x._customer))).sort();
    if (!names.includes(currentCust)) currentCust = '';
    custSelect.innerHTML = '<option value="">Semua Instansi / Customer</option>' +
      names.map(n => `<option value="${escapeHtml(n)}" ${n === currentCust ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('');
  }

  // Rekap chip instansi yang masih punya piutang
  const chipsEl = document.getElementById('ar-customer-chips');
  if (chipsEl) {
    const byCust = Object.create(null);
    arCache.filter(x => x._remaining > 0).forEach(x => {
      byCust[x._customer] = (byCust[x._customer] || 0) + x._remaining;
    });
    const entries = Object.entries(byCust).sort((a, b) => b[1] - a[1]);
    chipsEl.innerHTML = entries.length === 0
      ? '<span class="font-mono text-[11px] text-swiss-muted">Tidak ada piutang terbuka di halaman ini.</span>'
      : entries.map(([name, amt]) => `
          <button type="button" data-action="customer" data-customer="${escapeHtml(name)}"
            class="border border-swiss-line px-2.5 py-1 rounded text-[11px] font-mono hover:border-swiss-red ${currentCust === name ? 'bg-swiss-ink text-white' : 'bg-neutral-50'}">
            ${escapeHtml(name)}: <strong>${arFmtRp(amt)}</strong>
          </button>
        `).join('');
  }

  const rows = arCache.filter(x => {
    if (statusFilter === 'OPEN' && x._remaining <= 0) return false;
    if (statusFilter === 'PAID' && x._remaining > 0) return false;
    if (currentCust && x._customer !== currentCust) return false;
    return true;
  });

  const tbody = document.getElementById('ar-table-body');
  if (!tbody) return;

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-5 text-center font-mono text-xs text-swiss-muted">Tidak ada nota pada filter ini.</td></tr>';
    return;
  }

  const today = getLocalDateString();

  tbody.innerHTML = rows.map(tx => {
    const isOverdue = tx._remaining > 0 && tx.due_date && tx.due_date < today;
    const badge = tx._status === 'PAID'
      ? '<span class="px-2 py-0.5 bg-swiss-ink text-white font-mono text-[10px] uppercase">LUNAS</span>'
      : tx._status === 'PARTIAL'
        ? '<span class="px-2 py-0.5 bg-amber-500 text-white font-mono text-[10px] uppercase">SEBAGIAN</span>'
        : '<span class="px-2 py-0.5 bg-swiss-red text-white font-mono text-[10px] uppercase">PIUTANG</span>';

    const dueInfo = tx.due_date
      ? `<div class="font-mono text-[10px] ${isOverdue ? 'text-swiss-red font-bold' : 'text-swiss-muted'}">Tempo: ${escapeHtml(tx.due_date)}${isOverdue ? ' (LEWAT)' : ''}</div>`
      : '';

    return `
      <tr class="hover:bg-neutral-50">
        <td class="p-2.5 font-mono">
          <div class="font-semibold">${escapeHtml(tx._ref)}</div>
          <div class="text-[10px] text-swiss-muted">${escapeHtml((tx.transaction_date || '').substring(0, 10))}</div>
        </td>
        <td class="p-2.5">
          <div class="font-semibold">${escapeHtml(tx._customer)}</div>
          ${dueInfo}
        </td>
        <td class="p-2.5 text-right font-mono">${arFmtRp(tx._total)}</td>
        <td class="p-2.5 text-right font-mono text-emerald-600">${arFmtRp(tx._paid)}</td>
        <td class="p-2.5 text-right font-mono font-bold ${tx._remaining > 0 ? 'text-swiss-red' : ''}">${arFmtRp(tx._remaining)}</td>
        <td class="p-2.5 text-center">${badge}</td>
        <td class="p-2.5 text-right">
          <button type="button" data-action="payment" data-tx-id="${escapeHtml(tx.id)}" class="border border-swiss-ink bg-white px-2.5 py-1 text-[11px] font-mono font-semibold hover:bg-neutral-100">
            ${tx._remaining > 0 ? '+ Bayar / Cicil' : 'Riwayat'}
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function selectARCustomer(name) {
  const sel = document.getElementById('ar-filter-customer');
  if (!sel) return;
  sel.value = sel.value === name ? '' : name;
  renderARPanel();
}

// 6) Modal Riwayat & Input Cicilan
function ensureARModalDOM() {
  if (document.getElementById('modal-ar-payment')) return;
  const el = document.createElement('div');
  el.id = 'modal-ar-payment';
  el.className = 'hidden fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4';
  el.innerHTML = `
    <div class="bg-white border-2 border-swiss-ink w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-4">
      <div class="flex items-center justify-between border-b border-swiss-line pb-3">
        <div>
          <p class="font-mono text-[10px] uppercase text-swiss-muted">Pembayaran & Cicilan Nota</p>
          <h3 id="ar-modal-title" class="font-extrabold text-base uppercase">-</h3>
        </div>
        <button type="button" onclick="closeARModal()" class="font-mono text-sm font-bold px-2 py-1 hover:text-swiss-red">✕</button>
      </div>

      <details class="text-xs">
        <summary class="cursor-pointer">Rincian barang</summary>
        <div id="ar-modal-items" class="max-h-32 overflow-y-auto mt-2"></div>
      </details>
      <div id="ar-modal-summary" class="grid grid-cols-3 gap-2 text-center font-mono text-xs"></div>

      <div>
        <p class="font-mono text-[10px] uppercase text-swiss-muted mb-2">Riwayat Pembayaran / Termin</p>
        <div id="ar-modal-history" class="space-y-1.5 max-h-44 overflow-y-auto"></div>
      </div>

      <form id="ar-payment-form" onsubmit="saveARPayment(event)" class="space-y-3 pt-3 border-t border-swiss-line">
        <p class="font-mono text-[10px] uppercase font-bold text-swiss-red">+ Catat Pembayaran Baru</p>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block font-mono text-[10px] uppercase mb-1">Tanggal Bayar</label>
            <input type="date" id="ar-pay-date" required class="swiss-input text-xs" />
          </div>
          <div>
            <label class="block font-mono text-[10px] uppercase mb-1">Nominal Bayar (Rp)</label>
            <input type="number" id="ar-pay-amount" required min="1" step="any" class="swiss-input text-xs font-mono font-bold" />
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block font-mono text-[10px] uppercase mb-1">Metode</label>
            <select id="ar-pay-method" class="swiss-input text-xs">
              <option value="Transfer Bank">Transfer Bank</option>
              <option value="SP2D / Kas Daerah">SP2D / Kas Daerah</option>
              <option value="Tunai">Tunai</option>
              <option value="QRIS / Lainnya">QRIS / Lainnya</option>
            </select>
          </div>
          <div>
            <label class="block font-mono text-[10px] uppercase mb-1">Catatan (Opsional)</label>
            <input type="text" id="ar-pay-notes" class="swiss-input text-xs" placeholder="Misal: Termin 1 / Lunas" />
          </div>
        </div>
        <button type="submit" id="btn-ar-save" class="w-full bg-swiss-ink text-white py-2.5 text-xs font-mono font-bold uppercase hover:bg-swiss-red">
          Simpan Pembayaran
        </button>
      </form>
    </div>
  `;
  delegateActions(el.querySelector('#ar-modal-history'), {
    removePayment: ({ paymentId }) => deleteARPayment(paymentId)
  });
  document.body.appendChild(el);
}

async function openARModal(txId) {
  if (!arCanAccess()) return;
  const companyId = requireCompanyId();
  if (!companyId) return;
  const tx = arCache.find(x => x.id === txId);
  if (!tx) return closeARModal();
  ensureARModalDOM();
  closeARModal();
  const request = ++arModalRequest;
  const [items, payments] = await Promise.all([
    db.from('transaction_items').select('input_qty, input_unit, subtotal, items(name)')
      .eq('company_id', companyId).eq('transaction_id', txId),
    db.from('transaction_payments').select('id, payment_date, amount, method, notes')
      .eq('company_id', companyId).eq('transaction_id', txId).order('payment_date')
  ]);
  if (request !== arModalRequest || companyId !== getActiveCompanyId()) return;
  if (items.error || payments.error) {
    return showToast('Gagal memuat rincian piutang: ' + (items.error || payments.error).message, 'error');
  }
  arCurrentTxId = txId;
  document.getElementById('ar-modal-items').innerHTML = (items.data || []).map(d =>
    `<p>${escapeHtml(d.items?.name)} • ${Number(d.input_qty)} ${escapeHtml(d.input_unit)} • ${arFmtRp(d.subtotal)}</p>`
  ).join('');

  document.getElementById('ar-modal-title').textContent = `${tx._ref} — ${tx._customer}`;
  document.getElementById('ar-modal-summary').innerHTML = `
    <div class="p-2.5 border border-swiss-line rounded bg-neutral-50">
      <div class="text-[10px] text-swiss-muted">TOTAL</div>
      <div class="font-bold mt-0.5">${arFmtRp(tx._total)}</div>
    </div>
    <div class="p-2.5 border border-swiss-line rounded bg-neutral-50">
      <div class="text-[10px] text-swiss-muted">TERBAYAR</div>
      <div class="font-bold mt-0.5 text-emerald-600">${arFmtRp(tx._paid)}</div>
    </div>
    <div class="p-2.5 border border-swiss-line rounded bg-neutral-50">
      <div class="text-[10px] text-swiss-muted">SISA</div>
      <div class="font-bold mt-0.5 text-swiss-red">${arFmtRp(tx._remaining)}</div>
    </div>
  `;

  const canDel = canDeleteTransaction();
  const pays = payments.data || [];
  const histEl = document.getElementById('ar-modal-history');

  if (pays.length === 0) {
    histEl.innerHTML = `<p class="text-xs font-mono text-swiss-muted p-2 border border-dashed border-swiss-line rounded">${tx._status === 'PAID' ? 'Dibayar lunas saat transaksi dibuat.' : 'Belum ada cicilan tercatat.'}</p>`;
  } else {
    histEl.innerHTML = pays.map((p, i) => `
      <div class="flex items-center justify-between gap-2 p-2 border border-swiss-line rounded text-xs">
        <div>
          <span class="font-mono font-bold">#${i + 1} ${escapeHtml(p.payment_date || '')}</span>
          <span class="text-swiss-muted"> • ${escapeHtml(p.method || 'Transfer')}</span>
          ${p.notes ? `<div class="text-[11px] text-swiss-muted">${escapeHtml(p.notes)}</div>` : ''}
        </div>
        <div class="flex items-center gap-2">
          <span class="font-mono font-bold text-emerald-600">${arFmtRp(p.amount)}</span>
          ${canDel ? `<button type="button" data-action="removePayment" data-payment-id="${escapeHtml(p.id)}" class="text-swiss-red font-mono text-xs px-1.5 hover:underline" title="Hapus pembayaran">✕</button>` : ''}
        </div>
      </div>
    `).join('');
  }

  const form = document.getElementById('ar-payment-form');
  if (tx._remaining <= 0) {
    form.classList.add('hidden');
  } else {
    form.classList.remove('hidden');
    document.getElementById('ar-pay-date').value = getLocalDateString();
    document.getElementById('ar-pay-amount').value = Math.round(tx._remaining);
    document.getElementById('ar-pay-notes').value = '';
  }

  document.getElementById('modal-ar-payment').classList.remove('hidden');
}

function closeARModal() {
  arModalRequest++;
  document.getElementById('modal-ar-payment')?.classList.add('hidden');
  arCurrentTxId = null;
}

async function refreshARPayment(txId) {
  const active = arCurrentTxId === txId;
  if (active) closeARModal();
  const request = arModalRequest;
  if (await loadARData(arOffset) && active && request === arModalRequest) {
    await openARModal(txId);
  }
}

async function saveARPayment(e) {
  e.preventDefault();
  if (!arCanAccess() || !arCurrentTxId) return;
  const companyId = requireCompanyId();
  if (!companyId) return;
  const txId = arCurrentTxId;
  const tx = arCache.find(x => x.id === txId);
  const amount = Number(document.getElementById('ar-pay-amount').value || 0);
  const payDate = document.getElementById('ar-pay-date').value;
  const method = document.getElementById('ar-pay-method').value;
  const notes = document.getElementById('ar-pay-notes').value.trim();

  if (!Number.isFinite(amount) || amount <= 0) return showToast('Nominal pembayaran harus lebih dari 0.', 'error');
  if (tx && amount > tx._remaining + 1) {
    if (!confirm(`Nominal (${arFmtRp(amount)}) melebihi sisa piutang (${arFmtRp(tx._remaining)}). Tetap simpan?`)) return;
  }

  const btn = document.getElementById('btn-ar-save');
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';

  try {
    const { error } = await db.rpc('supply_record_ar_payment', {
      p_company_id: companyId, p_transaction_id: txId, p_payment_date: payDate,
      p_amount: amount, p_method: method, p_notes: notes
    });
    if (error) throw error;
    await refreshARPayment(txId);
    showToast('Pembayaran berhasil dicatat!');
  } catch (err) {
    showToast('Gagal menyimpan pembayaran: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Simpan Pembayaran';
  }
}

async function deleteARPayment(paymentId) {
  if (!arCanAccess() || !canDeleteTransaction()) return showToast('Anda tidak boleh menghapus pembayaran.', 'error');
  const companyId = requireCompanyId();
  if (!companyId || !arCurrentTxId) return;
  if (!confirm('Hapus catatan pembayaran ini? Saldo piutang akan dikembalikan.')) return;
  const txId = arCurrentTxId;
  const { error } = await db.rpc('supply_delete_ar_payment', {
    p_company_id: companyId, p_payment_id: paymentId
  });
  if (error) return showToast('Gagal menghapus: ' + error.message, 'error');
  await refreshARPayment(txId);
  showToast('Catatan pembayaran dihapus.');
}

async function exportARCSV() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  const companyId = requireCompanyId();
  if (!companyId || !arCanAccess()) return;
  const byId = new Map();
  try {
    for (let offset = 0; ; offset += AR_PAGE_SIZE) {
      const { rows } = await getARPage(companyId, offset);
      if (getActiveCompanyId() !== companyId) return;
      const previousSize = byId.size;
      for (const raw of rows) {
        const row = arRow(raw);
        if (row.id == null) throw new Error('ID nota tidak tersedia.');
        byId.set(row.id, row);
      }
      if (rows.length < AR_PAGE_SIZE) break;
      if (previousSize === byId.size) throw new Error('Halaman piutang berulang. Silakan coba lagi.');
    }
  } catch (err) {
    return showToast('Gagal ekspor piutang: ' + err.message, 'error');
  }
  const openRows = Array.from(byId.values()).filter(row => row._remaining > 0);
  if (openRows.length === 0) return showToast('Tidak ada piutang aktif untuk diexport.');

  const header = ['No Nota', 'Tanggal', 'Instansi / Customer', 'Jatuh Tempo', 'Total Nota', 'Terbayar', 'Sisa Piutang', 'Status'];
  const rows = openRows.map(r => [
    r._ref, (r.transaction_date || '').substring(0, 10), r._customer, r.due_date || '',
    r._total, r._paid, r._remaining, r._status
  ]);
  downloadCSV(`Rekap_Piutang_ATK_${getLocalDateString()}.csv`, [header, ...rows]);
}

// ==========================================
// 17. VEROPSA SUPPLY — MULTI-TENANT, BRANDING & FEATURE FLAGS (2 LAPIS)
// ==========================================
const SUPPLY_TAB_FLAGS = {
  stockopname: 'supply_stock_opname',
  reports:     'supply_kartu_stok',
  recap:       'supply_rekap_divisi',
  prices:      'supply_analisa_harga',
  pricing:     'supply_harga_laba'
};

function supplyHasFeature(flagKey) {
  if (!state.company) return false;
  const f = state.company.features || {};
  if (flagKey === 'supply_katalog_publik') {
    return Boolean(f.supply_katalog_publik ?? f.supply_public_catalog);
  }
  // Flag tambahan (kartu stok & rekap divisi) default aktif bila belum diset eksplisit
  if (flagKey === 'supply_kartu_stok' || flagKey === 'supply_rekap_divisi') {
    return (flagKey in f) ? Boolean(f[flagKey]) : true;
  }
  return Boolean(f[flagKey]);
}

function supplyTabAllowed(tabId) {
  const reqFlag = SUPPLY_TAB_FLAGS[tabId];
  return reqFlag ? supplyHasFeature(reqFlag) : true;
}

function applySupplyBranding(company) {
  if (!company) return;
  const b = company.branding || {};
  const f = company.features || {};
  const isWhiteLabel = Boolean(f.custom_whitelabel);
  const primary = b.primary_color || '#EA580C';
  const name = b.company_name || company.slug || 'Veropsa Supply';
  const subtitle = b.app_subtitle || 'Manajemen Stok & Operasional';

  // Branding publik tidak pernah mengisi konfigurasi Drive.
  state.settings = {
    company_name: name,
    subtitle,
    address: b.address || '',
    admin_wa: b.admin_wa || ''
  };

  // Warna aksen dinamis dari companies.branding.primary_color
  document.documentElement.style.setProperty('--brand-primary', primary);
  let dynStyle = document.getElementById('veropsa-brand-style');
  if (!dynStyle) {
    dynStyle = document.createElement('style');
    dynStyle.id = 'veropsa-brand-style';
    document.head.appendChild(dynStyle);
  }
  dynStyle.textContent = `
    .text-swiss-red { color: ${primary} !important; }
    .bg-swiss-red { background-color: ${primary} !important; }
    .border-swiss-red { border-color: ${primary} !important; }
    .hover\\:bg-swiss-red:hover { background-color: ${primary} !important; }
    .hover\\:text-swiss-red:hover { color: ${primary} !important; }
  `;

  document.title = isWhiteLabel ? `${name} — ${subtitle}` : `${name} • Veropsa Supply`;
  document.querySelectorAll('.brand-name').forEach(el => el.textContent = name);
  document.querySelectorAll('.brand-subtitle').forEach(el => el.textContent = subtitle);
  const loginTitle = document.getElementById('login-company-name');
  if (loginTitle) loginTitle.textContent = name;

  // Ubah label "WHITE-LABEL ERP" sesuai saklar custom_whitelabel
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const txt = node.nodeValue.trim();
    if (/^(WHITE-LABEL ERP|VEROPSA SUPPLY|INVENTORY ERP)$/i.test(txt)) {
      node.nodeValue = node.nodeValue.replace(txt, isWhiteLabel ? 'INVENTORY ERP' : 'VEROPSA SUPPLY');
    }
  }
}

function showSupplyBlockedOverlay(title, message) {
  let ov = document.getElementById('veropsa-blocked-overlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'veropsa-blocked-overlay';
    ov.className = 'fixed inset-0 z-[9999] bg-[#F7F7F4] flex items-center justify-center p-6';
    document.body.appendChild(ov);
  }
  ov.innerHTML = `
    <div class="bg-white border-2 border-neutral-900 max-w-md w-full p-6 text-center space-y-3">
      <p class="font-mono text-[10px] uppercase tracking-widest text-red-600 font-bold">Akses Dibatasi</p>
      <h2 class="text-xl font-extrabold uppercase">${escapeHtml(title)}</h2>
      <p class="font-mono text-xs text-neutral-600">${escapeHtml(message)}</p>
      <button type="button" onclick="logout()"
        class="mt-2 bg-neutral-900 text-white px-4 py-2 font-mono text-xs uppercase font-bold">
        Keluar Akun
      </button>
    </div>
  `;
}

// Data publik hanya dipakai untuk tampilan login dan pencocokan domain.
async function preloadSupplyBranding() {
  const host = location.hostname.toLowerCase();
  const custom = host && !host.endsWith('.vercel.app') && !['localhost', '127.0.0.1'].includes(host);
  if (loginSlug === '' || (!loginSlug && !custom)) return null;
  try {
    const { data, error } = await db.rpc('veropsa_resolve_company', {
      p_slug: loginSlug, p_domain: custom ? host : null
    });
    const company = Array.isArray(data) ? data[0] : data;
    if (error || !company?.id || (loginSlug && company.slug !== loginSlug)) return null;
    if (!state.company && company.features?.supply_enabled) applySupplyBranding(company);
    return company.id;
  } catch {
    return null;
  }
}

const publicTenantId = preloadSupplyBranding();

function resetSupplySession() {
  document.getElementById('app-screen').classList.add('hidden');
  document.querySelectorAll('.tab-section').forEach(el => el.classList.add('hidden'));
  document.getElementById('veropsa-blocked-overlay')?.remove();
  document.querySelectorAll('#app-screen tbody, #categories-list, #partners-list, #receipt-gallery')
    .forEach(el => el.replaceChildren());
  document.querySelectorAll('#app-screen p[id*="kpi-"]').forEach(el => { el.textContent = '-'; });
  dashChartInstance?.destroy();
  dashChartInstance = null;
  closePriceDetail();
  closeRecapDetail();
  document.querySelectorAll('#app-screen form, #form-item').forEach(form => form.reset());
  document.getElementById('item-units-container').replaceChildren();
  document.getElementById('cmd-results')?.replaceChildren();
  document.getElementById('detail-tx-content').replaceChildren();
  document.getElementById('import-preview-body').replaceChildren();
  document.getElementById('tx-type').value = 'IN';
  document.getElementById('admin-users-list').replaceChildren();
  Object.assign(state, {
    user: null, profile: null, company: null, companyRole: null, driveConfig: null, settings: {},
    items: [], categories: [], partners: [], partnerPrices: [], transactions: [],
    dashboardTransactions: [], recentTransactions: []
  });
  window._supplyBooted = false;
  dataRequest++;
  historyRequest++;
  receiptRequest++;
  stockCardRequest++;
  recapRequest++;
  analysisRequest++;
  profitRequest++;
  window._partnerLastPrices = Object.create(null);
  window._partnerPricePromises = Object.create(null);
  partnerPriceSequence++;
  editRequest++;
  window._editingTxId = window._editingTxOrig = window._editingTxUpdatedAt = null;
  document.getElementById('tx-edit-banner')?.classList.add('hidden');
  document.getElementById('cart-rows').replaceChildren();
  document.getElementById('tx-receipt-file').value = '';
  document.dispatchEvent(new Event('tx-draft-reset'));
  closeCommandPalette();
  cmdCurrentActions = [];
  closeItemModal();
  closeImportModal();
  closeTxDetailModal();
  closeARModal();
  pendingImportRows = [];
  soDraftOwner = null;
  soDraft = emptySODraft();
  arCache = [];
  arSummary = {};
  arRequest++;
  document.getElementById('ar-panel-section')?.remove();
  document.getElementById('kpi-ar-card')?.remove();
  priceAnalysisList = [];
  profitState = { byItem: [], byPartner: [] };
  recapState = { rawItems: [], suppliers: [], divisions: [], selectedDetail: null };
}

async function loadActiveSupplyTenant(version = ++loginVersion) {
  resetSupplySession();
  const { data: authData, error: authError } = await db.auth.getUser();
  const user = authData?.user;
  if (version !== loginVersion) return false;
  if (authError || !user?.id) {
    showLogin();
    return false;
  }
  const denied = message => {
    showSupplyBlockedOverlay('Akses Supply Dibatasi', message);
    return false;
  };
  const slug = requestedCompanySlug();
  if (slug === '') return denied('Kode perusahaan pada tautan tidak valid.');
  // Jangan ambil integrations milik semua perusahaan pengguna.
  const { data, error } = await db.from('user_roles')
    .select('*, companies(id, slug, status, branding, features)').eq('user_id', user.id);
  if (version !== loginVersion) return false;
  if (error) return denied('Gagal membaca keanggotaan perusahaan. Muat ulang untuk mencoba lagi.');
  const roles = (data || []).filter(r => (!Object.hasOwn(r, 'is_active') || r.is_active === true) &&
    (r.status == null || String(r.status).toUpperCase() === 'ACTIVE'));
  const domainId = slug ? null : await publicTenantId;
  if (version !== loginVersion) return false;
  const chosen = slug
    ? roles.find(r => r.companies?.slug === slug)
    : roles.find(r => domainId && r.company_id === domainId) ||
      roles.find(r => r.companies?.status === 'ACTIVE' && r.companies.features?.supply_enabled);
  const company = chosen?.companies;
  if (!company?.id || chosen.company_id !== company.id) {
    return denied('Perusahaan tidak ditemukan atau Anda tidak memiliki akses ke perusahaan tersebut.');
  }
  if (company.status !== 'ACTIVE' || !company.features?.supply_enabled) {
    return denied('Layanan Supply untuk perusahaan ini sedang nonaktif.');
  }

  const [access, profileResult] = await Promise.all([
    db.rpc('supply_can_access_company', { p_company_id: company.id }),
    db.from('user_profiles').select('*').eq('id', user.id).maybeSingle()
  ]);
  if (version !== loginVersion) return false;
  if (access.error || access.data !== true) return denied('Akses ke perusahaan ini tidak dapat diverifikasi.');
  if (profileResult.error) return denied('Gagal membaca profil akun. Muat ulang untuk mencoba lagi.');
  let profile = profileResult.data;
  const superAdmin = roles.some(r => (r.company_id === company.id || r.company_id == null) &&
    ['superadmin', 'super_admin'].includes(String(r.role).toLowerCase()));
  if (!profile && superAdmin) {
    profile = {
      id: user.id, email: user.email, is_active: true, is_super_admin: true, role: 'superadmin',
      can_view_prices: true, can_edit_tx: true, can_delete_tx: true,
      allowed_tabs: ALL_TABS_META.map(t => t.id)
    };
  }
  if (profile?.is_active !== true) return denied('Akun Anda belum aktif atau belum memiliki profil. Hubungi admin.');

  state.user = user;
  state.company = { id: company.id, slug: company.slug, status: company.status,
    branding: company.branding, features: company.features };
  state.companyRole = chosen.role;
  state.profile = profile;
  const settings = userCanAccessTab('settings');
  if (settings || userCanAccessTab('transactions')) {
    const fields = settings ? 'id, integrations'
      : 'id, supply_drive_webhook:integrations->>supply_drive_webhook, supply_drive_secret:integrations->>supply_drive_secret';
    const config = await db.from('companies').select(fields).eq('id', company.id).single();
    if (version !== loginVersion) return false;
    if (!config.error && config.data?.id === company.id) {
      const { id, integrations, supply_drive_webhook, supply_drive_secret } = config.data;
      state.driveConfig = {
        company_id: id,
        integrations: settings ? integrations || {} : { supply_drive_webhook, supply_drive_secret }
      };
    } else {
      showToast('Konfigurasi Drive gagal dimuat. Unggah nota dan simpan pengaturan dinonaktifkan.', 'error');
    }
  }
  return true;
}

// ==========================================
// 18. AUTO-GENERATE KODE SKU BERDASARKAN KATEGORI
// ==========================================
function generateNextSku(categoryId) {
  const cat = (state.categories || []).find(c => String(c.id) === String(categoryId));
  let prefix = 'BRG';
  if (cat) {
    const rawPrefix = (cat.code_prefix || '').trim() || (cat.name || '').replace(/[^a-zA-Z0-9]/g, '').substring(0, 3);
    if (rawPrefix) prefix = rawPrefix.toUpperCase();
  }

  const regex = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`, 'i');
  const usedSkus = new Set((state.items || []).map(i => String(i.sku || '').trim().toUpperCase()));

  let maxNum = 0;
  usedSkus.forEach(sku => {
    const m = sku.match(regex);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  });

  let nextNum = maxNum + 1;
  let candidate = `${prefix}-${String(nextNum).padStart(3, '0')}`;
  while (usedSkus.has(candidate)) {
    nextNum++;
    candidate = `${prefix}-${String(nextNum).padStart(3, '0')}`;
  }
  return candidate;
}

(function initAutoSkuGenerator() {
  const skuInput = document.getElementById('item-sku');
  const catSelect = document.getElementById('item-category');
  const idInput = document.getElementById('item-id');
  if (!skuInput || !catSelect) return;

  // Tandai jika user mengetik SKU manual agar tidak tertimpa saat ganti kategori
  skuInput.addEventListener('input', () => {
    skuInput.dataset.manualEdit = skuInput.value.trim() ? '1' : '0';
  });

  // Update SKU otomatis setiap kali ganti kategori (khusus barang baru)
  catSelect.addEventListener('change', () => {
    if (idInput?.value) return;
    if (skuInput.dataset.manualEdit === '1') return;
    skuInput.value = generateNextSku(catSelect.value);
  });

  // Isi SKU otomatis saat modal Tambah Barang Baru dibuka
  if (typeof openItemModal === 'function') {
    const _origOpenItemModal = openItemModal;
    openItemModal = function (itemId = null) {
      _origOpenItemModal(itemId);
      if (!itemId) {
        skuInput.dataset.manualEdit = '0';
        skuInput.value = generateNextSku(catSelect.value);
      } else {
        skuInput.dataset.manualEdit = '1';
      }
    };
  }
})();
// ==========================================
// 19. OPTIMASI PERFORMA (HEMAT RAM & INTERNET LAMBAT)
// ==========================================
window._supplyBooted = false;
window._itemsRenderLimit = 50;

let dataRequest = 0;
async function loadAllData(forceFull = false) {
  const request = ++dataRequest;
  const companyId = requireCompanyId();
  if (!companyId) return;
  document.body.classList.toggle('hide-prices', !canViewPrices());
  const isOpen = id => !document.getElementById('tab-' + id).classList.contains('hidden');
  const full = forceFull || !window._supplyBooted || !(isOpen('items') || isOpen('transactions') || isOpen('stockopname'));
  const reloadTransactions = full || !isOpen('items');
  const priced = canViewPrices();
  const needsItems = ['items', 'transactions', 'stockopname', 'dashboard', 'pricing', 'reports'].some(userCanAccessTab);
  const needsCategories = ['items', 'stockopname', 'master'].some(userCanAccessTab);
  const needsPartners = ['transactions', 'pricing', 'master', 'recap'].some(userCanAccessTab);
  const itemColumns = 'id, sku, name, category_id, base_unit, min_stock, current_stock, location, categories(name), ' +
    (priced ? 'avg_cost, default_sell_price, item_units(unit_name, conversion_factor, sell_price)'
      : 'item_units(unit_name, conversion_factor)');
  try {
    const history = reloadTransactions && userCanAccessTab('transactions') ? ++historyRequest : null;
    const [items, categories, partners, prices, dashboard, transactions] = await Promise.all([
      needsItems ? fetchAllPaged(() => companyRead('items', itemColumns).eq('item_units.company_id', companyId).order('name')) : [],
      needsCategories && (full || isOpen('items')) && fetchAllPaged(() => companyRead('categories', 'id, name, code_prefix').order('name')),
      needsPartners && full && fetchAllPaged(() => companyRead('partners', 'id, name, type, phone').order('name')),
      full && priced && (userCanAccessTab('transactions') || userCanAccessTab('pricing')) &&
        fetchAllPaged(() => companyRead('partner_prices', userCanAccessTab('pricing')
          ? 'id, partner_id, item_id, unit_name, custom_price, notes'
          : 'partner_id, item_id, unit_name, custom_price').order('updated_at', { ascending: false })),
      reloadTransactions && userCanAccessTab('dashboard') && fetchDashboardData(),
      history && fetchHistory(document.getElementById('filter-tx-month').value),
      isOpen('reports') && loadReceiptGallery()
    ]);
    if (request !== dataRequest || getActiveCompanyId() !== companyId) return;
    if (categories) state.categories = categories;
    if (partners) state.partners = partners;
    if (full || !priced) state.partnerPrices = prices || [];
    if (history === historyRequest) {
      state.transactions = transactions;
      renderTransactionsTable();
    }
    if (dashboard) {
      state.dashboardTransactions = dashboard.activity;
      state.recentTransactions = dashboard.recent;
    }
    setItemsAndRefreshCart({ data: items });
    window._supplyBooted = true;
    if (full) {
      applyWhiteLabel();
      if (userCanAccessTab('master')) renderMasterData();
    }
    if (userCanAccessTab('dashboard')) renderDashboard();
    if (userCanAccessTab('items')) renderItemsTable();
    if (full || categories) populateDropdowns();
  } catch (err) {
    if (request !== dataRequest) return;
    if (window._supplyBooted && userCanAccessTab('transactions')) renderTransactionsTable();
    showToast('Gagal memuat data. ' + (window._supplyBooted ? 'Data sebelumnya dipertahankan. ' : '') + err.message, 'error');
  }
}

// 2) Paginasi 50 baris untuk Master Barang (ringan di RAM)
delegateActions(document.getElementById('items-table-body'), {
  edit: ({ itemId }) => openItemModal(itemId),
  delete: ({ itemId, name }) => deleteItem(itemId, name),
  more: () => {
    window._itemsRenderLimit += 50;
    renderItemsTable();
  }
});

function renderItemsTable() {
  const q = (document.getElementById('search-item')?.value || '').toLowerCase();
  const catId = document.getElementById('filter-item-cat')?.value || '';

  const filtered = state.items.filter(i => {
    const matchText = i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q);
    const matchCat = !catId || i.category_id === catId;
    return matchText && matchCat;
  });

  const tbody = document.getElementById('items-table-body');
  if (!tbody) return;
  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-swiss-muted font-mono">Belum ada data barang.</td></tr>';
    return;
  }

  const limit = window._itemsRenderLimit || 50;
  const visible = filtered.slice(0, limit);

  const rowsHtml = visible.map(i => {
    const isLow = Number(i.current_stock) <= Number(i.min_stock);
    const unitsText = (i.item_units || []).map(u => {
      const pTag = canViewPrices() && Number(u.sell_price) > 0 ? ` (${formatRupiah(u.sell_price)})` : '';
      return `1 ${escapeHtml(u.unit_name)} = ${escapeHtml(u.conversion_factor)} ${escapeHtml(i.base_unit)}${pTag}`;
    }).join('<br>') || '-';
    const cost = Number(i.avg_cost) || 0;
    const sell = Number(i.default_sell_price) || 0;
    const isLoss = sell > 0 && cost > 0 && sell < cost;
    const marginPct = marginPercent(cost, sell);

    return `
      <tr class="hover:bg-neutral-50">
        <td class="p-3 font-mono font-semibold">${escapeHtml(i.sku)}</td>
        <td class="p-3"><div class="font-semibold">${escapeHtml(i.name)}</div><div class="text-[10px] text-swiss-muted font-mono">${escapeHtml(i.location || '')}</div></td>
        <td class="p-3">${escapeHtml(i.categories?.name || '-')}</td>
        <td class="p-3 font-mono font-bold ${isLow ? 'text-swiss-red' : ''}">${formatStockBreakdown(i)}</td>
        <td class="p-3 font-mono text-[11px] text-swiss-muted">${unitsText}</td>
        <td class="price-sensitive p-3 font-mono text-[11px]">
          <div class="text-swiss-muted">HPP: ${formatRupiah(cost)}</div>
          <div class="font-bold ${isLoss ? 'text-swiss-red' : ''}">
            Jual: ${sell > 0 ? formatRupiah(sell) : '-'}
            ${marginPct !== null ? `<span class="text-[10px] font-normal">(${marginPct}%)</span>` : ''}
          </div>
          ${isLoss ? '<div class="text-[10px] text-swiss-red font-bold">⚠ JUAL &lt; HPP</div>' : ''}
        </td>
        <td class="p-3 text-right space-x-2">
          <button type="button" data-action="edit" data-item-id="${escapeHtml(i.id)}" class="font-mono text-[11px] underline">Edit</button>
          <button type="button" data-action="delete" data-item-id="${escapeHtml(i.id)}" data-name="${escapeHtml(i.name)}" class="font-mono text-[11px] text-swiss-red underline">Hapus</button>
        </td>
      </tr>
    `;
  }).join('');

  const moreRow = filtered.length > visible.length
    ? `<tr>
        <td colspan="7" class="p-3 text-center bg-neutral-50 font-mono text-xs">
          <span class="text-swiss-muted mr-2">Menampilkan ${visible.length} dari ${filtered.length} barang</span>
          <button type="button" data-action="more" class="border border-swiss-ink bg-white px-3 py-1 font-semibold hover:bg-neutral-100">
            Muat 50 Lagi
          </button>
        </td>
      </tr>`
    : '';

  tbody.innerHTML = rowsHtml + moreRow;
}

// 3) Debounce input pencarian Master Barang & Stock Opname agar mengetik tetap mulus
(function initSearchDebouncers() {
  const bindDebounce = (elId, fn, resetLimit = false) => {
    const el = document.getElementById(elId);
    if (!el) return;
    el.removeAttribute('oninput');
    let timer = null;
    el.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (resetLimit) window._itemsRenderLimit = 50;
        if (typeof fn === 'function') fn();
      }, 200);
    });
  };

  bindDebounce('search-item', () => renderItemsTable(), true);
  bindDebounce('so-search', () => { if (typeof renderSOTable === 'function') renderSOTable(); });

  const catFilter = document.getElementById('filter-item-cat');
  if (catFilter) {
    catFilter.addEventListener('change', () => { window._itemsRenderLimit = 50; });
  }
})();
// ==========================================
// 20. ONGKIR PER NOTA & EXPORT REKAP LEMBAGA (.XLSX)
// ==========================================
function toggleShippingFormBox() {
  const box = document.getElementById('tx-shipping-box');
  const typeSelect = document.getElementById('tx-type');
  if (!box || !typeSelect) return;
  box.classList.toggle('hidden', !['IN', 'OUT'].includes(typeSelect.value));
}

function injectShippingControls() {
  const tabTx = document.getElementById('tab-transactions');
  if (!tabTx) return;
  if (document.getElementById('tx-shipping-box')) {
    toggleShippingFormBox();
    return;
  }

  const typeSelect = document.getElementById('tx-type');
  if (!typeSelect) return;

  const box = document.createElement('div');
  box.id = 'tx-shipping-box';
  box.className = 'hidden grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 border border-swiss-line bg-neutral-50 rounded-lg my-3';
  box.innerHTML = `
    <div>
      <label class="block font-mono text-[10px] uppercase mb-1 text-swiss-muted">Ongkir / Biaya Kirim (Rp) — Opsional</label>
      <input type="number" id="tx-shipping-cost" min="0" step="any" value="0" placeholder="0" class="swiss-input text-xs font-mono font-semibold" />
    </div>
    <div>
      <label class="block font-mono text-[10px] uppercase mb-1 text-swiss-muted">Keterangan Ongkir / Kurir</label>
      <input type="text" id="tx-shipping-note" placeholder="Misal: GRAB / GoSend / Kurir" class="swiss-input text-xs" />
    </div>
  `;

  const arBox = document.getElementById('tx-ar-box');
  const firstGrid = typeSelect.closest('.grid');
  if (arBox && arBox.parentNode) {
    arBox.parentNode.insertBefore(box, arBox.nextSibling);
  } else if (firstGrid && firstGrid.parentNode) {
    firstGrid.parentNode.insertBefore(box, firstGrid.nextSibling);
  }

  document.getElementById('tx-shipping-cost').addEventListener('input', recalcGrandTotal);
  typeSelect.addEventListener('change', toggleShippingFormBox);
  toggleShippingFormBox();
}

function formatTanggalIndo(isoStr) {
  if (!isoStr) return '';
  const parts = String(isoStr).substring(0, 10).split('-');
  if (parts.length !== 3) return isoStr;
  const bulan = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
  const mIdx = parseInt(parts[1], 10) - 1;
  return `${parseInt(parts[2], 10)} ${bulan[mIdx] || parts[1]} ${parts[0]}`;
}

function sanitizeSheetName(name, usedNames) {
  let clean = String(name || 'UMUM').replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  if (!clean) clean = 'UMUM';
  clean = clean.substring(0, 31);
  let candidate = clean;
  let n = 2;
  while (usedNames.has(candidate)) {
    const suffix = ` (${n++})`;
    candidate = clean.substring(0, 31 - suffix.length) + suffix;
  }
  usedNames.add(candidate);
  return candidate;
}

function injectLembagaExportBtn() {
  const recapTab = document.getElementById('tab-recap');
  if (!recapTab || document.getElementById('btn-export-lembaga-xlsx')) return;

  const btn = document.createElement('button');
  btn.id = 'btn-export-lembaga-xlsx';
  btn.type = 'button';
  btn.onclick = exportRekapLembagaXLSX;
  btn.className = 'bg-swiss-ink text-white px-3 py-2 text-xs font-mono font-semibold hover:bg-swiss-red transition-colors';
  btn.textContent = '↓ Export Rekap Lembaga (.xlsx)';

  const csvBtn = recapTab.querySelector('button[onclick*="exportRecapCSV"]');
  if (csvBtn && csvBtn.parentNode) {
    csvBtn.parentNode.insertBefore(btn, csvBtn.nextSibling);
  } else {
    const header = recapTab.firstElementChild;
    if (header) header.appendChild(btn);
  }
}

// Paginasikan rincian secara langsung agar satu nota dengan >1.000 barang juga lengkap.
async function fetchExportNotes(type, month) {
  const sale = type === 'OUT';
  const costs = sale ? 'cost_price, conversion_factor, items(name, base_unit, avg_cost)' : 'items(name, base_unit)';
  const header = 'id, transaction_date, created_at, reference_no, shipping_cost, shipping_note, partners(name)';
  const details = await fetchAllPaged(() => filterMonth(companyRead('transaction_items',
    `input_qty, input_unit, base_qty, subtotal, ${costs}, transactions!inner(${header}${sale ? ', payment_status' : ''})`)
    .eq('transactions.type', type), month, 'transactions.transaction_date').order('created_at'));
  const notes = new Map();
  for (const { transactions: tx, ...detail } of details) {
    if (!notes.has(tx.id)) notes.set(tx.id, { ...tx, transaction_items: [], transaction_payments: [] });
    notes.get(tx.id).transaction_items.push(detail);
  }
  if (sale && notes.size) {
    const payments = await fetchAllPaged(() => filterMonth(companyRead('transaction_payments',
      'transaction_id, payment_date, transactions!inner(transaction_date)')
      .eq('transactions.type', type), month, 'transactions.transaction_date').order('payment_date'));
    for (const payment of payments) notes.get(payment.transaction_id)?.transaction_payments.push(payment);
  }
  return Array.from(notes.values()).sort((a, b) =>
    a.transaction_date.localeCompare(b.transaction_date) ||
    (a.created_at || '').localeCompare(b.created_at || '') || String(a.id).localeCompare(String(b.id)));
}

async function exportRekapLembagaXLSX() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  if (typeof XLSX === 'undefined') {
    return showToast('Library Excel (XLSX) belum termuat.', 'error');
  }

  const btn = document.getElementById('btn-export-lembaga-xlsx');
  if (btn) { btn.disabled = true; btn.textContent = 'Menyiapkan Excel...'; }

  try {
    const mode = document.getElementById('recap-period-mode')?.value || 'MONTH';
    const monthVal = document.getElementById('recap-month')?.value || getLocalDateString().substring(0, 7);

    const txList = await fetchExportNotes('OUT', mode === 'MONTH' ? monthVal : '');
    if (txList.length === 0) {
      return showToast('Tidak ada transaksi keluar pada periode ini.', 'error');
    }

    // Kelompokkan nota berdasarkan Lembaga / Customer
    const groups = new Map();
    txList.forEach(tx => {
      const name = tx.partners?.name || 'UMUM';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(tx);
    });

    const wb = XLSX.utils.book_new();
    const usedSheetNames = new Set(['RINGKASAN']);
    const summaryRows = [
      ['REKAP PESANAN LEMBAGA', mode === 'MONTH' ? `Periode: ${monthVal}` : 'Periode: Semua'],
      [],
      ['No.', 'Nama Lembaga / Customer', 'Jumlah Nota', 'Total Omzet (Rp)', 'Total HPP (Rp)', 'Laba Kotor (Rp)', 'Total Ongkir (Rp)', 'Laba Bersih (Rp)']
    ];

    const detailSheets = [];
    let grandOmzet = 0, grandHpp = 0, grandOngkir = 0, grandNota = 0;

    Array.from(groups.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .forEach(([lembagaName, txs], idxLembaga) => {
        const aoa = [];
        let sumOmzet = 0, sumHpp = 0, sumOngkir = 0;

        txs.forEach(tx => {
          // Tentukan tanggal pembayaran otomatis dari status piutang / cicilan
          const pays = [...(tx.transaction_payments || [])].sort((a, b) => (a.payment_date || '').localeCompare(b.payment_date || ''));
          let tglBayar = '';
          if (tx.payment_status === 'PAID') {
            const lastPayDate = pays.length > 0 ? pays[pays.length - 1].payment_date : tx.transaction_date;
            tglBayar = formatTanggalIndo(lastPayDate);
          } else if (tx.payment_status === 'PARTIAL' && pays.length > 0) {
            tglBayar = `Sebagian (${formatTanggalIndo(pays[pays.length - 1].payment_date)})`;
          }

          aoa.push(['Tanggal pemesanan', ':', '', '', '', 'PIC:', '', '']);
          aoa.push(['Tanggal pengiriman', ':', formatTanggalIndo(tx.transaction_date), '', '', 'No. Bukti:', tx.reference_no || '', '']);
          aoa.push(['Tanggal pembayaran', ':', tglBayar, '', '', '', '', '']);
          aoa.push([]);
          aoa.push(['No.', 'Nama Barang', 'Vol', 'Satuan', 'Harga Jual', 'Jumlah Jual', 'Harga HPP', 'Jumlah HPP']);

          let notaJual = 0;
          let notaHpp = 0;

          (tx.transaction_items || []).forEach((d, idx) => {
            const item = d.items || {};
            const vol = Number(d.input_qty) || Math.abs(Number(d.base_qty) || 0);
            const satuan = d.input_unit || item.base_unit || 'PCS';
            const jumlahJual = Math.round(Number(d.subtotal) || 0);
            const hargaJual = vol > 0 ? Math.round(jumlahJual / vol) : 0;

            const unitCostBase = historicalCost(d);
            const baseQty = Math.abs(Number(d.base_qty) || (vol * (Number(d.conversion_factor) || 1)));
            const jumlahHpp = Math.round(baseQty * unitCostBase);
            const hargaHpp = vol > 0 ? Math.round(jumlahHpp / vol) : 0;

            notaJual += jumlahJual;
            notaHpp += jumlahHpp;

            aoa.push([idx + 1, item.name || '-', vol, satuan, hargaJual, jumlahJual, hargaHpp, jumlahHpp]);
          });

          const labaKotor = notaJual - notaHpp;
          const ongkir = Math.round(Number(tx.shipping_cost) || 0);
          const ongkirLabel = (tx.shipping_note || '').trim() || 'GRAB';
          const labaBersih = labaKotor - ongkir;

          sumOmzet += notaJual;
          sumHpp += notaHpp;
          sumOngkir += ongkir;

          aoa.push(['', 'JUMLAH', '', '', '', notaJual, '', notaHpp]);
          aoa.push(['', '', '', '', '', '', 'Laba Kotor', labaKotor]);
          aoa.push(['', '', '', '', '', '', ongkirLabel, ongkir]);
          aoa.push(['', '', '', '', '', '', 'Laba Bersih', labaBersih]);
          aoa.push([]);
          aoa.push([]);
        });

        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!cols'] = [
          { wch: 20 }, { wch: 36 }, { wch: 18 }, { wch: 10 },
          { wch: 14 }, { wch: 16 }, { wch: 14 }, { wch: 16 }
        ];
        // Format ribuan pada seluruh sel angka di kolom E..H
        Object.keys(ws).forEach(addr => {
          if (addr.startsWith('!')) return;
          const col = addr.replace(/\d+/g, '');
          if (['E', 'F', 'G', 'H'].includes(col) && typeof ws[addr].v === 'number') {
            ws[addr].z = '#,##0';
          }
        });

        const sheetName = sanitizeSheetName(lembagaName, usedSheetNames);
        detailSheets.push({ sheetName, ws });

        const sumKotor = sumOmzet - sumHpp;
        const sumBersih = sumKotor - sumOngkir;
        grandOmzet += sumOmzet;
        grandHpp += sumHpp;
        grandOngkir += sumOngkir;
        grandNota += txs.length;

        summaryRows.push([idxLembaga + 1, lembagaName, txs.length, sumOmzet, sumHpp, sumKotor, sumOngkir, sumBersih]);
      });

    const grandKotor = grandOmzet - grandHpp;
    summaryRows.push(['', 'TOTAL KESELURUHAN', grandNota, grandOmzet, grandHpp, grandKotor, grandOngkir, grandKotor - grandOngkir]);

    const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
    wsSummary['!cols'] = [
      { wch: 6 }, { wch: 32 }, { wch: 13 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }, { wch: 18 }
    ];
    Object.keys(wsSummary).forEach(addr => {
      if (addr.startsWith('!')) return;
      const col = addr.replace(/\d+/g, '');
      if (['D', 'E', 'F', 'G', 'H'].includes(col) && typeof wsSummary[addr].v === 'number') {
        wsSummary[addr].z = '#,##0';
      }
    });

    XLSX.utils.book_append_sheet(wb, wsSummary, 'RINGKASAN');
    detailSheets.forEach(s => XLSX.utils.book_append_sheet(wb, s.ws, s.sheetName));

    const label = mode === 'MONTH' ? monthVal : 'Semua_Periode';
    XLSX.writeFile(wb, `Rekap_Pesanan_Lembaga_${label}.xlsx`);
    showToast(`Berhasil export ${detailSheets.length} sheet lembaga!`);
  } catch (err) {
    showToast('Gagal export Excel: ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '↓ Export Rekap Lembaga (.xlsx)'; }
  }
}

// Sinkronkan ongkir saat draf atau jenis transaksi berubah.
if (typeof resetCart === 'function') {
  const _origResetCartShip = resetCart;
  resetCart = function () {
    _origResetCartShip();
    const costEl = document.getElementById('tx-shipping-cost');
    const noteEl = document.getElementById('tx-shipping-note');
    if (costEl) costEl.value = '0';
    if (noteEl) noteEl.value = '';
    recalcGrandTotal();
  };
}

if (typeof onTxTypeChange === 'function') {
  const _origOnTxTypeShip = onTxTypeChange;
  onTxTypeChange = function () {
    _origOnTxTypeShip();
    toggleShippingFormBox();
  };
}

// ==========================================
// 21. EXPORT REKAP NOTA PEMBELIAN (.XLSX) — AUTO MERGE TANGGAL & TOKO
// ==========================================
function formatTanggalIndoPad(isoStr) {
  if (!isoStr) return '';
  const parts = String(isoStr).substring(0, 10).split('-');
  if (parts.length !== 3) return isoStr;
  const bulan = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
  const mIdx = parseInt(parts[1], 10) - 1;
  return `${String(parts[2]).padStart(2, '0')} ${bulan[mIdx] || parts[1]} ${parts[0]}`;
}

function injectNotaBeliExportBtn() {
  const recapTab = document.getElementById('tab-recap');
  if (!recapTab || document.getElementById('btn-export-nota-beli-xlsx')) return;

  const btn = document.createElement('button');
  btn.id = 'btn-export-nota-beli-xlsx';
  btn.type = 'button';
  btn.onclick = exportRekapNotaBeliXLSX;
  btn.className = 'border border-swiss-ink bg-white text-swiss-ink px-3 py-2 text-xs font-mono font-semibold hover:bg-neutral-100 transition-colors';
  btn.textContent = '↓ Export Rekap Nota Beli (.xlsx)';

  const anchor = document.getElementById('btn-export-lembaga-xlsx')
    || recapTab.querySelector('button[onclick*="exportRecapCSV"]');
  if (anchor && anchor.parentNode) {
    anchor.parentNode.insertBefore(btn, anchor.nextSibling);
  } else {
    recapTab.firstElementChild?.appendChild(btn);
  }
}

async function exportRekapNotaBeliXLSX() {
  if (!canViewPrices()) return showToast('Anda tidak memiliki izin ekspor nilai transaksi.', 'error');
  if (typeof XLSX === 'undefined') {
    return showToast('Library Excel (XLSX) belum termuat.', 'error');
  }

  const btn = document.getElementById('btn-export-nota-beli-xlsx');
  if (btn) { btn.disabled = true; btn.textContent = 'Menyiapkan Excel...'; }

  try {
    const mode = document.getElementById('recap-period-mode')?.value || 'MONTH';
    const monthVal = document.getElementById('recap-month')?.value || getLocalDateString().substring(0, 7);

    const txList = (await fetchExportNotes('IN', mode === 'MONTH' ? monthVal : ''))
      .sort((a, b) => {
        const dCmp = (a.transaction_date || '').localeCompare(b.transaction_date || '');
        if (dCmp !== 0) return dCmp;
        const pA = (a.partners?.name || 'ZZZ').toLowerCase();
        const pB = (b.partners?.name || 'ZZZ').toLowerCase();
        if (pA !== pB) return pA.localeCompare(pB);
        return (a.created_at || '').localeCompare(b.created_at || '');
      });

    if (txList.length === 0) {
      return showToast('Tidak ada transaksi pembelian (STOK MASUK) pada periode ini.', 'error');
    }

    const tahunLabel = mode === 'MONTH' && monthVal ? monthVal.split('-')[0] : new Date().getFullYear();
    const titleText = `REKAP NOTA ${tahunLabel} (ATK)`;

    const aoa = [
      [titleText],
      ['Tanggal', 'Nama Barang', 'Volume', 'Satuan', 'Harga', 'Jumlah', 'TOKO', 'No. Bukti',
        'Subtotal Barang', 'Ongkir', 'Keterangan Ongkir', 'Total Akhir']
    ];

    let totalGoods = 0, totalShipping = 0;
    const flatRows = [];

    txList.forEach(tx => {
      const tglLabel = formatTanggalIndoPad(tx.transaction_date);
      const tokoName = (tx.partners?.name || '').trim() || '-';

      const subtotal = tx.transaction_items.reduce((sum, d) => sum + Number(d.subtotal || 0), 0);
      const shipping = Number(tx.shipping_cost) || 0;
      totalGoods += subtotal;
      totalShipping += shipping;
      tx.transaction_items.forEach((d, index) => {
        const item = d.items || {};
        const vol = Number(d.input_qty) || Math.abs(Number(d.base_qty) || 0);
        const satuan = String(d.input_unit || item.base_unit || 'pcs').toLowerCase();
        const jumlah = Number(d.subtotal) || 0;
        const harga = vol > 0 ? Math.round(jumlah / vol) : 0;

        flatRows.push({ tgl: tglLabel, toko: tokoName });
        // Biaya per nota hanya muncul satu kali, bukan pada setiap baris barang.
        const totals = index === 0 ? [subtotal, shipping, tx.shipping_note || '', subtotal + shipping] : [];
        aoa.push([tglLabel, item.name || '-', vol, satuan, harga, jumlah, tokoName, tx.reference_no, ...totals]);
      });
    });

    aoa.push(['', 'TOTAL PEMBELIAN', '', '', '', totalGoods, '', '', totalGoods, totalShipping, '', totalGoods + totalShipping]);

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [
      { wch: 18 }, // Tanggal
      { wch: 38 }, // Nama Barang
      { wch: 10 }, // Volume
      { wch: 10 }, // Satuan
      { wch: 16 }, // Harga
      { wch: 18 }, // Jumlah
      { wch: 24 }, { wch: 20 }, { wch: 20 }, { wch: 16 }, { wch: 30 }, { wch: 20 }
    ];

    // Auto-merge judul (A1:L1), kolom Tanggal (A), dan kolom TOKO (G) yang berurutan sama
    const merges = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 11 } }];
    const startRow = 2; // Data dimulai di index 2 (baris 3 Excel)

    const addColumnMerges = (colIdx, key) => {
      let runStart = 0;
      for (let i = 1; i <= flatRows.length; i++) {
        const same = i < flatRows.length
          && flatRows[i][key] === flatRows[runStart][key]
          && flatRows[runStart][key] !== ''
          && flatRows[runStart][key] !== '-';
        if (!same) {
          if (i - 1 > runStart) {
            merges.push({
              s: { r: startRow + runStart, c: colIdx },
              e: { r: startRow + i - 1, c: colIdx }
            });
          }
          runStart = i;
        }
      }
    };

    addColumnMerges(0, 'tgl');
    addColumnMerges(6, 'toko');
    ws['!merges'] = merges;

    Object.keys(ws).forEach(addr => {
      if (addr.startsWith('!')) return;
      const col = addr.replace(/\d+/g, '');
      if (['E', 'F', 'I', 'J', 'L'].includes(col) && typeof ws[addr].v === 'number') {
        ws[addr].z = Number.isInteger(ws[addr].v) ? '"Rp "#,##0' : '"Rp "#,##0.00';
      }
    });

    const wb = XLSX.utils.book_new();
    const sheetLabel = mode === 'MONTH' && monthVal ? `REKAP_${monthVal}` : `REKAP_${tahunLabel}`;
    XLSX.utils.book_append_sheet(wb, ws, sheetLabel.substring(0, 31));

    const fileSuffix = mode === 'MONTH' && monthVal ? monthVal : 'Semua_Periode';
    XLSX.writeFile(wb, `Rekap_Nota_Pembelian_${fileSuffix}.xlsx`);
    showToast(`Berhasil export ${flatRows.length} baris rekap pembelian!`);
  } catch (err) {
    showToast('Gagal export rekap pembelian: ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '↓ Export Rekap Nota Beli (.xlsx)'; }
  }
}

// ==========================================
// 22. EDIT TRANSAKSI LANGSUNG (TANPA HAPUS & INPUT ULANG)
// ==========================================
window._editingTxId = null;
window._editingTxOrig = null;
window._editingTxUpdatedAt = null;

function canEditTransaction() {
  // 1. Kunci per Klien (Control Plane) — wajib aktifkan flag 'supply_edit_transaksi'
  const feats = state?.company?.features;
  if (feats && feats.supply_edit_transaksi !== true) {
    return false;
  }
  if (typeof supplyHasFeature === 'function' && !supplyHasFeature('supply_edit_transaksi')) {
    return false;
  }
  if (isCompanyAdmin()) return true;
  if (state.profile?.is_active !== false && state.profile?.can_edit_tx === true) return true;
  return false;
}

function ensureEditTxBanner() {
  let banner = document.getElementById('tx-edit-banner');
  if (banner) return banner;

  const tabTx = document.getElementById('tab-transactions');
  const firstGrid = document.getElementById('tx-type')?.closest('.grid');
  if (!tabTx || !firstGrid || !firstGrid.parentNode) return null;

  banner = document.createElement('div');
  banner.id = 'tx-edit-banner';
  banner.className = 'hidden flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 mb-4 border-2 border-amber-500 bg-amber-50 text-amber-900 rounded-lg font-mono text-xs';
  banner.innerHTML = `
    <div>
      <span class="px-1.5 py-0.5 bg-amber-500 text-white text-[10px] font-bold uppercase mr-1.5">MODE EDIT</span>
      <span id="tx-edit-banner-text" class="font-semibold">Sedang mengedit transaksi...</span>
    </div>
    <button type="button" onclick="cancelEditTransaction()" class="border border-amber-700 bg-white text-amber-900 px-3 py-1 text-[11px] font-bold hover:bg-amber-100 self-start sm:self-auto">
      ✕ Batal Edit
    </button>
  `;
  firstGrid.parentNode.insertBefore(banner, firstGrid);
  return banner;
}

function syncAllCartSearchInputs() {
  document.querySelectorAll('.cart-row').forEach(row => {
    const sel = row.querySelector('select.cart-item');
    const ssInput = row.querySelector('.ss-input');
    if (sel && ssInput) {
      const chosen = sel.options[sel.selectedIndex];
      ssInput.value = (chosen && chosen.value) ? chosen.textContent.trim() : '';
    }
  });
}

let editRequest = 0;

async function startEditTransaction(txId) {
  if (!userCanAccessTab('transactions')) return;
  if (!canEditTransaction()) {
    return showToast('Anda tidak memiliki izin mengedit transaksi.', 'error');
  }

  const companyId = requireCompanyId();
  if (!companyId) return;
  const request = ++editRequest;
  showToast('Memuat rincian nota untuk diedit...');
  // Baca versi, header, dan rincian dari snapshot PostgreSQL yang sama.
  const { data: tx, error } = await db.from('transactions')
    .select('id, updated_at, reference_no, transaction_date, type, partner_id, notes, receipt_url, payment_status, paid_amount, due_date, shipping_cost, shipping_note, transaction_items(item_id, input_qty, input_unit, conversion_factor, base_qty, subtotal)')
    .eq('company_id', companyId)
    .eq('transaction_items.company_id', companyId)
    .eq('id', txId)
    .order('created_at', { referencedTable: 'transaction_items', ascending: true })
    .single();
  if (companyId !== getActiveCompanyId() || request !== editRequest) return;
  if (error || !tx) return showToast('Gagal memuat rincian nota: ' + (error?.message || 'Nota tidak ditemukan.'), 'error');
  if (tx.type === 'ADJUSTMENT' && !userCanAccessTab('stockopname')) {
    return showToast('Anda tidak memiliki akses Stock Opname.', 'error');
  }
  if (!tx.updated_at) return showToast('Versi nota tidak tersedia. Muat ulang riwayat sebelum mengedit.', 'error');
  const details = tx.transaction_items;
  document.dispatchEvent(new Event('tx-draft-reset'));
  window._editingTxId = txId;
  window._editingTxOrig = tx;
  window._editingTxUpdatedAt = tx.updated_at;

  // Isi header transaksi
  document.getElementById('tx-type').value = tx.type || 'IN';
  onTxTypeChange();
  document.getElementById('tx-date').value = (tx.transaction_date || '').substring(0, 10);
  document.getElementById('tx-ref').value = tx.reference_no || '';
  document.getElementById('tx-partner').value = tx.partner_id || '';
  document.getElementById('tx-notes').value = tx.notes || '';
  document.getElementById('tx-receipt-file').value = '';

  // Isi field Piutang & Ongkir jika transaksi KELUAR
  if (typeof injectARFormControls === 'function') injectARFormControls();
  if (typeof injectShippingControls === 'function') injectShippingControls();

  setPaymentFields(tx);

  const shipCostEl = document.getElementById('tx-shipping-cost');
  const shipNoteEl = document.getElementById('tx-shipping-note');
  if (shipCostEl) shipCostEl.value = Number(tx.shipping_cost) || 0;
  if (shipNoteEl) shipNoteEl.value = tx.shipping_note || '';

  if (typeof toggleARFormBox === 'function') toggleARFormBox();
  if (typeof toggleShippingFormBox === 'function') toggleShippingFormBox();

  // Isi ulang seluruh baris keranjang barang
  const container = document.getElementById('cart-rows');
  container.innerHTML = '';

  if (!details || details.length === 0) {
    addCartRow();
  } else {
    details.forEach((d, index) => {
      addCartRow();
      const row = container.lastElementChild;
      if (!row) return;

      row.dataset.editDetail = '1';
      row.dataset.detailIndex = String(index);
      const sel = row.querySelector('select.cart-item');
      sel.value = d.item_id || '';
      row.dataset.priceItemId = sel.value;
      row.dataset.historicalUnit = d.input_unit || 'PCS';
      row.dataset.historicalFactor = String(Number(d.conversion_factor) || 1);
      onCartItemChange(row.id);

      const qtyInput = row.querySelector('.cart-qty');
      qtyInput.value = historicalQuantity(d, tx.type);

      row.querySelector('.cart-subtotal').value = d.subtotal ?? 0;
      selectHistoricalUnit(row);
      recalcRow(row.id, false);
    });
  }

  recalcGrandTotal();
  setTimeout(syncAllCartSearchInputs, 260);

  // Tampilkan banner Mode Edit & ubah teks tombol simpan
  const banner = ensureEditTxBanner();
  if (banner) {
    document.getElementById('tx-edit-banner-text').textContent =
      `Mengedit nota ${tx.reference_no} (${(tx.transaction_date || '').substring(0, 10)}) — foto nota lama & cicilan tetap aman.`;
    banner.classList.remove('hidden');
  }
  const saveBtn = document.getElementById('btn-save-tx');
  if (saveBtn) saveBtn.textContent = 'Simpan Perubahan Nota';

  document.getElementById('tab-transactions')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelEditTransaction() {
  editRequest++;
  window._editingTxId = null;
  window._editingTxOrig = null;
  window._editingTxUpdatedAt = null;

  document.getElementById('tx-edit-banner')?.classList.add('hidden');
  const saveBtn = document.getElementById('btn-save-tx');
  if (saveBtn) saveBtn.textContent = 'Simpan Transaksi';

  document.getElementById('tx-date').value = getLocalDateString();
  resetCart();
  onTxTypeChange();
}

async function updateExistingTransaction(txId) {
  if (!canEditTransaction()) {
    return showToast('Anda tidak memiliki izin mengedit transaksi.', 'error');
  }

  if (!txId || window._editingTxId !== txId) return;
  return submitTransaction(txId);
}

// ==========================================
// 23. REFERENSI HARGA JUAL TERAKHIR DI MODAL EDIT BARANG
// ==========================================
function findItemModalAndSellInput() {
  const modal = document.getElementById('item-modal')
    || document.getElementById('modal-item')
    || Array.from(document.querySelectorAll('.fixed')).find(el => /HARGA\s*&\s*KALKULATOR MARGIN/i.test(el.textContent));
  if (!modal) return { modal: null, sellInput: null, anchor: null };

  let sellInput = modal.querySelector('#item-default-sell-price, #item-sell-price');
  if (!sellInput) {
    const lbl = Array.from(modal.querySelectorAll('label')).find(l => /harga jual standar/i.test(l.textContent));
    if (lbl) sellInput = lbl.parentElement?.querySelector('input');
  }
  const anchor = sellInput ? sellInput.closest('.grid') : null;
  return { modal, sellInput, anchor };
}

function ensureItemPriceRefBox() {
  const { anchor } = findItemModalAndSellInput();
  if (!anchor || !anchor.parentNode) return null;

  let box = document.getElementById('item-sell-price-ref-box');
  if (!box) {
    box = document.createElement('div');
    box.id = 'item-sell-price-ref-box';
    box.className = 'hidden mt-3 p-3 rounded-lg border border-neutral-200 bg-neutral-50 text-xs';
    anchor.parentNode.insertBefore(box, anchor.nextSibling);
  }
  return box;
}

let referenceRequest = 0;
function applyRefSellPrice(priceVal) {
  const { sellInput } = findItemModalAndSellInput();
  if (!sellInput) return;
  sellInput.value = Math.round(Number(priceVal) || 0);
  sellInput.dispatchEvent(new Event('input', { bubbles: true }));
  sellInput.dispatchEvent(new Event('change', { bubbles: true }));
  showToast(`Harga jual diisi ${formatRupiah(priceVal)}`);
};

async function loadItemSellPriceHistory(itemId) {
  if (document.getElementById('item-id').value !== (itemId || '')) return;
  const request = ++referenceRequest;
  const generation = itemModalGeneration;
  const active = () => request === referenceRequest && generation === itemModalGeneration &&
    document.getElementById('item-id').value === itemId && canViewPrices() &&
    !document.getElementById('modal-item').classList.contains('hidden');
  const box = ensureItemPriceRefBox();
  if (!box) return;
  box.replaceChildren();
  if (!itemId || !active()) {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="font-mono text-[10px] uppercase tracking-wider text-neutral-500">
      Memuat referensi harga jual dari nota sebelumnya...
    </div>
  `;

  try {
    const { data, error } = await companyRead('transaction_items', 'input_qty, input_unit, conversion_factor, base_qty, unit_price, subtotal, created_at, transactions!inner(reference_no, transaction_date, type, partners(name))')
      .eq('item_id', itemId)
      .eq('transactions.type', 'OUT')
      .order('created_at', { ascending: false })
      .limit(15);

    if (!active()) return;
    if (error) throw error;

    const itemObj = (state.items || []).find(i => i.id === itemId);
    const baseUnit = itemObj?.base_unit || 'PCS';

    const rows = (data || [])
      .sort((a, b) => {
        const dA = a.transactions?.transaction_date || '';
        const dB = b.transactions?.transaction_date || '';
        if (dA !== dB) return dB.localeCompare(dA);
        return (b.created_at || '').localeCompare(a.created_at || '');
      })
      .slice(0, 5);

    if (rows.length === 0) {
      box.innerHTML = `
        <div class="font-mono text-[10px] uppercase tracking-wider text-neutral-500 mb-1">
          Referensi Harga Jual Nota Sebelumnya
        </div>
        <div class="text-[11px] text-neutral-500 italic">
          Belum ada riwayat transaksi penjualan (Stok Keluar) untuk barang ini.
        </div>
      `;
      return;
    }

    const listHtml = rows.map(r => {
      const tx = r.transactions || {};
      const tgl = (tx.transaction_date || '').substring(0, 10);
      const partner = tx.partners?.name || 'Umum';
      const qty = Number(r.input_qty) || Math.abs(Number(r.base_qty) || 1);
      const unit = r.input_unit || baseUnit;
      const factor = Number(r.conversion_factor) || 1;
      const subtotal = Number(r.subtotal) || 0;
      const pricePerInputUnit = qty > 0 ? Math.round(subtotal / qty) : Math.round(Number(r.unit_price) || 0);
      const pricePerBase = Math.round(
        Number(r.unit_price) > 0
          ? Number(r.unit_price)
          : (Math.abs(Number(r.base_qty)) > 0 ? subtotal / Math.abs(Number(r.base_qty)) : pricePerInputUnit / factor)
      );

      const unitNote = factor > 1
        ? `<span class="text-neutral-500">(${formatRupiah(pricePerInputUnit)}/${escapeHtml(unit)})</span>`
        : '';

      return `
        <div class="flex items-center justify-between gap-2 py-1.5 border-t border-neutral-200 first:border-t-0">
          <div class="min-w-0">
            <div class="font-medium text-neutral-800 truncate">${escapeHtml(partner)}</div>
            <div class="font-mono text-[10px] text-neutral-500">${escapeHtml(tgl)} • ${escapeHtml(tx.reference_no || '-')}</div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <div class="text-right font-mono">
              <div class="font-bold text-neutral-900">${formatRupiah(pricePerBase)}<span class="font-normal text-[10px] text-neutral-500">/${escapeHtml(baseUnit)}</span></div>
              ${unitNote ? `<div class="text-[10px]">${unitNote}</div>` : ''}
            </div>
            <button type="button" data-ref-price="${pricePerBase}" class="px-2 py-1 text-[10px] font-mono font-semibold border border-neutral-800 bg-white hover:bg-neutral-900 hover:text-white rounded transition-colors">
              Pakai
            </button>
          </div>
        </div>
      `;
    }).join('');

    box.innerHTML = `
      <div class="flex items-center justify-between mb-1.5">
        <span class="font-mono text-[10px] uppercase tracking-wider font-semibold text-neutral-600">
          Referensi Harga Jual Terakhir (Nota Keluar)
        </span>
        <span class="font-mono text-[10px] text-neutral-400">5 terakhir</span>
      </div>
      <div>${listHtml}</div>
    `;
    box.querySelectorAll('[data-ref-price]').forEach(button => {
      button.addEventListener('click', () => {
        if (active() && button.isConnected) applyRefSellPrice(button.dataset.refPrice);
      });
    });
  } catch (err) {
    if (!active()) return;
    box.innerHTML = `
      <div class="font-mono text-[10px] text-red-600">
        Gagal memuat referensi harga: ${escapeHtml(err.message)}
      </div>
    `;
  }
}

// ==========================================
// 24. AUTO-RECALL HARGA KHUSUS PER CUSTOMER (DARI NOTA KELUAR TERAKHIR)
// ==========================================
window._partnerLastPrices = Object.create(null);
window._partnerPricePromises = Object.create(null);
let partnerPriceSequence = 0;
let partnerLoadSequence = 0;

function partnerCacheKey(partnerId) {
  return JSON.stringify([getActiveCompanyId(), partnerId]);
}

function invalidatePartnerPrices(...ids) {
  for (const id of ids) {
    if (!id) continue;
    const key = partnerCacheKey(id);
    delete window._partnerLastPrices[key];
    delete window._partnerPricePromises[key];
    if (document.getElementById('tx-partner').value === id) partnerPriceSequence++;
  }
}

function loadPartnerLastPrices(partnerId, forceRefresh = false) {
  if (!partnerId || !getActiveCompanyId()) return Promise.resolve({});
  const key = partnerCacheKey(partnerId);
  const pending = window._partnerPricePromises;
  if (forceRefresh) invalidatePartnerPrices(partnerId);
  if (pending[key]) return pending[key].promise;
  if (window._partnerLastPrices[key]) return Promise.resolve(window._partnerLastPrices[key]);

  const sequence = ++partnerLoadSequence;
  const current = () => pending === window._partnerPricePromises && pending[key]?.sequence === sequence &&
    key === partnerCacheKey(partnerId);
  const promise = fetchPartnerPrices(partnerId).then(map => {
    if (!current()) return null;
    if (map) window._partnerLastPrices[key] = map;
    return map;
  }).finally(() => {
    if (current()) delete pending[key];
  });
  pending[key] = { sequence, promise };
  return promise;
}

async function fetchPartnerPrices(partnerId, itemIds = null) {
  try {
    const data = await fetchAllPaged(() => {
      const query = companyRead('transaction_items',
        'item_id, unit_price, base_qty, subtotal, created_at, transactions!inner(transaction_date)')
        .eq('transactions.partner_id', partnerId)
        .eq('transactions.type', 'OUT')
        .order('created_at', { ascending: false });
      return itemIds ? query.in('item_id', itemIds) : query;
    });

    // Urutkan berdasarkan tanggal nota terbaru, lalu created_at terbaru
    const sorted = (data || []).sort((a, b) => {
      const dA = a.transactions?.transaction_date || '';
      const dB = b.transactions?.transaction_date || '';
      if (dA !== dB) return dB.localeCompare(dA);
      return (b.created_at || '').localeCompare(a.created_at || '');
    });

    const priceMap = {};
    for (const r of sorted) {
      if (!r.item_id || priceMap[r.item_id]) continue;
      const baseQty = Math.abs(Number(r.base_qty) || 0);
      const unitPrice = Number(r.unit_price) > 0
        ? Number(r.unit_price)
        : (baseQty > 0 ? (Number(r.subtotal) || 0) / baseQty : 0);

      if (unitPrice > 0) {
        priceMap[r.item_id] = {
          unitPrice,
          date: (r.transactions?.transaction_date || '').substring(0, 10)
        };
      }
    }

    return priceMap;
  } catch (err) {
    console.warn('[AutoPrice] Gagal memuat harga terakhir partner:', err.message);
    return null;
  }
}

function setRowPriceHint(row, text) {
  const subtotalInput = row.querySelector('.cart-subtotal');
  if (!subtotalInput || !subtotalInput.parentNode) return;

  let hint = row.querySelector('.partner-price-hint');
  if (!text) {
    if (hint) hint.remove();
    return;
  }
  if (!hint) {
    hint = document.createElement('div');
    hint.className = 'partner-price-hint font-mono text-[10px] text-amber-700 mt-0.5';
    subtotalInput.parentNode.appendChild(hint);
  }
  hint.textContent = text;
}

function clearPartnerPrice(row) {
  row.dataset.priceVersion = String(Number(row.dataset.priceVersion || 0) + 1);
  setRowPriceHint(row, '');
}

document.getElementById('cart-rows').addEventListener('input', event => {
  if (!event.target.classList.contains('cart-subtotal')) return;
  const row = event.target.closest('.cart-row');
  row.dataset.manualPrice = '1';
  clearPartnerPrice(row);
});

function canRecallPrice(partnerId, sequence) {
  return canViewPrices() && partnerId && sequence === partnerPriceSequence &&
    document.getElementById('tx-type').value === 'OUT' &&
    document.getElementById('tx-partner').value === partnerId;
}

function refreshPartnerPrices() {
  partnerPriceSequence++;
  const rows = document.querySelectorAll('#cart-rows .cart-row');
  for (const row of rows) {
    clearPartnerPrice(row);
    if (!historicalLine(row)) autoFillRowPrice(row.id);
  }
  recalcGrandTotal();
  return Promise.all(Array.from(rows, recallRowPrice));
}

async function recallRowPrice(row) {
  const sequence = partnerPriceSequence;
  const partnerId = document.getElementById('tx-partner').value;
  if (!canRecallPrice(partnerId, sequence) || row.dataset.manualPrice === '1' || historicalLine(row)) return true;
  const itemId = row.querySelector('.cart-item').value;
  const unit = row.querySelector('.cart-unit').value;
  const version = String(Number(row.dataset.priceVersion || 0) + 1);
  row.dataset.priceVersion = version;
  if (!itemId) return true;
  if (contractPrice(itemId, partnerId, unit.split('|')[1]) === null) {
    const map = window._partnerLastPrices[partnerCacheKey(partnerId)] || await loadPartnerLastPrices(partnerId);
    if (!map) return false;
  }
  if (!canRecallPrice(partnerId, sequence) || !row.isConnected ||
      row.dataset.priceVersion !== version || row.querySelector('.cart-item').value !== itemId ||
      row.querySelector('.cart-unit').value !== unit) return false;
  autoFillRowPrice(row.id);
  recalcGrandTotal();
  return true;
}

// ==========================================
// 25. SALIN NOTA MASUK KE DRAFT STOK KELUAR (BISA GABUNG MULTI-TOKO & EDIT)
// ==========================================
async function appendInTxToOutCart(txId, button) {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    await copyInTransaction(txId);
  } catch (err) {
    showToast('Gagal menyalin nota: ' + err.message, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function copyInTransaction(txId) {
  if (window._editingTxId) {
    return showToast('Batalkan atau simpan Mode Edit dulu sebelum menyalin nota.', 'error');
  }

  const tx = (state.transactions || []).find(t => t.id === txId);
  if (tx?.type !== 'IN') return showToast('Nota masuk tidak ditemukan.', 'error');

  showToast(`Menyalin barang dari ${tx.reference_no}...`);

  // Hemat egress: ambil kolom rincian yang diperlukan saja
  const details = await fetchAllPaged(() => companyRead('transaction_items', 'item_id, input_qty, input_unit, conversion_factor, base_qty')
    .eq('transaction_id', txId).order('created_at'));

  if (window._editingTxId) return showToast('Penyalinan dibatalkan karena Mode Edit aktif.', 'error');
  if (!details || details.length === 0) return showToast('Nota ini tidak memiliki rincian barang.', 'error');

  const typeEl = document.getElementById('tx-type');
  const container = document.getElementById('cart-rows');

  // Jika form belum di mode KELUAR, pindah ke KELUAR dan bersihkan keranjang lama
  if (typeEl && typeEl.value !== 'OUT') {
    if (cartHasContent() && !confirm('Ganti ke Stok Keluar dan ganti isi keranjang dengan barang dari nota ini?')) return;
    resetCart();
    container.replaceChildren();
    document.getElementById('tx-partner').value = '';
    document.getElementById('tx-date').value = getLocalDateString();
    typeEl.value = 'OUT';
    onTxTypeChange();
    toggleARFormBox();
  } else if (container) {
    // Jika sudah di mode KELUAR (gabung beberapa toko), hapus baris kosong saja
    container.querySelectorAll('.cart-row').forEach(r => {
      const sel = r.querySelector('select.cart-item');
      if (!sel?.value && !r.dataset.missingItem && !r.dataset.ocrFile) r.remove();
    });
  }

  let missing = 0;
  details.forEach(d => {
    addCartRow();
    const row = container.lastElementChild;
    if (!row) return;

    const sel = row.querySelector('select.cart-item');
    sel.value = d.item_id || '';
    if (!sel.value || !state.items.some(item => item.id === d.item_id)) {
      missing++;
      markMissingItem(row);
      row.querySelector('.cart-qty').value = historicalQuantity(d, tx.type);
      return;
    }
    onCartItemChange(row.id);

    const qtyInput = row.querySelector('.cart-qty');
    const qtyVal = historicalQuantity(d, tx.type);
    if (qtyInput) qtyInput.value = qtyVal;

    const unitSel = row.querySelector('.cart-unit');
    const factor = Number(d.conversion_factor) || 1;
    const unitName = d.input_unit || 'PCS';
    const targetVal = `${factor}|${unitName}`;
    if (unitSel) {
      if (!Array.from(unitSel.options).some(o => o.value === targetVal)) {
        const opt = document.createElement('option');
        opt.value = targetVal;
        opt.textContent = `${unitName} (x${factor})`;
        unitSel.appendChild(opt);
      }
      unitSel.value = targetVal;
    }

    recalcRow(row.id);
    recallRowPrice(row);
  });
  recalcGrandTotal();

  // Sinkronkan teks kotak pencarian barang di tiap baris
  setTimeout(() => {
    if (typeof syncAllCartSearchInputs === 'function') {
      syncAllCartSearchInputs();
    } else {
      document.querySelectorAll('.cart-row').forEach(row => {
        const sel = row.querySelector('select.cart-item');
        const ssInput = row.querySelector('.ss-input');
        if (sel && ssInput) {
          const chosen = sel.options[sel.selectedIndex];
          ssInput.value = (chosen && chosen.value) ? chosen.textContent.trim() : '';
        }
      });
    }
    if (typeof recalcGrandTotal === 'function') recalcGrandTotal();
  }, 200);

  showToast(missing
    ? `${details.length - missing} barang disalin, ${missing} barang tidak ditemukan di Master — periksa baris merah.`
    : `${details.length} barang dari ${tx.reference_no} disalin ke keranjang Keluar.`, missing ? 'error' : 'info');
  document.getElementById('tab-transactions')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Mulai aplikasi
checkSession();
