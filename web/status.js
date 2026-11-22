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
  if (data.pin?.error) pin.replaceChildren(element('p', 'Pin comparison unavailable', 'bad'), element('p', data.pin.error));
  else if (typeof data.pin?.matches === 'boolean') pin.replaceChildren(
    element('p', data.pin.matches ? 'Pin matches live values' : 'Pin mismatch', data.pin.matches ? 'good' : 'bad'),
  );
  else pin.replaceChildren(element('p', 'Pin setup pending'));
  const details = select('pin-data');
  details.hidden = !data.pin?.pin;
  details.querySelector('pre').textContent = data.pin?.pin ? JSON.stringify(data.pin, null, 2) : '';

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
