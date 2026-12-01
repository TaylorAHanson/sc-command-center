// Where a handed-out link says to go (src/linkedPlace.ts), standalone like every test here:
//
//   node --experimental-strip-types tests/linked_place.test.ts
import assert from 'node:assert/strict';
import { liftedAddress, withLinkedPlace } from '../src/linkedPlace.ts';

let passed = 0;
let failed = 0;

const test = (name: string, fn: () => void) => {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}`);
    console.log(err);
  }
};

test('a link names the view, then the tab, before what the view is set to', () => {
  assert.equal(
    withLinkedPlace('?v.region=West&w.3f2a91c0.sort=revenue', { appId: 'supply-hub', tabId: 'inventory', widgetId: null }),
    '?view=supply-hub&tab=inventory&v.region=West&w.3f2a91c0.sort=revenue',
  );
  assert.equal(withLinkedPlace('', { appId: 'sales', tabId: null, widgetId: null }), '?view=sales');
});

test('a widget link names the widget too', () => {
  assert.equal(
    withLinkedPlace('', { appId: 'sales', tabId: 'overview', widgetId: 'abc-1' }),
    '?view=sales&tab=overview&widget=abc-1',
  );
});

test('a place already in the query is replaced, not repeated', () => {
  assert.equal(
    withLinkedPlace('?view=old&tab=x&widget=y&v.a=1', { appId: 'new', tabId: null, widgetId: null }),
    '?view=new&v.a=1',
  );
});

test('names are encoded so they come back whole', () => {
  const search = withLinkedPlace('', { appId: 'q3 & co/x', tabId: 'a+b', widgetId: null });
  const lifted = liftedAddress(search, '');
  assert.equal(lifted?.hash, `#/app/${encodeURIComponent('q3 & co/x')}/${encodeURIComponent('a+b')}`);
});

test('on load the place moves into the hash and the settings stay', () => {
  assert.deepEqual(
    liftedAddress('?view=supply-hub&tab=inventory&v.region=West&w.3f2a91c0.sort=revenue', ''),
    { search: '?v.region=West&w.3f2a91c0.sort=revenue', hash: '#/app/supply-hub/inventory' },
  );
  assert.deepEqual(liftedAddress('?view=sales', ''), { search: '', hash: '#/app/sales' });
});

test('settings are kept exactly as written, not re-encoded', () => {
  const raw = 'v.note=a%20b&v.list=%5B%22x%22%5D';
  assert.equal(liftedAddress(`?view=s&${raw}`, '')?.search, `?${raw}`);
});

test('a widget link opens the widget on its tab', () => {
  assert.deepEqual(
    liftedAddress('?view=sales&tab=overview&widget=abc-1', ''),
    { search: '', hash: '#/app/sales/overview/w/abc-1' },
  );
});

test('a widget with no tab stays in the query, where the route reads it', () => {
  assert.deepEqual(liftedAddress('?view=sales&widget=abc-1', ''), { search: '?widget=abc-1', hash: '#/app/sales' });
});

test("the link's place wins over the hash", () => {
  assert.equal(liftedAddress('?view=sales', '#/app/other')?.hash, '#/app/sales');
});

test('an address with no place is left alone', () => {
  assert.equal(liftedAddress('', '#/app/sales'), null);
  assert.equal(liftedAddress('?v.region=West', '#/app/sales'), null);
  assert.equal(liftedAddress('?widget=abc', ''), null);
});

test('an empty view or a tab alone is dropped and the hash kept', () => {
  assert.deepEqual(liftedAddress('?view=&v.a=1', '#/discover'), { search: '?v.a=1', hash: '#/discover' });
  assert.deepEqual(liftedAddress('?tab=x', '#/app/sales'), { search: '', hash: '#/app/sales' });
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
