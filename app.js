(() => {
  'use strict';
  const ROWS = ['A','B','C','D','E','F','G','H'];
  const SIDES = ['L','M','R'];
  const STORAGE_KEY = 'nanobot-warehouse-records-v1';
  let records = loadRecords();
  let toastTimer;
  const $ = (id) => document.getElementById(id);
  const els = {
    filterRow:$('filterRow'), filterSerial:$('filterSerial'), filterSide:$('filterSide'), search:$('searchInput'),
    body:$('inventoryBody'), dialog:$('materialDialog'), form:$('materialForm'), entryRow:$('entryRow'), entrySerial:$('entrySerial'), entrySide:$('entrySide')
  };
  function loadRecords(){ try { const parsed=JSON.parse(localStorage.getItem(STORAGE_KEY)||'[]'); return Array.isArray(parsed)?parsed:[]; } catch { return []; } }
  function persist(){ localStorage.setItem(STORAGE_KEY,JSON.stringify(records)); }
  function escapeHtml(value){ return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function locationCode(row,serial,side){ return `${row} – ${row}${serial} – ${side}`; }
  function populateRows(){ ROWS.forEach(row=>{ els.filterRow.add(new Option(row,row)); els.entryRow.add(new Option(row,row)); }); }
  function serialNumber(record){ return Number(record.serial)||0; }
  function refreshSerialFilter(){
    const selected=els.filterSerial.value; const row=els.filterRow.value;
    const values=[...new Set(records.filter(r=>!row||r.row===row).map(serialNumber).filter(n=>n>0))].sort((a,b)=>a-b);
    els.filterSerial.innerHTML='<option value="">All sections</option>';
    values.forEach(n=>els.filterSerial.add(new Option(`${row||'All rows'}${n}`,String(n))));
    if(values.includes(Number(selected))) els.filterSerial.value=selected;
  }
  function filteredRecords(){
    const row=els.filterRow.value, serial=els.filterSerial.value, side=els.filterSide.value, q=els.search.value.trim().toLowerCase();
    return records.filter(r=>(!row||r.row===row)&&(!serial||String(r.serial)===serial)&&(!side||r.side===side)&&(!q||[r.name,r.code,r.category,r.remarks].some(v=>String(v||'').toLowerCase().includes(q))))
      .sort((a,b)=>a.row.localeCompare(b.row)||serialNumber(a)-serialNumber(b)||SIDES.indexOf(a.side)-SIDES.indexOf(b.side)||a.name.localeCompare(b.name));
  }
  function render(){
    const visible=filteredRecords();
    $('totalEntries').textContent=records.length;
    $('occupiedLocations').textContent=new Set(records.map(r=>`${r.row}-${r.serial}-${r.side}`)).size;
    $('totalQuantity').textContent=records.reduce((sum,r)=>sum+(Number(r.quantity)||0),0).toLocaleString('en-IN',{maximumFractionDigits:2});
    $('rowsUsed').textContent=`${new Set(records.map(r=>r.row)).size} / 8`;
    $('resultCount').textContent=visible.length;
    const row=els.filterRow.value, serial=els.filterSerial.value, side=els.filterSide.value;
    $('locationPreview').textContent=row?(serial?`${row} – ${row}${serial}${side?` – ${side}`:''}`:`Row ${row}${side?` · ${side}`:''}`):'All locations';
    if(!visible.length){els.body.innerHTML=`<tr><td colspan="6" class="empty-state">${records.length?'No matching materials. Try changing the filters or search.':'No materials added yet. Select “Add material” to create your first entry.'}</td></tr>`;return;}
    els.body.innerHTML=visible.map(r=>`<tr><td><div class="material-main">${escapeHtml(r.name)}</div><div class="material-code">${escapeHtml(r.code||'No item code')}</div></td><td><span class="location-chip">${escapeHtml(r.row)} – ${escapeHtml(r.row)}${escapeHtml(r.serial)} – ${escapeHtml(r.side)}</span></td><td class="qty">${Number(r.quantity).toLocaleString('en-IN',{maximumFractionDigits:2})} ${escapeHtml(r.unit||'Nos')}</td><td>${escapeHtml(r.category||'—')}</td><td>${escapeHtml(r.remarks||'—')}</td><td><div class="row-actions"><button class="mini-btn" data-edit="${escapeHtml(r.id)}">Edit</button><button class="mini-btn delete" data-delete="${escapeHtml(r.id)}">Delete</button></div></td></tr>`).join('');
  }
  function updateEntryPreview(){const row=els.entryRow.value||'A', serial=Math.max(1,Number(els.entrySerial.value)||1),side=els.entrySide.value||'L';$('entryLocationPreview').textContent=locationCode(row,serial,side);}
  function openDialog(record){
    els.form.reset();$('recordId').value=record?.id||'';$('dialogTitle').textContent=record?'Edit material':'Add material';
    $('materialName').value=record?.name||'';$('itemCode').value=record?.code||'';$('quantity').value=record?.quantity??'';$('unit').value=record?.unit||'Nos';$('category').value=record?.category||'';$('remarks').value=record?.remarks||'';
    els.entryRow.value=record?.row||'A';els.entrySerial.value=record?.serial||1;els.entrySide.value=record?.side||'L';updateEntryPreview();els.dialog.showModal();setTimeout(()=>$('materialName').focus(),50);
  }
  function closeDialog(){els.dialog.close();}
  function showToast(message){const t=$('toast');t.textContent=message;t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),2400);}
  function csvCell(value){return '"'+String(value??'').replace(/"/g,'""')+'"';}
  function exportCsv(){
    const headers=['Material name','Item code','Quantity','Unit','Category','Rack row','Section number','Position','Remarks'];
    const lines=[headers,...records.map(r=>[r.name,r.code,r.quantity,r.unit,r.category,r.row,r.serial,r.side,r.remarks])].map(row=>row.map(csvCell).join(','));
    const blob=new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8;'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='nanobot-warehouse-inventory.csv';a.click();URL.revokeObjectURL(url);showToast('Inventory CSV exported.');
  }
  function parseCsv(text){
    const rows=[];let row=[],cell='',quoted=false;
    for(let i=0;i<text.length;i++){const c=text[i],next=text[i+1];if(quoted){if(c==='"'&&next==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}else if(c==='"')quoted=true;else if(c===','){row.push(cell);cell='';}else if(c==='\n'){row.push(cell);rows.push(row);row=[];cell='';}else if(c!=='\r')cell+=c;}
    if(cell.length||row.length){row.push(cell);rows.push(row);}return rows;
  }
  async function importCsv(file){
    const text=await file.text();const rows=parseCsv(text);if(rows.length<2){showToast('CSV has no inventory rows.');return;}
    const headers=rows[0].map(h=>h.trim().toLowerCase());const idx=(...names)=>headers.findIndex(h=>names.includes(h));
    const col={name:idx('material name','name'),code:idx('item code','sku','code'),quantity:idx('quantity','qty'),unit:idx('unit'),category:idx('category'),row:idx('rack row','row'),serial:idx('section number','serial','section'),side:idx('position','side'),remarks:idx('remarks','notes')};
    if([col.name,col.quantity,col.row,col.serial,col.side].some(v=>v<0)){showToast('Required CSV columns are missing.');return;}
    let added=0;for(const cells of rows.slice(1)){const get=k=>col[k]<0?'':(cells[col[k]]||'').trim();const rack=get('row').toUpperCase(),side=get('side').toUpperCase(),serial=Number(get('serial')),qty=Number(get('quantity'));
      if(!get('name')||!ROWS.includes(rack)||!SIDES.includes(side)||!Number.isInteger(serial)||serial<1||!Number.isFinite(qty)||qty<0)continue;
      records.push({id:crypto.randomUUID?crypto.randomUUID():String(Date.now())+Math.random(),name:get('name'),code:get('code'),quantity:qty,unit:get('unit')||'Nos',category:get('category'),row:rack,serial,side,remarks:get('remarks'),createdAt:new Date().toISOString()});added++;
    }
    persist();refreshSerialFilter();render();showToast(`${added} material row(s) imported.`);
  }
  els.form.addEventListener('submit',event=>{
    event.preventDefault();const id=$('recordId').value;const serial=Number(els.entrySerial.value);const name=$('materialName').value.trim();const quantity=Number($('quantity').value);
    if(!name||!Number.isInteger(serial)||serial<1||!Number.isFinite(quantity)||quantity<0){showToast('Please check the material, quantity and section number.');return;}
    const record={id:id||((crypto.randomUUID&&crypto.randomUUID())||String(Date.now())),name,code:$('itemCode').value.trim(),quantity,unit:$('unit').value,category:$('category').value.trim(),row:els.entryRow.value,serial,side:els.entrySide.value,remarks:$('remarks').value.trim(),updatedAt:new Date().toISOString()};
    if(id){records=records.map(r=>r.id===id?{...r,...record}:r);showToast('Material entry updated.');}else{records.push(record);showToast('Material added to the register.');}
    persist();refreshSerialFilter();render();closeDialog();
  });
  els.body.addEventListener('click',event=>{const edit=event.target.closest('[data-edit]'),del=event.target.closest('[data-delete]');if(edit){const record=records.find(r=>r.id===edit.dataset.edit);if(record)openDialog(record);}if(del){const record=records.find(r=>r.id===del.dataset.delete);if(record&&confirm(`Delete “${record.name}” from ${record.row}${record.serial}-${record.side}?`)){records=records.filter(r=>r.id!==record.id);persist();refreshSerialFilter();render();showToast('Material entry deleted.');}}});
  els.filterRow.addEventListener('change',()=>{refreshSerialFilter();render();});els.filterSerial.addEventListener('change',render);els.filterSide.addEventListener('change',render);els.search.addEventListener('input',render);
  $('addNewBtn').addEventListener('click',()=>openDialog());$('closeDialogBtn').addEventListener('click',closeDialog);$('cancelBtn').addEventListener('click',closeDialog);$('clearFiltersBtn').addEventListener('click',()=>{els.filterRow.value='';refreshSerialFilter();els.filterSerial.value='';els.filterSide.value='';els.search.value='';render();});
  els.entryRow.addEventListener('change',updateEntryPreview);els.entrySerial.addEventListener('input',updateEntryPreview);els.entrySide.addEventListener('change',updateEntryPreview);
  $('exportBtn').addEventListener('click',exportCsv);$('importBtn').addEventListener('click',()=>$('importFile').click());$('importFile').addEventListener('change',async e=>{const file=e.target.files[0];if(file)await importCsv(file);e.target.value='';});
  populateRows();refreshSerialFilter();render();
})();
