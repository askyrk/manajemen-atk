(() => {
  const button = document.getElementById('btn-scan-nota');
  const receipt = document.getElementById('tx-receipt-file');
  const cart = document.getElementById('cart-rows');
  const type = document.getElementById('tx-type');
  const label = button.textContent;
  let picking = false;
  let pending;

  function updateMode() {
    button.hidden = type.value !== 'IN' || Boolean(window._editingTxId);
    if (button.hidden) {
      picking = false;
      pending?.abort();
    }
  }
  document.addEventListener('tx-mode-change', updateMode);
  updateMode();

  function normalize(value) {
    return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  // Skor Dice untuk kata unik. Bila dua kandidat hampir sama, minta pilihan manual.
  function match(name, candidates) {
    const query = normalize(name);
    if (!query) return null;
    const compact = query.replaceAll(' ', '');
    const words = new Set(query.split(' '));
    let best, highest = 0, second = 0;
    for (const candidate of candidates) {
      const title = normalize(candidate.name);
      const sku = normalize(candidate.sku);
      const tokens = new Set(title.split(' '));
      let overlap = 0;
      for (const token of tokens) if (words.has(token)) overlap++;
      // Hindari memilih varian lain ketika kedua nama memiliki kata yang berbeda.
      let score = overlap === Math.min(words.size, tokens.size)
        ? 2 * overlap / (words.size + tokens.size) : 0;
      if (compact === title.replaceAll(' ', '')) score = 1;
      if (sku && (compact === sku.replaceAll(' ', '') ||
          (sku.length >= 4 && (' ' + query + ' ').includes(' ' + sku + ' ')))) score = 1.2;
      if (score > highest) {
        second = highest;
        highest = score;
        best = candidate;
      } else {
        second = Math.max(second, score);
      }
    }
    return highest >= 0.75 && highest - second >= 0.08 ? best : null;
  }

  function selectUnit(row, unit) {
    const units = row.querySelector('.cart-unit');
    const option = Array.from(units.options).find(o => normalize(o.value.split('|')[1]) === normalize(unit));
    if (option) units.value = option.value;
    recalcRow(row.id);
  }

  function appendItem(line) {
    const item = match(line.raw_name, state.items);
    addCartRow();
    const row = cart.lastElementChild;
    const select = row.querySelector('.cart-item');
    row.querySelector('.cart-qty').value = line.qty;
    if (item) {
      select.value = item.id;
      onCartItemChange(row.id);
      selectUnit(row, line.unit);
    } else {
      row.classList.remove('bg-neutral-50', 'border-swiss-line');
      row.classList.add('bg-amber-50', 'border-amber-300');
      const note = document.createElement('p');
      note.className = 'mt-1 text-xs text-amber-900';
      note.textContent = 'Nota: "' + line.raw_name + '" — pilih manual atau tambah di Master Barang';
      row.firstElementChild.appendChild(note);
      select.addEventListener('change', function resolve() {
        if (!select.value) return;
        selectUnit(row, line.unit);
        note.remove();
        row.classList.remove('bg-amber-50', 'border-amber-300');
        row.classList.add('bg-neutral-50', 'border-swiss-line');
        select.removeEventListener('change', resolve);
      });
    }
    row.querySelector('.cart-subtotal').value = line.subtotal || Math.round(line.qty * line.unit_price);
    return Boolean(item);
  }

  function applyReceipt(nota) {
    if (!nota.items?.length) return showToast('Tidak ada barang terbaca. Coba foto yang lebih jelas.', 'error');
    const date = nota.transaction_date;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().startsWith(date) && !date.startsWith('0000')) {
      document.getElementById('tx-date').value = date;
    }
    const partner = document.getElementById('tx-partner');
    const ids = new Set(Array.from(partner.options, option => option.value));
    const supplier = match(nota.partner_name, state.partners.filter(p => p.type === 'SUPPLIER' && ids.has(String(p.id))));
    if (supplier) {
      partner.value = supplier.id;
      partner.dispatchEvent(new Event('change'));
    }
    if (nota.shipping_cost > 0) {
      injectShippingControls();
      document.getElementById('tx-shipping-cost').value = nota.shipping_cost;
    }

    for (const row of cart.querySelectorAll('.cart-row')) {
      if (!row.querySelector('.cart-item').value && !row.querySelector('.ss-input')?.value &&
          !row.classList.contains('bg-amber-50') && row.querySelector('.cart-qty').value === '1' &&
          !Number(row.querySelector('.cart-subtotal').value)) row.remove();
    }
    let matched = 0;
    for (const line of nota.items) if (appendItem(line)) matched++;
    syncAllCartSearchInputs();
    recalcGrandTotal();
    const count = nota.items.length;
    showToast(`Scan selesai: ${count} barang terbaca (${matched} cocok, ${count - matched} perlu cek manual).`);
  }

  async function scan() {
    const file = receipt.files[0];
    if (!file || button.disabled || button.hidden) return;
    pending = new AbortController();
    const { signal } = pending;
    button.disabled = true;
    button.textContent = 'Memindai nota…';
    try {
      const imageBase64 = await compressImageToBase64(file, 1280, 0.78);
      if (!imageBase64) throw new Error('Foto tidak dapat diproses.');
      const response = await fetch('/api/scan-nota', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64, mimeType: 'image/jpeg' })
      });
      const nota = await response.json();
      if (signal.aborted || receipt.files[0] !== file || window._editingTxId || type.value !== 'IN') return;
      if (!response.ok) return showToast(nota.error || 'Scan nota gagal.', 'error');
      applyReceipt(nota);
    } catch {
      if (!signal.aborted) showToast('Gagal memindai nota. Periksa foto dan koneksi lalu coba lagi.', 'error');
    } finally {
      pending = null;
      button.disabled = false;
      button.textContent = label;
    }
  }

  button.addEventListener('click', () => {
    if (receipt.files.length) return scan();
    picking = true;
    receipt.click();
  });
  receipt.addEventListener('cancel', () => { picking = false; });
  receipt.addEventListener('change', () => {
    pending?.abort();
    if (picking) scan();
    picking = false;
  });
})();
