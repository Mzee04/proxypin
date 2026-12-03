const select = id => document.getElementById(id);

function element(tag, text, style) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (style) node.className = style;
  return node;
}

function link(label, url, hosts) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && hosts.includes(parsed.hostname)) {
      const anchor = element('a', label);
      anchor.href = parsed.href;
      return anchor;
    }
  } catch {
    // Unavailable URLs are displayed as plain text.
  }
  return element('span', label);
}

function show(data) {
  const wallet = select('wallet');
  wallet.replaceChildren(element('code', data.wallet || 'Wallet setup pending'));
  if (data.balances) wallet.append(element('p', `${data.balances.CELO} CELO · ${data.balances.USDC} USDC`));

  const session = select('session');
  session.replaceChildren(element('p', 'Session grant pending'));
  if (data.session) session.replaceChildren(
    element('p', data.session.isValidKey ? 'Valid in KeyStore' : 'Invalid in KeyStore', data.session.isValidKey ? 'good' : 'bad'),
    element('p', `Expiry ${data.session.expiry}`),
  );
  if (data.revoke?.celoscan) session.append(link('View revoke transaction', data.revoke.celoscan, ['celoscan.io']));

  const pin = select('pin');
  const fields = select('pin-fields');
  fields.replaceChildren();
  if (data.pin?.error && !data.pin?.pin) pin.replaceChildren(element('p', 'Pin comparison unavailable', 'bad'), element('p', data.pin.error));
  else if (typeof data.pin?.matches === 'boolean') pin.replaceChildren(
    element('p', data.pin.matches ? 'Live on-chain pin matches' : 'Live on-chain pin mismatch', data.pin.matches ? 'good' : 'bad'),
    element('p', `Checked at block ${data.pin.block ?? 'unknown'}`, 'muted'),
  );
  else if (data.pin?.pin) pin.replaceChildren(
    element('p', 'Live USDC values read'),
    element('p', `Block ${data.pin.block}. Set PINCHECK_ADDRESS to compare the stored pin.`, 'muted'),
  );
  else pin.replaceChildren(element('p', 'Pin setup pending'));
  const livePin = data.pin?.pin;
  if (livePin) {
    for (const [label, value] of [
      ['Token', 'USDC'],
      ['Implementation', livePin.impl],
      ['Admin', livePin.admin],
      ['Proxy code hash', livePin.proxyCodehash],
      ['Implementation code hash', livePin.implCodehash],
      ['Active', String(livePin.active)],
    ]) fields.append(element('dt', label), element('dd', value));
    if (data.pin.differences?.length) fields.append(element('dt', 'Differences'), element('dd', data.pin.differences.join(', ')));
  }
  const details = select('pin-data');
  details.hidden = !data.pin?.pin;
  details.querySelector('pre').textContent = data.pin?.pin ? JSON.stringify(data.pin, null, 2) : '';

  const safety = select('safety');
  safety.replaceChildren();
  const mode = data.safety?.mode === 'v2-strict-router' ? 'v2 strict router' : 'v1 atomic batch';
  select('subtitle').textContent = `Celo mainnet · ${mode}`;
  safety.append(element('p', mode, 'badge'));
  if (data.safety?.error) safety.append(element('p', data.safety.error, 'bad'));
  if (data.safety?.routerError) safety.append(element('p', data.safety.routerError, 'bad'));
  const caps = [
    ['Weekly cap', data.safety?.weeklyCapUSDC && `${data.safety.weeklyCapUSDC} USDC`],
    ['Local fee cap', data.safety?.feeCapUSDC && `${data.safety.feeCapUSDC} USDC`],
    ['Admin fee cap', data.safety?.adminFeeCapUSDC && `${data.safety.adminFeeCapUSDC} USDC`],
    ['Session lifetime', data.safety?.sessionExpiryHours && `${data.safety.sessionExpiryHours} h`],
    ['Keys', data.safety?.keysAreDistinct === true ? 'Admin and session addresses differ' : data.safety?.keysAreDistinct === false ? 'Admin and session addresses match' : 'Key setup pending'],
    ['Payment lock', data.safety?.writeLock ? 'Held' : 'Clear'],
    ['Emergency lock', data.safety?.revokeLock ? 'Held' : 'Clear'],
  ];
  for (const [label, value] of caps) {
    if (!value) continue;
    const line = element('div', '', 'row');
    line.append(element('span', label), element('span', value));
    safety.append(line);
  }
  if (data.safety?.rails?.length) {
    const list = element('ul', '');
    for (const rail of data.safety.rails) list.append(element('li', rail));
    safety.append(list);
  }

  const preview = select('preview');
  preview.replaceChildren();
  const batch = data.batchPreview;
  if (!batch) preview.append(element('p', 'No batch preview'));
  else {
    preview.append(element('p', batch.template ? `Template · ${batch.source}` : `Source · ${batch.source || 'none'}`, 'muted'));
    if (batch.note) preview.append(element('p', batch.note));
    if (batch.error) preview.append(element('p', batch.error, 'bad'));
    if (batch.totalUSDC) preview.append(element('p', `Total ${batch.totalUSDC} USDC`, 'good'));
    if (batch.payouts?.length) {
      for (const payout of batch.payouts) {
        const line = element('div', '', 'row');
        line.append(element('span', `${payout.name} · ${payout.to}`), element('span', `${payout.amountUSDC} USDC`));
        preview.append(line);
      }
    }
  }

  const proofs = select('proofs');
  proofs.replaceChildren();
  const proofList = element('ul', '');
  for (const proof of data.proofs ?? []) {
    const item = element('li', '');
    item.append(link(proof.label, proof.href, ['celoscan.io', '8004scan.io', 'www.8004scan.io', 'repo.sourcify.dev']));
    if (proof.detail) item.append(element('p', proof.detail, 'muted'));
    proofList.append(item);
  }
  proofs.append(data.proofs?.length ? proofList : element('p', 'No proofs configured'));

  const identity = select('identity');
  identity.replaceChildren(data.identity
    ? link(`Agent ${data.identity.agentId}`, data.identity.page, ['8004scan.io', 'www.8004scan.io'])
    : element('p', 'Identity registration pending'));

  const runs = select('runs');
  runs.replaceChildren();
  if (!data.lastRuns?.length) runs.append(element('p', 'No runs recorded'));
  else {
    const list = element('ul', '');
    for (const run of data.lastRuns) {
      const item = element('li', '');
      item.append(element('span', `${run.kind} · ${run.status} · ${run.timestamp} `));
      if (run.celoscan) item.append(link('View transaction', run.celoscan, ['celoscan.io']));
      if (run.tags?.error) item.append(element('p', 'Tag check unavailable', 'muted'));
      else if (run.tags) item.append(element('p',
        `Outer tag ${run.tags.markerAtEnd ? 'present' : 'absent'} · Marker in input ${run.tags.markerAnywhere ? 'present' : 'absent'} · Verified code ${run.tags.verified?.codes?.join(', ') || 'none'}`, 'muted'));
      list.append(item);
    }
    runs.append(list);
  }
}

async function refresh() {
  const button = select('refresh');
  const notice = select('notice');
  button.disabled = true;
  notice.textContent = 'Reading Celo status…';
  try {
    const response = await fetch('/api/status');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    show(data);
    notice.textContent = '';
  } catch (error) {
    notice.textContent = `Status unavailable. ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

select('refresh').addEventListener('click', refresh);
refresh();
